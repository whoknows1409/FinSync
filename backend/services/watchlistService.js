// backend/services/watchlistService.js
//
// The watchlist: stocks a user follows, each optionally with a price alert.
// An alert fires once, when the live price reaches the target in the direction
// it was set (a target above the price when it was set waits for a rise, one
// below waits for a fall). Choosing a new target re-arms it.
//
// Every change is a single atomic update on the trading account, so it cannot
// overwrite orders being saved at the same time, and an alert can only be
// marked as fired, and notified, once.
const TradingAccount = require('../models/TradingAccount');
const marketData = require('./marketDataService');
const logger = require('../utils/logger');
const { notify, formatRupees } = require('./notificationService');

const MAX_ITEMS = 25;
const STARTING_BALANCE = 10000;

class WatchlistError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const ARMED_ALERT = { $elemMatch: { targetPrice: { $gt: 0 }, alertTriggeredAt: null } };
const cleanSymbol = symbol => String(symbol).replace(/\.(NS|BO)$/, '');

// Whether the alert on `item` has been reached at `price`
function alertReached(item, price) {
  if (!(item?.targetPrice > 0) || item.alertTriggeredAt || !(price > 0)) return false;
  return item.alertDirection === 'below' ? price <= item.targetPrice : price >= item.targetPrice;
}

// Live quotes for several symbols; a symbol whose quote fails is left out
async function quotesFor(symbols) {
  const quotes = new Map();
  await Promise.all([...new Set(symbols)].map(async symbol => {
    try {
      quotes.set(symbol, await marketData.getQuote(symbol));
    } catch (error) {
      logger.warn(`No quote for watchlist symbol ${symbol}: ${error.message}`);
    }
  }));
  return quotes;
}

// Marks the alert as fired and tells the user. Returns true if this call fired it.
async function fireAlert(accountId, userId, item, price, now) {
  const result = await TradingAccount.updateOne(
    {
      _id: accountId,
      watchlist: { $elemMatch: { symbol: item.symbol, alertSetAt: item.alertSetAt, alertTriggeredAt: null } },
    },
    { $set: { 'watchlist.$.alertTriggeredAt': now, 'watchlist.$.alertTriggeredPrice': price } }
  );
  if (result.modifiedCount !== 1) return false;

  const rose = item.alertDirection !== 'below';
  await notify(userId, {
    category: 'trading',
    severity: 'info',
    title: `Price alert: ${cleanSymbol(item.symbol)}`,
    message: `${cleanSymbol(item.symbol)} ${rose ? 'rose' : 'fell'} to ${formatRupees(price)}, ` +
      `at or ${rose ? 'above' : 'below'} your alert price of ${formatRupees(item.targetPrice)}.`,
    link: '/trading?tab=watchlist',
    dedupeKey: `watch:${item.symbol}:${new Date(item.alertSetAt).getTime()}`,
  });
  return true;
}

async function accountFor(userId) {
  const existing = await TradingAccount.findOne({ user: userId }).select('_id watchlist').lean();
  if (existing) return existing;
  try {
    const created = await TradingAccount.create({ user: userId, walletBalance: STARTING_BALANCE });
    return { _id: created._id, watchlist: [] };
  } catch (error) {
    // Created by another request at the same moment
    if (error.code === 11000) return TradingAccount.findOne({ user: userId }).select('_id watchlist').lean();
    throw error;
  }
}

// The alert settings for a target price, given the price now
function alertFields(targetPrice, currentPrice, now) {
  if (targetPrice == null) {
    return { targetPrice: null, alertDirection: null, alertSetAt: null, alertTriggeredAt: null, alertTriggeredPrice: null };
  }
  const target = Number(targetPrice);
  if (!(target > 0)) throw new WatchlistError('Alert price must be a positive number', 400);
  if (!(currentPrice > 0)) throw new WatchlistError('The live price is unavailable, so the alert cannot be set right now', 502);
  if (target === currentPrice) {
    throw new WatchlistError(`The price is already ${formatRupees(currentPrice)}. Choose a price above or below it.`, 400);
  }
  return {
    targetPrice: target,
    alertDirection: target > currentPrice ? 'above' : 'below',
    alertSetAt: now,
    alertTriggeredAt: null,
    alertTriggeredPrice: null,
  };
}

