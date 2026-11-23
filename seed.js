// Fills an empty LocalLoop database with demo data (run after database/schema.sql)
require('dotenv').config();
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');

const DEMO_PASSWORD = 'password123';

(async () => {
  const db = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'localloop',
    charset: 'utf8mb4_unicode_ci',
  });

  const [[{ n }]] = await db.query('SELECT COUNT(*) n FROM users');
  if (n > 0) {
    console.log('The database already has users. To start fresh, run database/schema.sql again, then npm run seed.');
    await db.end();
    return;
  }

  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);

  // categories
  for (const c of ['Food', 'Groceries', 'Services', 'Others']) {
    await db.query('INSERT INTO categories (category_name) VALUES (?)', [c]);
  }
  const [cats] = await db.query('SELECT category_id, category_name FROM categories');
  const cat = Object.fromEntries(cats.map((c) => [c.category_name, c.category_id]));

  // users
  const people = [
    ['francis', 'Francis V.', 'both', 120],
    ['rosa', 'Aling Rosa Bakery', 'seller', 0],
    ['ben', 'Kuya Ben’s Kitchen', 'seller', 0],
    ['joan', 'Ate Joan', 'seller', 20],
    ['dodong', 'Mang Dodong', 'seller', 0],
    ['tony', 'Tech Tony', 'seller', 0],
    ['nena', 'Tindahan ni Nena', 'seller', 0],
    ['mercy', 'Tailor Mercy', 'seller', 0],
    ['juan', 'Juan Dela Cruz', 'buyer', 50],
    ['ana', 'Ana Reyes', 'both', 10],
    ['admin', 'Admin', 'admin', 0],
  ];
  const uid = {};
  for (const [key, name, role, pts] of people) {
    const [r] = await db.query(
      'INSERT INTO users (name, email, password, role, area, points_balance) VALUES (?,?,?,?,?,?)',
      [name, `${key}@example.com`, hash, role, 'Lapu-Lapu City', pts]);
    uid[key] = r.insertId;
  }

  // marketplace listings from the prototype
  // [seller, category, type, title, description, price, discount, pointsPrice, qty, low, icon]
  const listings = [
    ['rosa', 'Food', 'surplus', 'Fresh pandesal (12 pcs)', 'Baked this morning, sells out by 6pm.', 60, 30, null, 6, 2, '🥖'],
    ['ben', 'Food', 'surplus', 'Kakanin tray, near-expiry', 'Best before tonight. 50% off.', 90, 45, null, 3, 1, '🍡'],
    ['joan', 'Services', 'service', 'Grade 7 math tutoring (1 hr)', 'Pay with LoopPoints or swap a skill.', 0, null, 40, 5, 1, '📐'],
    ['dodong', 'Services', 'service', 'Haircut and blow-dry', 'Home visits within the barangay.', 150, null, 60, 4, 1, '✂️'],
    ['tony', 'Services', 'service', 'Phone screen repair', 'Most models, 1 day turnaround.', 0, null, 90, 2, 1, '🔧'],
    ['nena', 'Groceries', 'surplus', 'Dented canned goods (6)', 'Cans are dented, contents are fine.', 110, 60, null, 4, 1, '🥫'],
    ['mercy', 'Services', 'service', 'Pants hemming', 'Ready in 2 days.', 50, null, 30, 9, 2, '🧵'],
  ];
  for (const [s, c, type, title, desc, price, disc, pts, qty, low, icon] of listings) {
    await db.query(
      `INSERT INTO listings (seller_id, category_id, title, description, listing_type, price, discount_price, points_price, quantity, low_stock_level, photo)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [uid[s], cat[c], title, desc, type, price, disc, pts, qty, low, icon]);
  }

  // Francis's shop (inventory + 7 days of sales, oldest first)
  const shop = [
    ['Pandesal pack', 'Food', 35, 14, 8, '🥖', [9, 11, 10, 13, 12, 15, 14]],
    ['Sardines can', 'Groceries', 28, 6, 10, '🥫', [5, 6, 7, 6, 8, 9, 10]],
    ['3-in-1 coffee', 'Groceries', 8, 40, 20, '☕', [18, 15, 20, 16, 14, 17, 15]],
    ['Eggs (tray)', 'Groceries', 210, 5, 4, '🥚', [1, 2, 1, 2, 3, 2, 2]],
  ];
  for (const [title, c, price, qty, low, icon, h] of shop) {
    const [r] = await db.query(
      `INSERT INTO listings (seller_id, category_id, title, description, listing_type, price, quantity, low_stock_level, photo)
       VALUES (?,?,?,?, 'product', ?,?,?,?)`,
      [uid.francis, cat[c], title, 'Sari-sari store item.', price, qty, low, icon]);
    for (let i = 0; i < 7; i++) {
      await db.query(
        'INSERT INTO sales (listing_id, quantity_sold, sale_amount, sale_date) VALUES (?,?,?, CURDATE() - INTERVAL ? DAY + INTERVAL 10 HOUR)',
        [r.insertId, h[i], h[i] * price, 6 - i]);
    }
  }

  // Francis's LoopPoints history (adds up to his 120 LP balance)
  await db.query("INSERT INTO points_logs (user_id, points, type, `date`) VALUES (?, 110, 'earned', NOW() - INTERVAL 14 DAY)", [uid.francis]);
  await db.query("INSERT INTO points_logs (user_id, points, type, `date`) VALUES (?, 30, 'earned', NOW() - INTERVAL 9 DAY)", [uid.francis]);
  await db.query("INSERT INTO points_logs (user_id, points, type, `date`) VALUES (?, 20, 'spent', NOW() - INTERVAL 6 DAY)", [uid.francis]);
  await db.query("INSERT INTO notifications (user_id, type, message) VALUES (?, 'other', 'Welcome to LocalLoop. Browse deals within walking distance.')", [uid.francis]);

  // savings circles
  const circles = [
    ['rosa', 'Barangay Sipag Circle', 200, 'weekly', ['rosa', 'ben', 'joan', 'dodong', 'tony', 'nena']],
    ['ben', 'Market Vendors Paluwagan', 500, 'monthly', ['ben', 'francis', 'rosa', 'nena', 'dodong', 'tony', 'joan', 'mercy', 'juan', 'ana']],
    ['nena', 'Moms’ Tindahan Savers', 100, 'weekly', ['nena', 'mercy', 'ana', 'juan', 'joan', 'dodong', 'rosa', 'tony']],
  ];
  const memberId = {};
  for (const [creator, name, amt, freq, members] of circles) {
    const [r] = await db.query('INSERT INTO savings_circles (created_by, circle_name, contribution_amount, frequency) VALUES (?,?,?,?)', [uid[creator], name, amt, freq]);
    for (const m of members) {
      const [mr] = await db.query('INSERT INTO circle_members (circle_id, user_id) VALUES (?,?)', [r.insertId, uid[m]]);
      memberId[`${name}:${m}`] = mr.insertId;
    }
  }
  const fm = memberId['Market Vendors Paluwagan:francis'];
  await db.query('INSERT INTO contributions (member_id, amount, date_paid) VALUES (?, 500, NOW() - INTERVAL 30 DAY)', [fm]);
  await db.query('INSERT INTO contributions (member_id, amount, date_paid) VALUES (?, 500, NOW() - INTERVAL 15 DAY)', [fm]);

  console.log('Demo data loaded.');
  console.log(`Log in with francis@example.com (shop owner), juan@example.com (buyer), or admin@example.com. Password for all: ${DEMO_PASSWORD}`);
  await db.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
