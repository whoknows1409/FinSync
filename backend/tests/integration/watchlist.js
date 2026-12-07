// Watchlist and price alerts
const h = require('./harness');
const { out, prices, check } = h;

(async () => {
  const api = await h.start();
  const TradingAccount = h.req('models/TradingAccount');
  const Notification = h.req('models/Notification');
  const User = h.req('models/User');
  const watchlistService = h.req('services/watchlistService');
  const { auth, user } = await h.makeUser();

  const list = async (who = auth) => (await api.get('/api/v1/trading/watchlist').set(who)).body.data.watchlist;
  const add = (body, who = auth) => api.post('/api/v1/trading/watchlist').set(who).send(body);
  const update = (symbol, body, who = auth) => api.put(`/api/v1/trading/watchlist/${encodeURIComponent(symbol)}`).set(who).send(body);
  const alertsFor = async userId => Notification.find({ user: userId, title: /^Price alert/ }).sort({ createdAt: 1 }).lean();

  prices['TCS.NS'] = 100;
  prices['INFY.NS'] = 200;

  // ---------- adding
  check('empty watchlist to start with', (await list()).length === 0);
  let r = await add({ symbol: 'tcs' });
  check('add by bare NSE ticker, stored under its Yahoo symbol', r.status === 201 && r.body.data.item.symbol === 'TCS.NS', `HTTP ${r.status} ${r.body.message || ''}`);
  r = await add({ symbol: 'TCS' });
  check('adding the same stock twice is refused', r.status === 409 && /already in your watchlist/.test(r.body.message));
  r = await add({ symbol: 'NOTREAL' });
  check('an unknown stock is refused', r.status === 404);
  r = await add({ symbol: 'INFY', targetPrice: 210, notes: 'Buy on breakout' });
  check('add with an alert above the price: waits for a rise', r.status === 201 && r.body.data.item.alertDirection === 'above' && r.body.data.item.targetPrice === 210);

  let items = await list();
  const tcs = items.find(i => i.symbol === 'TCS.NS');
  check('list shows live price, change and name', tcs && tcs.currentPrice === 100 && tcs.name === 'TCS.NS Ltd' && tcs.change === 0 && tcs.targetPrice === null);

  // ---------- validation
  r = await add({ symbol: 'TCS', targetPrice: -5 });
  check('a negative alert price is rejected', r.status === 400);
  r = await update('TCS.NS', { targetPrice: 100 });
  check('an alert at the current price is refused', r.status === 400 && /already ₹100/.test(r.body.message), r.body.message);
  r = await update('TCS.NS', { notes: 'x'.repeat(201) });
  check('notes over 200 characters are rejected', r.status === 400);
  r = await update('WIPRO.NS', { targetPrice: 5 });
  check('updating a stock not in the list gives 404', r.status === 404);

  // ---------- alerts fire once, in the right direction
  r = await update('tcs.ns', { targetPrice: 90 });
  items = await list();
  check('alert below the price: waits for a fall (symbol in any case)', r.status === 200 && items.find(i => i.symbol === 'TCS.NS').alertDirection === 'below');

  prices['INFY.NS'] = 205;
  prices['TCS.NS'] = 95;
  items = await list();
  check('nothing fires before the targets are reached', items.every(i => !i.alertTriggeredAt) && (await alertsFor(user._id)).length === 0);

  prices['INFY.NS'] = 211;
  items = await list();
  const infy = items.find(i => i.symbol === 'INFY.NS');
  let notes = await alertsFor(user._id);
  check('opening the watchlist fires a reached alert', infy.alertTriggeredAt && infy.alertTriggeredPrice === 211 && notes.length === 1, `${notes.length} notifications`);
  check('the notification says what happened', notes[0]?.message === 'INFY rose to ₹211, at or above your alert price of ₹210.' && notes[0]?.link === '/trading?tab=watchlist', notes[0]?.message);
  await list();
  check('it does not fire again', (await alertsFor(user._id)).length === 1);

  // the scheduled check, for an alert waiting for a fall
  prices['TCS.NS'] = 89.5;
  let result = await watchlistService.checkAllPriceAlerts();
  notes = await alertsFor(user._id);
  check('the scheduled check fires an alert waiting for a fall', result.fired === 1 && notes.length === 2 && notes[1].message === 'TCS fell to ₹89.5, at or below your alert price of ₹90.', notes[1]?.message);
  result = await watchlistService.checkAllPriceAlerts();
  check('and leaves fired alerts alone afterwards', result.checked === 0 && result.fired === 0);

  // re-arming
  r = await update('INFY.NS', { targetPrice: 220 });
  items = await list();
  check('a new target re-arms the alert', !items.find(i => i.symbol === 'INFY.NS').alertTriggeredAt);
  prices['INFY.NS'] = 221;
  await watchlistService.checkAllPriceAlerts();
  check('and it can fire again', (await alertsFor(user._id)).length === 3);

  // clearing
  r = await update('INFY.NS', { targetPrice: null });
  items = await list();
  const cleared = items.find(i => i.symbol === 'INFY.NS');
  check('an alert can be cleared', r.status === 200 && cleared.targetPrice === null && cleared.alertDirection === null && !cleared.alertTriggeredAt);

  // page and schedule checking at the same moment: still one notification
  const { auth: auth2, user: user2 } = await h.makeUser();
  prices['RELIANCE.NS'] = 1000;
  await add({ symbol: 'RELIANCE', targetPrice: 1100 }, auth2);
  prices['RELIANCE.NS'] = 1150;
  await Promise.all([list(auth2), watchlistService.checkAllPriceAlerts(), list(auth2), watchlistService.checkAllPriceAlerts()]);
  check('simultaneous checks notify only once', (await alertsFor(user2._id)).length === 1);

  // the "trading alerts" switch in Settings covers price alerts
  const { auth: auth3, user: user3 } = await h.makeUser();
  await User.updateOne({ _id: user3._id }, { $set: { 'notificationPreferences.stockAlerts': false } });
  prices['ITC.NS'] = 300;
  await add({ symbol: 'ITC', targetPrice: 310 }, auth3);
  prices['ITC.NS'] = 315;
  items = await list(auth3);
  check('with trading alerts switched off: marked as reached, no notification', !!items[0].alertTriggeredAt && (await alertsFor(user3._id)).length === 0);

  // ---------- limits and removal
  const { auth: auth4 } = await h.makeUser();
  for (let i = 1; i <= 25; i++) prices[`S${i}.NS`] = 10 + i;
  for (let i = 1; i <= 25; i++) await add({ symbol: `S${i}` }, auth4);
  r = await add({ symbol: 'TCS' }, auth4);
  check('a watchlist holds at most 25 stocks', r.status === 400 && /up to 25/.test(r.body.message) && (await list(auth4)).length === 25);

  r = await api.delete('/api/v1/trading/watchlist/TCS.NS').set(auth);
  check('remove a stock', r.status === 200 && !(await list()).some(i => i.symbol === 'TCS.NS'));
  r = await api.delete('/api/v1/trading/watchlist/TCS.NS').set(auth);
  check('removing it again gives 404', r.status === 404);

  // ---------- watchlist changes never disturb orders placed at the same time
  const { auth: auth5, user: user5 } = await h.makeUser();
  await api.get('/api/v1/trading/account').set(auth5);
  prices['WIPRO.NS'] = 50;
  await Promise.all([
    api.post('/api/v1/trading/orders').set(auth5).send({ symbol: 'TCS', type: 'BUY', quantity: 1, orderType: 'MARKET' }),
    add({ symbol: 'WIPRO', targetPrice: 60 }, auth5),
    api.post('/api/v1/trading/orders').set(auth5).send({ symbol: 'INFY', type: 'BUY', quantity: 1, orderType: 'MARKET' }),
    add({ symbol: 'ITC' }, auth5),
  ]);
  const account5 = await TradingAccount.findOne({ user: user5._id }).lean();
  check('orders and watchlist changes made together all persist', account5.orders.length === 2 && account5.watchlist.length === 2 && account5.holdings.length === 2, `${account5.orders.length} orders, ${account5.watchlist.length} watched`);

  // a user with no trading account yet can still start a watchlist
  const { auth: auth6, user: user6 } = await h.makeUser();
  r = await add({ symbol: 'TCS' }, auth6);
  const account6 = await TradingAccount.findOne({ user: user6._id }).lean();
  check('adding creates the trading account if needed', r.status === 201 && account6 && account6.walletBalance === 10000 && account6.watchlist.length === 1);

  r = await api.get('/api/v1/trading/watchlist');
  check('watchlist requires sign-in', r.status === 401);

  await h.finish();
})().catch(e => { out('script error: ' + e.stack); process.exit(1); });
