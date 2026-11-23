-- ============================================================
-- LocalLoop - Physical Database
-- DBMS: MySQL (works on MySQL 8.x / MariaDB 10.x)
-- SIA101 Deliverable 7 (v2: adds users.is_active and listings.points_price)
-- ============================================================

DROP DATABASE IF EXISTS localloop;
CREATE DATABASE localloop CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE localloop;

-- ------------------------------------------------------------
-- 1. USERS
-- ------------------------------------------------------------
CREATE TABLE users (
    user_id        INT AUTO_INCREMENT PRIMARY KEY,
    name           VARCHAR(100) NOT NULL,
    email          VARCHAR(100) NOT NULL UNIQUE,
    password       VARCHAR(255) NOT NULL,              -- stored as a hash, never plain text
    role           ENUM('buyer','seller','both','admin') NOT NULL DEFAULT 'buyer',
    area           VARCHAR(100),
    points_balance INT NOT NULL DEFAULT 0,
    is_active      BOOLEAN NOT NULL DEFAULT TRUE,      -- admin can deactivate an account
    CONSTRAINT chk_users_points CHECK (points_balance >= 0)
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 2. CATEGORIES
-- ------------------------------------------------------------
CREATE TABLE categories (
    category_id    INT AUTO_INCREMENT PRIMARY KEY,
    category_name  VARCHAR(50) NOT NULL UNIQUE
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 3. LISTINGS
-- ------------------------------------------------------------
CREATE TABLE listings (
    listing_id       INT AUTO_INCREMENT PRIMARY KEY,
    seller_id        INT NOT NULL,
    category_id      INT NOT NULL,
    title            VARCHAR(150) NOT NULL,
    description      TEXT,
    listing_type     ENUM('product','service','surplus') NOT NULL,
    price            DECIMAL(10,2) NOT NULL,
    discount_price   DECIMAL(10,2) NULL,
    points_price     INT NULL,                         -- price in LoopPoints (for swaps), optional
    quantity         INT NOT NULL DEFAULT 0,
    low_stock_level  INT NOT NULL DEFAULT 5,
    photo            VARCHAR(255),                     -- icon (emoji) or image path
    status           ENUM('active','sold_out','removed') NOT NULL DEFAULT 'active',
    CONSTRAINT fk_listings_seller   FOREIGN KEY (seller_id)   REFERENCES users(user_id),
    CONSTRAINT fk_listings_category FOREIGN KEY (category_id) REFERENCES categories(category_id),
    CONSTRAINT chk_listings_price    CHECK (price >= 0),
    CONSTRAINT chk_listings_discount CHECK (discount_price IS NULL OR (discount_price >= 0 AND discount_price <= price)),
    CONSTRAINT chk_listings_qty      CHECK (quantity >= 0),
    CONSTRAINT chk_listings_points   CHECK (points_price IS NULL OR points_price > 0),
    INDEX idx_listings_status (status)
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 4. TRANSACTIONS
-- ------------------------------------------------------------
CREATE TABLE transactions (
    transaction_id INT AUTO_INCREMENT PRIMARY KEY,
    buyer_id       INT NOT NULL,
    listing_id     INT NOT NULL,
    type           ENUM('purchase','swap') NOT NULL,
    quantity       INT NOT NULL DEFAULT 1,
    total_amount   DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    status         ENUM('pending','accepted','declined','completed','cancelled') NOT NULL DEFAULT 'pending',
    date_created   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_transactions_buyer   FOREIGN KEY (buyer_id)   REFERENCES users(user_id),
    CONSTRAINT fk_transactions_listing FOREIGN KEY (listing_id) REFERENCES listings(listing_id),
    CONSTRAINT chk_transactions_qty    CHECK (quantity > 0),
    CONSTRAINT chk_transactions_total  CHECK (total_amount >= 0),
    INDEX idx_transactions_status (status)
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 5. PAYMENTS  (a transaction has at most one payment)
-- ------------------------------------------------------------
CREATE TABLE payments (
    payment_id      INT AUTO_INCREMENT PRIMARY KEY,
    transaction_id  INT NOT NULL UNIQUE,
    method          ENUM('gcash','cash_on_pickup') NOT NULL,
    amount          DECIMAL(10,2) NOT NULL,
    payment_status  ENUM('unpaid','paid','failed') NOT NULL DEFAULT 'unpaid',
    paid_date       DATETIME NULL,
    CONSTRAINT fk_payments_transaction FOREIGN KEY (transaction_id) REFERENCES transactions(transaction_id),
    CONSTRAINT chk_payments_amount CHECK (amount >= 0)
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 6. POINTS_LOGS
-- ------------------------------------------------------------
CREATE TABLE points_logs (
    points_id       INT AUTO_INCREMENT PRIMARY KEY,
    user_id         INT NOT NULL,
    transaction_id  INT NULL,
    points          INT NOT NULL,
    type            ENUM('earned','spent') NOT NULL,
    `date`          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_points_user        FOREIGN KEY (user_id)        REFERENCES users(user_id),
    CONSTRAINT fk_points_transaction FOREIGN KEY (transaction_id) REFERENCES transactions(transaction_id),
    CONSTRAINT chk_points_value CHECK (points > 0),
    INDEX idx_points_user (user_id)
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 7. REVIEWS
-- ------------------------------------------------------------
CREATE TABLE reviews (
    review_id         INT AUTO_INCREMENT PRIMARY KEY,
    transaction_id    INT NOT NULL,
    reviewer_id       INT NOT NULL,
    reviewed_user_id  INT NOT NULL,
    rating            TINYINT NOT NULL,
    comment           TEXT,
    `date`            DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_reviews_transaction FOREIGN KEY (transaction_id)   REFERENCES transactions(transaction_id),
    CONSTRAINT fk_reviews_reviewer    FOREIGN KEY (reviewer_id)      REFERENCES users(user_id),
    CONSTRAINT fk_reviews_reviewed    FOREIGN KEY (reviewed_user_id) REFERENCES users(user_id),
    CONSTRAINT chk_reviews_rating CHECK (rating BETWEEN 1 AND 5),
    CONSTRAINT chk_reviews_diff   CHECK (reviewer_id <> reviewed_user_id),
    UNIQUE KEY uq_review_once (transaction_id, reviewer_id)
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 8. SALES  (POS records)
-- ------------------------------------------------------------
CREATE TABLE sales (
    sale_id        INT AUTO_INCREMENT PRIMARY KEY,
    listing_id     INT NOT NULL,
    quantity_sold  INT NOT NULL,
    sale_amount    DECIMAL(10,2) NOT NULL,
    sale_date      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_sales_listing FOREIGN KEY (listing_id) REFERENCES listings(listing_id),
    CONSTRAINT chk_sales_qty    CHECK (quantity_sold > 0),
    CONSTRAINT chk_sales_amount CHECK (sale_amount >= 0),
    INDEX idx_sales_date (sale_date)
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 9. FORECASTS  (AI demand forecasting results)
-- ------------------------------------------------------------
CREATE TABLE forecasts (
    forecast_id       INT AUTO_INCREMENT PRIMARY KEY,
    listing_id        INT NOT NULL,
    period            VARCHAR(30) NOT NULL,             -- e.g. 'next week', '2026-11'
    predicted_demand  INT NOT NULL,
    date_generated    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_forecasts_listing FOREIGN KEY (listing_id) REFERENCES listings(listing_id),
    CONSTRAINT chk_forecasts_demand CHECK (predicted_demand >= 0)
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 10. NOTIFICATIONS
-- ------------------------------------------------------------
CREATE TABLE notifications (
    notification_id  INT AUTO_INCREMENT PRIMARY KEY,
    user_id          INT NOT NULL,
    type             ENUM('purchase_request','order_confirmation','low_stock','other') NOT NULL DEFAULT 'other',
    message          VARCHAR(255) NOT NULL,
    is_read          BOOLEAN NOT NULL DEFAULT FALSE,
    date_sent        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_notifications_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
    INDEX idx_notifications_user_read (user_id, is_read)
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 11. SAVINGS_CIRCLES
-- ------------------------------------------------------------
CREATE TABLE savings_circles (
    circle_id            INT AUTO_INCREMENT PRIMARY KEY,
    created_by           INT NOT NULL,
    circle_name          VARCHAR(100) NOT NULL,
    contribution_amount  DECIMAL(10,2) NOT NULL,
    frequency            ENUM('weekly','biweekly','monthly') NOT NULL DEFAULT 'monthly',
    status               ENUM('open','active','closed') NOT NULL DEFAULT 'open',
    CONSTRAINT fk_circles_creator FOREIGN KEY (created_by) REFERENCES users(user_id),
    CONSTRAINT chk_circles_amount CHECK (contribution_amount > 0)
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 12. CIRCLE_MEMBERS  (links users and savings circles: many-to-many)
-- ------------------------------------------------------------
CREATE TABLE circle_members (
    member_id    INT AUTO_INCREMENT PRIMARY KEY,
    circle_id    INT NOT NULL,
    user_id      INT NOT NULL,
    joined_date  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_members_circle FOREIGN KEY (circle_id) REFERENCES savings_circles(circle_id) ON DELETE CASCADE,
    CONSTRAINT fk_members_user   FOREIGN KEY (user_id)   REFERENCES users(user_id),
    UNIQUE KEY uq_member_once (circle_id, user_id)
) ENGINE=InnoDB;

-- ------------------------------------------------------------
-- 13. CONTRIBUTIONS
-- ------------------------------------------------------------
CREATE TABLE contributions (
    contribution_id  INT AUTO_INCREMENT PRIMARY KEY,
    member_id        INT NOT NULL,
    amount           DECIMAL(10,2) NOT NULL,
    date_paid        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_contrib_member FOREIGN KEY (member_id) REFERENCES circle_members(member_id) ON DELETE CASCADE,
    CONSTRAINT chk_contrib_amount CHECK (amount > 0)
) ENGINE=InnoDB;
