// Stop-loss and target orders
const h = require('./harness');
const { out, prices, check } = h;

(async () => {
  const api = await h.start();
  const TradingAccount = h.req('models/TradingAccount');
  const Notification = h.req('models/Notification');
  const orderEngine = h.req('services/orderEngine');

  const newTrader = async () => {
    const trader = await h.makeUser();
    await api.get('/api/v1/trading/account').set(trader.auth);
    return trader;
  };
  const place = (auth, body) => api.post('/api/v1/trading/orders').set(auth).send(body);
  const ordersOf = async auth => (await api.get('/api/v1/trading/orders').set(auth)).body.data.orders;
  const accountOf = user => TradingAccount.findOne({ user: user._id }).lean();
  const notesOf = user => Notification.find({ user: user._id }).sort({ createdAt: 1 }).lean();

  // ---------- a market buy with a stop-loss and target
  const a = await newTrader();
  prices['TCS.NS'] = 100;
  let r = await place(a.auth, { symbol: 'TCS', type: 'BUY', quantity: 10, orderType: 'MARKET', stopLossPrice: 90, targetPrice: 120 });
  const buy = r.body.data?.order;
  check('buy with stop-loss and target fills', r.status === 201 && buy.status === 'EXECUTED', `HTTP ${r.status} ${r.body.message}`);
  check('response says both exits are active', r.body.message === 'Order placed. Stop-loss at ₹90 and target at ₹120 are now active.', r.body.message);

  let orders = await ordersOf(a.auth);
  const sl = orders.find(o => o.orderType === 'STOP_LOSS');
  const tp = orders.find(o => o.exitType === 'TARGET');
  check('a stop-loss sell for the 10 shares is waiting at ₹90', sl && sl.type === 'SELL' && sl.quantity === 10 && sl.price === 90 && sl.status === 'PENDING' && sl.parentOrderId === buy.id);
  check('a target sell is waiting at ₹120', tp && tp.type === 'SELL' && tp.orderType === 'LIMIT' && tp.price === 120 && tp.status === 'PENDING' && tp.parentOrderId === buy.id);
  check('the two exits are paired and have their own IDs', sl.ocoGroup === buy.id && tp.ocoGroup === buy.id && new Set(orders.map(o => o.id)).size === orders.length);
  const days = (new Date(sl.expiresAt) - Date.now()) / 864e5;
  check('exits wait up to a year, not 7 days', days > 364 && days <= 365, days.toFixed(1));

  prices['TCS.NS'] = 95;
  await orderEngine.processAllPendingOrders();
  check('nothing happens between the two prices', (await ordersOf(a.auth)).filter(o => o.status === 'PENDING').length === 2);

  prices['TCS.NS'] = 89;
  await orderEngine.processAllPendingOrders();
  orders = await ordersOf(a.auth);
  const slAfter = orders.find(o => o.id === sl.id);
  const tpAfter = orders.find(o => o.id === tp.id);
  check('stop-loss sells all 10 at the live price when it falls to ₹90', slAfter.status === 'EXECUTED' && slAfter.executedPrice === 89 && slAfter.quantity === 10);
  check('the target is cancelled with the reason', tpAfter.status === 'CANCELLED' && tpAfter.cancelReason === 'Cancelled because the stop-loss was triggered', tpAfter.cancelReason);
  let account = await accountOf(a.user);
  check('shares gone, money back in the wallet', account.holdings.length === 0 && account.walletBalance === 10000 - 1000 + 890);
  let notes = await notesOf(a.user);
  check('notification: stop-loss triggered, target cancelled', notes.some(n => n.title === 'Stop-loss triggered' && n.message === 'Sold 10 TCS at ₹89 (stop-loss ₹90). Your target order was cancelled.'), notes.map(n => n.message).join(' | '));
  check('no separate "cancelled" notification for the paired target', !notes.some(n => /cancelled/i.test(n.title)));
  r = await api.get('/api/v1/trading/stats').set(a.auth);
  check('stats count the stop-loss as a losing trade', r.body.data.winRate === 0 && r.body.data.realizedPnL === -110);

  // ---------- the target fills first
  const b = await newTrader();
  prices['INFY.NS'] = 200;
  await place(b.auth, { symbol: 'INFY', type: 'BUY', quantity: 5, orderType: 'MARKET', stopLossPrice: 180, targetPrice: 220 });
  prices['INFY.NS'] = 226;
  await orderEngine.processAllPendingOrders();
  orders = await ordersOf(b.auth);
  check('target sells when the price rises to it', orders.find(o => o.exitType === 'TARGET').status === 'EXECUTED' && orders.find(o => o.exitType === 'TARGET').executedPrice === 226);
  check('and cancels the stop-loss', orders.find(o => o.orderType === 'STOP_LOSS').cancelReason === 'Cancelled because the target was reached');
  notes = await notesOf(b.user);
  check('notification: target reached', notes.some(n => n.title === 'Target reached' && n.message === 'Sold 5 INFY at ₹226 (target ₹220). Your stop-loss order was cancelled.'), notes.map(n => n.message).join(' | '));

  // ---------- a limit buy places its exits only once it fills
  const c = await newTrader();
  prices['HDFCBANK.NS'] = 100;
  r = await place(c.auth, { symbol: 'HDFCBANK', type: 'BUY', quantity: 5, orderType: 'LIMIT', price: 95, stopLossPrice: 90, targetPrice: 110 });
  check('limit buy with exits waits, and says when they will be placed', r.body.data.order.status === 'PENDING' && /stop-loss and target will be placed once it fills/.test(r.body.message), r.body.message);
  check('no exits yet', (await ordersOf(c.auth)).length === 1);
  prices['HDFCBANK.NS'] = 94;
  await orderEngine.processAllPendingOrders();
  orders = await ordersOf(c.auth);
  check('once it fills, the stop-loss and target are placed', orders.length === 3 && orders.filter(o => o.status === 'PENDING' && o.type === 'SELL').length === 2);
  notes = await notesOf(c.user);
  check('notification mentions the new exits', notes.some(n => n.message === 'Bought 5 HDFCBANK at ₹94 (limit ₹95). Your stop-loss at ₹90 and target at ₹110 are now active.'), notes.map(n => n.message).join(' | '));

  // ---------- a stop-loss on shares already held
  const d = await newTrader();
  prices['WIPRO.NS'] = 50;
  await place(d.auth, { symbol: 'WIPRO', type: 'BUY', quantity: 10, orderType: 'MARKET' });
  r = await place(d.auth, { symbol: 'WIPRO', type: 'SELL', quantity: 10, orderType: 'STOP_LOSS', price: 45 });
  check('standalone stop-loss waits', r.status === 201 && r.body.data.order.status === 'PENDING' && r.body.message === 'Stop-loss set. Your 10 WIPRO shares will be sold if the price falls to ₹45.', r.body.message);
  prices['WIPRO.NS'] = 44.5;
  await orderEngine.processAllPendingOrders();
  check('and sells when the price falls to it', (await ordersOf(d.auth)).find(o => o.orderType === 'STOP_LOSS').executedPrice === 44.5);

  // ---------- shares sold by hand in the meantime
  const e = await newTrader();
  prices['ITC.NS'] = 300;
  await place(e.auth, { symbol: 'ITC', type: 'BUY', quantity: 10, orderType: 'MARKET', stopLossPrice: 280 });
  await place(e.auth, { symbol: 'ITC', type: 'SELL', quantity: 4, orderType: 'MARKET' });
  prices['ITC.NS'] = 279;
  await orderEngine.processAllPendingOrders();
  orders = await ordersOf(e.auth);
  account = await accountOf(e.user);
  check('a stop-loss sells only what is still held', orders.find(o => o.orderType === 'STOP_LOSS').status === 'EXECUTED' && orders.find(o => o.orderType === 'STOP_LOSS').quantity === 6 && account.holdings.length === 0);

  const f = await newTrader();
  prices['SBIN.NS'] = 500;
  await place(f.auth, { symbol: 'SBIN', type: 'BUY', quantity: 10, orderType: 'MARKET', stopLossPrice: 450, targetPrice: 600 });
  await place(f.auth, { symbol: 'SBIN', type: 'SELL', quantity: 10, orderType: 'MARKET' });
  orders = await ordersOf(f.auth);
  check('selling everything cancels the waiting stop-loss and target', orders.filter(o => o.status === 'CANCELLED' && o.cancelReason === 'Cancelled because you no longer hold this stock').length === 2);

  // ---------- expiry
  const g = await newTrader();
  prices['RELIANCE.NS'] = 1000;
  await place(g.auth, { symbol: 'RELIANCE', type: 'BUY', quantity: 2, orderType: 'MARKET', stopLossPrice: 900 });
  await TradingAccount.updateOne({ user: g.user._id, 'orders.orderType': 'STOP_LOSS' }, { $set: { 'orders.$.timestamp': new Date(Date.now() - 30 * 864e5) } });
  await orderEngine.processAllPendingOrders();
  check('a stop-loss does not lapse after 7 days', (await ordersOf(g.auth)).find(o => o.orderType === 'STOP_LOSS').status === 'PENDING');
  await TradingAccount.updateOne({ user: g.user._id, 'orders.orderType': 'STOP_LOSS' }, { $set: { 'orders.$.expiresAt': new Date(Date.now() - 1000) } });
  await orderEngine.processAllPendingOrders();
  const expired = (await ordersOf(g.auth)).find(o => o.orderType === 'STOP_LOSS');
  check('it lapses after a year, with a notification', expired.status === 'CANCELLED' && /within a year/.test(expired.cancelReason) && (await notesOf(g.user)).some(n => n.title === 'Stop-loss cancelled'), expired.cancelReason);

  // ---------- validation
  const v = await newTrader();
  prices['TCS.NS'] = 100;
  const rejected = async (body, pattern, label) => {
    const res = await place(v.auth, body);
    check(label, res.status === 400 && pattern.test(`${res.body.message} ${JSON.stringify(res.body.errors || [])}`), `HTTP ${res.status}: ${res.body.message || JSON.stringify(res.body.errors)}`);
  };
  await rejected({ symbol: 'TCS', type: 'BUY', quantity: 1, orderType: 'MARKET', stopLossPrice: 100 }, /Stop-loss must be below the buy price of ₹100/, 'stop-loss at or above the buy price is refused');
  await rejected({ symbol: 'TCS', type: 'BUY', quantity: 1, orderType: 'LIMIT', price: 95, targetPrice: 90 }, /Target must be above the buy price of ₹95/, 'target at or below a limit buy price is refused');
  await rejected({ symbol: 'TCS', type: 'BUY', quantity: 1, orderType: 'STOP_LOSS', price: 90 }, /must be a sell order/, 'a stop-loss buy is refused');
  await place(v.auth, { symbol: 'TCS', type: 'BUY', quantity: 5, orderType: 'MARKET' });
  await rejected({ symbol: 'TCS', type: 'SELL', quantity: 5, orderType: 'STOP_LOSS', price: 100 }, /below the current price of ₹100/, 'a stop-loss at or above the current price is refused');
  await rejected({ symbol: 'TCS', type: 'SELL', quantity: 1, orderType: 'MARKET', targetPrice: 150 }, /only be added to a buy/, 'a target on a sell is refused');
  await rejected({ symbol: 'TCS', type: 'SELL', quantity: 50, orderType: 'STOP_LOSS', price: 90 }, /Insufficient holdings/, 'a stop-loss for more shares than held is refused');
  await rejected({ symbol: 'TCS', type: 'SELL', quantity: 1, orderType: 'STOP_LOSS' }, /positive number|required/, 'a stop-loss without a price is refused');

  // ---------- cancelling one exit leaves the other
  const w = await newTrader();
  prices['TCS.NS'] = 100;
  await place(w.auth, { symbol: 'TCS', type: 'BUY', quantity: 3, orderType: 'MARKET', stopLossPrice: 90, targetPrice: 110 });
  orders = await ordersOf(w.auth);
  r = await api.put(`/api/v1/trading/orders/${orders.find(o => o.exitType === 'TARGET').id}/cancel`).set(w.auth).send({});
  orders = await ordersOf(w.auth);
  check('cancelling the target by hand keeps the stop-loss', r.status === 200 && orders.find(o => o.orderType === 'STOP_LOSS').status === 'PENDING');

  await h.finish();
})().catch(e => { out('script error: ' + e.stack); process.exit(1); });
