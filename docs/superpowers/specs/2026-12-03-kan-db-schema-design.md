# KAN — Database schema design (PostgreSQL)

Date: 2026-12-03 · Status: draft, waiting for approval

## Intent

The KAN storefront (`kan.html`, built from `src/kan_app.js` + `src/kan_page.html`) is frontend only today: products are hard-coded in `FL`, the cart is an in-memory counter, and nothing persists. Every API the backend will expose (auth, catalog, cart, checkout, orders, payments) depends on the data structure, so the schema is designed first.

## Goals

- Customers sign in with **LINE Login** before they can put things in a cart or order. Browsing stays open.
- Sell the 3 roasts (Light / Medium / Dark) as single bags.
- Sell the **3-pack**: the customer picks any 3 bags (repeats allowed) for one bundle price (฿1,050, saving ฿120 vs 3 × ฿390).
- Persist the cart server-side so it survives refresh and device changes.
- Record orders with frozen prices and a frozen shipping address, plus their payments and status changes.

## Non-goals (for now)

- Coupons / promo codes, subscriptions (recurring delivery), multiple currencies, multi-warehouse or per-roast-batch stock, a separate admin user system (a `role` column covers it), guest checkout.

## Anti-goals

- Order history that changes when a product price or a saved address is edited later.
- Storing LINE access/refresh tokens.
- Money stored as floats.

## Approaches considered

| | Approach | Trade-off | Decision |
|---|---|---|---|
| A | PostgreSQL; a 3-pack is one parent line with child lines (one per chosen roast) | One clear priced line on the receipt, per-bag stock and sales reporting, a 6-pack later needs no schema change. Needs a DB server (Supabase/Neon free tier is fine). | **Chosen** |
| B | SQLite, same structure | No server, single file; weak under concurrent writes and multi-instance deploys. | Rejected |
| C | PostgreSQL; 3-pack picks stored as JSON on one line | Fewer tables; per-roast stock and reporting become awkward. | Rejected |

## Conventions

- Money: integer **satang** (`*_satang`, `฿1 = 100`). THB only.
- Keys: `bigint generated always as identity` internally. Customer-facing order IDs use `order_no` (e.g. `KAN-20261203-0001`), never the raw id.
- Timestamps: `timestamptz`, UTC. Every mutable table has `created_at` / `updated_at` (trigger keeps `updated_at` current).
- Status fields are `text` + `CHECK` (easier to extend than Postgres enums).
- Snapshots: `orders` and `order_items` copy names, prices and the address at checkout.

## Tables at a glance

```
users ─┬─< addresses
       ├─< sessions
       ├── carts ─< cart_items (self-ref parent_item_id)
       └─< orders ─┬─< order_items (self-ref parent_item_id)
                   ├─< payments
                   └─< order_status_history
products ─< bundle_options >─ bundles
products / bundles  ◄── referenced by cart_items and order_items
```

## Schema (DDL)

