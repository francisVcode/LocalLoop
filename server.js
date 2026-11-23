// LocalLoop backend: Express + MySQL
require('dotenv').config();
const path = require('path');
const express = require('express');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
if (!process.env.JWT_SECRET) console.warn('Warning: using the default JWT_SECRET. Set JWT_SECRET in .env before real use.');

const LOYALTY_POINTS = 10; // LoopPoints a buyer earns for each completed purchase

const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'localloop',
  waitForConnections: true,
  connectionLimit: 10,
  dateStrings: true,                 // dates come back as plain strings
  charset: 'utf8mb4_unicode_ci',     // needed for emoji icons
});

// ---------- small helpers ----------
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = (m) => new HttpError(400, m);
const asyncH = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function str(v, name, max, { required = true } = {}) {
  if (v === undefined || v === null || String(v).trim() === '') {
    if (required) throw bad(`${name} is required.`);
    return null;
  }
  const s = String(v).trim();
  if (s.length > max) throw bad(`${name} is too long (max ${max} characters).`);
  return s;
}
function intVal(v, name, { min = 0, max = 1000000, required = true } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw bad(`${name} is required.`);
    return null;
  }
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${name} must be a whole number from ${min} to ${max}.`);
  return n;
}
function moneyVal(v, name, { required = true } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw bad(`${name} is required.`);
    return null;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 10000000) throw bad(`${name} must be a number that is not negative.`);
  return Math.round(n * 100) / 100;
}
const paramId = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(404, 'Not found.');
  return n;
};

async function withTx(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}
async function notify(conn, userId, type, message) {
  await conn.query('INSERT INTO notifications (user_id, type, message) VALUES (?,?,?)', [userId, type, message.slice(0, 255)]);
}
// notify the seller when stock drops to or below the low-stock level
async function stockAlert(conn, listing, oldQty, newQty) {
  if (oldQty > listing.low_stock_level && newQty <= listing.low_stock_level) {
    await notify(conn, listing.seller_id, 'low_stock', `Low stock: ${listing.title} is down to ${newQty}.`);
  }
}

// ---------- auth ----------
const publicUser = (u) => ({ id: u.user_id, name: u.name, email: u.email, role: u.role, area: u.area, points: u.points_balance });

async function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Please log in.' });
  let uid;
  try { uid = jwt.verify(token, JWT_SECRET).uid; }
  catch (e) { return res.status(401).json({ error: 'Session expired. Please log in again.' }); }
  try {
    const [[u]] = await pool.query(
      'SELECT user_id, name, email, role, area, points_balance, is_active FROM users WHERE user_id = ?', [uid]);
    if (!u || !u.is_active) return res.status(401).json({ error: 'This account is not available.' });
    req.user = u;
    next();
  } catch (e) { next(e); }
}
const needRole = (...roles) => (req, res, next) =>
  roles.includes(req.user.role) ? next() : next(new HttpError(403, 'You are not allowed to do that.'));
const isSeller = needRole('seller', 'both');
const isAdmin = needRole('admin');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));
const api = express.Router();
// Every API response depends on who is logged in, so caches must revalidate (ETag gives 304 Not Modified)
api.use((req, res, next) => {
  res.vary('Authorization');
  res.set('Cache-Control', req.method === 'GET' ? 'private, no-cache' : 'no-store');
  next();
});
app.use('/api/v1', api);

api.post('/users', asyncH(async (req, res) => {
  const name = str(req.body.name, 'Name', 100);
  const email = str(req.body.email, 'Email', 100).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('Please enter a valid email.');
  const password = String(req.body.password || '');
  if (password.length < 8) throw bad('Password must be at least 8 characters.');
  const role = req.body.role === undefined ? 'buyer' : req.body.role;
  if (!['buyer', 'seller', 'both'].includes(role)) throw bad('Role must be buyer, seller, or both.');
  const area = str(req.body.area, 'Area', 100, { required: false });
  const hash = await bcrypt.hash(password, 10);
  let result;
  try {
    [result] = await pool.query('INSERT INTO users (name, email, password, role, area) VALUES (?,?,?,?,?)', [name, email, hash, role, area]);
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'That email is already registered.');
    throw e;
  }
  const [[u]] = await pool.query('SELECT * FROM users WHERE user_id = ?', [result.insertId]);
  res.status(201).json({ token: jwt.sign({ uid: u.user_id }, JWT_SECRET, { expiresIn: '7d' }), user: publicUser(u) });
}));

api.post('/sessions', asyncH(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const [[u]] = await pool.query('SELECT * FROM users WHERE email = ?', [email]);
  const ok = u && await bcrypt.compare(password, u.password);
  if (!ok) throw new HttpError(401, 'Wrong email or password.');
  if (!u.is_active) throw new HttpError(403, 'This account has been deactivated.');
  res.status(201).json({ token: jwt.sign({ uid: u.user_id }, JWT_SECRET, { expiresIn: '7d' }), user: publicUser(u) });
}));

api.use(auth); // everything below needs a logged-in user

api.get('/me', asyncH(async (req, res) => {
  const [[r]] = await pool.query(
    'SELECT ROUND(AVG(rating),1) avg_rating, COUNT(*) cnt FROM reviews WHERE reviewed_user_id = ?', [req.user.user_id]);
  const [[n]] = await pool.query('SELECT COUNT(*) unread FROM notifications WHERE user_id = ? AND is_read = FALSE', [req.user.user_id]);
  res.json({ user: publicUser(req.user), rating: r.avg_rating === null ? null : Number(r.avg_rating), ratingCount: r.cnt, unread: n.unread });
}));

api.patch('/me', asyncH(async (req, res) => {
  if (req.body.role !== 'both') throw bad('Only the role "both" can be set.');
  if (!['buyer', 'seller'].includes(req.user.role)) throw bad('Your role cannot be changed.');
  await pool.query("UPDATE users SET role = 'both' WHERE user_id = ?", [req.user.user_id]);
  res.json({ user: { ...publicUser(req.user), role: 'both' } });
}));

api.get('/categories', asyncH(async (req, res) => {
  const [rows] = await pool.query('SELECT category_id id, category_name name FROM categories ORDER BY category_name');
  res.json(rows);
}));

// ---------- listings ----------
const LISTING_SQL = `
  SELECT l.listing_id id, l.title, l.description, l.listing_type, l.price, l.discount_price, l.points_price,
         l.quantity, l.low_stock_level, l.photo, l.status, l.category_id, c.category_name category,
         u.user_id seller_id, u.name seller, u.area, u.is_active seller_active,
         (SELECT ROUND(AVG(r.rating),1) FROM reviews r WHERE r.reviewed_user_id = u.user_id) rating,
         (SELECT COUNT(*) FROM reviews r WHERE r.reviewed_user_id = u.user_id) rating_count
  FROM listings l
  JOIN users u ON u.user_id = l.seller_id
  JOIN categories c ON c.category_id = l.category_id`;

function shapeListing(r) {
  const price = Number(r.price);
  const discount = r.discount_price === null ? null : Number(r.discount_price);
  return {
    id: r.id, title: r.title, description: r.description, type: r.listing_type,
    price, discountPrice: discount, currentPrice: discount !== null ? discount : price,
    pointsPrice: r.points_price, quantity: r.quantity, lowStockLevel: r.low_stock_level,
    icon: r.photo || '🛍️', status: r.status, categoryId: r.category_id, category: r.category,
    sellerId: r.seller_id, seller: r.seller, area: r.area,
    rating: r.rating === null ? null : Number(r.rating), ratingCount: r.rating_count,
  };
}

async function cleanListing(body) {
  const title = str(body.title, 'Title', 150);
  const description = str(body.description, 'Description', 1000, { required: false });
  const type = body.type;
  if (!['product', 'service', 'surplus'].includes(type)) throw bad('Type must be product, service, or surplus.');
  const categoryId = intVal(body.categoryId, 'Category', { min: 1 });
  const [[cat]] = await pool.query('SELECT category_id FROM categories WHERE category_id = ?', [categoryId]);
  if (!cat) throw bad('That category does not exist.');
  const price = moneyVal(body.price, 'Price');
  const discountPrice = moneyVal(body.discountPrice, 'Sale price', { required: false });
  if (discountPrice !== null && discountPrice <= 0) throw bad('Sale price must be more than 0.');
  if (discountPrice !== null && discountPrice > price) throw bad('Sale price cannot be higher than the regular price.');
  const pointsPrice = intVal(body.pointsPrice, 'LoopPoints price', { min: 1, max: 100000, required: false });
  if (!(price > 0) && pointsPrice === null) throw bad('Set a price, a LoopPoints price, or both.');
  const quantity = intVal(body.quantity, 'Quantity', { min: 0, max: 100000 });
  const lowStockLevel = intVal(body.lowStockLevel === undefined ? 5 : body.lowStockLevel, 'Low stock alert', { min: 0, max: 100000 });
  const icon = str(body.icon, 'Icon', 20, { required: false }) || '🛍️';
  return { title, description, type, categoryId, price, discountPrice, pointsPrice, quantity, lowStockLevel, icon };
}

api.get('/listings', asyncH(async (req, res) => {
  if (req.query.seller === 'me') {
    if (!['seller', 'both'].includes(req.user.role)) throw new HttpError(403, 'You are not allowed to do that.');
    const [mine] = await pool.query(`${LISTING_SQL} WHERE l.seller_id = ? AND l.status <> 'removed' ORDER BY l.listing_id`, [req.user.user_id]);
    return res.json(mine.map(shapeListing));
  }
  const [rows] = await pool.query(
    `${LISTING_SQL} WHERE l.status = 'active' AND l.quantity > 0 AND u.is_active = TRUE ORDER BY l.listing_id DESC LIMIT 200`);
  res.json(rows.map(shapeListing));
}));

api.get('/listings/:id', asyncH(async (req, res) => {
  const id = paramId(req.params.id);
  const [[r]] = await pool.query(`${LISTING_SQL} WHERE l.listing_id = ?`, [id]);
  const visible = r && ((r.status === 'active' && r.quantity > 0 && r.seller_active) || r.seller_id === req.user.user_id || req.user.role === 'admin');
  if (!visible) throw new HttpError(404, 'Listing not found.');
  res.json(shapeListing(r));
}));

api.post('/listings', isSeller, asyncH(async (req, res) => {
  const d = await cleanListing(req.body);
  const [r] = await pool.query(
    `INSERT INTO listings (seller_id, category_id, title, description, listing_type, price, discount_price, points_price, quantity, low_stock_level, photo, status)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [req.user.user_id, d.categoryId, d.title, d.description, d.type, d.price, d.discountPrice, d.pointsPrice, d.quantity, d.lowStockLevel, d.icon, d.quantity > 0 ? 'active' : 'sold_out']);
  const [[row]] = await pool.query(`${LISTING_SQL} WHERE l.listing_id = ?`, [r.insertId]);
  res.location(`/api/v1/listings/${r.insertId}`).status(201).json(shapeListing(row));
}));

