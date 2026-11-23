# LocalLoop

Community marketplace and simple business toolkit for small local sellers (SIA101 project).

- Front end: one HTML page (`public/index.html`), your original prototype design, now connected to the server
- Back end: Node.js + Express (`server.js`)
- Database: MySQL (`database/schema.sql`)

## How to run it

1. Install **Node.js 18 or newer** and **MySQL** (or XAMPP, then start MySQL in the XAMPP control panel).
2. Create the database. In a terminal, from this folder:
   ```
   mysql -u root -p < database/schema.sql
   ```
   (With XAMPP you can instead open phpMyAdmin, click Import, and choose `database/schema.sql`.)
3. Copy `.env.example` to `.env`, then open `.env` and set `DB_USER` and `DB_PASSWORD` to your MySQL login.
4. Install and fill with demo data:
   ```
   npm install
   npm run seed
   ```
5. Start the app, then open http://localhost:3000
   ```
   npm start
   ```

To start over with fresh demo data, run step 2 again and then `npm run seed`.

## Demo accounts

All demo accounts use the password `password123`.

| Email | What it is |
|---|---|
| francis@example.com | Shop owner (buyer and seller). Has stock, 7 days of sales, forecast, 120 LoopPoints |
| juan@example.com | Buyer with 50 LoopPoints |
| rosa@example.com, joan@example.com, ... | Other sellers in the market |
| admin@example.com | Admin (moderation view in the Me tab) |

To try a full order, log in as juan, request an item from Aling Rosa, then log in as rosa (another browser or a private window) to accept it. Go back to juan to confirm pickup and rate.

## What each screen does

| Tab | Requirements covered |
|---|---|
| Login / Create account | FR-01 |
| Market (search, filters, listing sheet) | FR-03, FR-04, FR-05, FR-09 |
| Requests (accept, decline, cancel, confirm pickup, rate) | FR-05, FR-06, FR-10, FR-11 |
| My shop: Stock and sales (post, edit, remove, sale price, record sale, restock) | FR-02, FR-03, FR-07, FR-08 |
| My shop: Weekly report (with charts) | FR-13 |
| My shop: AI forecast (with chart) | FR-14 |
| Circles | FR-15 |
| Me (points history, notifications, admin moderation) | FR-06, FR-11, FR-12 |

## What is simulated (be ready to say this in your defense)

- **GCash is not connected.** The app records that the buyer chose GCash or cash on pickup and marks the payment as paid when the buyer confirms pickup. No money moves. Connecting a real gateway (PayMongo or GCash) is a later step.
- **The "AI" forecast is a moving average** of the last 3 days of sales. It needs sales on at least 3 different days. It is simple on purpose, and the results are saved to the `forecasts` table.
- **Savings circles only record contributions.** There are no real loans or interest. Credit readiness is a score: 30 + 10 per completed order + 10 per contribution, up to 100.
- **Notifications are in the app only** (the Me tab). There are no push notifications yet.
- **Listing icons are emoji** stored in the `photo` column. There is no image upload.
- **Buyers earn 10 LoopPoints** for each completed purchase. Swaps move the listing's LoopPoints price from buyer to seller.

## Database changes from Deliverable 7

Two columns were added so the screens and the database match:

- `listings.points_price` (INT, optional): the price in LoopPoints for swaps
- `users.is_active` (BOOLEAN, default true): lets the admin deactivate an account

Update your ERD (Deliverable 6) and data dictionary (Deliverable 7) to include them.

## Security notes

- Passwords are hashed with bcrypt, and logins use signed tokens (JWT) that last 7 days.
- All database queries use placeholders, so typed text cannot change the SQL.
- Text shown on screen is escaped, so a title like `<script>` is shown as plain text.
- Set your own `JWT_SECRET` in `.env` before showing this to anyone outside the class.

## Working as a group (Git and GitHub)

See `CONTRIBUTING.md` for the branch names, commit messages and the steps for sending your work to the group. In short: never commit to `main` directly, work on a `feature/...` branch, run the tests, and open a Pull Request.

## Third-party component (Deliverable 10)

LocalLoop uses **Chart.js v4.6.1** (MIT license) to draw its data visualizations:

| Chart | Screen | Data from |
|---|---|---|
| Bar chart: sales for each of the last 7 days | My shop > Weekly report | GET /api/report |
| Doughnut chart: share of sales by item | My shop > Weekly report | GET /api/report |
| Horizontal bar chart: stock now vs expected sales | My shop > AI forecast | GET /api/forecast |

- The library file is kept in `public/vendor/chart.umd.js` (with its license), so charts work without internet.
- Only the `LLChart` adapter in `public/index.html` talks to Chart.js. The rest of the app calls `LLChart.draw(...)`. To replace the library, change only that adapter.
- If the file cannot load, the weekly report falls back to simple bars and the app keeps working.
- To update the library, download a new `chart.umd.js` from the Chart.js project, replace the file, and run the tests.

## Tests

With a freshly seeded database (run `database/schema.sql`, then `npm run seed`; repeat before each test run):

```
npm test           # 114 checks on the API, including the REST rules
npm run test:ui    # 24 checks on the page and the charts (needs Node 20 or newer)
npm run test:e2e   # 46 checks that use the real page to demonstrate FR-01 to FR-15 (needs Node 20 or newer)
```

The page tests open the page in a simulated browser. Set `SAVE_CHARTS=charts` before `npm run test:ui` if you also want the drawn charts saved as PNG images.

## API summary (RESTful, version 1)

Base URL: `/api/v1`. Data is sent and received as JSON. Everything except `POST /users` and `POST /sessions` needs the header `Authorization: Bearer <token>`.

| Resource | Requests | Notes |
|---|---|---|
| Users and sessions | `POST /users` (register), `POST /sessions` (log in), `GET /me`, `PATCH /me` | `PATCH /me {role:"both"}` opens a shop |
| Categories | `GET /categories` | |
| Listings | `GET /listings`, `GET /listings?seller=me`, `GET /listings/:id`, `POST /listings`, `PUT /listings/:id`, `DELETE /listings/:id` | `POST` returns 201 and a `Location` header; `DELETE` returns 204 |
| Sales (POS) and stock | `POST /listings/:id/sales`, `PATCH /listings/:id/stock {change}` | |
| Transactions | `GET /transactions`, `GET /transactions/:id`, `POST /transactions`, `PATCH /transactions/:id {status}` | status: accepted, declined, cancelled, completed |
| Reviews | `POST /reviews` | |
| Reports and forecasts | `GET /reports/weekly`, `GET /forecasts`, `POST /forecasts` | `GET` only reads; `POST` also saves the forecast |
| Notifications and points | `GET /notifications`, `PATCH /notifications {read:true}`, `GET /points` | |
| Savings circles | `GET /circles`, `POST /circles`, `POST /circles/:id/members`, `POST /circles/:id/contributions` | |
| Admin | `GET /admin/listings`, `PATCH /admin/listings/:id`, `GET /admin/users`, `PATCH /admin/users/:id` | admin role only |

Status codes used: 200 OK, 201 Created, 204 No Content, 304 Not Modified, 400 Bad Request, 401 Unauthorized, 403 Forbidden, 404 Not Found, 409 Conflict, 500 Server Error. Errors always look like `{ "error": "message" }`.
