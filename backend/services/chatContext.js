// backend/services/chatContext.js
//
// A compact written summary of the user's finances. The AI assistant receives
// it with every chat message, so it can answer with the user's real numbers
// whatever they ask about.
//
// All queries run in parallel and return only what the summary needs, so this
// costs about one database round trip.
const mongoose = require('mongoose');
const Transaction = require('../models/Transaction');
const Budget = require('../models/Budget');
const FinancialGoal = require('../models/FinancialGoal');
const RecurringTransaction = require('../models/RecurringTransaction');
const TradingAccount = require('../models/TradingAccount');
const { startOfUtcDay } = require('../utils/schedule');

const TIMEZONE = 'Asia/Kolkata';
const IST_OFFSET_MS = 330 * 60 * 1000;
const MONTHS_OF_HISTORY = 4; // this month and the three before it

// Keeps the summary short however much data a user has
const LIMITS = { categories: 8, budgets: 15, goals: 10, recurring: 15, recent: 10, holdings: 10 };

const rupees = amount =>
  `${amount < 0 ? '-' : ''}₹${Math.abs(Number(amount) || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

const formatDate = date =>
  new Date(date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: TIMEZONE });

// 'YYYY-MM' of the Indian calendar month containing `date`
const istMonthKey = date => new Date(new Date(date).getTime() + IST_OFFSET_MS).toISOString().slice(0, 7);

const monthLabel = key =>
  new Date(`${key}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

// The instant an Indian calendar month began, `monthsBack` months before the current one
function istMonthStart(now, monthsBack) {
  const [year, month] = istMonthKey(now).split('-').map(Number);
  return new Date(Date.UTC(year, month - 1 - monthsBack, 1) - IST_OFFSET_MS);
}

const percent = (part, whole) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

async function loadData(userId, now) {
  const user = new mongoose.Types.ObjectId(String(userId));
  const historyStart = istMonthStart(now, MONTHS_OF_HISTORY - 1);
  const thisMonthStart = istMonthStart(now, 0);
  const today = startOfUtcDay(now);

  const [monthly, categories, allTime, recent, budgets, goals, recurring, trading] = await Promise.all([
    Transaction.aggregate([
      { $match: { user, date: { $gte: historyStart } } },
      {
        $group: {
          _id: { month: { $dateToString: { format: '%Y-%m', date: '$date', timezone: TIMEZONE } }, type: '$type' },
          total: { $sum: '$amount' },
        },
      },
    ]),
    Transaction.aggregate([
      { $match: { user, type: 'expense', date: { $gte: thisMonthStart } } },
      { $group: { _id: '$category', total: { $sum: '$amount' } } },
      { $sort: { total: -1 } },
      { $limit: LIMITS.categories },
    ]),
    Transaction.aggregate([
      { $match: { user } },
      { $group: { _id: '$type', total: { $sum: '$amount' }, count: { $sum: 1 }, first: { $min: '$date' } } },
    ]),
    Transaction.find({ user })
      .sort({ date: -1 })
      .limit(LIMITS.recent)
      .select('date description category type amount')
      .lean(),
    Budget.find({ user, status: 'active', endDate: { $gte: today } })
      .sort({ category: 1 })
      .limit(LIMITS.budgets)
      .select('category period totalAmount spentAmount endDate')
      .lean(),
    FinancialGoal.find({ user, status: { $in: ['active', 'paused'] } })
      .sort({ targetDate: 1 })
      .limit(LIMITS.goals)
      .select('name targetAmount currentAmount targetDate status')
      .lean(),
    RecurringTransaction.find({ user, isActive: true })
      .sort({ amount: -1 })
      .limit(LIMITS.recurring)
      .select('description amount type category frequency')
      .lean(),
    TradingAccount.findOne({ user })
      .select('walletBalance totalValue holdings orders.status')
      .lean(),
  ]);

  return { monthly, categories, allTime, recent, budgets, goals, recurring, trading };
}