async function ownListing(req) {
  const id = paramId(req.params.id);
  const [[l]] = await pool.query('SELECT * FROM listings WHERE listing_id = ? AND seller_id = ? AND status <> ?', [id, req.user.user_id, 'removed']);
  if (!l) throw new HttpError(404, 'Listing not found.');
  return l;
}

api.put('/listings/:id', isSeller, asyncH(async (req, res) => {
  const l = await ownListing(req);
  const d = await cleanListing(req.body);
  await pool.query(
    `UPDATE listings SET category_id=?, title=?, description=?, listing_type=?, price=?, discount_price=?, points_price=?,
       quantity=?, low_stock_level=?, photo=?, status=? WHERE listing_id=?`,
    [d.categoryId, d.title, d.description, d.type, d.price, d.discountPrice, d.pointsPrice, d.quantity, d.lowStockLevel, d.icon,
     d.quantity > 0 ? 'active' : 'sold_out', l.listing_id]);
  const [[row]] = await pool.query(`${LISTING_SQL} WHERE l.listing_id = ?`, [l.listing_id]);
  res.json(shapeListing(row));
}));

api.delete('/listings/:id', isSeller, asyncH(async (req, res) => {
  const l = await ownListing(req);
  await pool.query("UPDATE listings SET status = 'removed' WHERE listing_id = ?", [l.listing_id]);
  res.status(204).end();
}));

