// Front-end test: loads public/index.html in a simulated browser (jsdom) against the real server and database.
// Needs a freshly seeded database and Node 20 or newer. Run with: npm run test:ui
// Set SAVE_CHARTS=some/folder to also save the drawn charts as PNG images.
const path = require('path');
process.chdir(path.join(__dirname, '..'));
require('dotenv').config();
const fs = require('fs');
const { JSDOM, VirtualConsole, requestInterceptor } = require('jsdom');
const app = require('../server');

let passed = 0, failed = 0;
const ok = (c, n, x) => { if (c) { passed++; console.log('  ok   ' + n); } else { failed++; console.log('  FAIL ' + n + (x !== undefined ? '  -> ' + JSON.stringify(x) : '')); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];

(async () => {
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}`;

  async function open({ blockVendor = false } = {}) {
    const resources = { interceptors: [requestInterceptor((request) => {
      if (!request.url.startsWith(base)) return new Response('', { status: 200 });            // no internet needed (fonts)
      if (blockVendor && request.url.includes('/vendor/')) return new Response('', { status: 404 });
    })] };
    const vc = new VirtualConsole();
    vc.on('jsdomError', (e) => { if (!(blockVendor && /load script|blocked|404/.test(e.message))) errors.push('jsdomError: ' + e.message); });
    const dom = await JSDOM.fromURL(base + '/', {
      runScripts: 'dangerously', resources, pretendToBeVisual: true, virtualConsole: vc,
      beforeParse(w) {
        w.fetch = (u, o) => fetch(new URL(u, base), o);
        w.confirm = () => true;
        w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
        w.addEventListener('error', (e) => { if (!(blockVendor && /load script|blocked|404/.test(e.message))) errors.push('window error: ' + e.message); });
        w.addEventListener('unhandledrejection', (e) => errors.push('unhandled: ' + (e.reason && e.reason.message)));
      },
    });
    const w = dom.window, d = w.document;
    for (let i = 0; i < 100 && d.readyState !== 'complete'; i++) await sleep(50);
    const until = async (fn, label) => { for (let i = 0; i < 80; i++) { try { if (fn()) return true; } catch (e) {} await sleep(50); } console.log('  (timeout waiting for ' + label + ')'); return false; };
    const login = async (who) => {
      d.querySelector('#a_email').value = who + '@example.com'; d.querySelector('#a_pw').value = 'password123'; w.doAuth();
      await until(() => d.querySelector('.pts'), 'login ' + who);
      await until(() => d.querySelectorAll('#l .card').length > 0, 'market');
    };
    return { w, d, until, login };
  }
  const save = (w, id, name, wd, ht) => {
    if (!process.env.SAVE_CHARTS) return;
    fs.mkdirSync(process.env.SAVE_CHARTS, { recursive: true });
    const ch = w.Chart.getChart(id); ch.stop(); ch.options.responsive = false; ch.options.animation = false; ch.options.devicePixelRatio = 2;
    ch.resize(wd, ht); ch.update('none');
    fs.writeFileSync(path.join(process.env.SAVE_CHARTS, name), Buffer.from(ch.canvas.toDataURL('image/png').split(',')[1], 'base64'));
  };

  console.log('Component loads');
  let f = await open();
  ok(typeof f.w.Chart === 'function' && /4\.6/.test(f.w.Chart.version), 'Chart.js component is loaded from /vendor (v' + f.w.Chart.version + ')');
  ok(f.w.eval('LLChart.available()') === true, 'adapter reports the component as available');
  await f.login('francis');
  ok(/120 LP/.test(f.d.querySelector('.pts').textContent) && f.d.querySelectorAll('#l .card').length === 11, 'login and market still work (11 listings)');

  console.log('Use case 1 and 2: weekly sales and share of sales');
  await f.w.go('sell'); await f.until(() => f.d.querySelectorAll('#m .card').length >= 4, 'shop');
  await f.w.setSub('rep'); await f.until(() => f.d.querySelector('#ch_sales'), 'sales canvas');
  await sleep(150);
  const c1 = f.w.Chart.getChart('ch_sales'), c2 = f.w.Chart.getChart('ch_best');
  ok(!!c1 && c1.config.type === 'bar', 'sales chart is a bar chart');
  ok(c1 && c1.data.labels.length === 7, 'sales chart has 7 day labels', c1 && c1.data.labels);
  ok(c1 && c1.data.datasets[0].data.reduce((a, b) => a + b, 0) === 8018, 'sales bars add up to P8,018 (same as the database)');
  ok(!!c2 && c2.config.type === 'doughnut' && c2.data.labels.length === 4, 'share chart is a doughnut with 4 items');
  ok(c2 && c2.data.labels[0] === 'Pandesal pack', 'best seller is first in the share chart');
  ok(f.d.querySelector('#ch_sales').getAttribute('role') === 'img' && /Bar chart/.test(f.d.querySelector('#ch_sales').getAttribute('aria-label')), 'canvas has an accessible label');
  ok(/Best sellers/.test(f.d.querySelector('#m').textContent) && /P?₱2,940/.test(f.d.querySelector('#m').textContent), 'text list of best sellers is still shown');
  const tip = c1.options.plugins.tooltip.callbacks.label({ dataset: { label: 'Sales' }, parsed: { y: 1234.5 }, label: 'Mon' });
  ok(tip === 'Sales: ₱1,234.5', 'tooltip shows pesos', tip);
  save(f.w, 'ch_sales', 'weekly_sales.png', 620, 300);
  save(f.w, 'ch_best', 'share_of_sales.png', 620, 320);

  console.log('Use case 3: stock vs expected demand');
  await f.w.setSub('fc'); await f.until(() => f.d.querySelector('#ch_fc'), 'forecast canvas'); await sleep(150);
  const c3 = f.w.Chart.getChart('ch_fc');
  ok(!!c3 && c3.config.type === 'bar' && c3.options.indexAxis === 'y', 'forecast chart is a horizontal bar chart');
  ok(c3 && c3.data.datasets.length === 2 && c3.data.labels.length === 4, 'two series (stock, expected) for 4 items');
  const si = c3.data.labels.indexOf('Sardines can');
  ok(c3.data.datasets[0].data[si] === 6 && c3.data.datasets[1].data[si] === 63, 'sardines: stock 6, expected 63 (matches the server forecast)', [c3.data.datasets[0].data[si], c3.data.datasets[1].data[si]]);
  ok(!f.w.Chart.getChart('ch_sales') && !f.w.Chart.getChart('ch_best'), 'old charts are destroyed when the screen changes');
  save(f.w, 'ch_fc', 'stock_vs_demand.png', 620, 300);

  console.log('Cleanup and other screens');
  await f.w.go('market'); await f.until(() => f.d.querySelectorAll('#l .card').length > 0, 'market');
  ok(Object.keys(f.w.eval('LLChart.list')).length === 0, 'no chart objects are left after leaving the shop (no memory leak)');
  f.d.querySelector('#q').value = 'pandesal'; f.d.querySelector('#q').dispatchEvent(new f.w.Event('input', { bubbles: true }));
  ok(f.d.querySelectorAll('#l .card').length === 2, 'search still works');
  f.d.querySelector('#l .card').click();
  ok(!!f.d.querySelector('#modal .sheet'), 'listing sheet still opens');
  f.w.closeModal();

  console.log('New seller with no sales');
  let n = await open();
  n.w.eval("S.mode='register';S.authErr='';R()");
  n.d.querySelector('#a_name').value = 'Chart Tester'; n.d.querySelector('#a_email').value = 'charts@example.com';
  n.d.querySelector('#a_pw').value = 'longenough1'; n.d.querySelector('#a_role').value = 'both'; n.w.doAuth();
  await n.until(() => n.d.querySelector('.pts'), 'register');
  await n.w.go('sell'); await n.w.setSub('rep'); await sleep(200);
  ok(/No sales this week/.test(n.d.querySelector('#m').textContent) && !n.d.querySelector('canvas'), 'empty state is shown and no chart is drawn');
  await n.w.setSub('fc'); await sleep(200);
  ok(!n.d.querySelector('canvas'), 'no forecast chart when there are no items');

  console.log('Fallback when the component cannot load');
  let b = await open({ blockVendor: true });
  ok(b.w.eval('LLChart.available()') === false, 'adapter reports the component as missing');
  await b.login('francis');
  await b.w.go('sell'); await b.until(() => b.d.querySelectorAll('#m .card').length >= 4, 'shop');
  await b.w.setSub('rep'); await b.until(() => b.d.querySelector('.chart'), 'fallback bars');
  ok(b.d.querySelectorAll('.chart > div').length === 7 && !b.d.querySelector('canvas'), 'simple CSS bars are shown instead (7 days)');
  await b.w.setSub('fc'); await sleep(200);
  ok(/Restock soon/.test(b.d.querySelector('#m').textContent), 'forecast cards still work without the chart');

  console.log('Page errors');
  ok(errors.length === 0, 'no JavaScript errors were thrown', errors.slice(0, 5));
  console.log(`\n${passed} passed, ${failed} failed`);
  server.close(); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
