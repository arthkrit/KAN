# KAN Database Schema Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the approved schema into versioned PostgreSQL migrations plus seed data, with tests that prove every constraint the API will rely on.

**Architecture:** A new `server/` folder (the future API lives here too). Plain `.sql` migration files applied in filename order by a ~50-line Node runner that records applied files in `schema_migrations`. Tests use `node:test`; each test file gets a throw-away database created from a local Postgres 16 container.

**Tech Stack:** Node 20+ (ESM), `pg` 8.x, PostgreSQL 16 (Docker), `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-03-kan-db-schema-design.md` — the DDL there is the source of truth; copy table/column/constraint definitions from it verbatim unless this plan says otherwise.

## Global Constraints

- Money columns are `int` satang, named `*_satang`.
- Status values exactly: orders `pending_payment, paid, packing, shipped, delivered, cancelled, refunded`; payments `pending, succeeded, failed, expired, refunded`; users.role `customer, admin`; products.roast_level `light, medium, dark`.
- Seed: 3 products `KAN-LR-250 / KAN-MR-250 / KAN-DR-250`, 250 g, `39000` satang; bundle `3-pack`, `pick_count 3`, `allow_duplicates true`, `105000` satang, all 3 products as options.
- Connection string comes from `DATABASE_URL`; tests use `TEST_DATABASE_URL` (admin connection to the `postgres` DB) and default to `postgres://kan:kan@localhost:5433/postgres`.
- No ORM. No other runtime dependency than `pg`.
- **Deviation from spec DDL (Claude's call, strengthens it):** a child line must belong to the same cart/order as its parent. Enforce with `unique (cart_id, id)` + `foreign key (cart_id, parent_item_id) references cart_items (cart_id, id) on delete cascade` (same shape for `order_items` with `order_id`), replacing the single-column `parent_item_id` FK.

## Review Focus

1. A bundle child line pointing at a parent in **another** cart/order — must be rejected (composite FK above). Tests in Tasks 4 and 5.
2. Thai text (names, ตำบล/อำเภอ, notes) must round-trip unchanged. Test in Task 2.
3. Running `migrate` twice, or after adding one new file, applies only the new file. Test in Task 1.
4. `updated_at` actually moves on UPDATE for every table that has it. Test in Task 2 (users) and Task 5 (orders).
5. Deleting a user who has orders must fail (orders keep history); deleting a user with only addresses/sessions/cart must succeed. Test in Task 5.

---

### Task 1: Project scaffold, local Postgres, migration runner

**Files:**
- Create: `server/package.json`, `server/docker-compose.yml`, `server/.env.example`, `server/.gitignore`
- Create: `server/db/migrate.js`, `server/db/cli.js`
- Create: `server/test/helpers/testDb.js`
- Test: `server/test/migrate.test.js`

**Interfaces:**
- Produces:
  - `migrate(client: pg.Client, dir = <server/db/migrations>): Promise<string[]>` — creates `schema_migrations(filename text primary key, applied_at timestamptz default now())` if missing, applies each unapplied `*.sql` in lexical order, each inside its own transaction, returns filenames applied this run.
  - `withTestDb(fn: (client: pg.Client) => Promise<void>, { migrations = true, seed = false } = {}): Promise<void>` — creates database `kan_test_<random hex>`, connects, runs `migrate` (and `seed` once Task 3 exists) when asked, calls `fn`, always disconnects and `drop database … with (force)`.
  - npm scripts: `db:up` (`docker compose up -d`), `db:migrate` (`node db/cli.js migrate`), `db:seed` (`node db/cli.js seed`), `test` (`node --test`).

- [ ] **Step 1:** `git init` at `KAN/` (the folder is not a repo yet); create `package.json` (`"type": "module"`, dep `pg@^8`), `docker-compose.yml` (`postgres:16`, user/password/db `kan`, host port `5433`), `.env.example` with `DATABASE_URL=postgres://kan:kan@localhost:5433/kan`, `.gitignore` with `node_modules` and `.env`. Run `npm install` and `npm run db:up`; `docker compose ps` shows the container healthy.
- [ ] **Step 2: Write the failing test** `server/test/migrate.test.js`:
  - `applies files in order and records them`: temp dir with `001_a.sql` (`create table a(id int)`) and `002_b.sql` (`create table b(id int)`) → returns `['001_a.sql','002_b.sql']`; both tables exist.
  - `second run applies nothing`: run again → `[]`.
  - `only new file applied`: add `003_c.sql` → returns `['003_c.sql']`.
  - `failed file rolls back and is not recorded`: `004_bad.sql` = `create table d(id int); select 1/0;` → rejects; table `d` does not exist; `004_bad.sql` not in `schema_migrations`.
  (Use `withTestDb(fn, { migrations: false })`.)
- [ ] **Step 3:** Run `npm test` → FAIL (`migrate` not found).
- [ ] **Step 4:** Implement `migrate`, `withTestDb`, and `cli.js` (reads `DATABASE_URL`, commands `migrate` | `seed`).
- [ ] **Step 5:** Run `npm test` → 4 passing.
- [ ] **Step 6:** Commit `chore: scaffold server db tooling and migration runner`.

### Task 2: Identity tables — `001_identity.sql`

**Files:**
- Create: `server/db/migrations/001_identity.sql` — `citext` extension, `set_updated_at()` function, `users`, `sessions`, `addresses` + their indexes + `updated_at` triggers for `users`, `addresses` (verbatim from spec; triggers created per table in each migration instead of the spec's single `do $$` loop).
- Test: `server/test/identity.test.js`

**Interfaces:**
- Consumes: `withTestDb`, `migrate` (Task 1).
- Produces: tables `users`, `sessions`, `addresses`; function `set_updated_at()` used by later migrations.

- [ ] **Step 1: Write the failing tests:**
  - `duplicate line_user_id rejected` → error code `23505`.
  - `role must be customer or admin` (`'owner'`) → `23514`.
  - `second default address for same user rejected` → `23505`; a second default for a *different* user succeeds.
  - `postal_code must be 5 digits` (`'1234'`, `'1234a'`) → `23514`.
  - `thai text round-trips`: insert address with `subdistrict 'ช้างคลาน'`, `district 'เมืองเชียงใหม่'`, `province 'เชียงใหม่'` → selected values identical.
  - `updated_at moves on update`: insert user, `update users set display_name='x'` → `updated_at > created_at` (sleep 10 ms or compare with `clock_timestamp()`).
  - `deleting user cascades sessions and addresses` → both counts 0.
  - `session token_hash unique` → `23505`.
- [ ] **Step 2:** `npm test` → new tests FAIL (relation "users" does not exist).
- [ ] **Step 3:** Write `001_identity.sql`.
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `feat(db): users, sessions, addresses`.

### Task 3: Catalog tables + seed — `002_catalog.sql`, `seed.sql`

**Files:**
- Create: `server/db/migrations/002_catalog.sql` — `products`, `bundles`, `bundle_options` + `updated_at` triggers (verbatim from spec).
- Create: `server/db/seed.sql` — the spec's seed block, made re-runnable with `on conflict (sku) do nothing` / `on conflict (slug) do nothing` / `on conflict do nothing`.
- Create: `server/db/seed.js` exporting `seed(client: pg.Client): Promise<void>`; wire into `cli.js seed` and `withTestDb(..., { seed: true })`.
- Test: `server/test/catalog.test.js`

**Interfaces:**
- Consumes: Task 1–2.
- Produces: `seed(client)`; seeded rows identified by sku `KAN-LR-250`, `KAN-MR-250`, `KAN-DR-250` and bundle slug `3-pack`.

- [ ] **Step 1: Write the failing tests:**
  - `seed creates 3 products at 39000 satang, 250 g` — ordered by `sort_order`: names `Light Roast, Medium Roast, Dark Roast`, roast levels `light, medium, dark`.
  - `seed creates 3-pack at 105000 with 3 options`.
  - `seed is idempotent` — run `seed` twice → still 3 products, 1 bundle, 3 options.
  - `negative price rejected` → `23514`; `roast_level 'extra'` → `23514`; `stock_qty -1` → `23514`; `pick_count 1` → `23514`.
  - `product used as bundle option cannot be deleted` → `23503`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Write migration, seed SQL, `seed.js`.
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `feat(db): products, bundles, seed data`.

### Task 4: Cart tables — `003_cart.sql`

**Files:**
- Create: `server/db/migrations/003_cart.sql` — `carts`, `cart_items` per spec, with the composite same-cart parent FK from Global Constraints; `updated_at` triggers.
- Test: `server/test/cart.test.js`

**Interfaces:**
- Consumes: Tasks 1–3 (use `withTestDb(fn, { seed: true })`).
- Produces: tables `carts`, `cart_items`.

- [ ] **Step 1: Write the failing tests:**
  - `one cart per user` → second cart for same user `23505`.
  - `top-level line needs exactly one of product/bundle` — both null → `23514`; both set → `23514`.
  - `3-pack stored as bundle line with child picks` — bundle line qty 1 + children (light qty 2, dark qty 1) inserts OK.
  - `child line cannot carry bundle_id` → `23514`.
  - `child cannot point to a parent in another cart` → `23503`.
  - `deleting bundle line deletes its children` → child count 0.
  - `qty 0 rejected` → `23514`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Write `003_cart.sql`.
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `feat(db): carts and cart items`.

### Task 5: Orders, payments, history — `004_orders.sql`

**Files:**
- Create: `server/db/migrations/004_orders.sql` — `orders`, `order_items` (composite same-order parent FK), `payments`, `order_status_history` + indexes + `updated_at` triggers for `orders`, `payments` (verbatim from spec otherwise).
- Test: `server/test/orders.test.js` with a local helper `insertOrder(client, overrides)` that fills a valid order (Thai shipping fields, `subtotal 105000, shipping 5000, total 110000`).

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces: tables `orders`, `order_items`, `payments`, `order_status_history`.

- [ ] **Step 1: Write the failing tests:**
  - `total must equal subtotal - discount + shipping` (`total 100000` with values above) → `23514`.
  - `unknown status rejected` (`'lost'`) → `23514`.
  - `order_no unique` → `23505`.
  - `line_total must equal unit_price * qty` → `23514`; 3-pack line `105000 × 1` + three `0`-priced children inserts OK.
  - `child cannot point to a parent in another order` → `23503`.
  - `payment (provider, provider_ref) unique` → second insert `23505`; same ref with a different provider succeeds.
  - `payment amount must be > 0` → `23514`.
  - `user with orders cannot be deleted` → `23503`; user with only address/session/cart deletes fine.
  - `product referenced by an order item cannot be deleted` → `23503`.
  - `updated_at moves on order status update`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Write `004_orders.sql`.
- [ ] **Step 4:** `npm test` → all pass; then against the dev DB: `npm run db:migrate && npm run db:seed` prints the four applied files, and a second `db:migrate` prints none.
- [ ] **Step 5:** Commit `feat(db): orders, order items, payments, status history`.