// POS: record a counter sale (lowers stock, adds a sales record, fires low-stock alert)
api.post('/listings/:id/sales', isSeller, asyncH(async (req, res) => {
  const qty = intVal(req.body.quantity === undefined ? 1 : req.body.quantity, 'Quantity', { min: 1, max: 1000 });
  const id = (await ownListing(req)).listing_id;
  const out = await withTx(async (conn) => {
    const [[l]] = await conn.query('SELECT * FROM listings WHERE listing_id = ? FOR UPDATE', [id]);
    if (l.quantity < qty) throw bad('Not enough stock.');
    const newQty = l.quantity - qty;
    const price = l.discount_price !== null ? Number(l.discount_price) : Number(l.price);
    await conn.query('UPDATE listings SET quantity = ?, status = ? WHERE listing_id = ?', [newQty, newQty === 0 ? 'sold_out' : 'active', id]);
    await conn.query('INSERT INTO sales (listing_id, quantity_sold, sale_amount) VALUES (?,?,?)', [id, qty, price * qty]);
    await stockAlert(conn, l, l.quantity, newQty);
    return { quantity: newQty, low: newQty <= l.low_stock_level };
  });
  res.status(201).json(out);
}));

api.patch('/listings/:id/stock', isSeller, asyncH(async (req, res) => {
  const amount = intVal(req.body.change, 'Change', { min: 1, max: 100000 });
  const l = await ownListing(req);
  await pool.query("UPDATE listings SET quantity = quantity + ?, status = 'active' WHERE listing_id = ?", [amount, l.listing_id]);
  const [[row]] = await pool.query('SELECT quantity FROM listings WHERE listing_id = ?', [l.listing_id]);
  res.json({ quantity: row.quantity });
}));

