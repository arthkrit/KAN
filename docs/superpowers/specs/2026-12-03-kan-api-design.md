# KAN — API design

Date: 2026-12-03 · Status: draft, waiting for approval
Builds on: `docs/superpowers/specs/2026-12-03-kan-db-schema-design.md` (schema, already implemented in `server/db/`)

## Intent

The storefront (`kan.html`) has no backend. The database layer is done; this API lets customers sign in with LINE, keep a cart, check out with a saved address, pay with Omise (PromptPay QR or card), and see their orders, and lets an admin run fulfilment. Wiring the storefront JS to the API is a separate, later piece of work.

## Goals

- LINE Login (web OAuth 2.1 / OpenID Connect) is required for everything except browsing the catalog.
- Server-side cart with single bags and the 3-pack (pick any 3, repeats allowed).
- Checkout turns the cart into an order with frozen prices and a frozen address.
- Payment through Omise: PromptPay QR and credit/debit card (Omise.js token, 3-D Secure supported).
- Order status driven by Omise webhooks, verified by re-fetching the charge from Omise.
- Admin endpoints for order fulfilment and product price/stock.

## Non-goals

- Changing `kan_app.js` / `kan_page.html` to call the API (next project).
- Admin web UI, coupons, subscriptions, refunds through the Omise API (admin refunds in the Omise dashboard and records it here), email/LINE notifications, rate limiting, multi-currency.

## Anti-goals

- Card numbers touching our server (Omise.js tokenises in the browser).
- Trusting a webhook body to mark an order paid.
- Charging twice, or decrementing stock twice, because an event arrived twice.
- Server code that only runs on Node ≥ 20 (target is **Node 18.19+**).

## Approaches considered

