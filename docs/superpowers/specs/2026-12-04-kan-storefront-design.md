# KAN storefront wiring — design

Date: 2026-12-04. Status: draft for approval.
API spec this builds on: `docs/superpowers/specs/2026-12-03-kan-api-design.md` (all endpoints below are that spec's, reached through `/api`).

## Intent

The storefront (`kan.html`, built from `src/`) is an animated landing page whose "Add to cart" only bumps a counter. The API is done. This work makes the site actually sell: a customer picks single bags or builds a 3-pack, reviews them in a cart drawer, signs in with LINE, picks or enters an address, pays by PromptPay QR or card (Omise), and can later see their orders and tracking.

## Goals

- Cart drawer on the landing page with +/- quantity, remove, and a **ชำระเงิน** button.
- Separate checkout page: LINE sign-in → address → summary with shipping and total → pay.
- "คำสั่งซื้อของฉัน" page: order list, order detail, pay-again / cancel for unpaid orders, tracking for shipped ones.
- Deployable to Cloudflare Pages on the free `*.pages.dev` name, with the API on another host, and login cookies still working.

## Non-goals

- Choosing or setting up the API/DB host (Railway, Render, …) — decided at deploy time.
- A custom domain.
- Admin UI (the admin API exists; no screens in this work).
- Discounts/coupons, guest checkout, editing the profile phone (`PATCH /me`).
- English/Thai language switch: the landing page stays as it is (English copy); new UI text (drawer, checkout, orders) is Thai.

## Anti-goals

- The animated landing page must not get slower or visibly change, apart from the drawer, the account icon and real prices/stock.
- No price or total computed in the browser is ever trusted or shown as the amount to pay: on checkout every money figure comes from the API.
- Card numbers never touch our servers (Omise.js tokenises in the browser).
- No framework or new build toolchain.
- No API route moves; only the two small additions under "Small API changes".

## Constraints

- Plain JavaScript ES modules, no framework, no bundler, no new npm dependencies for the storefront (decided by the user, approach A below).
- Browser talks to the API only at the same origin under `/api/...` (cookie `kan_session` is `SameSite=Lax`, host-only).
- Money from the API is integer satang; display as `฿1,050` (baht, thousands separator, no decimals unless non-zero satang).
- Every non-GET API call must send the page's `Origin` (browsers do this automatically for same-origin `fetch` with non-GET methods); `APP_ORIGIN` on the API = the storefront origin.
- Mobile first: drawer is full width under 768 px.

## Approaches considered

- **A. Plain JS, extending what exists (chosen).** Small shared modules (local cart, API client, money/status formatting), drawer added to `kan_page.html`/`kan_app.js`, new `checkout.html` and `orders.html` in the same visual style, build extended to emit a deployable `site/` folder. No new tooling; matches the existing code. Cost: multi-step form state is managed by hand — acceptable for two pages.
- **B. Preact/Svelte via Vite for checkout and orders.** Tidier forms, but a whole new build toolchain and two coding styles in one repo; the drawer on the landing page would still be plain JS.
- **Dropped:** everything inside the landing page (user chose a separate checkout page); a slide-out drawer that also does checkout (user chose a separate page).

Hosting, chosen by the user: **Cloudflare Pages for the site, API elsewhere, free platform names, plus a Pages Function proxy on `/api/*`** so the browser sees one origin. (Without the proxy, `kan.pages.dev` and `*.up.railway.app` are different sites and the session cookie would not be sent.)

## Design

### Files and build

```
src/
  kan_page.html, kan_app.js      landing page (existing) + drawer + account icon
  web/                           NEW shared ES modules, also importable by node:test
    money.js                     formatBaht(satang) -> '฿1,050'
    cart.js                      local cart (localStorage)
    api.js                       fetch wrapper for /api
    status.js                    order status -> Thai label/colour
  checkout.html, checkout.js     NEW
  orders.html, orders.js         NEW
  site.css                       NEW shared styles for drawer/checkout/orders (same tokens as kan_page.html)
  kan_build.js                   extended
  dev.js                         NEW local dev server (serve.js unchanged)
functions/api/[[path]].js        NEW Cloudflare Pages Function (proxy)
test/web/*.test.js               NEW node:test suites
site/                            build output (git-ignored)
```

`node src/kan_build.js` produces:
- `site/index.html` (landing), `site/checkout.html`, `site/orders.html`, `site/assets/` (fonts as `.woff2` files, sprite sheet, `site.css`, the `web/*.js` modules and page scripts), `site/_redirects`.
- It keeps producing `kan.html` and `kan_artifact.html` as the single-file preview copies (fonts/sheet inlined as today). In those copies the shared modules are inlined so the drawer works with a local cart; product data falls back to the hard-coded values and "ชำระเงิน" links to `/checkout` (dead in the preview — acceptable).
- `deploy/index.html` is the old single-file deploy; stop writing it and delete it (replaced by `site/`).
- `site/` is added to `.gitignore`. Cloudflare Pages settings: build command `node src/kan_build.js`, output `site`, functions dir `functions/` at repo root, env var `API_ORIGIN`.

`site/_redirects`:
```
/orders/*   /orders.html   200
```
(Cloudflare Pages already serves `/checkout` and `/orders` from the `.html` files.) Because `/orders/<no>` is a nested path, every page references scripts, styles and fonts by absolute `/assets/...` paths. `loginUrl()` URL-encodes the redirect path (the API caps it at 500 characters and requires a same-site path).

### Proxy (`functions/api/[[path]].js`)

`onRequest({ request, env })`: build the target URL `env.API_ORIGIN + path-without-/api + search`; forward method, headers (minus `host`; set `x-forwarded-for` from `cf-connecting-ip`, `x-forwarded-host` and `x-forwarded-proto` from the incoming URL) and body; `redirect: 'manual'` so API 302s (LINE login, Omise return) reach the browser unchanged; return status, headers (all `set-cookie` values preserved) and body as-is. API unreachable → 502 `{ error: { code: 'upstream_unavailable' } }`.

API settings for this deployment: `APP_ORIGIN=https://<name>.pages.dev`, `API_BASE_URL=https://<name>.pages.dev/api` (so the LINE callback and Omise `return_uri` go through the proxy and set/read the cookie on the pages.dev origin), `COOKIE_SECURE=true`. Omise webhook URL may point straight at the API host.

### Small API changes (server/)

Routes stay where they are; two additions (my call, from the builder check):
- `GET /orders` list rows also return `carrier`, `tracking_no`, `cancelled_at` (needed for the list's tracking line and the "หมดเวลาชำระ" label without one request per order). Update the API spec's row and the route's response schema; add a test.
- New env `TRUST_PROXY` (default `false`) passed to Fastify's `trustProxy`, so behind the proxy `req.ip` (stored on sessions) is the customer's IP from `x-forwarded-for`. Add to `.env.example` and the config test.

### Local dev (`src/dev.js`)

`src/serve.js` stays as it is (it still serves the separate `stride.html` page on 5178). A new `node src/dev.js` on port 5179, and the `kan` entry in `.claude/launch.json` changes to run it (port matches the API's default `APP_ORIGIN`): serves `site/` with the same rules as Pages (`/checkout` → `checkout.html`, `/orders`, `/orders/*` → `orders.html`, otherwise the file or 404) and proxies `/api/*` to `http://localhost:3000` (override with `API_ORIGIN`), stripping `/api`, passing redirects and `set-cookie` through. LINE channel callback for local testing: `http://localhost:5179/api/auth/line/callback`.

### Shared modules (`src/web/`)

**`cart.js`** — the local cart, key `kan_cart_v1` in `localStorage`:
```
{ lines: [ { kind: 'product', slug, qty }
         | { kind: 'bundle', bundle: '3-pack', picks: [slug, slug, slug], qty } ] }
```
- Identity: product lines by `slug`; bundle lines by `bundle` + picks **in pick order** (Light·Medium·Dark ≠ Dark·Medium·Light is fine either way; we merge only exact equal lists). Adding an existing line adds to its qty.
- Exports: `getCart()`, `addProduct(slug, qty=1)`, `addBundle(slug, picks)`, `setQty(index, qty)` (qty 0 removes), `remove(index)`, `clear()`, `count()` (sum of line qty — a 3-pack counts 1), `onChange(fn)` (also fires on the `storage` event so tabs stay in sync).
- Qty per line clamped to 1…`MAX_QTY = 99` (hard-coded to match the private `MAX_QTY` in `server/src/routes/cart.js`; exported from `cart.js` only).
- The 3-pack keeps the landing page's current picking behaviour; the seed's `allow_duplicates = true` means picking the same roast more than once is allowed.
- Corrupt/unknown stored JSON → treated as empty cart.
- Slugs, not product ids, are stored so a cart survives DB reseeding; ids are resolved at sync time.

**`api.js`** — `api(path, { method, body })`: `fetch('/api' + path, { credentials: 'same-origin', headers: JSON when body })`. Resolves to parsed JSON (or `null` on 204). Non-2xx → throws `ApiError { status, code, message }` from the API error body (`code = 'network'` when fetch fails, `'upstream_unavailable'` on 502). Plus `loginUrl(redirectPath)` → `/api/auth/line/login?redirect=<encoded path>`.

**`money.js`** — `formatBaht(satang)`.

**`status.js`** — `statusLabel(order)`:
| status | label |
|---|---|
| pending_payment | รอชำระเงิน |
| paid | ชำระแล้ว |
| packing | กำลังแพ็ก |
| shipped | จัดส่งแล้ว |
| delivered | ได้รับแล้ว |
| cancelled | ยกเลิกแล้ว, or **หมดเวลาชำระ** when `cancelled_at ≥ created_at + 30 min` |
| refunded | คืนเงินแล้ว |

### Landing page changes (`kan_page.html`, `kan_app.js`)

- **Product data:** on load, `GET /api/products` and `GET /api/bundles/3-pack`. `FL` entries gain a `slug` (`light-roast`, `medium-roast`, `dark-roast`) and take `name`, `price_satang`, `in_stock` from the API by slug. Visuals (sprites, colours) stay keyed by `FL`. Products the API returns that are not in `FL` are ignored (no artwork). If the API call fails, keep the hard-coded copy and prices and let the cart still work.
- **Out of stock:** the card's add control shows "หมด" and is disabled; out-of-stock flavours cannot be picked into the 3-pack.
- **Add to cart:** the existing `.add` click → `cart.addProduct(slug)`; the 3-pack `#buy` click → `cart.addBundle('3-pack', picksInSlotOrder)`. The fly animation stays. The badge shows `cart.count()` (replacing the `cart` counter / `setCart`).
- **Account icon:** new chip left of `#basket`, same style; goes to `/orders` (which handles sign-in).
- **Login result:** `?login=failed` / `?login=cancelled` on the landing URL → small toast ("เข้าสู่ระบบไม่สำเร็จ ลองอีกครั้ง" / "ยกเลิกการเข้าสู่ระบบ"), then strip the query with `history.replaceState`.
- **Cart drawer** (opened by `#basket`, closed by ✕, backdrop click, or Esc; focus trapped while open; page scroll locked):
```
┌───────────────────────────────┐
│ ตะกร้าของคุณ                ✕ │
├───────────────────────────────┤
│ Medium Roast    [−] 2 [+]  ลบ │
│                          ฿780 │
├───────────────────────────────┤
│ ชุด 3 ถุง                      │
│ Light · Medium · Dark         │
│                 [−] 1 [+]  ลบ │
│                        ฿1,050 │
├───────────────────────────────┤
│ [          ชำระเงิน         ] │
└───────────────────────────────┘
```
  - Layout exactly as the user drew it: controls on the name row (on the picks row for a 3-pack), line price right-aligned underneath. No shipping or total in the drawer.
  - Line price = API unit price × qty, display only.
  - `[−]` at qty 1 is disabled (removal is via ลบ). `[+]` disabled at `MAX_QTY`.
  - Empty cart → "ตะกร้ายังว่าง" and the button disabled.
  - Right-side panel ~420 px on desktop, full width under 768 px; slides in, respects `prefers-reduced-motion` like the rest of the page.
  - **ชำระเงิน** → `location = '/checkout'`.

### Checkout page (`/checkout`)

One page, four sections, top to bottom:
```
KAN                        ← กลับไปเลือกต่อ
1. บัญชี           [ เข้าสู่ระบบด้วย LINE ]  |  (avatar) ชื่อ LINE
2. ที่อยู่จัดส่ง      ◉ saved address … / + เพิ่มที่อยู่ใหม่ (form)
                   หมายเหตุถึงร้าน [ ]
3. สรุปรายการ       lines, ค่าส่ง, รวม (from GET /api/cart)
4. วิธีชำระ          ◉ PromptPay QR  ○ บัตรเครดิต/เดบิต
                   [ สั่งซื้อและชำระเงิน ]
```

Flow on load:
1. `GET /api/me`. 401 → sections 2–4 locked; section 1 shows the LINE button → `loginUrl('/checkout')`. Local cart empty and not resuming an order → "ตะกร้ายังว่าง" with a link back.
2. Signed in → **sync**: `DELETE /api/cart`, then for each local line `POST /api/cart/items` (product: `{ product_id, qty }`; bundle: `{ bundle_slug, picks: [product_id…], qty }`), ids resolved from `GET /api/products` by slug. A line whose slug no longer exists or is rejected (422) is dropped from the local cart and listed in a notice ("บางรายการไม่มีจำหน่ายแล้ว และถูกนำออกจากตะกร้า"). Then `GET /api/cart` for the priced view. The server cart is **replaced** by the local cart, never merged.
3. Addresses: `GET /api/me/addresses`; default pre-selected. None saved → the form is shown open. Form fields: ชื่อผู้รับ, เบอร์โทร (`^0[0-9]{8,9}$`), ที่อยู่ (`line1`), ที่อยู่เพิ่มเติม (optional `line2`), ตำบล/แขวง, อำเภอ/เขต, จังหวัด, รหัสไปรษณีย์ (5 digits). Saved with `POST /api/me/addresses` when the customer presses "บันทึกที่อยู่"; new address becomes selected. No edit/delete here.
   Sync runs once per page load behind an in-page "syncing" guard (button disabled meanwhile); two tabs racing is last-writer-wins, accepted.
4. Summary shows the priced view's lines, `shipping_satang` (0 → "ส่งฟรี"), `total_satang`. A 3-pack shows the server's grouped picks ("Light ×2 · Dark ×1"), here and on the orders page; only the drawer shows the local pick order. `POST /cart/items` does not check stock, so stock problems surface here as `warnings`: each is shown under the line whose product it names (`product_id`, or `item_id` for inactive items), with the API's message text. While any warning exists the order button is disabled and a "แก้ไขตะกร้า" link goes to `/?cart=open` (landing page opens the drawer on that query, then strips it).
5. **สั่งซื้อและชำระเงิน**: `POST /api/checkout { address_id, customer_note }` → order; **clear the local cart** and immediately `history.replaceState` to `/checkout?order=<no>`, so a reload, a failed pay call, a closed tab reopened from history, or a card decline all land in resume mode for that order. Then pay with the chosen method (below). The button is disabled while requests are in flight (no double orders).

Resume mode: `/checkout?order=KAN-…` (from "จ่ายต่อ") skips cart sync and address, shows the order's summary from `GET /api/orders/:no`, and goes straight to section 4 for that order.

**PromptPay:** `POST /api/orders/:no/pay { method: 'promptpay' }` → show the QR image (`qr_image_url`), amount, a countdown to `expires_at`, and "สแกนด้วยแอปธนาคาร". Poll `GET /api/orders/:no` every 4 s while the tab is visible; status `paid` → thank-you view. Countdown reaches 0 → "หมดเวลาชำระเงิน" with a link to `/orders`. `payment_window_closing` / `order_not_payable` → message and link to `/orders`.

**Card:** load `https://cdn.omise.co/omise.js` only when card is selected; `Omise.setPublicKey(config.omise_public_key)` from `GET /api/config`. Card form: ชื่อบนบัตร, หมายเลขบัตร, เดือน/ปีหมดอายุ, CVV → `Omise.createToken('card', …)` → `POST /api/orders/:no/pay { method: 'card', token }`. `pending` + `authorize_uri` → `location = authorize_uri` (3-D Secure; Omise returns via the API to `/orders/<no>`). `succeeded` → thank-you view. `failed` → show `failure_message`, keep the form for another try.

**Thank-you view** (same page): "ขอบคุณครับ ได้รับคำสั่งซื้อแล้ว", order number, total, link "ดูคำสั่งซื้อของฉัน" → `/orders/<no>`.

### Orders page (`/orders`, `/orders/<order_no>`)

- `GET /api/me`; 401 → redirect to `loginUrl(location.pathname)`.
- Header: KAN logo (→ `/`), "คำสั่งซื้อของฉัน", ออกจากระบบ (`POST /api/auth/logout` → `/`).
- **List** (`/orders`): `GET /api/orders`; each row: order number, date (Thai format, Asia/Bangkok), total, status label; shipped/delivered rows show carrier · tracking number; `pending_payment` rows show **จ่ายต่อ** (→ `/checkout?order=<no>`) and **ยกเลิก** (confirm dialog → `POST /api/orders/:no/cancel` → refresh). Empty → "ยังไม่มีคำสั่งซื้อ" + link to shop.
- **Detail** (`/orders/<no>`): items (3-pack with its picks), address it ships to, subtotal / shipping / total, carrier + tracking, and a timeline of status changes from the history. Unknown/foreign order (404) → "ไม่พบคำสั่งซื้อนี้". This is also where card 3-DS returns: if the order is still `pending_payment` and its newest payment is `method: 'card'`, `status: 'pending'`, created within the last 15 minutes, show "กำลังตรวจสอบการชำระเงิน…" and re-fetch a few times (every 3 s, up to ~30 s) before showing the normal view with **จ่ายต่อ**.

### Errors everywhere

`ApiError` codes map to short Thai messages (`out_of_stock` → "สินค้าบางรายการหมด", `cart_empty`, `product_inactive`, `bundle_incomplete`, `qty_too_large`, `order_not_payable`, `payment_window_closing`, `unauthenticated` → send to login, `network`/`upstream_unavailable` → "เชื่อมต่อไม่ได้ ลองใหม่อีกครั้ง"). Unknown codes → generic message. Nothing ever shows a raw stack or JSON.

## Testing

- `node --test test/web` (root `package.json` script `test:web`), node 18+:
  - `cart.js` with a fake `localStorage`: add/merge/qty clamp/remove/count/corrupt storage/bundle identity.
  - `api.js` with a fake `fetch`: path prefix, JSON body, 204, error mapping, network failure.
  - `money.js`, `status.js` (including the expired-vs-cancelled rule at the 30-minute boundary).
  - Cart sync (extracted as `syncCart({ api, cart, products })` in `checkout.js` or a `web/sync.js`): replaces server cart, resolves ids by slug, drops unknown/422 lines and reports them.
  - Proxy function with a fake `fetch`: path stripping, query kept, method/body forwarded, `redirect: 'manual'`, multiple `set-cookie` preserved, 502 on fetch failure.
  - `dev.js` routing rules (clean URLs, `/orders/*` rewrite, `/api` proxy).
- Browser check against the local API + Postgres with Omise **test** keys: drawer, sync, address, PromptPay QR shown (payment completed via Omise test dashboard/webhook), card success/failure/3-DS with Omise test cards, orders list/detail, cancel, mobile width. LINE sign-in needs a LINE Login channel whose callback includes `http://localhost:5179/api/auth/line/callback`.

## Left to the builder

- Exact CSS within the existing design tokens (colours, fonts, radii) of `kan_page.html`.
- How `kan_build.js` inlines the shared modules into the single-file preview copies.
- Toast/dialog implementation details, focus management specifics.
- Thai date formatting via `Intl.DateTimeFormat('th-TH', { timeZone: 'Asia/Bangkok' })` or similar.