// ---------- transactions ----------
const PAY_METHODS = ['gcash', 'cash_on_pickup'];

function shapeTx(r, uid) {
  return {
    id: r.id, type: r.type, quantity: r.quantity, total: Number(r.total_amount), status: r.status, date: r.date_created,
    listingId: r.listing_id, title: r.title, icon: r.photo || '🛍️', pointsPrice: r.points_price,
    sellerId: r.seller_id, seller: r.seller, buyerId: r.buyer_id, buyer: r.buyer,
    payMethod: r.pay_method, payStatus: r.pay_status, rated: r.rated,
    as: r.buyer_id === uid ? 'buyer' : 'seller',
  };
}

const TX_SQL = `
  SELECT t.transaction_id id, t.type, t.quantity, t.total_amount, t.status, t.date_created,
         l.listing_id, l.title, l.photo, l.points_price, l.seller_id, s.name seller, t.buyer_id, b.name buyer,
         p.method pay_method, p.payment_status pay_status,
         (SELECT r.rating FROM reviews r WHERE r.transaction_id = t.transaction_id AND r.reviewer_id = ?) rated
  FROM transactions t
  JOIN listings l ON l.listing_id = t.listing_id
  JOIN users s ON s.user_id = l.seller_id
  JOIN users b ON b.user_id = t.buyer_id
  LEFT JOIN payments p ON p.transaction_id = t.transaction_id`;

api.get('/transactions', asyncH(async (req, res) => {
  const uid = req.user.user_id;
  const [rows] = await pool.query(`${TX_SQL} WHERE t.buyer_id = ? OR l.seller_id = ? ORDER BY t.transaction_id DESC LIMIT 100`, [uid, uid, uid]);
  res.json(rows.map((r) => shapeTx(r, uid)));
}));

api.get('/transactions/:id', asyncH(async (req, res) => {
  const uid = req.user.user_id;
  const [[r]] = await pool.query(`${TX_SQL} WHERE t.transaction_id = ? AND (t.buyer_id = ? OR l.seller_id = ?)`, [uid, paramId(req.params.id), uid, uid]);
  if (!r) throw new HttpError(404, 'Request not found.');
  res.json(shapeTx(r, uid));
}));

api.post('/transactions', asyncH(async (req, res) => {
  if (req.user.role === 'admin') throw new HttpError(403, 'Admins cannot place requests.');
  const listingId = intVal(req.body.listingId, 'Listing', { min: 1 });
  const type = req.body.type;
  if (!['purchase', 'swap'].includes(type)) throw bad('Type must be purchase or swap.');
  const qty = type === 'swap' ? 1 : intVal(req.body.quantity === undefined ? 1 : req.body.quantity, 'Quantity', { min: 1, max: 1000 });
  const id = await withTx(async (conn) => {
    const [[l]] = await conn.query(
      `SELECT l.*, u.is_active FROM listings l JOIN users u ON u.user_id = l.seller_id WHERE l.listing_id = ? FOR UPDATE`, [listingId]);
    if (!l || l.status !== 'active' || !l.is_active) throw new HttpError(404, 'This listing is not available.');
    if (l.seller_id === req.user.user_id) throw bad('You cannot request your own listing.');
    if (l.quantity < qty) throw bad('Not enough stock left.');
    const price = l.discount_price !== null ? Number(l.discount_price) : Number(l.price);
    let total = 0, method = null;
    if (type === 'purchase') {
      if (!(price > 0)) throw bad('This item can only be swapped for LoopPoints.');
      method = req.body.paymentMethod;
      if (!PAY_METHODS.includes(method)) throw bad('Choose GCash or cash on pickup.');
      total = Math.round(price * qty * 100) / 100;
    } else {
      if (l.points_price === null) throw bad('This item cannot be swapped for LoopPoints.');
      if (req.user.points_balance < l.points_price) throw bad(`You need ${l.points_price - req.user.points_balance} more LoopPoints.`);
    }
    const [r] = await conn.query(
      "INSERT INTO transactions (buyer_id, listing_id, type, quantity, total_amount, status) VALUES (?,?,?,?,?, 'pending')",
      [req.user.user_id, listingId, type, qty, total]);
    if (type === 'purchase') {
      await conn.query("INSERT INTO payments (transaction_id, method, amount, payment_status) VALUES (?,?,?, 'unpaid')", [r.insertId, method, total]);
    }
    await notify(conn, l.seller_id, 'purchase_request', `${req.user.name} sent a ${type === 'swap' ? 'swap' : 'purchase'} request for ${l.title}.`);
    return r.insertId;
  });
  res.location(`/api/v1/transactions/${id}`).status(201).json({ id });
}));

