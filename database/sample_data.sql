-- ============================================================
-- LocalLoop - Sample Data and Test Queries
-- Run this AFTER localloop_schema.sql
-- ============================================================
USE localloop;

INSERT INTO categories (category_name) VALUES
('Food'), ('Tutoring'), ('Repair Services'), ('Groceries');

-- passwords below are placeholders; the real app must store hashed passwords
INSERT INTO users (name, email, password, role, area, points_balance) VALUES
('Maria Santos',  'maria@example.com',  'hash_placeholder_1', 'seller', 'Lapu-Lapu City', 20),
('Juan Dela Cruz','juan@example.com',   'hash_placeholder_2', 'buyer',  'Lapu-Lapu City', 50),
('Ana Reyes',     'ana@example.com',    'hash_placeholder_3', 'both',   'Mandaue City',   10),
('Admin',         'admin@example.com',  'hash_placeholder_4', 'admin',  'Cebu City',      0);

INSERT INTO listings (seller_id, category_id, title, description, listing_type, price, discount_price, quantity, low_stock_level) VALUES
(1, 1, 'Pandesal (dozen)',      'Fresh baked pandesal',          'product', 40.00, NULL,  30, 10),
(1, 1, 'Leftover Cakes',        'Surplus cakes, end of day',     'surplus', 120.00, 70.00, 5,  2),
(3, 2, 'Math Tutoring (1 hr)',  'Grade 7-10 math tutoring',      'service', 200.00, NULL,  10, 1),
(3, 4, 'Canned Sardines',       'Sari-sari store stock',         'product', 25.00, NULL,  4,   5);

INSERT INTO transactions (buyer_id, listing_id, type, quantity, total_amount, status) VALUES
(2, 1, 'purchase', 2, 80.00,  'completed'),
(2, 2, 'purchase', 1, 70.00,  'completed'),
(1, 3, 'swap',     1, 0.00,   'completed');

INSERT INTO payments (transaction_id, method, amount, payment_status, paid_date) VALUES
(1, 'gcash',          80.00, 'paid', NOW()),
(2, 'cash_on_pickup', 70.00, 'paid', NOW());

INSERT INTO points_logs (user_id, transaction_id, points, type) VALUES
(1, 3, 10, 'spent'),
(3, 3, 10, 'earned');

INSERT INTO reviews (transaction_id, reviewer_id, reviewed_user_id, rating, comment) VALUES
(1, 2, 1, 5, 'Fresh and on time!'),
(2, 2, 1, 4, 'Good cake, a bit small.');

INSERT INTO sales (listing_id, quantity_sold, sale_amount) VALUES
(1, 2, 80.00), (1, 5, 200.00), (2, 1, 70.00), (4, 3, 75.00);

INSERT INTO forecasts (listing_id, period, predicted_demand) VALUES
(1, 'next week', 18), (4, 'next week', 6);

INSERT INTO notifications (user_id, type, message) VALUES
(3, 'low_stock', 'Canned Sardines is running low (4 left).'),
(1, 'order_confirmation', 'Your pandesal order was confirmed.');

INSERT INTO savings_circles (created_by, circle_name, contribution_amount, frequency) VALUES
(1, 'Barangay Sellers Savings', 100.00, 'weekly');

INSERT INTO circle_members (circle_id, user_id) VALUES (1, 1), (1, 3);

INSERT INTO contributions (member_id, amount) VALUES (1, 100.00), (2, 100.00);

-- ------------------------------------------------------------
-- Test queries
-- ------------------------------------------------------------

-- 1. Marketplace feed: active listings with seller and category (FR-04)
SELECT l.title, c.category_name, u.name AS seller, l.price, l.discount_price
FROM listings l
JOIN users u      ON l.seller_id = u.user_id
JOIN categories c ON l.category_id = c.category_id
WHERE l.status = 'active';

-- 2. Low-stock warning (FR-08)
SELECT title, quantity, low_stock_level
FROM listings
WHERE quantity <= low_stock_level;

-- 3. Sales summary per listing (FR-13)
SELECT l.title, SUM(s.quantity_sold) AS total_sold, SUM(s.sale_amount) AS total_sales
FROM sales s JOIN listings l ON s.listing_id = l.listing_id
GROUP BY l.listing_id, l.title;

-- 4. Average rating of each user (FR-10)
SELECT u.name, ROUND(AVG(r.rating),1) AS avg_rating, COUNT(*) AS reviews
FROM reviews r JOIN users u ON r.reviewed_user_id = u.user_id
GROUP BY u.user_id, u.name;