```sql
create extension if not exists citext;

create or replace function set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

-- ───────── identity ─────────
create table users (
  id             bigint generated always as identity primary key,
  line_user_id   text        not null unique,          -- LINE "sub" from the ID token
  display_name   text        not null,
  picture_url    text,
  email          citext,                               -- only if LINE grants the email scope
  phone          text,                                 -- entered by the user at checkout
  role           text        not null default 'customer' check (role in ('customer','admin')),
  last_login_at  timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table sessions (                                -- HTTP-only cookie holds the raw token
  id           uuid        primary key default gen_random_uuid(),
  user_id      bigint      not null references users(id) on delete cascade,
  token_hash   bytea       not null unique,            -- sha256(token); raw token never stored
  user_agent   text,
  ip           inet,
  expires_at   timestamptz not null,
  created_at   timestamptz not null default now(),
  revoked_at   timestamptz
);
create index on sessions (user_id);

create table addresses (
  id              bigint generated always as identity primary key,
  user_id         bigint  not null references users(id) on delete cascade,
  recipient_name  text    not null,
  phone           text    not null,
  line1           text    not null,                    -- house no., street, building
  line2           text,
  subdistrict     text    not null,                    -- ตำบล/แขวง
  district        text    not null,                    -- อำเภอ/เขต
  province        text    not null,
  postal_code     char(5) not null check (postal_code ~ '^[0-9]{5}$'),
  is_default      boolean not null default false,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index on addresses (user_id);
create unique index addresses_one_default on addresses (user_id) where is_default;

-- ───────── catalog ─────────
create table products (
  id             bigint generated always as identity primary key,
  sku            text    not null unique,
  slug           text    not null unique,
  name           text    not null,
  roast_level    text    not null check (roast_level in ('light','medium','dark')),
  tasting_notes  text,                                 -- "Jasmine • Citrus • Honey"
  description    text,
  weight_g       int     not null check (weight_g > 0),
  price_satang   int     not null check (price_satang >= 0),
  stock_qty      int     not null default 0 check (stock_qty >= 0),
  is_active      boolean not null default true,
  sort_order     int     not null default 0,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table bundles (
  id                bigint generated always as identity primary key,
  slug              text    not null unique,
  name              text    not null,                  -- "3 Pack"
  pick_count        int     not null check (pick_count > 1),
  allow_duplicates  boolean not null default true,
  price_satang      int     not null check (price_satang >= 0),
  is_active         boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create table bundle_options (                          -- which products may be picked in a bundle
  bundle_id   bigint not null references bundles(id)  on delete cascade,
  product_id  bigint not null references products(id) on delete restrict,
  primary key (bundle_id, product_id)
);

-- ───────── cart ─────────
create table carts (
  id          bigint generated always as identity primary key,
  user_id     bigint not null unique references users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Top-level line: a product OR a bundle, qty = how many.
-- Child line (bundle pick): parent_item_id set, product_id set, qty = bags of that roast per ONE bundle.
create table cart_items (
  id              bigint generated always as identity primary key,
  cart_id         bigint not null references carts(id) on delete cascade,
  parent_item_id  bigint references cart_items(id) on delete cascade,
  product_id      bigint references products(id),
  bundle_id       bigint references bundles(id),
  qty             int    not null check (qty > 0),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check (
    (parent_item_id is null     and num_nonnulls(product_id, bundle_id) = 1) or
    (parent_item_id is not null and product_id is not null and bundle_id is null)
  )
);
create index on cart_items (cart_id);
create index on cart_items (parent_item_id);

-- ───────── orders ─────────
create table orders (
  id                 bigint generated always as identity primary key,
  order_no           text   not null unique,
  user_id            bigint not null references users(id) on delete restrict,
  status             text   not null default 'pending_payment' check (status in
                       ('pending_payment','paid','packing','shipped','delivered','cancelled','refunded')),
  subtotal_satang    int    not null check (subtotal_satang >= 0),
  discount_satang    int    not null default 0 check (discount_satang >= 0),
  shipping_satang    int    not null default 0 check (shipping_satang >= 0),
  total_satang       int    not null check (total_satang >= 0),
  -- shipping snapshot (copied from addresses at checkout)
  ship_name          text   not null,
  ship_phone         text   not null,
  ship_line1         text   not null,
  ship_line2         text,
  ship_subdistrict   text   not null,
  ship_district      text   not null,
  ship_province      text   not null,
  ship_postal_code   char(5) not null,
  customer_note      text,
  carrier            text,
  tracking_no        text,
  paid_at            timestamptz,
  shipped_at         timestamptz,
  delivered_at       timestamptz,
  cancelled_at       timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  check (total_satang = subtotal_satang - discount_satang + shipping_satang)
);
create index on orders (user_id, created_at desc);
create index on orders (status);

-- Same parent/child shape as cart_items. Child lines carry unit_price 0;
-- the bundle line carries the bundle price.
create table order_items (
  id                 bigint generated always as identity primary key,
  order_id           bigint not null references orders(id) on delete cascade,
  parent_item_id     bigint references order_items(id) on delete cascade,
  product_id         bigint references products(id) on delete restrict,
  bundle_id          bigint references bundles(id)  on delete restrict,
  name_snapshot      text   not null,                  -- "Dark Roast 250 g" / "3 Pack"
  sku_snapshot       text,
  unit_price_satang  int    not null check (unit_price_satang >= 0),
  qty                int    not null check (qty > 0),
  line_total_satang  int    not null check (line_total_satang = unit_price_satang * qty),
  check (
    (parent_item_id is null     and num_nonnulls(product_id, bundle_id) = 1) or
    (parent_item_id is not null and product_id is not null and bundle_id is null)
  )
);
create index on order_items (order_id);
create index on order_items (product_id);

create table payments (
  id              bigint generated always as identity primary key,
  order_id        bigint not null references orders(id) on delete restrict,
  provider        text   not null,                     -- 'promptpay', 'card', … (gateway name)
  provider_ref    text,                                -- gateway charge/transaction id
  amount_satang   int    not null check (amount_satang > 0),
  status          text   not null default 'pending' check (status in
                    ('pending','succeeded','failed','expired','refunded')),
  raw_payload     jsonb,                               -- last webhook body, for audit
  paid_at         timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (provider, provider_ref)
);
create index on payments (order_id);

create table order_status_history (
  id           bigint generated always as identity primary key,
  order_id     bigint not null references orders(id) on delete cascade,
  from_status  text,
  to_status    text   not null,
  changed_by   bigint references users(id),           -- null = system / webhook
  note         text,
  created_at   timestamptz not null default now()
);
create index on order_status_history (order_id, created_at);

-- updated_at triggers
do $$ declare t text; begin
  foreach t in array array['users','addresses','products','bundles','carts','cart_items','orders','payments'] loop
    execute format('create trigger %I_updated before update on %I for each row execute function set_updated_at()', t, t);
  end loop;
end $$;
```