api.patch('/transactions/:id', asyncH(async (req, res) => {
  const id = paramId(req.params.id);
  const action = { accepted: 'accept', declined: 'decline', cancelled: 'cancel', completed: 'complete' }[req.body.status];
  if (!action) throw bad('status must be accepted, declined, cancelled, or completed.');
  const me = req.user.user_id;
  const status = await withTx(async (conn) => {
    const [[t]] = await conn.query(
      `SELECT t.transaction_id, t.buyer_id, t.listing_id, t.type, t.quantity, t.total_amount, t.status,
              l.seller_id, l.title, l.points_price, l.quantity l_qty, l.low_stock_level, l.status l_status
       FROM transactions t JOIN listings l ON l.listing_id = t.listing_id
       WHERE t.transaction_id = ? FOR UPDATE`, [id]);
    if (!t || (t.buyer_id !== me && t.seller_id !== me)) throw new HttpError(404, 'Request not found.');
    const isBuyer = t.buyer_id === me, isSellerSide = t.seller_id === me;

    if (action === 'accept' || action === 'decline') {
      if (!isSellerSide) throw new HttpError(403, 'Only the seller can do that.');
      if (t.status !== 'pending') throw bad('This request was already handled.');
      if (action === 'accept') {
        if (t.l_status === 'removed') throw bad('This listing was removed.');
        if (t.l_qty < t.quantity) throw bad('Not enough stock to accept this request.');
        await conn.query("UPDATE transactions SET status = 'accepted' WHERE transaction_id = ?", [id]);
        await notify(conn, t.buyer_id, 'order_confirmation', `Your request for ${t.title} was accepted.`);
        return 'accepted';
      }
      await conn.query("UPDATE transactions SET status = 'declined' WHERE transaction_id = ?", [id]);
      await conn.query("UPDATE payments SET payment_status = 'failed' WHERE transaction_id = ?", [id]);
      await notify(conn, t.buyer_id, 'other', `Your request for ${t.title} was declined.`);
      return 'declined';
    }

    if (action === 'cancel') {
      if (!isBuyer) throw new HttpError(403, 'Only the buyer can cancel.');
      if (t.status !== 'pending') throw bad('Only pending requests can be cancelled.');
      await conn.query("UPDATE transactions SET status = 'cancelled' WHERE transaction_id = ?", [id]);
      await conn.query("UPDATE payments SET payment_status = 'failed' WHERE transaction_id = ?", [id]);
      return 'cancelled';
    }

    // complete: buyer confirms pickup / service done
    if (!isBuyer) throw new HttpError(403, 'Only the buyer can confirm this.');
    if (t.status !== 'accepted') throw bad('This request is not ready to be completed.');
    if (t.l_status === 'removed') throw bad('This listing was removed.');
    if (t.l_qty < t.quantity) throw bad('Not enough stock left.');
    const newQty = t.l_qty - t.quantity;
    await conn.query('UPDATE listings SET quantity = ?, status = ? WHERE listing_id = ?', [newQty, newQty === 0 ? 'sold_out' : 'active', t.listing_id]);
    if (t.type === 'purchase') {
      await conn.query("UPDATE payments SET payment_status = 'paid', paid_date = NOW() WHERE transaction_id = ?", [id]);
      await conn.query('INSERT INTO sales (listing_id, quantity_sold, sale_amount) VALUES (?,?,?)', [t.listing_id, t.quantity, t.total_amount]);
      await conn.query('UPDATE users SET points_balance = points_balance + ? WHERE user_id = ?', [LOYALTY_POINTS, t.buyer_id]);
      await conn.query("INSERT INTO points_logs (user_id, transaction_id, points, type) VALUES (?,?,?, 'earned')", [t.buyer_id, id, LOYALTY_POINTS]);
    } else {
      if (t.points_price === null) throw bad('This item no longer accepts LoopPoints.');
      const pts = t.points_price;
      const [r] = await conn.query('UPDATE users SET points_balance = points_balance - ? WHERE user_id = ? AND points_balance >= ?', [pts, t.buyer_id, pts]);
      if (r.affectedRows === 0) throw bad('Not enough LoopPoints to complete this swap.');
      await conn.query('UPDATE users SET points_balance = points_balance + ? WHERE user_id = ?', [pts, t.seller_id]);
      await conn.query("INSERT INTO points_logs (user_id, transaction_id, points, type) VALUES (?,?,?, 'spent')", [t.buyer_id, id, pts]);
      await conn.query("INSERT INTO points_logs (user_id, transaction_id, points, type) VALUES (?,?,?, 'earned')", [t.seller_id, id, pts]);
    }
    await conn.query("UPDATE transactions SET status = 'completed' WHERE transaction_id = ?", [id]);
    await notify(conn, t.seller_id, 'order_confirmation', `${req.user.name} confirmed ${t.title}. Order completed.`);
    await stockAlert(conn, { seller_id: t.seller_id, title: t.title, low_stock_level: t.low_stock_level }, t.l_qty, newQty);
    return 'completed';
  });
  res.json({ status });
}));

