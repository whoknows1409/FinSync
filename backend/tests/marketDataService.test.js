// Market cap and P/E, without touching the network: Yahoo's responses are simulated.
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const { getQuote, computeValuation } = require('../services/marketDataService');

const DAY = 24 * 60 * 60;
const NOW = Math.floor(Date.now() / 1000);

// A year of daily bars ending today, all at `price`, plus today's live price
function chartResponse(symbol, price, currency = 'INR') {
  const timestamps = [];
  for (let i = 250; i >= 1; i--) timestamps.push(NOW - i * DAY);
  return {
    chart: {
      result: [{
        meta: {
          symbol,
          currency,
          longName: `${symbol} Ltd`,
          regularMarketPrice: price,
          regularMarketTime: NOW,
          gmtoffset: 19800,
          currentTradingPeriod: { regular: { start: NOW - 3600, end: NOW - 60 } },
        },
        timestamp: timestamps,
        indicators: { quote: [{ close: timestamps.map(() => price), volume: timestamps.map(() => 1000) }] },
      }],
    },
  };
}

// One fundamentals series as Yahoo returns it
const series = (type, points) => ({
  meta: { symbol: ['X'], type: [type] },
  [type]: points.map(([asOfDate, raw, currencyCode]) => ({ asOfDate, currencyCode, reportedValue: { raw } })),
});

// Serves the chart and fundamentals for each symbol from `routes`
function mockYahoo(routes) {
  global.fetch = jest.fn(async url => {
    const path = decodeURIComponent(new URL(url).pathname);
    const symbol = path.split('/').pop();
    const route = routes[symbol];
    const body = path.includes('/fundamentals-timeseries/')
      ? route?.fundamentals && { timeseries: { result: route.fundamentals, error: null } }
      : route?.chart;
    if (!body) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => body };
  });
}

afterEach(() => {
  delete global.fetch;
});

describe('getQuote: market cap and P/E', () => {
  test('NSE stock with no ready-made figures: worked out from shares and profit', async () => {
    mockYahoo({
      'TEST1.NS': {
        chart: chartResponse('TEST1.NS', 100),
        fundamentals: [
          series('trailingMarketCap', []),
          series('trailingPeRatio', []),
          series('annualOrdinarySharesNumber', [['2026-03-31', 900, 'INR']]),
          // the more recent share count wins
          series('quarterlyOrdinarySharesNumber', [['2026-06-30', 900, 'INR'], ['2026-09-30', 1000, 'INR']]),
          series('trailingNetIncomeCommonStockholders', [['2026-09-30', 5000, 'INR']]),
        ],
      },
    });

    const quote = await getQuote('TEST1.NS');
    expect(quote.marketCap).toBe(100000); // 100 x 1000 shares
    expect(quote.peRatio).toBeCloseTo(20); // 100000 / 5000
  });

  test('profit reported in another currency is converted at the live rate', async () => {
    mockYahoo({
      'TEST2.NS': {
        chart: chartResponse('TEST2.NS', 1200),
        fundamentals: [
          series('quarterlyOrdinarySharesNumber', [['2026-09-30', 1000, 'USD']]),
          series('trailingNetIncomeCommonStockholders', [['2026-09-30', 500, 'USD']]),
        ],
      },
      'USDINR=X': { chart: chartResponse('USDINR=X', 80) },
    });

    const quote = await getQuote('TEST2.NS');
    expect(quote.marketCap).toBe(1200000);
    // 1,200,000 / (500 x 80)
    expect(quote.peRatio).toBeCloseTo(30);
  });

  test('without an exchange rate, P/E is left out rather than shown wrong', async () => {
    mockYahoo({
      'TEST3.NS': {
        chart: chartResponse('TEST3.NS', 1200),
        fundamentals: [
          series('quarterlyOrdinarySharesNumber', [['2026-09-30', 1000, 'EUR']]),
          series('trailingNetIncomeCommonStockholders', [['2026-09-30', 500, 'EUR']]),
        ],
      },
      // No EURINR=X, so the rate cannot be fetched. (A different currency from
      // the test above, whose USD rate is now cached, as it would be in use.)
    });

    const quote = await getQuote('TEST3.NS');
    expect(quote.marketCap).toBe(1200000);
    expect(quote.peRatio).toBeNull();
  });

  test('Yahoo fundamentals unavailable: both N/A and the rest of the quote still works', async () => {
    mockYahoo({ 'TEST4.NS': { chart: chartResponse('TEST4.NS', 50) } });

    const quote = await getQuote('TEST4.NS');
    expect(quote.currentPrice).toBe(50);
    expect(quote.marketCap).toBeNull();
    expect(quote.peRatio).toBeNull();
  });

  test("Yahoo's ready-made figures are still used where published (US stocks)", async () => {
    mockYahoo({
      TEST5: {
        chart: chartResponse('TEST5', 200, 'USD'),
        fundamentals: [
          series('trailingMarketCap', [['2026-11-20', 5000000, 'USD']]),
          series('trailingPeRatio', [['2026-11-20', 31.5]]),
          // would give different numbers if they were used instead
          series('quarterlyOrdinarySharesNumber', [['2026-09-30', 1, 'USD']]),
          series('trailingNetIncome', [['2026-09-30', 1, 'USD']]),
        ],
      },
    });

    const quote = await getQuote('TEST5');
    // the closes are flat at the live price, so there is nothing to rescale
    expect(quote.marketCap).toBe(5000000);
    expect(quote.peRatio).toBeCloseTo(31.5);
  });
});