## Seed data

```sql
insert into products (sku, slug, name, roast_level, tasting_notes, weight_g, price_satang, sort_order) values
 ('KAN-LR-250', 'light-roast',  'Light Roast',  'light',  'Jasmine • Citrus • Honey',               250, 39000, 1),
 ('KAN-MR-250', 'medium-roast', 'Medium Roast', 'medium', 'Caramel • Milk chocolate • Almond',      250, 39000, 2),
 ('KAN-DR-250', 'dark-roast',   'Dark Roast',   'dark',   'Dark chocolate • Caramel • Roasted nuts',250, 39000, 3);

insert into bundles (slug, name, pick_count, allow_duplicates, price_satang)
values ('3-pack', '3 Pack', 3, true, 105000);

insert into bundle_options (bundle_id, product_id)
select b.id, p.id from bundles b cross join products p where b.slug = '3-pack';
```

## Rules the API layer enforces (not expressible as plain constraints)

1. **Bundle completeness:** for a bundle line, `sum(child.qty) = bundles.pick_count`; every child product is in `bundle_options`; if `allow_duplicates = false`, every child qty is 1.
2. **Bag count:** total bags of a product = top-level `qty` + Σ(child.qty × parent.qty).
3. **Checkout (one transaction):** read cart → re-price from `products`/`bundles` → copy chosen address into `orders.ship_*` → write `order_items` → insert `order_status_history` → empty the cart.
4. **Stock:** decrement `products.stock_qty` when the order becomes `paid` (`update … set stock_qty = stock_qty - n where stock_qty >= n`; fail = oversold). Restore it on `cancelled`/`refunded` after payment. Restore follows the same conditional-transition pattern as rule 5: run the stock restore and history insert only if the conditional status update (`… where id=$1 and status=<expected current status>`) affected a row.
5. **Payment webhook:** idempotent via `unique (provider, provider_ref)`; on `succeeded`, set `orders.status = 'paid'`, `paid_at`, and log history. The unique constraint only dedupes payment rows; the order transition must be a conditional update, `update orders set status='paid', paid_at=now() where id=$1 and status='pending_payment'`, and the stock decrement and history insert run only if that update affected a row.
6. **Login:** verify the LINE ID token server-side → upsert `users` by `line_user_id` (refresh `display_name`, `picture_url`, `last_login_at`) → create a `sessions` row → set the cookie. Every cart/order endpoint requires a valid, unexpired, unrevoked session.
7. `order_no` is generated per day: `KAN-YYYYMMDD-NNNN`.

## API surface this schema supports

`POST /auth/line/callback`, `POST /auth/logout`, `GET /me` · `GET/POST/PATCH/DELETE /me/addresses` · `GET /products`, `GET /bundles/:slug` · `GET /cart`, `POST /cart/items`, `PATCH/DELETE /cart/items/:id` · `POST /checkout` · `GET /orders`, `GET /orders/:order_no` · `POST /payments/webhook/:provider`

## Calls made by Claude (please check)

- Bag size **250 g** and single-bag price **฿390** are placeholders: the code shows only the ฿1,050 3-pack and "save ฿120".
- Sessions are server-side rows behind an HTTP-only cookie (not JWT), so logout and revocation are immediate.
- Stock is a single `stock_qty` per product, taken at payment time, not at add-to-cart.
- Shipping fee is a stored number on the order; how it is calculated (flat, free above X) is left to the API.
- Payment provider is not chosen; `payments` is provider-neutral.
- (Added in the implementation plan) `cart_items` / `order_items` enforce that a child line belongs to the same cart/order as its parent via a composite FK `(cart_id, parent_item_id) → (cart_id, id)`, replacing the single-column `parent_item_id` FK.

## Left to the builder

Migration tool (e.g. node-pg-migrate, Drizzle, Prisma), ORM choice, `order_no` sequence implementation, cart expiry clean-up job.
