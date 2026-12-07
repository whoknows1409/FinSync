// backend/services/orderEngine.js
//
// Fills pending limit orders. A limit order rests on the account until the live
// price reaches its limit; this is what checks for that. It runs when a user
// opens their trading account and on a schedule while the market is open.
const TradingAccount = require('../models/TradingAccount');
const logger = require('../utils/logger');
const { withLock } = require('../utils/keyedLock');
const { notify, formatRupees } = require('./notificationService');

// Orders waiting for a price: limit orders, stop-losses and targets
const PENDING_LIMIT_ORDER = { $elemMatch: { status: 'PENDING', orderType: { $in: ['LIMIT', 'STOP_LOSS'] } } };
const NOTHING_PROCESSED = { filled: [], cancelled: [] };

// Every change to one user's trading account runs under this key
const tradingLockKey = userId => `trading:${userId}`;

const cleanSymbol = symbol => String(symbol).replace(/\.(NS|BO)$/, '');

// What kind of waiting order this is, for wording notifications
const orderKind = order =>
  order.orderType === 'STOP_LOSS' ? 'stop-loss' : order.exitType === 'TARGET' ? 'target' : 'limit';

// Tell the user what happened to orders that were waiting on a price
async function notifyOrderOutcomes(userId, { filled, cancelled, cancelledWith = new Map() }, account) {
  for (const order of filled) {
    const kind = orderKind(order);
    const symbol = cleanSymbol(order.symbol);
    const side = order.type === 'BUY' ? 'Bought' : 'Sold';
    let title = 'Limit order filled';
    let message = `${side} ${order.quantity} ${symbol} at ${formatRupees(order.executedPrice)} (limit ${formatRupees(order.price)}).`;

    if (kind === 'stop-loss') {
      title = 'Stop-loss triggered';
      message = `Sold ${order.quantity} ${symbol} at ${formatRupees(order.executedPrice)} (stop-loss ${formatRupees(order.price)}).`;
    } else if (kind === 'target') {
      title = 'Target reached';
      message = `Sold ${order.quantity} ${symbol} at ${formatRupees(order.executedPrice)} (target ${formatRupees(order.price)}).`;
    }

    // Exits this fill cancelled, or created
    const cancelledExits = (cancelledWith.get(order.id) || []).filter(other => other.ocoGroup && other.ocoGroup === order.ocoGroup);
    if (cancelledExits.length > 0) {
      message += ` Your ${orderKind(cancelledExits[0]) === 'stop-loss' ? 'stop-loss' : 'target'} order was cancelled.`;
    }
    const createdExits = (account?.orders || []).filter(other => other.parentOrderId === order.id);
    if (createdExits.length > 0) {
      const described = createdExits
        .map(exit => `${exit.orderType === 'STOP_LOSS' ? 'stop-loss' : 'target'} at ${formatRupees(exit.price)}`)
        .join(' and ');
      message += ` Your ${described} ${createdExits.length > 1 ? 'are' : 'is'} now active.`;
    }

    await notify(userId, {
      category: 'trading',
      severity: kind === 'stop-loss' ? 'warning' : 'success',
      title,
      message,
      link: '/trading',
      dedupeKey: `order:${order.id}:filled`,
    });
  }
  for (const order of cancelled) {
    const kind = orderKind(order);
    const title = kind === 'stop-loss' ? 'Stop-loss cancelled' : kind === 'target' ? 'Target order cancelled' : 'Limit order cancelled';
    const description = kind === 'limit' ? `${order.type === 'BUY' ? 'buy' : 'sell'} order` : kind;
    await notify(userId, {
      category: 'trading',
      severity: 'warning',
      title,
      message: `Your ${description} for ${order.quantity} ${cleanSymbol(order.symbol)} at ${formatRupees(order.price)} was cancelled. ${order.cancelReason || ''}`.trim(),
      link: '/trading',
      dedupeKey: `order:${order.id}:cancelled`,
    });
  }
}

async function processPendingOrdersForUser(userId) {
  // Cheap check first, so accounts with nothing pending never wait on the lock
  const hasPending = await TradingAccount.exists({ user: userId, orders: PENDING_LIMIT_ORDER });
  if (!hasPending) return NOTHING_PROCESSED;

  return withLock(tradingLockKey(userId), async () => {
    const account = await TradingAccount.findOne({ user: userId, orders: PENDING_LIMIT_ORDER });
    if (!account) return NOTHING_PROCESSED;

    const result = await account.processPendingOrders();
    if (result.filled.length > 0 || result.cancelled.length > 0) {
      logger.info('Processed pending limit orders', {
        userId: String(userId),
        filled: result.filled.length,
        cancelled: result.cancelled.length,
      });
      await notifyOrderOutcomes(userId, result, account);
    }
    return result;
  });
}

async function processAllPendingOrders() {
  const accounts = await TradingAccount.find({ orders: PENDING_LIMIT_ORDER }).select('user').lean();
  let filled = 0;
  let cancelled = 0;

  for (const account of accounts) {
    try {
      const result = await processPendingOrdersForUser(account.user);
      filled += result.filled.length;
      cancelled += result.cancelled.length;
    } catch (error) {
      logger.error(`Could not process pending orders for user ${account.user}: ${error.message}`);
    }
  }

  return { accounts: accounts.length, filled, cancelled };
}

module.exports = { tradingLockKey, processPendingOrdersForUser, processAllPendingOrders };
