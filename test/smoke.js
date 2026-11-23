// End-to-end API test. Needs a freshly seeded database (schema.sql then npm run seed).
// Run with: npm test
require('dotenv').config();
const mysql = require('mysql2/promise');
const app = require('../server');

let passed = 0, failed = 0;
const ok = (cond, name, extra) => {
  if (cond) { passed++; console.log('  ok   ' + name); }
  else { failed++; console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
};

(async () => {
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}/api/v1`;
  const call = async (method, path, body, token) => {
    const r = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
    });
    let data = null; try { data = await r.json(); } catch (e) {}
    return { s: r.status, d: data, h: r.headers };
  };
  const login = async (who) => (await call('POST', '/sessions', { email: who + '@example.com', password: 'password123' })).d.token;
  const db = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost', user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '', database: process.env.DB_NAME || 'localloop' });
  const q = async (sql, p) => (await db.query(sql, p))[0];

  console.log('Login and registration');
  ok((await call('GET', '/me')).s === 401, 'no token is rejected');
  ok((await call('POST', '/sessions', { email: 'francis@example.com', password: 'wrong' })).s === 401, 'wrong password is rejected');
  const fr = await login('francis'), ju = await login('juan'), ro = await login('rosa'), jo = await login('joan'),
        be = await login('ben'), ad = await login('admin'), an = await login('ana');
  ok(fr && ju && ro && jo && be && ad && an, 'demo accounts can log in');
  let r = await call('POST', '/users', { name: 'Test User', email: 'tester@example.com', password: 'longenough1', role: 'buyer', area: 'Cebu' });
  ok(r.s === 201 && r.d.token, 'register works');
  ok((await call('POST', '/users', { name: 'Test', email: 'TESTER@example.com', password: 'longenough1' })).s === 409, 'duplicate email is rejected');
  ok((await call('POST', '/users', { name: 'T', email: 'x@example.com', password: 'short' })).s === 400, 'short password is rejected');
  ok((await call('POST', '/users', { name: 'T', email: 'y@example.com', password: 'longenough1', role: 'admin' })).s === 400, 'cannot register as admin');
  const [hashRow] = await q("SELECT password FROM users WHERE email='tester@example.com'");
  ok(hashRow.password.startsWith('$2') && !hashRow.password.includes('longenough1'), 'password is stored hashed');
  ok((await call('POST', '/sessions', '{bad json')).s === 400, 'invalid JSON gives 400');

  console.log('Seller shop, report and forecast');
  r = await call('GET', '/me', undefined, fr);
  ok(r.d.user.points === 120, 'francis has 120 LP', r.d);
  r = await call('GET', '/listings?seller=me', undefined, fr);
  ok(r.s === 200 && r.d.length === 4, 'francis has 4 shop items', r.d.length);
  ok((await call('GET', '/listings?seller=me', undefined, ju)).s === 403, 'buyer cannot open a shop');
  r = await call('GET', '/reports/weekly', undefined, fr);
  ok(r.d.total === 8018 && r.d.items === 263, 'weekly report totals are right', { t: r.d.total, i: r.d.items });
  ok(r.d.days.length === 7 && r.d.best[0].title === 'Pandesal pack', 'report has 7 days and best seller');
  r = await call('GET', '/forecasts', undefined, fr);
  const sar = r.d.find((x) => x.title === 'Sardines can');
  ok(r.d.length === 4 && r.d.every((x) => x.enough), 'forecast has data for all 4 items');
  ok(sar.expected === 63 && sar.restock === true, 'moving-average forecast is right', sar);
  const [{ n: fc0 }] = await q('SELECT COUNT(*) n FROM forecasts');
  ok(fc0 === 0, 'GET /forecasts is safe: it saved nothing', fc0);
  r = await call('POST', '/forecasts', undefined, fr);
  const [{ n: fcN }] = await q('SELECT COUNT(*) n FROM forecasts');
  ok(r.s === 201 && fcN === 4, 'POST /forecasts returns 201 and saves 4 forecasts', { s: r.s, n: fcN });
  ok((await call('POST', '/forecasts', undefined, fr)).s === 201 && (await q('SELECT COUNT(*) n FROM forecasts'))[0].n === 4, 'posting again the same day replaces, not duplicates');

  console.log('Purchase flow');
  const market = (await call('GET', '/listings', undefined, ju)).d;
  const pan = market.find((x) => x.title === 'Fresh pandesal (12 pcs)');
  ok(market.length === 11 && pan.currentPrice === 30 && pan.price === 60, 'market lists active items with sale price');
  ok((await call('POST', '/transactions', { listingId: pan.id, type: 'purchase', quantity: 2 }, ju)).s === 400, 'purchase needs a payment method');
  ok((await call('POST', '/transactions', { listingId: pan.id, type: 'purchase', quantity: 2, paymentMethod: 'gcash' }, ro)).s === 400, 'cannot buy your own listing');
  ok((await call('POST', '/transactions', { listingId: pan.id, type: 'purchase', quantity: 99, paymentMethod: 'gcash' }, ju)).s === 400, 'cannot buy more than the stock');
  ok((await call('POST', '/transactions', { listingId: pan.id, type: 'swap' }, ju)).s === 400, 'cannot swap an item with no LP price');
  r = await call('POST', '/transactions', { listingId: pan.id, type: 'purchase', quantity: 2, paymentMethod: 'gcash' }, ju);
  ok(r.s === 201, 'purchase request created');
  const t1 = r.d.id;
  ok((await call('PATCH', `/transactions/${t1}`, { status: 'accepted' }, ju)).s === 403, 'buyer cannot accept');
  ok((await call('PATCH', `/transactions/${t1}`, { status: 'completed' }, ju)).s === 400, 'cannot complete before accepted');
  ok((await call('PATCH', `/transactions/${t1}`, { status: 'accepted' }, be)).s === 404, 'another seller cannot touch it');
  ok((await call('PATCH', `/transactions/${t1}`, { status: 'accepted' }, ro)).s === 200, 'seller accepts');
  ok((await call('PATCH', `/transactions/${t1}`, { status: 'completed' }, ro)).s === 403, 'seller cannot confirm pickup');
  ok((await call('PATCH', `/transactions/${t1}`, { status: 'completed' }, ju)).s === 200, 'buyer confirms pickup');
  const [lst] = await q("SELECT quantity FROM listings WHERE title='Fresh pandesal (12 pcs)'");
  const [pay] = await q('SELECT payment_status, amount, method FROM payments WHERE transaction_id=?', [t1]);
  const [sale] = await q('SELECT quantity_sold, sale_amount FROM sales WHERE listing_id=? ORDER BY sale_id DESC LIMIT 1', [pan.id]);
  ok(lst.quantity === 4, 'stock went from 6 to 4', lst);
  ok(pay.payment_status === 'paid' && Number(pay.amount) === 60 && pay.method === 'gcash', 'payment is recorded as paid', pay);
  ok(sale.quantity_sold === 2 && Number(sale.sale_amount) === 60, 'a sales record was created', sale);
  ok((await call('GET', '/me', undefined, ju)).d.user.points === 60, 'buyer earned 10 LP');
  ok((await call('PATCH', `/transactions/${t1}`, { status: 'completed' }, ju)).s === 400, 'cannot complete twice');
  r = await call('GET', '/notifications', undefined, ro);
  ok(r.d.some((n) => n.type === 'purchase_request') && r.d.some((n) => n.message.includes('Order completed')), 'seller got notifications');
  ok((await call('POST', '/reviews', { transactionId: t1, rating: 6 }, ju)).s === 400, 'rating above 5 is rejected');
  ok((await call('POST', '/reviews', { transactionId: t1, rating: 5, comment: 'Fresh!' }, ro)).s === 404, 'seller cannot review own sale');
  ok((await call('POST', '/reviews', { transactionId: t1, rating: 5, comment: 'Fresh!' }, ju)).s === 201, 'buyer can review');
  ok((await call('POST', '/reviews', { transactionId: t1, rating: 4 }, ju)).s === 409, 'cannot review twice');
  r = await call('GET', '/me', undefined, ro);
  ok(r.d.rating === 5 && r.d.ratingCount === 1, 'seller rating updated', r.d);
  r = await call('GET', '/transactions', undefined, ju);
  ok(r.d[0].rated === 5 && r.d[0].as === 'buyer' && r.d[0].payStatus === 'paid', 'transaction list shows rating and payment');
  r = await call('GET', '/transactions', undefined, ro);
  ok(r.d[0].as === 'seller' && r.d[0].buyer === 'Juan Dela Cruz', 'seller sees the incoming request');

  console.log('Swap flow (LoopPoints)');
  const tut = market.find((x) => x.title.startsWith('Grade 7 math'));
  const hair = market.find((x) => x.title === 'Haircut and blow-dry');
  r = await call('POST', '/transactions', { listingId: tut.id, type: 'swap' }, ju);
  ok(r.s === 201, 'swap request created (40 LP, buyer has 60)');
  const t2 = r.d.id;
  await call('PATCH', `/transactions/${t2}`, { status: 'accepted' }, jo);
  ok((await call('PATCH', `/transactions/${t2}`, { status: 'completed' }, ju)).s === 200, 'swap completed');
  ok((await call('GET', '/me', undefined, ju)).d.user.points === 20, 'buyer paid 40 LP');
  ok((await call('GET', '/me', undefined, jo)).d.user.points === 60, 'seller received 40 LP');
  r = await call('POST', '/transactions', { listingId: hair.id, type: 'swap' }, ju);
  ok(r.s === 400 && /LoopPoints/.test(r.d.error), 'not enough LP is rejected', r.d);
  const hist = (await call('GET', '/points', undefined, ju)).d;
  ok(hist.some((h) => h.points === -40 && h.label.startsWith('Swap')), 'points history shows the swap');
  const [bal] = await q("SELECT SUM(CASE WHEN type='earned' THEN points ELSE -points END) s FROM points_logs WHERE user_id=(SELECT user_id FROM users WHERE email='juan@example.com')");
  ok(Number(bal.s) === -30, 'points log adds up (+10 purchase, -40 swap)', bal);

  console.log('Decline and cancel');
  const kak = market.find((x) => x.title.startsWith('Kakanin'));
  r = await call('POST', '/transactions', { listingId: kak.id, type: 'purchase', quantity: 1, paymentMethod: 'cash_on_pickup' }, ju);
  const t3 = r.d.id;
  ok((await call('PATCH', `/transactions/${t3}`, { status: 'declined' }, be)).d.status === 'declined', 'seller can decline');
  const [p3] = await q('SELECT payment_status FROM payments WHERE transaction_id=?', [t3]);
  ok(p3.payment_status === 'failed', 'declined request marks payment failed');
  r = await call('POST', '/transactions', { listingId: kak.id, type: 'purchase', quantity: 1, paymentMethod: 'gcash' }, ju);
  ok((await call('PATCH', `/transactions/${r.d.id}`, { status: 'cancelled' }, ju)).d.status === 'cancelled', 'buyer can cancel a pending request');

  console.log('Listings: validation, ownership, shop tools');
  const good = { title: '☕ Test <img src=x onerror=alert(1)>', description: 'x', type: 'product', categoryId: 1, price: 20, discountPrice: 15, quantity: 5, lowStockLevel: 2, icon: '☕' };
  ok((await call('POST', '/listings', { ...good, discountPrice: 50 }, fr)).s === 400, 'sale price above regular price is rejected');
  ok((await call('POST', '/listings', { ...good, price: -5 }, fr)).s === 400, 'negative price is rejected');
  ok((await call('POST', '/listings', { ...good, price: 0, discountPrice: null }, fr)).s === 400, 'needs a price or LP price');
  ok((await call('POST', '/listings', { ...good, type: 'weapon' }, fr)).s === 400, 'bad type is rejected');
  ok((await call('POST', '/listings', { ...good, categoryId: 999 }, fr)).s === 400, 'bad category is rejected');
  ok((await call('POST', '/listings', good, ju)).s === 403, 'buyer cannot post a listing');
  r = await call('POST', '/listings', good, fr);
  ok(r.s === 201 && r.d.title === good.title && r.d.icon === '☕', 'listing with emoji and symbols is saved as typed', r.d);
  const mine = r.d.id;
  r = await call('PUT', `/listings/${mine}`, { ...good, price: 25, discountPrice: null, pointsPrice: 5 }, fr);
  ok(r.s === 200 && r.d.price === 25 && r.d.pointsPrice === 5, 'owner can edit');
  ok((await call('PUT', `/listings/${pan.id}`, good, fr)).s === 404, 'cannot edit someone else\'s listing');
  ok((await call('DELETE', `/listings/${pan.id}`, undefined, fr)).s === 404, 'cannot delete someone else\'s listing');
  ok((await call('DELETE', `/listings/${mine}`, undefined, fr)).s === 204, 'owner can remove (204 No Content)');
  ok(!(await call('GET', '/listings', undefined, ju)).d.some((x) => x.id === mine), 'removed listing is gone from the market');

  const shop = (await call('GET', '/listings?seller=me', undefined, fr)).d;
  const eggs = shop.find((x) => x.title === 'Eggs (tray)');
  r = await call('POST', `/listings/${eggs.id}/sales`, { quantity: 1 }, fr);
  ok(r.d.quantity === 4 && r.d.low === true, 'record sale lowers stock');
  const nt = (await call('GET', '/notifications', undefined, fr)).d;
  ok(nt.some((n) => n.type === 'low_stock' && n.message.includes('Eggs')), 'low-stock alert is created');
  ok((await call('POST', `/listings/${eggs.id}/sales`, { quantity: 50 }, fr)).s === 400, 'cannot sell more than the stock');
  ok((await call('PATCH', `/listings/${eggs.id}/stock`, { change: 10 }, fr)).d.quantity === 14, 'restock adds 10');
  ok((await call('POST', `/listings/${eggs.id}/sales`, { quantity: 1 }, ro)).s === 404, 'another seller cannot sell your item');

  console.log('Savings circles and credit readiness');
  r = await call('GET', '/circles', undefined, ju);
  ok(r.d.circles.length === 3 && r.d.credit.score === 50, 'juan credit: 30 + 2 completed x10 + 0 contributions', r.d.credit);
  const c1 = r.d.circles[0].id;
  ok((await call('POST', `/circles/${c1}/contributions`, undefined, ju)).s === 404, 'cannot contribute before joining');
  ok((await call('POST', `/circles/${c1}/members`, undefined, ju)).s === 201, 'join a circle');
  ok((await call('POST', `/circles/${c1}/members`, undefined, ju)).s === 409, 'cannot join twice');
  ok((await call('POST', `/circles/${c1}/contributions`, undefined, ju)).s === 201, 'contribute');
  r = await call('GET', '/circles', undefined, ju);
  ok(r.d.credit.score === 60 && r.d.circles[0].joined && r.d.circles[0].members === 7, 'credit score and member count update', r.d.credit);
  r = await call('POST', '/circles', { name: 'Test Circle', amount: 50, frequency: 'weekly' }, ju);
  ok(r.s === 201, 'create a circle');
  ok((await call('POST', '/circles', { name: 'Bad', amount: 0, frequency: 'weekly' }, ju)).s === 400, 'zero amount is rejected');

  console.log('Admin');
  ok((await call('GET', '/admin/listings', undefined, ju)).s === 403, 'non-admin cannot use admin routes');
  r = await call('GET', '/admin/listings', undefined, ad);
  ok(r.s === 200 && r.d.length >= 11, 'admin sees all listings');
  ok((await call('PATCH', `/admin/listings/${pan.id}`, { status: 'removed' }, ad)).s === 200, 'admin removes a listing');
  ok(!(await call('GET', '/listings', undefined, ju)).d.some((x) => x.id === pan.id), 'removed listing is hidden');
  ok((await call('PATCH', `/admin/listings/${pan.id}`, { status: 'active' }, ad)).s === 200, 'admin restores it');
  ok((await call('GET', '/listings', undefined, ju)).d.some((x) => x.id === pan.id), 'restored listing is back');
  const users = (await call('GET', '/admin/users', undefined, ad)).d;
  const ana = users.find((u) => u.email === 'ana@example.com');
  ok((await call('PATCH', `/admin/users/${ana.id}`, { active: false }, ad)).s === 200, 'admin deactivates a user');
  ok((await call('GET', '/me', undefined, an)).s === 401, 'deactivated user\'s session stops working');
  ok((await call('POST', '/sessions', { email: 'ana@example.com', password: 'password123' })).s === 403, 'deactivated user cannot log in');
  const adm = users.find((u) => u.role === 'admin');
  ok((await call('PATCH', `/admin/users/${adm.id}`, { active: false }, ad)).s === 400, 'admin accounts cannot be deactivated');
  ok((await call('PATCH', `/admin/users/${ana.id}`, { active: true }, ad)).s === 200, 'admin reactivates the user');

  console.log('Role switch');
  const tk = (await call('POST', '/sessions', { email: 'tester@example.com', password: 'longenough1' })).d.token;
  ok((await call('PATCH', '/me', { role: 'both' }, tk)).s === 200, 'buyer can open a shop with PATCH /me (role becomes both)');
  ok((await call('GET', '/listings?seller=me', undefined, tk)).s === 200, 'and can then use seller routes');


  console.log('REST rules');
  const raw = (path, headers = {}, method = 'GET') => fetch(base + path, { method, headers });
  ok((await fetch(base.replace('/api/v1', '/api') + '/sessions', { method: 'POST' })).status === 404, 'the old unversioned /api path no longer exists');
  r = await call('POST', '/sessions', { email: 'juan@example.com', password: 'password123' });
  ok(r.s === 201 && r.d.token, 'POST /sessions returns 201 Created (login makes a session)');
  const anyL = (await call('GET', '/listings', undefined, ju)).d[0];
  r = await call('GET', `/listings/${anyL.id}`, undefined, ju);
  ok(r.s === 200 && r.d.id === anyL.id, 'GET /listings/:id returns one listing');
  ok((await call('GET', '/listings/999999', undefined, ju)).s === 404 && (await call('GET', '/listings/abc', undefined, ju)).s === 404, 'unknown or invalid id gives 404');
  r = await call('POST', '/listings', good, fr);
  ok(r.s === 201 && /^\/api\/v1\/listings\/\d+$/.test(r.h.get('location')), 'POST /listings sends a Location header', r.h.get('location'));
  const newId = r.d.id;
  r = await call('GET', `/listings/${newId}`, undefined, ju);
  ok(r.s === 200, 'the Location URL can be fetched');
  const del = await fetch(base + `/listings/${newId}`, { method: 'DELETE', headers: { Authorization: 'Bearer ' + fr } });
  ok(del.status === 204 && (await del.text()) === '', 'DELETE returns 204 with an empty body');
  ok((await call('GET', `/listings/${newId}`, undefined, ju)).s === 404, 'a removed listing is hidden from other users');
  ok((await call('GET', `/listings/${newId}`, undefined, ad)).s === 200, 'but an admin can still read it');
  r = await call('POST', '/transactions', { listingId: anyL.id, type: 'purchase', quantity: 1, paymentMethod: 'gcash' }, ju);
  ok(r.s === 201 && r.h.get('location') === `/api/v1/transactions/${r.d.id}`, 'POST /transactions sends a Location header');
  const txId = r.d.id;
  ok((await call('GET', `/transactions/${txId}`, undefined, ju)).d.status === 'pending', 'GET /transactions/:id works for the buyer');
  ok((await call('GET', `/transactions/${txId}`, undefined, be)).s === 404 || (await call('GET', `/transactions/${txId}`, undefined, an)).s === 404, 'and is hidden from people not in the order');
  ok((await call('PATCH', `/transactions/${txId}`, { status: 'shipped' }, ju)).s === 400, 'an unknown status is rejected');
  ok((await call('PATCH', `/transactions/${txId}`, { action: 'cancel' }, ju)).s === 400, 'the old {action} body is no longer accepted');
  ok((await call('PATCH', '/me', { role: 'admin' }, ju)).s === 400, 'PATCH /me cannot make someone an admin');
  ok((await call('PATCH', `/listings/${eggs.id}/stock`, { change: 0 }, fr)).s === 400, 'stock change of 0 is rejected');
  ok((await call('PATCH', '/notifications', { read: false }, fr)).s === 400, 'PATCH /notifications needs read: true');
  ok((await call('PATCH', '/notifications', { read: true }, fr)).s === 200 && (await call('GET', '/me', undefined, fr)).d.unread === 0, 'PATCH /notifications marks all as read');
  const c1res = await raw('/categories', { Authorization: 'Bearer ' + ju });
  const etag = c1res.headers.get('etag');
  ok(!!etag && /no-cache/.test(c1res.headers.get('cache-control')) && /Authorization/.test(c1res.headers.get('vary')), 'GET responses have an ETag, Cache-Control, and Vary: Authorization');
  // plain http request: fetch() would add Cache-Control: no-cache by itself, which a browser's own revalidation does not
  const cond = await new Promise((resolve, reject) => {
    require('http').get(base + '/categories', { headers: { Authorization: 'Bearer ' + ju, 'If-None-Match': etag } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  ok(cond === 304, 'a repeat GET with the ETag returns 304 Not Modified', cond);
  ok(/no-store/.test((await raw('/me', { Authorization: 'Bearer ' + ju }, 'PATCH')).headers.get('cache-control') || ''), 'write requests are never cached');
  r = await call('POST', '/circles', { name: 'Location Circle', amount: 10, frequency: 'weekly' }, ju);
  ok(r.s === 201 && r.h.get('location') === `/api/v1/circles/${r.d.id}`, 'POST /circles sends a Location header');

  console.log(`\n${passed} passed, ${failed} failed`);
  await db.end();
  server.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
