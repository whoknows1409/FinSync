const TradingAccount = require('../models/TradingAccount');
const Stock = require('../models/Stock');
const stockService = require('../services/stockService');
const orderEngine = require('../services/orderEngine');
const { matchTrades, summarizeClosedTrades } = require('../services/tradeStats');
const { withLock } = require('../utils/keyedLock');
const logger = require('../utils/logger');

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const rupees = amount => `₹${Number(amount).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const cleanSymbol = symbol => String(symbol).replace(/\.(NS|BO)$/, '');

// "Stop-loss at ₹90 and target at ₹120" for the exits created with a buy
function describeExits(exits) {
  const parts = exits.map(exit =>
    exit.orderType === 'STOP_LOSS' ? `stop-loss at ${rupees(exit.price)}` : `target at ${rupees(exit.price)}`
  );
  const text = parts.join(' and ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Fill any limit orders whose price has been reached before showing the account.
// Never fails the request: the account is still readable if this cannot run.
async function settlePendingOrders(userId) {
  try {
    await orderEngine.processPendingOrdersForUser(userId);
  } catch (error) {
    logger.error(`Could not process pending orders: ${error.message}`);
  }
}

// @desc    Get trading account with improved error handling
// @route   GET /api/v1/trading/account
// @access  Private
exports.getTradingAccount = async (req, res) => {
  try {
    await settlePendingOrders(req.user._id);

    let tradingAccount = await TradingAccount.findOne({ user: req.user._id })
      .populate('holdings.stock', 'symbol name')
      .populate('orders.stock', 'symbol name');

    if (!tradingAccount) {
      logger.info('Creating new trading account for user:', req.user._id);
      tradingAccount = new TradingAccount({
        user: req.user._id,
        walletBalance: 10000,
        holdings: [],
        orders: [],
      });
      await tradingAccount.save();
    } else if (!tradingAccount.tradingStats) {
      logger.info('Initializing missing tradingStats for user:', req.user._id);
      tradingAccount.tradingStats = {
        totalTrades: 0,
        successfulTrades: 0,
        winRate: 0,
        bestTrade: null,
        worstTrade: null,
        averageHoldingTime: 0,
        totalVolume: 0
      };
      await tradingAccount.save();
    }

    // Update holding prices with real-time data
    try {
      logger.info('Updating holding prices...');
      await tradingAccount.updateHoldingPrices();
    } catch (error) {
      logger.error('Error updating holding prices:', error);
      // Continue without updating prices
    }

    logger.info('Sending trading account response');
    res.json({
      success: true,
      data: { tradingAccount },
    });
  } catch (error) {
    logger.error('Get trading account error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch trading account',
    });
  }
};

// @desc    Place order with improved error handling
// @route   POST /api/v1/trading/orders
// @access  Private
// Orders for one account run one at a time, so two orders placed together
// cannot both spend the same wallet balance.
exports.placeOrder = (req, res) =>
  withLock(orderEngine.tradingLockKey(req.user._id), () => placeOrderLocked(req, res));

async function placeOrderLocked(req, res) {
  try {
    const { symbol, type, quantity, price, orderType, stock } = req.body;

    // Validation
    if (!symbol) {
      logger.error('Symbol is missing');
      return res.status(400).json({
        success: false,
        message: 'Symbol is required',
      });
    }

    if (!type) {
      logger.error('Type is missing');
      return res.status(400).json({
        success: false,
        message: 'Order type is required',
      });
    }

    if (!quantity) {
      logger.error('Quantity is missing');
      return res.status(400).json({
        success: false,
        message: 'Quantity is required',
      });
    }

    const reject = message => res.status(400).json({ success: false, message });

    if (!['MARKET', 'LIMIT', 'STOP_LOSS'].includes(orderType)) {
      return reject('Invalid order type. Must be MARKET, LIMIT or STOP_LOSS');
    }

    if ((orderType === 'LIMIT' || orderType === 'STOP_LOSS') && !(parseFloat(price) > 0)) {
      return reject(orderType === 'STOP_LOSS' ? 'A stop-loss price is required' : 'Price is required for limit orders');
    }

    if (orderType === 'STOP_LOSS' && type !== 'SELL') {
      return reject('A stop-loss sells shares you own, so it must be a sell order. To protect a new purchase, add a stop-loss when you buy.');
    }

    // A stop-loss and/or target to place automatically once a buy fills
    const optionalPrice = value => (value === undefined || value === null || value === '' ? null : parseFloat(value));
    const stopLossPrice = optionalPrice(req.body.stopLossPrice);
    const targetPrice = optionalPrice(req.body.targetPrice);

    if ((stopLossPrice !== null || targetPrice !== null) && type !== 'BUY') {
      return reject('A stop-loss or target can only be added to a buy. To protect shares you already own, place a stop-loss sell order.');
    }
    if ((stopLossPrice !== null && !(stopLossPrice > 0)) || (targetPrice !== null && !(targetPrice > 0))) {
      return reject('Stop-loss and target prices must be positive numbers');
    }

    logger.info('Finding trading account for user:', req.user._id);
    let tradingAccount = await TradingAccount.findOne({ user: req.user._id });
    
    if (!tradingAccount) {
      logger.info('Creating new trading account for user:', req.user._id);
      tradingAccount = new TradingAccount({
        user: req.user._id,
        walletBalance: 10000,
        holdings: [],
        orders: [],
      });
      await tradingAccount.save();
    } else if (!tradingAccount.tradingStats) {
      logger.info('Initializing missing tradingStats for user:', req.user._id);
      tradingAccount.tradingStats = {
        totalTrades: 0,
        successfulTrades: 0,
        winRate: 0,
        bestTrade: null,
        worstTrade: null,
        averageHoldingTime: 0,
        totalVolume: 0
      };
      await tradingAccount.save();
    }

    // Get stock details with real-time data
    let stockData;
    try {
      logger.info('Getting stock details for:', symbol);
      
      if (stock) {
        logger.info('Using provided stock ID:', stock);
        try {
          stockData = await Stock.findById(stock);
          if (!stockData) {
            logger.error('Stock not found with provided ID:', stock);
            return res.status(400).json({
              success: false,
              message: 'Stock not found with the provided ID',
            });
          }
          logger.info('Stock found by ID:', stockData);
        } catch (idError) {
          logger.error('Error finding stock by ID:', idError);
          return res.status(400).json({
            success: false,
            message: 'Invalid stock ID format',
          });
        }
      } else {
        logger.info('No stock ID provided, looking up by symbol:', symbol);
        stockData = await Stock.findOne({ 
          $or: [
            { symbol: symbol.toUpperCase() },
            { symbol: symbol.toUpperCase() + '.NS' },
            { symbol: symbol.toUpperCase() + '.BSE' }
          ]
        });
        
        if (!stockData) {
          logger.info('Stock not found in database, creating a new one');
          try {
            const externalStock = await stockService.getStockDetails(symbol);
            
            const sector = externalStock.sector || 'Unknown';
            
            stockData = new Stock({
              symbol: externalStock.symbol,
              name: externalStock.name,
              currentPrice: externalStock.currentPrice,
              sector: sector
            });
            await stockData.save();
            logger.info('Created new stock with sector:', sector, stockData);
          } catch (createError) {
            logger.error('Error creating stock:', createError);
            return res.status(createError.status === 404 ? 404 : 502).json({
              success: false,
              message: createError.status === 404
                ? `Stock ${symbol.toUpperCase()} not found`
                : 'Live price unavailable right now. Please try again shortly.',
            });
          }
        } else {
          logger.info('Stock found by symbol:', stockData);
          
          if (!stockData.sector || stockData.sector === 'Unknown') {
            try {
              const externalStock = await stockService.getStockDetails(symbol);
              if (externalStock.sector && externalStock.sector !== 'Unknown') {
                stockData.sector = externalStock.sector;
                await stockData.save();
                logger.info('Updated stock sector to:', externalStock.sector);
              }
            } catch (updateError) {
              logger.error('Error updating stock sector:', updateError);
            }
          }
        }
      }
      
      // For market orders, update the price to current real-time price
      // but don't check for slippage
      if (orderType === 'MARKET') {
        logger.info('Getting real-time price for market order');
        try {
          const realTimePriceData = await stockService.getRealTimePrice(symbol);
          stockData.currentPrice = realTimePriceData.currentPrice;
          logger.info(`Updated market order price to: ${stockData.currentPrice}`);
        } catch (priceError) {
          logger.error('Error getting real-time price:', priceError);
          // Continue with existing price if real-time price fails
        }
      }
    } catch (error) {
      logger.error('Error fetching stock data:', error);
      return res.status(500).json({
        success: false,
        message: 'Data couldn\'t be loaded'
      });
    }

    // A stop-loss must start below the current price, or it would sell at once
    if (orderType === 'STOP_LOSS') {
      let livePrice;
      try {
        livePrice = (await stockService.getRealTimePrice(stockData.symbol)).currentPrice;
      } catch (priceError) {
        return res.status(502).json({ success: false, message: 'Live price unavailable right now. Please try again shortly.' });
      }
      if (parseFloat(price) >= livePrice) {
        return reject(`Stop-loss price must be below the current price of ${rupees(livePrice)}. It sells your shares if the price falls to it.`);
      }
    }

    // A buy's stop-loss must be below what it pays, and its target above
    if (type === 'BUY' && (stopLossPrice !== null || targetPrice !== null)) {
      const entryPrice = orderType === 'MARKET' ? stockData.currentPrice : parseFloat(price);
      if (stopLossPrice !== null && stopLossPrice >= entryPrice) {
        return reject(`Stop-loss must be below the buy price of ${rupees(entryPrice)}`);
      }
      if (targetPrice !== null && targetPrice <= entryPrice) {
        return reject(`Target must be above the buy price of ${rupees(entryPrice)}`);
      }
    }

    // Place order
    try {
      const order = await tradingAccount.placeOrder({
        stock: stockData._id,
        symbol: stockData.symbol,
        type,
        quantity: parseInt(quantity),
        price: orderType === 'MARKET' ? stockData.currentPrice : parseFloat(price),
        orderType,
        stopLossPrice,
        targetPrice,
        // A stop-loss protects shares held, so it waits up to a year
        ...(orderType === 'STOP_LOSS' && {
          expiresAt: new Date(Date.now() + TradingAccount.EXIT_ORDER_VALIDITY_DAYS * MS_PER_DAY),
        }),
      });

      if (orderType === 'MARKET') {
        // Market orders fill immediately. If that fails nothing is saved.
        await tradingAccount.executeOrder(order.id);
      } else if (orderType === 'LIMIT') {
        // A limit order already at or beyond its price fills now; otherwise it
        // stays pending and the order engine fills it when the price gets there.
        let quote = null;
        try {
          quote = await stockService.getRealTimePrice(stockData.symbol);
        } catch (priceError) {
          logger.warn(`No live price for ${stockData.symbol}; limit order left pending: ${priceError.message}`);
        }
        if (quote && TradingAccount.isLimitPriceReached(order, quote.currentPrice)) {
          await tradingAccount.executeOrder(order.id, { quote });
        }
      }

      await tradingAccount.save();

      const savedOrder = tradingAccount.orders.find(o => o.id === order.id);
      const executed = savedOrder.status === 'EXECUTED';
      const exitOrders = tradingAccount.orders.filter(o => o.parentOrderId === order.id);

      let message;
      if (orderType === 'STOP_LOSS') {
        message = `Stop-loss set. Your ${savedOrder.quantity} ${cleanSymbol(savedOrder.symbol)} shares will be sold if the price falls to ${rupees(savedOrder.price)}.`;
      } else if (executed) {
        message = exitOrders.length > 0
          ? `Order placed. ${describeExits(exitOrders)} ${exitOrders.length > 1 ? 'are' : 'is'} now active.`
          : 'Order placed successfully';
      } else {
        message = `Limit order placed. It will execute when the price reaches ${rupees(savedOrder.price)}.` +
          (stopLossPrice !== null || targetPrice !== null ? ' Your stop-loss and target will be placed once it fills.' : '');
      }

      logger.info('Order placed', {
        userId: String(req.user._id),
        orderId: savedOrder.id,
        symbol: savedOrder.symbol,
        type: savedOrder.type,
        orderType: savedOrder.orderType,
        status: savedOrder.status,
      });

      res.status(201).json({
        success: true,
        message,
        data: { order: savedOrder, exitOrders },
      });
    } catch (error) {
      logger.error('Order placement error:', error);
      return res.status(400).json({
        success: false,
        message: error.message
      });
    }
  } catch (error) {
    logger.error('Place order error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to place order'
    });
  }
}

// @desc    Get holdings with improved error handling
// @route   GET /api/v1/trading/holdings
// @access  Private
exports.getHoldings = async (req, res) => {
  try {
    await settlePendingOrders(req.user._id);

    const tradingAccount = await TradingAccount.findOne({ user: req.user._id })
      .populate('holdings.stock', 'symbol name');

    if (!tradingAccount) {
      logger.info('No trading account found');
      return res.json({
        success: true,
        data: { holdings: [] },
      });
    }

    try {
      logger.info('Updating holding prices');
      await tradingAccount.updateHoldingPrices();
    } catch (error) {
      logger.error('Error updating holding prices:', error);
      return res.status(500).json({
        success: false,
        message: 'Data couldn\'t be loaded'
      });
    }

    const formattedHoldings = tradingAccount.holdings.map(holding => ({
      symbol: holding.symbol,
      name: holding.stock?.name || holding.symbol,
      quantity: holding.quantity,
      averagePrice: holding.averagePrice,
      currentPrice: holding.currentPrice,
      marketValue: holding.marketValue,
      unrealizedPnL: holding.unrealizedPnL,
      pnlPercentage: holding.pnlPercentage,
      sector: holding.sector
    }));

    logger.info('Holdings retrieved:', formattedHoldings.length);
    res.json({
      success: true,
      data: { holdings: formattedHoldings },
    });
  } catch (error) {
    logger.error('Get holdings error:', error);
    res.status(500).json({
      success: false,
      message: 'Data couldn\'t be loaded'
    });
  }
};

// @desc    Get orders with improved error handling
// @route   GET /api/v1/trading/orders
// @access  Private
exports.getOrders = async (req, res) => {
  try {
    await settlePendingOrders(req.user._id);

    const tradingAccount = await TradingAccount.findOne({ user: req.user._id })
      .populate('orders.stock', 'symbol name');

    if (!tradingAccount) {
      logger.info('No trading account found');
      return res.json({
        success: true,
        data: { orders: [] },
      });
    }

    const formattedOrders = tradingAccount.orders.map(order => ({
      id: order.id,
      symbol: order.symbol,
      name: order.stock?.name || order.symbol,
      type: order.type,
      quantity: order.quantity,
      price: order.price,
      orderType: order.orderType,
      status: order.status,
      timestamp: order.timestamp,
      executedAt: order.executedAt,
      executedPrice: order.executedPrice,
      cancelReason: order.cancelReason,
      stopLossPrice: order.stopLossPrice,
      targetPrice: order.targetPrice,
      exitType: order.exitType,
      parentOrderId: order.parentOrderId,
      ocoGroup: order.ocoGroup,
      expiresAt: order.expiresAt
    }));

    logger.info('Orders retrieved:', formattedOrders.length);
    res.json({
      success: true,
      data: { orders: formattedOrders },
    });
  } catch (error) {
    logger.error('Get orders error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch orders',
    });
  }
};

// @desc    Cancel order with improved error handling
// @route   PUT /api/v1/trading/orders/:id/cancel
// @access  Private
exports.cancelOrder = (req, res) =>
  withLock(orderEngine.tradingLockKey(req.user._id), () => cancelOrderLocked(req, res));

async function cancelOrderLocked(req, res) {
  try {
    logger.info('Cancelling order:', req.params.id);
    const tradingAccount = await TradingAccount.findOne({ user: req.user._id });
    if (!tradingAccount) {
      logger.error('Trading account not found');
      return res.status(404).json({
        success: false,
        message: 'Trading account not found',
      });
    }

    const order = tradingAccount.orders.find(o => o.id === req.params.id);
    if (!order) {
      logger.error('Order not found');
      return res.status(404).json({
        success: false,
        message: 'Order not found',
      });
    }

    if (order.status !== 'PENDING') {
      logger.error('Order is not pending, cannot cancel');
      return res.status(400).json({
        success: false,
        message: 'Only pending orders can be cancelled',
      });
    }

    order.status = 'CANCELLED';
    order.cancelReason = req.body.reason || 'Cancelled by user';
    await tradingAccount.save();
    logger.info('Order cancelled successfully');

    res.json({
      success: true,
      message: 'Order cancelled successfully',
      data: { order },
    });
  } catch (error) {
    logger.error('Cancel order error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to cancel order',
    });
  }
}

// @desc    Get trading stats
// @route   GET /api/v1/trading/stats
// @access  Private
//
// Read-only: trades are worked out from a copy of the order history, so loading
// this page never changes stored orders.
exports.getTradingStats = async (req, res) => {
  try {
    const tradingAccount = await TradingAccount.findOne({ user: req.user._id }).lean();

    if (!tradingAccount) {
      return res.status(404).json({
        success: false,
        message: 'Trading account not found'
      });
    }

    const { closedTrades, openPositions } = matchTrades(tradingAccount.orders);
    const summary = summarizeClosedTrades(closedTrades);
    const firstBuyDate = new Map(openPositions.map(position => [position.symbol, position.buyDate]));

    // Open positions come from the holdings, which the order engine keeps exact
    const openTrades = await Promise.all((tradingAccount.holdings || []).map(async holding => {
      let currentPrice = holding.currentPrice;
      try {
        const quote = await stockService.getRealTimePrice(holding.symbol);
        currentPrice = quote.currentPrice;
      } catch (error) {
        logger.warn(`Using last saved price for ${holding.symbol}: ${error.message}`);
      }

      const cost = holding.averagePrice * holding.quantity;
      const profitLoss = (currentPrice - holding.averagePrice) * holding.quantity;
      return {
        symbol: holding.symbol,
        name: holding.symbol,
        buyPrice: holding.averagePrice,
        buyDate: firstBuyDate.get(holding.symbol) || tradingAccount.createdAt,
        quantity: holding.quantity,
        profitLoss,
        profitLossPercentage: cost > 0 ? (profitLoss / cost) * 100 : 0,
        status: 'OPEN'
      };
    }));

    const unrealizedPnL = openTrades.reduce((sum, trade) => sum + trade.profitLoss, 0);
    const storedStats = tradingAccount.tradingStats || {};

    res.json({
      success: true,
      data: {
        totalTrades: storedStats.totalTrades || 0,
        winRate: summary.winRate,
        totalPnL: summary.realizedPnL + unrealizedPnL,
        realizedPnL: summary.realizedPnL,
        unrealizedPnL,
        portfolioValue: tradingAccount.totalValue,
        bestTrade: summary.bestTrade,
        worstTrade: summary.worstTrade,
        averageHoldingTime: summary.averageHoldingTime,
        totalVolume: storedStats.totalVolume || 0,
        trades: [...closedTrades, ...openTrades]
      }
    });
  } catch (error) {
    logger.error('Get trading stats error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch trading stats'
    });
  }
};

// @desc    Get portfolio allocation with improved error handling
// @route   GET /api/v1/trading/portfolio-allocation
// @access  Private
exports.getPortfolioAllocation = async (req, res) => {
  try {
    logger.info('Getting portfolio allocation for user:', req.user._id);
    const tradingAccount = await TradingAccount.findOne({ user: req.user._id });
    if (!tradingAccount) {
      logger.info('No trading account found');
      return res.json({
        success: true,
        data: { allocation: [] },
      });
    }

    try {
      logger.info('Updating holding prices for allocation');
      await tradingAccount.updateHoldingPrices();
    } catch (error) {
      logger.error('Error updating holding prices:', error);
    }

    let allocation = [];
    try {
      logger.info('Getting sector allocation');
      allocation = await tradingAccount.getSectorAllocation();
    } catch (error) {
      logger.error('Error getting sector allocation:', error);
    }

    logger.info('Portfolio allocation retrieved');
    res.json({
      success: true,
      data: { allocation },
    });
  } catch (error) {
    logger.error('Get portfolio allocation error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch portfolio allocation',
    });
  }
};