// The watchlist with live prices. Alerts reached at these prices fire now.
async function listWatchlist(userId, now = new Date()) {
  const account = await TradingAccount.findOne({ user: userId }).select('_id watchlist').lean();
  const items = (account?.watchlist || []).filter(item => item.symbol);
  if (items.length === 0) return [];

  const quotes = await quotesFor(items.map(item => item.symbol));

  return Promise.all(items.map(async item => {
    const quote = quotes.get(item.symbol);
    const price = quote?.currentPrice ?? null;
    let triggered = { at: item.alertTriggeredAt || null, price: item.alertTriggeredPrice ?? null };

    if (alertReached(item, price) && await fireAlert(account._id, userId, item, price, now)) {
      triggered = { at: now, price };
    }

    return {
      symbol: item.symbol,
      name: quote?.name || item.name || item.symbol,
      currentPrice: price,
      change: quote?.change ?? null,
      changePercent: quote?.changePercent ?? null,
      marketState: quote?.marketState ?? null,
      targetPrice: item.targetPrice || null,
      alertDirection: item.alertDirection || null,
      alertSetAt: item.alertSetAt || null,
      alertTriggeredAt: triggered.at,
      alertTriggeredPrice: triggered.price,
      notes: item.notes || '',
      addedAt: item.addedAt,
    };
  }));
}

async function addToWatchlist(userId, { symbol, targetPrice = null, notes = '' }, now = new Date()) {
  let quote;
  try {
    quote = await marketData.getQuote(symbol);
  } catch (error) {
    if (error.status === 404) throw new WatchlistError('Stock not found. Please check the symbol.', 404);
    throw new WatchlistError('Market data is unavailable right now. Please try again shortly.', 502);
  }

  const account = await accountFor(userId);
  const item = {
    symbol: quote.symbol,
    name: quote.name,
    addedAt: now,
    notes: String(notes || '').trim(),
    ...alertFields(targetPrice, quote.currentPrice, now),
  };

  // Only if the stock is not already there and the list is not full
  const result = await TradingAccount.updateOne(
    { _id: account._id, 'watchlist.symbol': { $ne: quote.symbol }, [`watchlist.${MAX_ITEMS - 1}`]: { $exists: false } },
    { $push: { watchlist: item } }
  );

  if (result.modifiedCount !== 1) {
    const current = await TradingAccount.findById(account._id).select('watchlist.symbol').lean();
    if ((current?.watchlist || []).some(entry => entry.symbol === quote.symbol)) {
      throw new WatchlistError(`${cleanSymbol(quote.symbol)} is already in your watchlist`, 409);
    }
    throw new WatchlistError(`Your watchlist can hold up to ${MAX_ITEMS} stocks. Remove one to add another.`, 400);
  }

  return item;
}

// Set, change or clear (targetPrice null) the alert, and/or change the notes
async function updateWatchlistItem(userId, symbol, { targetPrice, notes }, now = new Date()) {
  const account = await TradingAccount.findOne({ user: userId, 'watchlist.symbol': symbol }).select('_id').lean();
  if (!account) throw new WatchlistError('That stock is not in your watchlist', 404);

  const set = {};
  if (targetPrice !== undefined) {
    let currentPrice = null;
    if (targetPrice !== null) {
      try {
        currentPrice = (await marketData.getQuote(symbol)).currentPrice;
      } catch (error) {
        throw new WatchlistError('The live price is unavailable, so the alert cannot be set right now', 502);
      }
    }
    for (const [field, value] of Object.entries(alertFields(targetPrice, currentPrice, now))) {
      set[`watchlist.$.${field}`] = value;
    }
  }
  if (notes !== undefined) set['watchlist.$.notes'] = String(notes || '').trim();
  if (Object.keys(set).length === 0) throw new WatchlistError('Nothing to change', 400);

  await TradingAccount.updateOne({ _id: account._id, 'watchlist.symbol': symbol }, { $set: set });
}

async function removeFromWatchlist(userId, symbol) {
  const result = await TradingAccount.updateOne(
    { user: userId, 'watchlist.symbol': symbol },
    { $pull: { watchlist: { symbol } } }
  );
  if (result.modifiedCount !== 1) throw new WatchlistError('That stock is not in your watchlist', 404);
}

// Check every armed alert against live prices. Each symbol is quoted once,
// however many users follow it. Run on a schedule while the market is open.
async function checkAllPriceAlerts(now = new Date()) {
  const accounts = await TradingAccount.find({ watchlist: ARMED_ALERT }).select('_id user watchlist').lean();
  const armed = accounts.flatMap(account => (account.watchlist || [])
    .filter(item => item.symbol && item.targetPrice > 0 && !item.alertTriggeredAt)
    .map(item => ({ account, item })));
  if (armed.length === 0) return { checked: 0, fired: 0 };

  const quotes = await quotesFor(armed.map(({ item }) => item.symbol));
  let fired = 0;
  for (const { account, item } of armed) {
    const price = quotes.get(item.symbol)?.currentPrice;
    try {
      if (alertReached(item, price) && await fireAlert(account._id, account.user, item, price, now)) fired++;
    } catch (error) {
      logger.error(`Could not fire price alert for ${item.symbol}: ${error.message}`);
    }
  }
  return { checked: armed.length, fired };
}

module.exports = {
  MAX_ITEMS,
  WatchlistError,
  alertReached,
  listWatchlist,
  addToWatchlist,
  updateWatchlistItem,
  removeFromWatchlist,
  checkAllPriceAlerts,
};