describe('computeValuation', () => {
  const base = { price: 100, priceCurrency: 'INR', bars: [], profitToPriceRate: 1 };

  test('a loss-making company has a market cap but no P/E', () => {
    const result = computeValuation({
      ...base,
      fundamentals: {
        quarterlyOrdinarySharesNumber: { value: 1000, asOfDate: '2026-09-30' },
        trailingNetIncomeCommonStockholders: { value: -5000, asOfDate: '2026-09-30' },
      },
    });
    expect(result).toEqual({ marketCap: 100000, peRatio: null });
  });

  test('falls back to issued shares and to the last annual profit', () => {
    const result = computeValuation({
      ...base,
      fundamentals: {
        annualShareIssued: { value: 2000, asOfDate: '2026-03-31' },
        annualNetIncome: { value: 10000, asOfDate: '2026-03-31' },
      },
    });
    expect(result.marketCap).toBe(200000);
    expect(result.peRatio).toBeCloseTo(20);
  });

  test('twelve-month profit is preferred to the annual figure', () => {
    const result = computeValuation({
      ...base,
      fundamentals: {
        quarterlyOrdinarySharesNumber: { value: 1000, asOfDate: '2026-09-30' },
        annualNetIncomeCommonStockholders: { value: 1000, asOfDate: '2026-03-31' },
        trailingNetIncomeCommonStockholders: { value: 4000, asOfDate: '2026-09-30' },
      },
    });
    expect(result.peRatio).toBeCloseTo(25);
  });

  test('prices quoted in a minor currency unit (pence) are not converted', () => {
    const result = computeValuation({
      ...base,
      priceCurrency: 'GBp',
      fundamentals: {
        quarterlyOrdinarySharesNumber: { value: 1000, asOfDate: '2026-09-30' },
        trailingNetIncome: { value: 4000, asOfDate: '2026-09-30' },
      },
    });
    expect(result).toEqual({ marketCap: null, peRatio: null });
  });

  test('no share count means neither figure', () => {
    const result = computeValuation({
      ...base,
      fundamentals: { trailingNetIncome: { value: 4000, asOfDate: '2026-09-30' } },
    });
    expect(result).toEqual({ marketCap: null, peRatio: null });
  });
});