| | Approach | Trade-off | Decision |
|---|---|---|---|
| A | **Fastify 4** + `pg`, plain SQL in service modules | Built-in JSON-schema validation and `inject()` for tests; v4 is the last major that supports Node 18. | **Chosen** (Claude's call; user handed over the "how") |
| B | Express + hand-rolled validation | Familiar, but validation, error shape and logging all built by hand. | Rejected |
| C | Hono / NestJS | Hono targets edge runtimes; NestJS is heavy for ~25 endpoints. | Rejected |

Decided by the user: LINE Login **on the web** (not LIFF); payment provider **Omise**; runtime **Node 18**; API first, storefront wiring later; defaults below approved.

## Configuration (environment variables)

| Name | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | — (required) | Postgres connection |
| `PORT` | `3000` | API port |
| `APP_ORIGIN` | `http://localhost:5179` | Storefront origin: CORS allow-origin, Origin check, post-login redirect base |
| `API_BASE_URL` | `http://localhost:3000` | Used to build `LINE_CALLBACK_URL` default and Omise `return_uri` |
| `COOKIE_SECURE` | `false` | `true` in production (HTTPS) |
| `TRUST_PROXY` | `false` | `true` behind a reverse proxy (Cloudflare): `req.ip` (stored on sessions) honours `x-forwarded-for` |
| `SESSION_TTL_DAYS` | `30` | Session lifetime |
| `LINE_CHANNEL_ID` / `LINE_CHANNEL_SECRET` | — (required) | LINE Login channel |
| `LINE_CALLBACK_URL` | `${API_BASE_URL}/auth/line/callback` | Must be registered in LINE Developers Console |
| `OMISE_PUBLIC_KEY` / `OMISE_SECRET_KEY` | — (required) | Test keys (`pkey_test_…`, `skey_test_…`) in dev |
| `SHIPPING_FEE_SATANG` | `5000` | ฿50 per order |
| `FREE_SHIPPING_MIN_SATANG` | `100000` | Free shipping when subtotal − discount ≥ ฿1,000 |
| `ORDER_PAYMENT_TTL_MIN` | `30` | Unpaid orders are cancelled after this |
| `ADMIN_LINE_USER_IDS` | empty | Comma-separated LINE `sub`s promoted to `role = 'admin'` on login |

The server refuses to start if a required variable is missing.

## Cross-cutting rules

- **Errors:** JSON `{ "error": { "code": "<snake_case>", "message": "<human text>" } }`. Status codes: 400 validation (`invalid_request`), 401 `unauthenticated`, 403 `forbidden`, 404 `not_found`, 409 state conflict (`order_not_payable`, `payment_window_closing`, `invalid_transition`), 422 business rule (`bundle_incomplete`, `bundle_option_not_allowed`, `out_of_stock`, `cart_empty`, `product_inactive`, `qty_too_large`, `tracking_required`).
- **Money** in every request/response: integer satang, field names end in `_satang`.
- **Auth:** HTTP-only cookie `kan_session` (raw random 32-byte token, base64url); DB stores `sha256(token)` in `sessions.token_hash`. Cookie: `HttpOnly; SameSite=Lax; Path=/; Secure` when `COOKIE_SECURE`. A request is authenticated if the hash exists, `expires_at > now()` and `revoked_at is null`.
- **CSRF:** cookies are `SameSite=Lax`; additionally every non-GET request except `/webhooks/*` must carry an `Origin` header equal to `APP_ORIGIN` (else 403 `forbidden`).
- **CORS:** allow `APP_ORIGIN` with credentials.
- **Validation:** every route declares a JSON schema for params, query and body; unknown body properties are rejected.
- **IDs:** customers see `order_no`, never `orders.id`. Products/addresses/cart lines are addressed by numeric id.

## Endpoints

### Public
| Method | Path | Notes |
|---|---|---|
| GET | `/health` | `{ ok: true }` plus a `select 1` DB ping |
| GET | `/config` | `{ omise_public_key, shipping_fee_satang, free_shipping_min_satang }` |
| GET | `/products` | Active products ordered by `sort_order`: `id, sku, slug, name, roast_level, tasting_notes, description, weight_g, price_satang, in_stock` (`stock_qty > 0`; exact stock is not exposed) |
| GET | `/bundles/:slug` | Active bundle with `pick_count`, `allow_duplicates`, `price_satang`, `options: [product summary]` |

### Auth (LINE Login, web)
| Method | Path | Notes |
|---|---|---|
| GET | `/auth/line/login?redirect=/path` | Generates `state` and `nonce` (random), stores them plus `redirect` (must start with `/`, else `/`) in a signed, HTTP-only, 10-minute cookie `kan_oauth`; 302 to `https://access.line.me/oauth2/v2.1/authorize` with `response_type=code, client_id, redirect_uri, state, scope=openid profile email, nonce` |
| GET | `/auth/line/callback?code&state` | Reject if `state` ≠ cookie (redirect to `${APP_ORIGIN}/?login=failed`). Exchange code at `POST https://api.line.me/oauth2/v2.1/token`; verify `id_token` at `POST https://api.line.me/oauth2/v2.1/verify` with `client_id` and `nonce`. Upsert `users` by `line_user_id = sub` (refresh `display_name`, `picture_url`, `email` if present, `last_login_at`; set `role='admin'` if `sub` ∈ `ADMIN_LINE_USER_IDS`). Create session, set cookie, clear `kan_oauth`, 302 to `APP_ORIGIN + redirect`. LINE `error` query param → `?login=cancelled`. |
| POST | `/auth/logout` | Sets `revoked_at`, clears cookie, 204 |
| GET | `/me` | `{ id, display_name, picture_url, email, phone, role }` |
| PATCH | `/me` | `{ phone }` (Thai mobile, `^0[0-9]{8,9}$`) |

### Addresses (auth)
| Method | Path | Notes |
|---|---|---|
| GET | `/me/addresses` | Default first |
| POST | `/me/addresses` | Body = address fields + optional `is_default`. First address is default automatically. Setting `is_default` clears the old default **in the same transaction, before** the insert/update (partial unique index). |
| PATCH | `/me/addresses/:id` | Partial update, same default rule |
| DELETE | `/me/addresses/:id` | If it was default, the newest remaining address becomes default |
Another user's address id → 404.

### Cart (auth)
| Method | Path | Notes |
|---|---|---|
| GET | `/cart` | Priced view (below). Cart row is created lazily. |
| POST | `/cart/items` | Either `{ product_id, qty }` (adds to an existing line of the same product) or `{ bundle_slug, picks: [product_id, …], qty }` (always a new bundle line; children grouped: same product → one child with summed qty) |
| PATCH | `/cart/items/:id` | `{ qty }` top-level lines only (child lines → 404) |
| DELETE | `/cart/items/:id` | Top-level lines only; children cascade |
| DELETE | `/cart` | Empty the cart |

Bundle validation (422): `picks.length = pick_count`; every pick ∈ `bundle_options`; no repeats if `allow_duplicates = false`; bundle and picks active.
Priced view: `{ items: [{ id, kind: 'product'|'bundle', product_id? (product lines), name, qty, unit_price_satang, line_total_satang, picks?: [{ product_id, name, qty }] }], subtotal_satang, discount_satang (0), shipping_satang, total_satang, warnings: [...] }`. Prices are read live from `products`/`bundles`; inactive or out-of-stock items appear with a warning instead of failing the GET.

### Checkout and orders (auth)
| Method | Path | Notes |
|---|---|---|
| POST | `/checkout` | `{ address_id, customer_note? }`. One transaction: lock the user's cart (`select … for update`), re-price, 422 if empty / inactive / bag count > `stock_qty` (soft check, stock not reserved), generate `order_no`, insert `orders` (`ship_*` copied from the address), `order_items` (bundle line priced, children at 0), `order_status_history` (`null → pending_payment`), empty the cart. Returns the order. |
| GET | `/orders` | Newest first, summary fields (incl. `carrier`, `tracking_no`, `cancelled_at`, nullable) |
| GET | `/orders/:order_no` | Full order with items, payments (`method, status, created_at`) and history. The customer view shows history as status changes only (`from_status, to_status, created_at`) — notes and `changed_by` are internal and appear only in the admin view. Another user's order → 404. |
| POST | `/orders/:order_no/pay` | See Payments. |
| POST | `/orders/:order_no/cancel` | Only from `pending_payment` (conditional update) → `cancelled`; else 409 `order_not_payable`. In the same transaction the order's still-`pending` payments are marked `expired` (the Omise charge itself is not expired; known gap). Customer responses expose `order_no`, never the internal `orders.id`. |

`order_no` = `KAN-YYYYMMDD-NNNN` with the date in `Asia/Bangkok`; NNNN from a per-day counter (see migration 005), incremented with `insert … on conflict (day) do update set n = order_counters.n + 1 returning n`.

**New migration `005_api_support.sql`:**
- `order_counters(day date primary key, n int not null)`.
- `payments.method text check (method in ('promptpay','card'))` (nullable for rows created outside the API). `provider` is always `'omise'` for API payments; `provider_ref` = Omise charge id.
- `orders.stock_deducted boolean not null default false` — set true only when markPaid took stock for every item.

### Payments (Omise)
`POST /orders/:order_no/pay` — order must be `pending_payment` and not past `created_at + ORDER_PAYMENT_TTL_MIN` (else 409 `order_not_payable`; with fewer than 2 minutes left, 409 `payment_window_closing` and no charge is created). Re-use rule: if a `pending` PromptPay payment exists and PromptPay is requested again, return it (QR from its `raw_payload`) instead of creating a new charge. A card request always creates a new charge (tokens are single-use). Switching method is allowed; if two charges both succeed, the second is handled by markPaid's duplicate rule below. The latest charge's `authorize_uri` stays available in `raw_payload`.

- `{ "method": "promptpay" }` → `POST https://api.omise.co/charges` (Basic auth, secret key) with `amount = total_satang`, `currency = thb`, `source[type] = promptpay`, `metadata[order_no]`, `expires_at` = the order deadline (`created_at + ORDER_PAYMENT_TTL_MIN`), so Omise stops accepting the QR when the order expires. Insert `payments(provider='omise', provider_ref=charge.id, amount_satang, status='pending', raw_payload)`. Respond `{ payment_id, method, status, qr_image_url: charge.source.scannable_code.image.download_uri, expires_at }`, where `expires_at` is the earlier of Omise's charge expiry and the order deadline (`created_at + ORDER_PAYMENT_TTL_MIN`).
- `{ "method": "card", "token": "tokn_…" }` → create charge with `card = token`, `return_uri = ${API_BASE_URL}/payments/omise/return?order_no=…`, `metadata[order_no]`. Insert `payments` as above. If the charge needs 3-D Secure respond `{ status: 'pending', authorize_uri }` (frontend redirects there); if it already succeeded, run **markPaid** and respond `{ status: 'succeeded' }`; if failed, set payment `failed` and respond `{ status: 'failed', failure_message }` (order stays payable).

`GET /payments/omise/return?order_no=` — re-fetch the order's latest Omise charge (`GET /charges/:id`), apply **syncCharge**, 302 to `${APP_ORIGIN}/orders/${order_no}`.

`POST /webhooks/omise` — no auth, no Origin check. Body is an Omise event; for `charge.complete` / `charge.update` / `charge.expire`, take `data.id`, **re-fetch the charge from Omise** (never trust the body), apply **syncCharge**. Unknown event keys → 200 (logged, ignored). A charge id with no `payments` row is still fetched from Omise: if its `metadata.order_no` names one of our orders, insert the missing `payments` row (orphan recovery, e.g. the API crashed or timed out after Omise created the charge) and apply syncCharge; otherwise log at warn and return 200. Omise errors → 500 so Omise retries.

Lock order everywhere: `payments` row before `orders` row before `products` rows (sorted by id). Omise HTTP calls use a 20 s timeout.

**syncCharge(charge)** — find `payments` by `('omise', charge.id)`; map Omise `successful → succeeded`, `failed → failed`, `expired → expired`, `pending → pending`; update the payment row (`status`, `raw_payload`, `paid_at`) only if it changed; if it became `succeeded`, check `charge.amount = payments.amount_satang = orders.total_satang` and `charge.currency = 'thb'` (mismatch → history note `amount mismatch`, do not mark paid) and then call **markPaid**.

**markPaid(orderId)** — one transaction:
1. `update orders set status='paid', paid_at=now() where id=$1 and status='pending_payment' returning *` — if no row:
   - order is `cancelled`: insert history `cancelled → cancelled` with note `paid after cancellation — refund <charge id> in Omise dashboard`; stop.
   - order is already `paid` or later and this charge is not the one that paid it: history note `duplicate payment — refund <charge id> in Omise dashboard`; stop.
   - otherwise (same charge seen again): do nothing, silently.
2. Stock is all-or-nothing: inside a savepoint, decrement each product (bag counts per DB spec rule 2) with `update products set stock_qty = stock_qty - $n where id = $id and stock_qty >= $n`. If any update hits 0 rows, roll back to the savepoint, leave `stock_deducted = false` and add history note `stock short: <sku> needs <n>`; the order stays `paid` (money is taken). Otherwise set `stock_deducted = true`.
3. Insert history `pending_payment → paid` (`changed_by = null`).

### Order expiry
An in-process job runs every 60 s (started by `server.js`, not in tests): for each order in `pending_payment` with `created_at < now() - ORDER_PAYMENT_TTL_MIN`, first re-fetch its pending Omise charges and **syncCharge** them (a late payment wins), then conditionally update to `cancelled` (`cancelled_at`, history note `payment window expired`) and mark its still-pending payments `expired`. Exposed as `expireOrders({ db, omise, now })` so tests call it directly.

### Admin (auth + `role = 'admin'`, else 403)
| Method | Path | Notes |
|---|---|---|
| GET | `/admin/orders?status=&limit=&before=&before_id=` | Newest first, keyset pagination on `(created_at, id)`; response `{ orders, next_before, next_before_id }` — pass both back for the next page |
| GET | `/admin/orders/:order_no` | Same shape as customer view plus user info |
| PATCH | `/admin/orders/:order_no` | `{ status?, carrier?, tracking_no?, note? }`. Allowed transitions: `paid→packing`, `packing→shipped` (requires `carrier` and `tracking_no`; sets `shipped_at`), `shipped→delivered` (sets `delivered_at`), `paid|packing→refunded` (restores stock only if `stock_deducted`, then sets it false), `shipped|delivered→refunded` (no stock restore). Refund also sets the order's `succeeded` payments to `refunded` (the money is refunded by hand in the Omise dashboard). Every status change is a conditional update on the current status + a history row with `changed_by = admin id` and `note`. A PATCH with only `carrier`/`tracking_no`/`note` writes a history row `status → status` with the note. Others → 409 `invalid_transition`. |
| GET | `/admin/products` | Includes inactive products and exact `stock_qty` |
| PATCH | `/admin/products/:id` | `{ price_satang?, stock_qty?, is_active? }` |

## Code structure (`server/`)

```
src/
  config.js            loadConfig(env) → frozen config; throws on missing required
  app.js               buildApp({ config, db, line, omise, now }) → Fastify instance (no listen)
  server.js            entry: loadEnv, pg.Pool, real clients, buildApp, listen, start expiry job
  http/errors.js       AppError(code, status, message) + Fastify error handler
  http/auth.js         session cookie helpers, requireUser / requireAdmin preHandlers, Origin check hook
  clients/line.js      createLineClient(config) → { authorizeUrl(state, nonce), exchangeCode(code), verifyIdToken(idToken, nonce) }
  clients/omise.js     createOmiseClient(config) → { createPromptPayCharge(...), createCardCharge(...), getCharge(id) }
  services/pricing.js  priceCart(db, userId) / validateBundlePicks(...)
  services/orders.js   checkout, markPaid, syncCharge, cancelOrder, adminTransition, nextOrderNo
  jobs/expireOrders.js expireOrders({ db, omise, now })
  routes/{public,auth,me,addresses,cart,orders,payments,webhooks,admin}.js
db/migrations/005_order_counters.sql
test/api/*.test.js     fastify.inject() against withTestDb; fake line/omise clients
```
Clients use the global `fetch` (available in Node 18). `db` is always a `pg.Pool`. `withTestDb` is extended to also pass the per-test database URL, so API tests build a real `pg.Pool` on it and concurrency tests (two checkouts, two webhooks at once) really run on separate connections.

Dependencies added: `fastify@^4`, `@fastify/cookie@^9`, `@fastify/cors@^9` (all Node 18-compatible). No ORM, no LINE/Omise SDKs.

npm scripts added: `start` (`node src/server.js`), `dev` (`node --watch src/server.js`).

## Testing

- Every route tested through `app.inject()` with a fresh database (`withTestDb`, seed on).
- `line` and `omise` are injected fakes that record calls and return scripted responses; one test file exercises the real client modules against a local stub HTTP server to check URLs, auth headers and form encoding.
- Must-have cases: state mismatch on callback; expired / revoked session; Origin check; bundle with wrong pick count / disallowed product; checkout re-prices after an admin price change; concurrent checkout of the same cart creates one order; webhook with forged body (fake Omise says `pending`) does not mark paid; duplicate webhook decrements stock once; late payment after expiry records the refund note; admin invalid transition → 409; another user's order/address → 404; free-shipping threshold boundary (99,999 vs 100,000 satang).

## Calls made by Claude (please check)

- Fastify **4** (not 5) because Fastify 5 needs Node 20+.
- Admins are designated by `ADMIN_LINE_USER_IDS` on login (no admin UI to grant roles).
- `/products` exposes `in_stock`, not the exact stock number.
- Checkout does a soft stock check only; stock is taken at payment. An oversell after payment keeps the order `paid` and is flagged in history for the admin.
- A payment that lands after the order expired leaves the order `cancelled` with a refund note (refund done manually in the Omise dashboard).
- Expiry job runs inside the API process (fine for one instance; would need a lock or a separate worker if scaled out).
- Migration 005 adds `order_counters`, `payments.method` and `orders.stock_deducted`.
- (After builder check) Payment method switching is allowed; a second successful charge is flagged for manual refund rather than blocked. PromptPay pending charges are reused; card charges never are.
- (After builder check) Stock is taken all-or-nothing at payment; refunds restore stock only if it was taken.
- (After builder check) `syncCharge` checks amount and currency before marking paid.
- (After builder check) `withTestDb` exposes the database URL so API tests use a real pool.

## Left to the builder

Logging format, exact JSON schemas per route, file split inside `routes/`, how the fake clients are shaped, local HTTPS/ngrok setup for receiving Omise webhooks in dev.
