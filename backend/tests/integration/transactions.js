// Transaction history paging and filters, and compressed responses
const h = require('./harness');
const { out, check } = h;

const day = n => new Date(Date.UTC(2026, 10, 30 - n, 12));

(async () => {
  const api = await h.start();
  const Transaction = h.req('models/Transaction');
  const a = await h.makeUser();
  const b = await h.makeUser();

  // 60 transactions for one user, one a day going back from 30 Nov 2026
  const docs = [];
  for (let i = 0; i < 60; i++) {
    const income = i % 10 === 0;
    docs.push({
      user: a.user._id,
      type: income ? 'income' : 'expense',
      amount: income ? 50000 : 100 + i,
      category: income ? 'Salary' : i % 3 === 0 ? 'Housing' : 'Food & Dining',
      description: income ? 'Monthly salary' : i % 3 === 0 ? `Flat RENT (part ${i})` : `Groceries ${i}`,
      date: day(i),
    });
  }
  await Transaction.insertMany(docs);
  await Transaction.create({ user: b.user._id, type: 'expense', amount: 999, category: 'Housing', description: 'Someone else rent', date: day(1) });

  const page = async (query, who = a) => (await api.get(`/api/v1/transactions?${query}`).set(who.auth)).body;
  const expenseTotal = docs.filter(d => d.type === 'expense').reduce((s, d) => s + d.amount, 0);

  // ---------- pages
  let r = await page('page=1&limit=25');
  check('first page: 25 newest transactions', r.data.length === 25 && r.data[0].description === 'Monthly salary' && new Date(r.data[0].date) > new Date(r.data[24].date));
  check('page counts and totals cover every matching transaction', r.pagination.total === 60 && r.pagination.pages === 3 && r.totals.income === 300000 && r.totals.expense === expenseTotal, JSON.stringify({ ...r.pagination, ...r.totals }));
  check('only the user\'s own transactions', !r.data.some(t => t.description === 'Someone else rent'));
  check('owner and version fields are not sent', r.data.every(t => t.user === undefined && t.__v === undefined && t._id && t.createdAt));

  const all = [];
  for (let p = 1; p <= 3; p++) all.push(...(await page(`page=${p}&limit=25`)).data);
  check('pages do not overlap or miss any', all.length === 60 && new Set(all.map(t => t._id)).size === 60);
  r = await page('page=4&limit=25');
  check('a page past the end is empty', r.data.length === 0 && r.pagination.total === 60);
  r = await page('page=1&limit=500');
  check('page size is capped at 100', r.pagination.limit === 100 && r.data.length === 60);
  r = await page('page=abc&limit=-3');
  check('nonsense page values fall back to page 1 of 1 row', r.pagination.page === 1 && r.pagination.limit === 1);

  // ---------- filters
  r = await page('page=1&type=income');
  check('type filter', r.pagination.total === 6 && r.data.every(t => t.type === 'income') && r.totals.expense === 0);
  r = await page('page=1&category=Housing');
  check('category filter', r.pagination.total === 18 && r.data.every(t => t.category === 'Housing'));
  r = await page('page=1&search=rent');
  check('search is case-insensitive and matches part of the description', r.pagination.total === 18 && r.data.every(t => /rent/i.test(t.description)));
  r = await page(`page=1&search=${encodeURIComponent('(part 3)')}`);
  check('search text with special characters is matched literally', r.pagination.total === 1 && r.data[0].description === 'Flat RENT (part 3)');
  r = await page('page=1&from=2026-11-21&to=2026-11-30');
  check('date range includes the whole of the last day', r.pagination.total === 10, `${r.pagination.total} found`);
  r = await page('page=1&category=Housing&search=part 1&type=expense');
  check('filters combine', r.data.every(t => t.category === 'Housing' && t.description.includes('part 1')) && r.pagination.total > 0);
  r = await page('page=1&type=bogus&category=&from=notadate');
  check('invalid filter values are ignored', r.pagination.total === 60);
  r = await page('page=1&category=Housing&category=Salary');
  check('a repeated filter is ignored rather than causing an error', r.success === true && r.pagination.total === 60);

  // ---------- the full list, used by the dashboard and exports, is unchanged
  r = (await api.get('/api/v1/transactions').set(a.auth)).body;
  check('without page: every transaction, newest first, as before', r.count === 60 && r.data.length === 60 && r.data[0].description === 'Monthly salary' && !r.pagination);

  // ---------- compression
  r = await api.get('/api/v1/transactions').set(a.auth).set('Accept-Encoding', 'gzip');
  check('large responses are compressed when the browser accepts it', r.headers['content-encoding'] === 'gzip' && r.body.count === 60);
  r = await api.get('/api/health').set('Accept-Encoding', 'gzip');
  check('small responses are left as they are', !r.headers['content-encoding']);

  r = await api.get('/api/v1/transactions?page=1');
  check('requires sign-in', r.status === 401);

  await h.finish();
})().catch(e => { out('script error: ' + e.stack); process.exit(1); });