function describe(data, now) {
  const lines = [];
  const add = line => lines.push(line);

  const totalsByType = Object.fromEntries(data.allTime.map(row => [row._id, row]));
  const transactionCount = data.allTime.reduce((sum, row) => sum + row.count, 0);

  // Spending and income
  if (transactionCount === 0) {
    add('Transactions: none recorded yet.');
  } else {
    const income = totalsByType.income?.total || 0;
    const expenses = totalsByType.expense?.total || 0;
    const firstDate = Math.min(...data.allTime.map(row => new Date(row.first).getTime()));
    add(`All recorded transactions (${transactionCount}, since ${formatDate(firstDate)}): income ${rupees(income)}, expenses ${rupees(expenses)}, net ${rupees(income - expenses)}.`);

    const byMonth = {};
    for (const row of data.monthly) {
      byMonth[row._id.month] = byMonth[row._id.month] || { income: 0, expense: 0 };
      byMonth[row._id.month][row._id.type] = row.total;
    }
    add('Monthly income and expenses:');
    for (let back = 0; back < MONTHS_OF_HISTORY; back++) {
      const key = istMonthKey(istMonthStart(now, back).getTime() + IST_OFFSET_MS);
      const month = byMonth[key] || { income: 0, expense: 0 };
      const label = back === 0 ? `${monthLabel(key)} (so far)` : monthLabel(key);
      add(`- ${label}: income ${rupees(month.income)}, expenses ${rupees(month.expense)}, net ${rupees(month.income - month.expense)}`);
    }

    if (data.categories.length > 0) {
      add(`Spending by category this month: ${data.categories.map(c => `${c._id} ${rupees(c.total)}`).join(', ')}.`);
    }

    add('Most recent transactions:');
    for (const t of data.recent) {
      add(`- ${formatDate(t.date)}: ${t.description} (${t.category}), ${t.type === 'income' ? '+' : '-'}${rupees(t.amount)}`);
    }
  }

  // Budgets
  if (data.budgets.length === 0) {
    add('Budgets: none set.');
  } else {
    add('Budgets for the current period:');
    for (const b of data.budgets) {
      if (!(b.totalAmount > 0)) continue;
      const spent = b.spentAmount || 0;
      const state = spent > b.totalAmount ? `OVER by ${rupees(spent - b.totalAmount)}` : `${rupees(b.totalAmount - spent)} left`;
      add(`- ${b.category} (${b.period}, until ${formatDate(b.endDate)}): spent ${rupees(spent)} of ${rupees(b.totalAmount)} (${percent(spent, b.totalAmount)}%), ${state}`);
    }
  }

  // Goals
  if (data.goals.length === 0) {
    add('Savings goals: none set.');
  } else {
    add('Savings goals:');
    for (const g of data.goals) {
      const remaining = Math.max(0, g.targetAmount - g.currentAmount);
      const daysLeft = Math.ceil((new Date(g.targetDate) - now) / (24 * 60 * 60 * 1000));
      const timing = daysLeft < 0 ? `target date ${formatDate(g.targetDate)} has passed` : `due ${formatDate(g.targetDate)} (${daysLeft} days)`;
      const perMonth = daysLeft > 0 && remaining > 0 ? `, needs about ${rupees(remaining / Math.max(1, Math.ceil(daysLeft / 30)))} a month` : '';
      add(`- ${g.name}${g.status === 'paused' ? ' (paused)' : ''}: saved ${rupees(g.currentAmount)} of ${rupees(g.targetAmount)} (${percent(g.currentAmount, g.targetAmount)}%), ${timing}${perMonth}`);
    }
  }

  // Recurring payments and income
  if (data.recurring.length > 0) {
    add('Recurring items:');
    for (const r of data.recurring) {
      add(`- ${r.description}: ${r.type} ${rupees(r.amount)} ${r.frequency} (${r.category})`);
    }
  }

  // Paper trading
  if (data.trading) {
    const holdings = (data.trading.holdings || []).slice(0, LIMITS.holdings);
    const pending = (data.trading.orders || []).filter(o => o.status === 'PENDING').length;
    add(`Paper trading account (virtual money, not real investments): cash ${rupees(data.trading.walletBalance)}, total value ${rupees(data.trading.totalValue)}${pending ? `, ${pending} pending order(s)` : ''}.`);
    for (const h of holdings) {
      add(`- ${String(h.symbol).replace(/\.(NS|BO)$/, '')}: ${h.quantity} shares, bought at ${rupees(h.averagePrice)} average, last ${rupees(h.currentPrice)}, unrealised ${rupees(h.unrealizedPnL)}`);
    }
  }

  return lines.join('\n');
}

// The summary as text, ready to hand to the AI model
async function buildChatContext(userId, now = new Date()) {
  const data = await loadData(userId, now);
  return `Financial data for this user as of ${formatDate(now)} (amounts in Indian rupees):\n${describe(data, now)}`;
}

module.exports = { buildChatContext };