// ---------- reviews ----------
api.post('/reviews', asyncH(async (req, res) => {
  const transactionId = intVal(req.body.transactionId, 'Request', { min: 1 });
  const rating = intVal(req.body.rating, 'Rating', { min: 1, max: 5 });
  const comment = str(req.body.comment, 'Comment', 1000, { required: false });
  const [[t]] = await pool.query(
    `SELECT t.transaction_id, t.buyer_id, t.status, l.seller_id FROM transactions t
     JOIN listings l ON l.listing_id = t.listing_id WHERE t.transaction_id = ?`, [transactionId]);
  if (!t || t.buyer_id !== req.user.user_id) throw new HttpError(404, 'Request not found.');
  if (t.status !== 'completed') throw bad('You can only rate after the order is completed.');
  try {
    await pool.query('INSERT INTO reviews (transaction_id, reviewer_id, reviewed_user_id, rating, comment) VALUES (?,?,?,?,?)',
      [transactionId, req.user.user_id, t.seller_id, rating, comment]);
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'You already rated this order.');
    throw e;
  }
  res.status(201).json({ ok: true });
}));

// ---------- seller reports ----------
function lastSevenDays(todayStr) {
  const [y, m, d] = todayStr.split('-').map(Number);
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const dt = new Date(Date.UTC(y, m - 1, d - i));
    days.push({ date: dt.toISOString().slice(0, 10), label: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dt.getUTCDay()] });
  }
  return days;
}

api.get('/reports/weekly', isSeller, asyncH(async (req, res) => {
  const [[{ today }]] = await pool.query('SELECT CURDATE() today');
  const days = lastSevenDays(today);
  const [rows] = await pool.query(
    `SELECT DATE(s.sale_date) d, SUM(s.sale_amount) amount, SUM(s.quantity_sold) items
     FROM sales s JOIN listings l ON l.listing_id = s.listing_id
     WHERE l.seller_id = ? AND s.sale_date >= CURDATE() - INTERVAL 6 DAY GROUP BY DATE(s.sale_date)`, [req.user.user_id]);
  const byDay = Object.fromEntries(rows.map((r) => [r.d, r]));
  const series = days.map((d) => ({ label: d.label, amount: byDay[d.date] ? Number(byDay[d.date].amount) : 0, items: byDay[d.date] ? Number(byDay[d.date].items) : 0 }));
  const [best] = await pool.query(
    `SELECT l.title, l.photo icon, SUM(s.sale_amount) amount, SUM(s.quantity_sold) items
     FROM sales s JOIN listings l ON l.listing_id = s.listing_id
     WHERE l.seller_id = ? AND s.sale_date >= CURDATE() - INTERVAL 6 DAY
     GROUP BY l.listing_id, l.title, l.photo ORDER BY amount DESC LIMIT 10`, [req.user.user_id]);
  res.json({
    days: series,
    total: series.reduce((a, d) => a + d.amount, 0),
    items: series.reduce((a, d) => a + d.items, 0),
    best: best.map((b) => ({ title: b.title, icon: b.icon || '🛍️', amount: Number(b.amount), items: Number(b.items) })),
  });
}));

