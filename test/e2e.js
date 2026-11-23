// End-to-end test: drives the real page (public/index.html) against the real API and database,
// one functional requirement at a time. Several people are simulated with separate "browsers".
// Needs a freshly seeded database and Node 20 or newer. Run with: npm run test:e2e
const path = require('path');
process.chdir(path.join(__dirname, '..'));
require('dotenv').config();
const mysql = require('mysql2/promise');
const { JSDOM, VirtualConsole, requestInterceptor } = require('jsdom');
const app = require('../server');

let passed = 0, failed = 0;
const ok = (c, n, x) => { if (c) { passed++; console.log('  ok   ' + n); } else { failed++; console.log('  FAIL ' + n + (x !== undefined ? '  -> ' + JSON.stringify(x) : '')); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];

(async () => {
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}`;

  async function browser() {
    const resources = { interceptors: [requestInterceptor((request) => {
      if (!request.url.startsWith(base)) return new Response('', { status: 200 });
    })] };
    const vc = new VirtualConsole();
    vc.on('jsdomError', (e) => errors.push('jsdomError: ' + e.message));
    const dom = await JSDOM.fromURL(base + '/', {
      runScripts: 'dangerously', resources, pretendToBeVisual: true, virtualConsole: vc,
      beforeParse(w) {
        w.fetch = (u, o) => fetch(new URL(u, base), o);
        w.confirm = () => true;
        w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
        w.addEventListener('error', (e) => errors.push('window error: ' + e.message));
        w.addEventListener('unhandledrejection', (e) => errors.push('unhandled: ' + (e.reason && e.reason.message)));
      },
    });
    const w = dom.window, d = w.document;
    for (let i = 0; i < 100 && d.readyState !== 'complete'; i++) await sleep(50);
    const until = async (fn, label) => { for (let i = 0; i < 80; i++) { try { if (fn()) return true; } catch (e) {} await sleep(50); } console.log('  (timeout waiting for ' + label + ')'); return false; };
    const text = () => d.querySelector('#m') ? d.querySelector('#m').textContent : '';
    const login = async (who) => {
      d.querySelector('#a_email').value = who + '@example.com'; d.querySelector('#a_pw').value = 'password123'; w.doAuth();
      await until(() => d.querySelector('.pts'), 'login ' + who);
      await until(() => d.querySelectorAll('#l .card').length > 0, 'market');
    };
    const S = (expr) => w.eval(expr);
    const listingId = (start) => S(`S.listings.find(x=>x.title.startsWith(${JSON.stringify(start)})).id`);
    return { w, d, until, text, login, S, listingId, pts: () => d.querySelector('.pts').textContent };
  }

  console.log('FR-01 Register and log in');
  const reg = await browser();
  reg.w.eval("S.mode='register';S.authErr='';R()");
  reg.d.querySelector('#a_name').value = 'Demo Student'; reg.d.querySelector('#a_email').value = 'demo@example.com';
  reg.d.querySelector('#a_pw').value = 'longenough1'; reg.d.querySelector('#a_area').value = 'Lapu-Lapu'; reg.d.querySelector('#a_role').value = 'buyer';
  reg.w.doAuth(); await reg.until(() => reg.d.querySelector('.pts'), 'register');
  ok(/0 LP/.test(reg.pts()), '[FR-01] a new account can register and is logged in');
  await reg.w.go('sell'); await sleep(150);
  ok(/Open your shop/.test(reg.text()), '[FR-01] a buyer account is offered "Open your shop"');
  await reg.w.openShop(); await reg.until(() => /Post an item/.test(reg.text()), 'shop open');
  ok(/Post an item/.test(reg.text()), '[FR-01] the account can become a buyer and seller (PATCH /me)');
  await reg.w.logout();
  ok(!!reg.d.querySelector('#a_email'), '[FR-01] log out returns to the login screen');
  reg.d.querySelector('#a_email').value = 'demo@example.com'; reg.d.querySelector('#a_pw').value = 'wrongwrong'; reg.w.doAuth();
  await reg.until(() => /Wrong email or password/.test(reg.d.querySelector('#a_err').textContent), 'bad login');
  ok(/Wrong email or password/.test(reg.d.querySelector('#a_err').textContent), '[FR-01] a wrong password shows a clear message');

  console.log('FR-04 Browse, search and filter');
  const juan = await browser(); await juan.login('juan');
  ok(juan.d.querySelectorAll('#l .card').length === 11 && /50 LP/.test(juan.pts()), '[FR-04] market lists 11 items and the buyer has 50 LP');
  juan.d.querySelector('#q').value = 'pandesal'; juan.d.querySelector('#q').dispatchEvent(new juan.w.Event('input', { bubbles: true }));
  ok(juan.d.querySelectorAll('#l .card').length === 2, '[FR-04] searching "pandesal" finds 2 items');
  juan.d.querySelector('#q').value = ''; juan.d.querySelector('#q').dispatchEvent(new juan.w.Event('input', { bubbles: true }));
  const chip = (b, n) => [...b.d.querySelectorAll('.chip')].find((c) => c.dataset.c === n);
  chip(juan, 'Surplus').click();
  ok(juan.d.querySelectorAll('#l .card').length === 3, '[FR-04] the Surplus filter shows the 3 surplus deals');
  chip(juan, 'Services').click();
  ok(juan.d.querySelectorAll('#l .card').length === 4, '[FR-04] the Services filter shows 4 services');
  chip(juan, 'All').click();

  console.log('FR-05, FR-09, FR-07, FR-06, FR-10, FR-11 Order from request to rating');
  const pan = juan.listingId('Fresh pandesal');
  juan.w.showListing(pan); juan.w.setQty(1);
  ok(/Request to buy · ₱60/.test(juan.d.querySelector('#modal').textContent) && /GCash/.test(juan.d.querySelector('#modal').textContent), '[FR-09] the sheet shows the total (2 x P30 sale price) and the payment choices');
  await juan.w.sendReq(pan, 'purchase');
  await juan.until(() => /Requested/.test(juan.text()), 'request shown');
  ok(/Cancel request/.test(juan.text()) && /GCash/.test(juan.text()) && /Unpaid/.test(juan.text()), '[FR-05] the buyer sees the pending request, paying by GCash, unpaid');
  const rosa = await browser(); await rosa.login('rosa');
  await rosa.w.go('req'); await rosa.until(() => /Requests to you/.test(rosa.text()), 'incoming');
  ok(/Juan Dela Cruz/.test(rosa.text()) && /Accept/.test(rosa.text()), '[FR-05] the seller sees the incoming request with Accept and Decline');
  const txId = rosa.S('S.txs[0].id');
  await rosa.w.txAct(txId, 'accept');
  ok(/Waiting for the buyer/.test(rosa.text()), '[FR-05] the seller accepts the request');
  await juan.w.go('req'); await juan.until(() => /Confirm pickup/.test(juan.text()), 'confirm');
  await juan.w.txAct(txId, 'complete');
  await juan.until(() => /Rate /.test(juan.text()), 'rate stars');
  ok(/60 LP/.test(juan.pts()), '[FR-06] the buyer earned 10 LoopPoints (50 to 60)');
  ok(/Paid/.test(juan.text()), '[FR-09] the payment now shows as Paid');
  await juan.w.go('market'); await juan.until(() => juan.d.querySelectorAll('#l .card').length > 0, 'market');
  ok(juan.S("S.listings.find(x=>x.id===" + pan + ").quantity") === 4, '[FR-07] stock of the item dropped from 6 to 4');
  await juan.w.go('req'); await juan.until(() => juan.d.querySelectorAll('.star').length === 5, 'stars');
  ok(!!juan.d.querySelector('#rc_' + txId), '[FR-10] a short review box is shown next to the stars');
  juan.d.querySelector('#rc_' + txId).value = 'Fresh and on time!';
  await juan.w.rate(txId, 5);
  ok(/You rated ★★★★★/.test(juan.text()), '[FR-10] the buyer rated the seller 5 stars');
  await rosa.w.go('me'); await rosa.until(() => /Order completed/.test(rosa.text()), 'rosa notes');
  ok(/★5/.test(rosa.text()), '[FR-10] the seller profile shows the 5-star rating');
  const db = await mysql.createConnection({ host: process.env.DB_HOST || 'localhost', user: process.env.DB_USER || 'root', password: process.env.DB_PASSWORD || '', database: process.env.DB_NAME || 'localloop' });
  const [[rv]] = await db.query('SELECT rating, comment FROM reviews WHERE transaction_id = ?', [txId]);
  await db.end();
  ok(rv && rv.rating === 5 && rv.comment === 'Fresh and on time!', '[FR-10] the short review text was saved with the rating', rv);
  ok(/sent a purchase request/.test(rosa.text()) && /Order completed/.test(rosa.text()), '[FR-11] the seller was notified of the request and the completed order');

  console.log('FR-06 Swap with LoopPoints');
  const tut = juan.listingId('Grade 7');
  await juan.w.go('market'); juan.w.showListing(tut);
  ok(/Swap for 40 LoopPoints/.test(juan.d.querySelector('#modal').textContent), '[FR-06] a service can be swapped for LoopPoints');
  await juan.w.sendReq(tut, 'swap');
  const joan = await browser(); await joan.login('joan');
  await joan.w.go('req'); await joan.until(() => /Accept/.test(joan.text()), 'joan incoming');
  const swapTx = joan.S('S.txs[0].id');
  await joan.w.txAct(swapTx, 'accept');
  await juan.w.go('req'); await juan.until(() => /Confirm pickup/.test(juan.text()), 'confirm swap');
  await juan.w.txAct(swapTx, 'complete');
  ok(/20 LP/.test(juan.pts()), '[FR-06] the buyer paid 40 LP (60 to 20)');
  await juan.w.go('me'); await juan.until(() => /Swap: Grade 7/.test(juan.text()), 'points history');
  ok(/-40/.test(juan.text()), '[FR-06] points history shows the -40 swap');
  await joan.w.go('me'); await joan.until(() => /Swap: Grade 7/.test(joan.text()), 'joan history');
  ok(/\+40/.test(joan.text()), '[FR-06] the seller received +40 LP');

  console.log('FR-02, FR-03, FR-07, FR-08 Seller shop');
  const fr = await browser(); await fr.login('francis');
  await fr.w.go('sell'); await fr.until(() => fr.d.querySelectorAll('#m .card').length >= 4, 'stock');
  fr.w.openForm();
  fr.d.querySelector('#f_title').value = 'Test cookies'; fr.d.querySelector('#f_cat').value = '1';
  fr.d.querySelector('#f_price').value = '50'; fr.d.querySelector('#f_sale').value = '40'; fr.d.querySelector('#f_pts').value = '20';
  fr.d.querySelector('#f_qty').value = '3'; fr.d.querySelector('#f_low').value = '2';
  await fr.w.saveForm(0); await fr.until(() => /Test cookies/.test(fr.text()), 'posted');
  ok(/Test cookies/.test(fr.text()) && /\(sale\)/.test(fr.text()), '[FR-02] a seller can post an item');
  ok(/₱40 \(sale\)/.test(fr.text()), '[FR-03] the item shows its sale price');
  const cookieId = fr.S("S.mine.find(x=>x.title==='Test cookies').id");
  fr.w.openForm(cookieId); fr.d.querySelector('#f_title').value = 'Test cookies (large)'; fr.d.querySelector('#f_sale').value = '35';
  await fr.w.saveForm(cookieId); await fr.until(() => /large/.test(fr.text()), 'edited');
  ok(/₱35 \(sale\)/.test(fr.text()), '[FR-02] a seller can edit an item and change the sale price');
  fr.w.openForm(); fr.d.querySelector('#f_title').value = 'Bad'; fr.d.querySelector('#f_price').value = '10'; fr.d.querySelector('#f_sale').value = '99';
  await fr.w.saveForm(0); await fr.until(() => fr.d.querySelector('#f_err').textContent.length > 0, 'form error');
  ok(/higher than the regular price/.test(fr.d.querySelector('#f_err').textContent), '[FR-03] a sale price above the regular price is refused with a message');
  fr.w.closeModal();
  await juan.w.go('market'); await juan.until(() => juan.d.querySelectorAll('#l .card').length > 0, 'market');
  ok(juan.d.querySelectorAll('#l .card').length === 12 && /Test cookies \(large\)/.test(juan.d.querySelector('#l').textContent), '[FR-02] the new item shows up in other users\' market');
  const eggs = fr.S("S.mine.find(x=>x.title==='Eggs (tray)').id");
  await fr.w.go('sell'); await fr.until(() => /Eggs/.test(fr.text()), 'shop again');
  await fr.w.sellOne(eggs);
  await fr.w.go('me'); await fr.until(() => /Low stock: Eggs/.test(fr.text()), 'low stock note');
  ok(/Low stock: Eggs/.test(fr.text()), '[FR-08] a counter sale that reaches the low-stock level creates an alert');
  await fr.w.go('sell'); await fr.until(() => /Low stock/.test(fr.text()), 'tag');
  ok(/Low stock/.test(fr.text()), '[FR-08] the item is marked Low stock in the shop');
  ok(fr.S("S.mine.find(x=>x.title==='Eggs (tray)').quantity") === 4, '[FR-07] a recorded sale lowered the stock from 5 to 4');
  await fr.w.removeItem(cookieId); await fr.until(() => !/Test cookies/.test(fr.text()), 'removed');
  ok(!/Test cookies/.test(fr.text()), '[FR-02] a seller can remove an item');

  console.log('FR-13, FR-14 Report and forecast');
  await fr.w.setSub('rep'); await fr.until(() => /Best sellers/.test(fr.text()), 'report');
  ok(/8,228/.test(fr.text()) && /Pandesal pack/.test(fr.text()), '[FR-13] weekly report shows P8,228 (P8,018 plus the P210 counter sale) and best sellers');
  ok(fr.d.querySelectorAll('canvas').length === 2, '[FR-13] the report has a sales chart and a share chart');
  await fr.w.setSub('fc'); await fr.until(() => /Expected next 7 days/.test(fr.text()), 'forecast');
  ok(/Restock soon/.test(fr.text()) && fr.d.querySelectorAll('canvas').length === 1, '[FR-14] the forecast shows restock advice and a chart');

  console.log('FR-15 Savings circles and credit readiness');
  await fr.w.go('circ'); await fr.until(() => /Credit readiness/.test(fr.text()), 'circles');
  ok(/50\/100/.test(fr.text()), '[FR-15] credit readiness shows 50/100 (30 + 2 contributions x 10)');
  const cid = fr.S("S.circ.find(c=>!c.joined).id");
  await fr.w.joinCircle(cid);
  ok(fr.S("S.circ.find(c=>c.id===" + cid + ").joined") === true, '[FR-15] a user can join a circle');
  await fr.w.payCircle(cid);
  ok(/60\/100/.test(fr.text()), '[FR-15] a contribution raises the credit readiness score to 60');
  fr.w.openCircleForm(); fr.d.querySelector('#c_name').value = 'Class circle'; fr.d.querySelector('#c_amt').value = '75';
  await fr.w.saveCircle(); await fr.until(() => /Class circle/.test(fr.text()), 'new circle');
  ok(/Class circle/.test(fr.text()), '[FR-15] a user can create a new circle');

  console.log('FR-12 Admin');
  const ad = await browser(); await ad.login('admin');
  await ad.w.go('me'); await ad.until(() => /Show moderation view/.test(ad.text()), 'admin section');
  await ad.w.toggleAdmin(); await ad.until(() => /Deactivate/.test(ad.text()), 'admin lists');
  ok(/Remove/.test(ad.text()) && /Deactivate/.test(ad.text()), '[FR-12] the admin sees listings and users with moderation buttons');
  const kak = ad.S("S.admin.listings.find(x=>x.title.startsWith('Kakanin')).id");
  await ad.w.modListing(kak, 'removed'); await ad.until(() => /Restore/.test(ad.text()), 'restore');
  await juan.w.go('market'); await juan.until(() => juan.d.querySelectorAll('#l .card').length > 0, 'market');
  ok(juan.d.querySelectorAll('#l .card').length === 10 && !/Kakanin/.test(juan.d.querySelector('#l').textContent), '[FR-12] a removed listing disappears from the market');
  await ad.w.modListing(kak, 'active');
  await juan.w.go('market'); await juan.until(() => juan.d.querySelectorAll('#l .card').length === 11, 'market back');
  ok(juan.d.querySelectorAll('#l .card').length === 11, '[FR-12] restoring brings it back');
  await ad.w.eval("(()=>{const u=S.admin.users.find(x=>x.email==='mercy@example.com');return modUser(u.id,false)})()");
  await ad.until(() => /Activate/.test(ad.text()), 'user deactivated');
  const mercy = await browser();
  mercy.d.querySelector('#a_email').value = 'mercy@example.com'; mercy.d.querySelector('#a_pw').value = 'password123'; mercy.w.doAuth();
  await mercy.until(() => /deactivated/.test(mercy.d.querySelector('#a_err').textContent), 'deactivated message');
  ok(/deactivated/.test(mercy.d.querySelector('#a_err').textContent), '[FR-12] a deactivated user cannot log in');

  console.log('Page errors');
  ok(errors.length === 0, 'no JavaScript errors were thrown in any browser', errors.slice(0, 5));
  console.log(`\n${passed} passed, ${failed} failed`);
  server.close(); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