// Demand forecast: moving average of the last 3 days of sales (needs sales on at least 3 different days).
// buildForecast only reads data, so GET /forecasts is safe. POST /forecasts also saves the result.
async function buildForecast(userId) {
  const [[{ today }]] = await pool.query('SELECT CURDATE() today');
  const days = lastSevenDays(today);
  const [listings] = await pool.query(
    "SELECT listing_id, title, photo, quantity FROM listings WHERE seller_id = ? AND status <> 'removed' ORDER BY listing_id", [userId]);
  const [sales] = await pool.query(
    `SELECT s.listing_id, DATE(s.sale_date) d, SUM(s.quantity_sold) q
     FROM sales s JOIN listings l ON l.listing_id = s.listing_id
     WHERE l.seller_id = ? AND s.sale_date >= CURDATE() - INTERVAL 6 DAY GROUP BY s.listing_id, DATE(s.sale_date)`, [userId]);
  const hist = {};
  sales.forEach((r) => { (hist[r.listing_id] = hist[r.listing_id] || {})[r.d] = Number(r.q); });
  return listings.map((l) => {
    const h = days.map((d) => (hist[l.listing_id] && hist[l.listing_id][d.date]) || 0);
    const item = { id: l.listing_id, title: l.title, icon: l.photo || '🛍️', stock: l.quantity, enough: h.filter((x) => x > 0).length >= 3 };
    if (item.enough) {
      const avg = (h[4] + h[5] + h[6]) / 3;
      item.expected = Math.round(avg * 7);
      item.daysLeft = avg > 0 ? Math.round((l.quantity / avg) * 10) / 10 : null;
      item.restock = avg > 0 && l.quantity / avg < 3;
      item.orderMore = item.restock ? Math.max(0, item.expected - l.quantity) : 0;
    }
    return item;
  });
}
api.get('/forecasts', isSeller, asyncH(async (req, res) => {
  res.json(await buildForecast(req.user.user_id));
}));
api.post('/forecasts', isSeller, asyncH(async (req, res) => {
  const out = await buildForecast(req.user.user_id);
  for (const item of out.filter((i) => i.enough)) {
    await pool.query("DELETE FROM forecasts WHERE listing_id = ? AND period = 'next 7 days' AND DATE(date_generated) = CURDATE()", [item.id]);
    await pool.query("INSERT INTO forecasts (listing_id, period, predicted_demand) VALUES (?, 'next 7 days', ?)", [item.id, item.expected]);
  }
  res.status(201).json(out);
}));

// ---------- notifications and points ----------
api.get('/notifications', asyncH(async (req, res) => {
  const [rows] = await pool.query(
    'SELECT notification_id id, type, message, is_read, date_sent date FROM notifications WHERE user_id = ? ORDER BY notification_id DESC LIMIT 30', [req.user.user_id]);
  res.json(rows.map((r) => ({ id: r.id, type: r.type, message: r.message, read: !!r.is_read, date: r.date })));
}));
api.patch('/notifications', asyncH(async (req, res) => {
  if (req.body.read !== true) throw bad('Send { "read": true } to mark your notifications as read.');
  await pool.query('UPDATE notifications SET is_read = TRUE WHERE user_id = ?', [req.user.user_id]);
  res.json({ ok: true });
}));

api.get('/points', asyncH(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT p.points_id id, p.points, p.type, p.date, t.type tx_type, l.title
     FROM points_logs p
     LEFT JOIN transactions t ON t.transaction_id = p.transaction_id
     LEFT JOIN listings l ON l.listing_id = t.listing_id
     WHERE p.user_id = ? ORDER BY p.points_id DESC LIMIT 30`, [req.user.user_id]);
  res.json(rows.map((r) => ({
    id: r.id, date: r.date, points: r.type === 'spent' ? -r.points : r.points,
    label: r.title ? `${r.tx_type === 'swap' ? 'Swap' : 'Purchase'}: ${r.title}` : (r.type === 'spent' ? 'Points used' : 'Bonus points'),
  })));
}));

// ---------- savings circles ----------
api.get('/circles', asyncH(async (req, res) => {
  const uid = req.user.user_id;
  const [rows] = await pool.query(
    `SELECT c.circle_id id, c.circle_name name, c.contribution_amount amount, c.frequency, c.status,
            (SELECT COUNT(*) FROM circle_members m WHERE m.circle_id = c.circle_id) members,
            (SELECT m.member_id FROM circle_members m WHERE m.circle_id = c.circle_id AND m.user_id = ?) my_member_id,
            (SELECT COUNT(*) FROM contributions x JOIN circle_members m ON m.member_id = x.member_id
              WHERE m.circle_id = c.circle_id AND m.user_id = ?) my_paid
     FROM savings_circles c WHERE c.status <> 'closed' ORDER BY c.circle_id`, [uid, uid, ]);
  const [[done]] = await pool.query(
    `SELECT COUNT(*) n FROM transactions t JOIN listings l ON l.listing_id = t.listing_id
     WHERE t.status = 'completed' AND (t.buyer_id = ? OR l.seller_id = ?)`, [uid, uid]);
  const [[paid]] = await pool.query(
    `SELECT COUNT(*) n FROM contributions x JOIN circle_members m ON m.member_id = x.member_id WHERE m.user_id = ?`, [uid]);
  const score = Math.min(100, 30 + done.n * 10 + paid.n * 10);
  res.json({
    credit: { score, completed: done.n, contributions: paid.n },
    circles: rows.map((c) => ({ id: c.id, name: c.name, amount: Number(c.amount), frequency: c.frequency, members: c.members, joined: c.my_member_id !== null, paid: c.my_paid })),
  });
}));

api.post('/circles', asyncH(async (req, res) => {
  const name = str(req.body.name, 'Circle name', 100);
  const amount = moneyVal(req.body.amount, 'Contribution amount');
  if (!(amount > 0)) throw bad('Contribution amount must be more than 0.');
  const frequency = req.body.frequency;
  if (!['weekly', 'biweekly', 'monthly'].includes(frequency)) throw bad('Choose weekly, biweekly, or monthly.');
  const id = await withTx(async (conn) => {
    const [r] = await conn.query('INSERT INTO savings_circles (created_by, circle_name, contribution_amount, frequency) VALUES (?,?,?,?)', [req.user.user_id, name, amount, frequency]);
    await conn.query('INSERT INTO circle_members (circle_id, user_id) VALUES (?,?)', [r.insertId, req.user.user_id]);
    return r.insertId;
  });
  res.location(`/api/v1/circles/${id}`).status(201).json({ id });
}));

api.post('/circles/:id/members', asyncH(async (req, res) => {
  const id = paramId(req.params.id);
  const [[c]] = await pool.query("SELECT circle_id FROM savings_circles WHERE circle_id = ? AND status <> 'closed'", [id]);
  if (!c) throw new HttpError(404, 'Circle not found.');
  try { await pool.query('INSERT INTO circle_members (circle_id, user_id) VALUES (?,?)', [id, req.user.user_id]); }
  catch (e) { if (e.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'You already joined this circle.'); throw e; }
  res.status(201).json({ ok: true });
}));

// Records a contribution only. No real money moves in this prototype.
api.post('/circles/:id/contributions', asyncH(async (req, res) => {
  const id = paramId(req.params.id);
  const [[m]] = await pool.query(
    `SELECT m.member_id, c.contribution_amount FROM circle_members m JOIN savings_circles c ON c.circle_id = m.circle_id
     WHERE m.circle_id = ? AND m.user_id = ? AND c.status <> 'closed'`, [id, req.user.user_id]);
  if (!m) throw new HttpError(404, 'Join the circle first.');
  await pool.query('INSERT INTO contributions (member_id, amount) VALUES (?,?)', [m.member_id, m.contribution_amount]);
  res.status(201).json({ ok: true });
}));

// ---------- admin ----------
api.get('/admin/listings', isAdmin, asyncH(async (req, res) => {
  const [rows] = await pool.query(`${LISTING_SQL} ORDER BY l.listing_id DESC LIMIT 200`);
  res.json(rows.map(shapeListing));
}));
api.patch('/admin/listings/:id', isAdmin, asyncH(async (req, res) => {
  const id = paramId(req.params.id);
  const status = req.body.status;
  if (!['active', 'removed'].includes(status)) throw bad('Status must be active or removed.');
  const [r] = await pool.query(
    'UPDATE listings SET status = IF(? = ?, IF(quantity > 0, ?, ?), ?) WHERE listing_id = ?',
    [status, 'active', 'active', 'sold_out', 'removed', id]);
  if (r.affectedRows === 0) throw new HttpError(404, 'Listing not found.');
  res.json({ ok: true });
}));
api.get('/admin/users', isAdmin, asyncH(async (req, res) => {
  const [rows] = await pool.query('SELECT user_id id, name, email, role, area, is_active FROM users ORDER BY user_id');
  res.json(rows.map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, area: u.area, active: !!u.is_active })));
}));
api.patch('/admin/users/:id', isAdmin, asyncH(async (req, res) => {
  const id = paramId(req.params.id);
  if (typeof req.body.active !== 'boolean') throw bad('active must be true or false.');
  const [[u]] = await pool.query('SELECT role FROM users WHERE user_id = ?', [id]);
  if (!u) throw new HttpError(404, 'User not found.');
  if (u.role === 'admin') throw bad('Admin accounts cannot be deactivated here.');
  await pool.query('UPDATE users SET is_active = ? WHERE user_id = ?', [req.body.active, id]);
  res.json({ ok: true });
}));

// ---------- errors ----------
api.use((req, res) => res.status(404).json({ error: 'Not found.' }));
app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' });
  if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'That already exists.' });
  if (err.errno === 4025 || err.code === 'ER_CHECK_CONSTRAINT_VIOLATED') return res.status(400).json({ error: 'One of the values is not allowed.' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on the server.' });
});

if (require.main === module) {
  app.listen(PORT, () => console.log(`LocalLoop running at http://localhost:${PORT}`));
}
module.exports = app;
