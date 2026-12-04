# KAN Storefront Wiring Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the KAN landing page into a working shop: cart drawer, LINE sign-in, address, PromptPay/card checkout and a "คำสั่งซื้อของฉัน" page, all talking to the existing API through `/api`, deployable to Cloudflare Pages.

**Architecture:** Plain ES modules in `src/web/` (cart, API client, catalog, sync, formatting, proxy, drawer) shared by the landing page and two new pages. `src/kan_build.js` emits a deployable `site/` (separate asset files) plus the old single-file preview copies (modules inlined). A Cloudflare Pages Function and a local `src/dev.js` both forward `/api/*` to the API so the browser sees one origin.

**Tech Stack:** Vanilla JS (ES2022 modules), CSS, Node 18.19+ (`node:test`, built-in `fetch`/`Request`/`Response`), Cloudflare Pages Functions, Omise.js, existing Fastify 4 API.

**Spec:** `docs/superpowers/specs/2026-12-04-kan-storefront-design.md` (API contract: `docs/superpowers/specs/2026-12-03-kan-api-design.md`).

## Global Constraints

- No framework, no bundler, no new npm dependencies for the storefront.
- Browser calls the API only as same-origin `fetch('/api' + path, { credentials: 'same-origin' })`.
- Money is integer satang; display `฿1,050` (no decimals unless satang ≠ 0, then 2 decimals: `฿1,050.50`).
- Local cart key `kan_cart_v1` in `localStorage`; stores slugs, never product ids; `MAX_QTY = 99`.
- Product slugs `light-roast`, `medium-roast`, `dark-roast`; bundle slug `3-pack` (`pick_count` 3, duplicates allowed).
- Payment window 30 minutes (`cancelled_at ≥ created_at + 30 min` ⇒ label "หมดเวลาชำระ").
- New UI copy is Thai, exactly as written in the spec; landing-page copy stays English.
- All asset references in generated pages are absolute `/assets/...`.
- Dev server port 5179; local API `http://localhost:3000`; `API_ORIGIN` env overrides both proxies' target.
- Shared modules in `src/web/` use only `import { … } from './x.js'` and `export function|const|class` (no default exports, no `export { }` lists) — the preview build inlines them by text.
- Never commit `.env` or `.superpowers/`. Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Do not push.
- Storefront tests: `npm test` at repo root (runs `cd test && node --test`), test files `test/web/*.test.mjs`. Server tests: `cd server && npm test` (needs Postgres on 5434).

## Review Focus

1. **Reload/abandon mid-checkout** — after `POST /checkout` succeeds, a reload or pay failure must land on `/checkout?order=<no>`, never "ตะกร้ายังว่าง" (Task 7 test: `afterOrderCreated` URL).
2. **Stale local cart vs. server** — a slug removed from the catalog or rejected with 422 is dropped and reported, the rest still syncs (Task 6 tests).
3. **Proxy loses cookies or follows redirects** — two `set-cookie` headers must both reach the browser and a 302 must pass through unchanged (Task 3 tests).
4. **API unreachable on the landing page** — page still renders and the cart still works with fallback prices (Task 4 `loadCatalog` fallback test).
5. **Double-submit** — pressing สั่งซื้อและชำระเงิน twice creates one order (Task 7: `createSubmitGuard` test).

---

### Task 1: Storefront test harness and pure shared modules

**Files:**
- Create: `package.json` (root), `src/web/package.json`, `src/web/money.js`, `src/web/status.js`, `src/web/cart.js`, `src/web/api.js`
- Test: `test/web/money.test.mjs`, `test/web/status.test.mjs`, `test/web/cart.test.mjs`, `test/web/api.test.mjs`

**Interfaces:**
- Produces:
  - `formatBaht(satang: number): string`
  - `statusLabel(order: { status, created_at, cancelled_at }): { text: string, tone: 'wait'|'ok'|'ship'|'done'|'off' }`; `PAYMENT_TTL_MS = 30*60*1000`
  - `createCart(storage = globalThis.localStorage): Cart` with `lines()`, `addProduct(slug, qty = 1)`, `addBundle(bundleSlug, picks: string[])`, `setQty(index, qty)` (0 removes), `remove(index)`, `clear()`, `count()`, `onChange(fn): () => void`, `reload()` (re-read storage, fire onChange — browser glue calls it on the `storage` event); constants `CART_KEY = 'kan_cart_v1'`, `MAX_QTY = 99`. Line shapes exactly as the spec: `{ kind:'product', slug, qty }` / `{ kind:'bundle', bundle, picks, qty }`.
  - `createApi(fetchFn = globalThis.fetch): (path, { method = 'GET', body } = {}) => Promise<any>`; `class ApiError extends Error { status, code }`; `loginUrl(redirectPath): string`; `errorText(err): string` (Thai).

- [ ] **Step 1: Root tooling.** Root `package.json`: `{ "name": "kan-storefront", "private": true, "engines": { "node": ">=18.19" }, "scripts": { "build": "node src/kan_build.js", "dev": "node src/dev.js", "test": "cd test && node --test" } }` (no `"type"` — `src/*.js` build scripts stay CommonJS). `src/web/package.json`: `{ "type": "module" }`.

- [ ] **Step 2: Write failing tests.**

```js
// money.test.mjs
assert.equal(formatBaht(105000), '฿1,050');
assert.equal(formatBaht(0), '฿0');
assert.equal(formatBaht(105050), '฿1,050.50');
assert.equal(formatBaht(123456700), '฿1,234,567');

// status.test.mjs
const c = '2026-12-04T10:00:00.000Z';
assert.equal(statusLabel({ status: 'pending_payment', created_at: c }).text, 'รอชำระเงิน');
for (const [s, t] of [['paid','ชำระแล้ว'],['packing','กำลังแพ็ก'],['shipped','จัดส่งแล้ว'],['delivered','ได้รับแล้ว'],['refunded','คืนเงินแล้ว']])
  assert.equal(statusLabel({ status: s, created_at: c }).text, t);
assert.equal(statusLabel({ status: 'cancelled', created_at: c, cancelled_at: '2026-12-04T10:29:59.999Z' }).text, 'ยกเลิกแล้ว');
assert.equal(statusLabel({ status: 'cancelled', created_at: c, cancelled_at: '2026-12-04T10:30:00.000Z' }).text, 'หมดเวลาชำระ');
assert.equal(statusLabel({ status: 'cancelled', created_at: c, cancelled_at: null }).text, 'ยกเลิกแล้ว');
assert.equal(statusLabel({ status: 'weird', created_at: c }).text, 'weird');

// cart.test.mjs — fakeStorage() = Map-backed { getItem, setItem, removeItem }
'adds and merges product lines'      addProduct('light-roast'); addProduct('light-roast', 2) → lines() deepEqual [{kind:'product',slug:'light-roast',qty:3}]
'bundles merge only on identical picks' addBundle('3-pack',['light-roast','dark-roast','light-roast']) twice → one line qty 2; with ['dark-roast','light-roast','light-roast'] → second line
'count sums line qty, bundle counts 1' product qty 2 + bundle qty 1 → count() === 3
'qty clamps to 1..99'                 setQty(0, 500) → 99; addProduct to a 99 line stays 99
'setQty 0 and remove delete the line'
'persists under kan_cart_v1'          new createCart(sameStorage).lines() equals the first cart's
'corrupt storage is an empty cart'    storage holds '{oops' or '{"lines":[{"kind":"x"}]}' → lines() deepEqual []
'onChange fires on every mutation and unsubscribe stops it'
'clear empties'

// api.test.mjs — fake fetch records (url, init) and returns new Response(...)
'prefixes /api and sends JSON'  api('/cart/items',{method:'POST',body:{a:1}}) → url '/api/cart/items', init.method 'POST', init.credentials 'same-origin', content-type 'application/json', body '{"a":1}'
'GET has no body or content-type'
'204 resolves null'
'error body becomes ApiError'   409 {error:{code:'order_not_payable',message:'x'}} → rejects ApiError {status:409, code:'order_not_payable'}
'non-JSON error'                500 text → ApiError {status:500, code:'http_500'}
'502 → upstream_unavailable'    502 {error:{code:'upstream_unavailable'}} → code 'upstream_unavailable'
'fetch throws → network'        → ApiError {status:0, code:'network'}
'loginUrl encodes'              loginUrl('/checkout?order=KAN-20261204-0001') === '/api/auth/line/login?redirect=%2Fcheckout%3Forder%3DKAN-20261204-0001'
'errorText maps codes'          errorText(new ApiError(422,'out_of_stock')) === 'สินค้าบางรายการหมด'; unknown code → 'เกิดข้อผิดพลาด ลองใหม่อีกครั้ง'; 'network' → 'เชื่อมต่อไม่ได้ ลองใหม่อีกครั้ง'
```

`errorText` table (exact copy): `out_of_stock` สินค้าบางรายการหมด · `cart_empty` ตะกร้ายังว่าง · `product_inactive` สินค้าบางรายการไม่มีจำหน่ายแล้ว · `bundle_incomplete` เลือกรสให้ครบ 3 ถุงก่อน · `qty_too_large` จำนวนมากเกินไป · `order_not_payable` คำสั่งซื้อนี้ชำระเงินไม่ได้แล้ว · `payment_window_closing` ใกล้หมดเวลาชำระ กรุณาสั่งซื้อใหม่ · `unauthenticated` กรุณาเข้าสู่ระบบ · `network` / `upstream_unavailable` เชื่อมต่อไม่ได้ ลองใหม่อีกครั้ง · otherwise เกิดข้อผิดพลาด ลองใหม่อีกครั้ง.

- [ ] **Step 3: Run `npm test`** — expect failures (modules missing).
- [ ] **Step 4: Implement the four modules.** `formatBaht` via `Intl.NumberFormat('en-US')`. `cart` writes the whole `{ lines }` JSON on each mutation; validation on read drops malformed lines.
- [ ] **Step 5: Run `npm test`** — all pass.
- [ ] **Step 6: Commit** `feat(web): shared cart, api, money and status modules`.

---

### Task 2: API additions — order list fields and TRUST_PROXY

**Files:**
- Modify: `server/src/routes/orders.js` (list query + `summarySchema`), `server/src/config.js`, `server/src/app.js:20`, `server/.env.example`, `docs/superpowers/specs/2026-12-03-kan-api-design.md` (`GET /orders` row, config list)
- Test: `server/test/api/orders.test.js`, `server/test/api/config.test.js` (or wherever config parsing is tested)

**Interfaces:**
- Produces: `GET /orders` rows add `carrier`, `tracking_no`, `cancelled_at` (nullable strings). `config.trustProxy: boolean` from `TRUST_PROXY` (`'true'` → true, default false), passed as `Fastify({ trustProxy: config.trustProxy, … })`.

- [ ] **Step 1: Failing tests.** `orders.test.js`: "order list includes carrier, tracking_no and cancelled_at" — create an order, cancel it → list row has `cancelled_at` non-null, `carrier === null`, `tracking_no === null`; ship one via the admin PATCH (or direct DB update in the test's existing style) → row shows `carrier`/`tracking_no`. Config test: "TRUST_PROXY defaults to false and parses true". App test: with `trustProxy: true`, a request with `x-forwarded-for: 203.0.113.9` stores that IP on the session created by the login callback (use the existing auth harness), and without it does not.
- [ ] **Step 2: Run `cd server && npm test`** — new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `cd server && npm test`** — all pass.
- [ ] **Step 5: Commit** `feat(api): order list tracking fields, TRUST_PROXY`.

---

### Task 3: `/api` proxy — Cloudflare function and local dev server

**Files:**
- Create: `src/web/proxy.js`, `functions/api/[[path]].js`, `src/dev.js`
- Modify: `.claude/launch.json` (`kan` entry → `node src/dev.js`, port 5179)
- Test: `test/web/proxy.test.mjs`, `test/web/dev.test.mjs`

**Interfaces:**
- Produces:
  - `proxy(request: Request, apiOrigin: string, fetchFn = fetch): Promise<Response>` — target `apiOrigin + pathname without leading '/api' + search`; copies headers except `host`, sets `x-forwarded-for` (from `cf-connecting-ip`, if present), `x-forwarded-host`, `x-forwarded-proto`; body = `await request.arrayBuffer()` unless GET/HEAD; `redirect: 'manual'`; returns `new Response(upstream.body, { status, statusText, headers: upstream.headers })`; fetch throws → 502 JSON `{ error: { code: 'upstream_unavailable', message: 'API unreachable' } }`.
  - `functions/api/[[path]].js`: `export const onRequest = ({ request, env }) => proxy(request, env.API_ORIGIN);` importing `../../src/web/proxy.js`.
  - `src/dev.js` (CommonJS): `module.exports = { resolveStatic(root, urlPath): string|null, createDevServer({ root, apiOrigin }): http.Server }`; when run directly, serves `site/` on 5179 with `apiOrigin = process.env.API_ORIGIN || 'http://localhost:3000'`. `/api/*` goes through `proxy` (loaded with dynamic `import()`); it converts node req → `Request` and writes the `Response` back, writing every `set-cookie` separately (`headers.getSetCookie?.()` with a fallback to `get('set-cookie')`).
  - `resolveStatic` rules: `/` → `index.html`; `/checkout` → `checkout.html`; `/orders` and `/orders/<anything>` → `orders.html`; otherwise the file under root if it exists and stays inside root (reject `..`); else `null` (404).

- [ ] **Step 1: Failing tests.**

```
proxy.test.mjs (fake fetch captures the Request/URL+init)
'strips /api and keeps query'  GET http://kan.pages.dev/api/orders?x=1 → fetched 'https://api.test/orders?x=1'
'forwards method, body, cookie, origin'  POST with body '{"a":1}', cookie 'kan_session=t', origin 'https://kan.pages.dev' → same in forwarded init; no host header from the incoming request
'sets x-forwarded-*'           cf-connecting-ip '203.0.113.9' → x-forwarded-for '203.0.113.9', x-forwarded-host 'kan.pages.dev', x-forwarded-proto 'https'
'does not follow redirects'    init.redirect === 'manual'; upstream 302 Location 'https://access.line.me/…' → response 302 with same Location
'keeps two set-cookie headers' upstream headers appended set-cookie 'a=1' and 'b=2' → response.headers.getSetCookie() deepEqual ['a=1','b=2'] (skip assertion if getSetCookie is undefined on this Node)
'502 when upstream throws'     → status 502, body.error.code 'upstream_unavailable'

dev.test.mjs (temp dir with index.html, checkout.html, orders.html, assets/a.js)
resolveStatic: '/'→index.html, '/checkout'→checkout.html, '/orders'→orders.html, '/orders/KAN-20261204-0001'→orders.html, '/assets/a.js'→assets/a.js, '/nope'→null, '/../package.json'→null
'dev server proxies /api'      createDevServer({ root, apiOrigin: <tiny http server on port 0 that echoes path and sets two cookies> }) → GET /api/me reaches upstream as '/me' and the client sees both set-cookie values
```

- [ ] **Step 2: Run `npm test`** — fail.
- [ ] **Step 3: Implement** `proxy.js`, the function file, `dev.js`; update `.claude/launch.json` (`"kan": { runtimeExecutable: "node", runtimeArgs: ["src/dev.js"], port: 5179 }`; leave `stride` alone; `src/serve.js` unchanged).
- [ ] **Step 4: Run `npm test`** — pass.
- [ ] **Step 5: Commit** `feat(web): /api proxy for Cloudflare Pages and local dev server`.

---

### Task 4: Build `site/` plus preview copies, and the catalog module

**Files:**
- Modify: `src/kan_build.js`, `src/kan_page.html` (no visual change: only placeholders), `.gitignore` (add `site/`)
- Create: `src/web/catalog.js`, `src/site.css` (base tokens/fonts for the new pages; filled out in Tasks 7–8), placeholder `src/checkout.html`, `src/checkout.js`, `src/orders.html`, `src/orders.js` (minimal valid pages so the build has inputs)
- Delete: `deploy/index.html`
- Test: `test/web/build.test.mjs`, `test/web/catalog.test.mjs`

**Interfaces:**
- Consumes: `createApi` (Task 1).
- Produces:
  - `kan_build.js` (CommonJS): `module.exports = { build({ outRoot }), inlineModules(code: string, fromDir: string, seen = new Set()): string }`; run directly → `build({ outRoot: <repo root> })`.
  - `build` writes `outRoot/site/{index.html, checkout.html, orders.html, _redirects, assets/{kan_app.js, checkout.js, orders.js, site.css, sheet.webp, web/*.js, fonts/{cinzel,inter,mono400,mono500}.woff2}}`, and `outRoot/kan.html`, `outRoot/kan_artifact.html` (single-file, as today, with `inlineModules` applied to `kan_app.js`). Stops writing `deploy/`.
  - In `site/index.html`: font URLs `/assets/fonts/<name>.woff2`, `--sheet:url("/assets/sheet.webp")`, and `<script type="module" src="/assets/kan_app.js"></script>` instead of the inline app; `__SHEET__` inside `kan_app.js` → `/assets/sheet.webp`.
  - `_redirects` content exactly `/orders/*   /orders.html   200\n`.
  - `inlineModules` replaces each `import { … } from './web/x.js';` (and `./x.js` inside `web/`) with that module's text with leading `export ` removed, recursively, each module at most once.
  - `catalog.js`: `loadCatalog(api): Promise<Catalog>`; `Catalog = { live: boolean, products: { [slug]: { id: number|null, name, price_satang, in_stock } }, bundle: { slug: '3-pack', price_satang, pick_count: 3 } }`; `FALLBACK_CATALOG` (Light/Medium/Dark Roast at 39000, `in_stock: true`, ids null; 3-pack 105000); `catalogFromApi(products, bundle)`; `pickNames(picks: string[], catalog): string` → `'Light · Medium · Dark'` (name minus trailing " Roast").

- [ ] **Step 1: Failing tests.**

```
catalog.test.mjs
'maps API products by slug'  fake api returns [{id:7,slug:'light-roast',name:'Light Roast',price_satang:39000,in_stock:false},…] and bundle {slug:'3-pack',price_satang:105000,pick_count:3} → products['light-roast'] deepEqual {id:7,name:'Light Roast',price_satang:39000,in_stock:false}, live true
'falls back when API fails'  api rejects ApiError network → deepEqual FALLBACK_CATALOG with live false
'pickNames'                  pickNames(['light-roast','medium-roast','dark-roast'], FALLBACK_CATALOG) === 'Light · Medium · Dark'

build.test.mjs (build({ outRoot: tmp }) after copying nothing — build reads src/ from the repo, writes into tmp)
'site has every file'        site/index.html, checkout.html, orders.html, _redirects, assets/kan_app.js, assets/sheet.webp, assets/fonts/inter.woff2, assets/web/cart.js exist
'site index uses asset urls' index.html contains '/assets/sheet.webp' and 'src="/assets/kan_app.js"', contains no '__' placeholder (/__[A-Z0-9]+__/) and no 'base64,'
'_redirects exact'
'preview is single-file'     tmp/kan.html contains no "from './web/" and no 'src="/assets/'; contains 'kan_cart_v1'
'no deploy dir'              tmp/deploy does not exist
inlineModules: given a temp dir with a.js `import { b } from './b.js';\nexport const a = b + 1;` and b.js `export const b = 1;` → output contains 'const b = 1;' once, 'const a = b + 1;', and no 'import'/'export'
```

- [ ] **Step 2: Run `npm test`** — fail.
- [ ] **Step 3: Implement.** `kan_app.js` gets one import line for now: `import { CART_KEY } from './web/cart.js';` (referenced so the preview test sees `kan_cart_v1`; real wiring is Task 5). Delete `deploy/index.html`; add `site/` to `.gitignore`.
- [ ] **Step 4: Run `npm test` and `npm run build`**; open nothing yet. `git status` shows `kan.html`/`kan_artifact.html` regenerated.
- [ ] **Step 5: Commit** `feat(build): emit site/ for Cloudflare Pages, catalog module`.

---

### Task 5: Landing page — real catalog, cart, drawer, account icon

**Files:**
- Create: `src/web/drawer.js`
- Modify: `src/kan_app.js` (cart section ~lines 496–620, nav refs line 79), `src/kan_page.html` (header markup, drawer markup, drawer CSS in the existing `<style>`)
- Test: `test/web/drawer.test.mjs`

**Interfaces:**
- Consumes: `createCart`, `MAX_QTY` (Task 1), `createApi`, `errorText` (Task 1), `loadCatalog`, `FALLBACK_CATALOG`, `pickNames` (Task 4), `formatBaht`.
- Produces:
  - `drawerRows(lines, catalog): Row[]` (pure) where `Row = { index, title, sub: string|null, qty, price: string, canDec: boolean, canInc: boolean }` — product: `title` = catalog name, `sub` null; bundle: `title` 'ชุด 3 ถุง', `sub` = `pickNames(picks)`; `price` = `formatBaht(unit × qty)`; `canDec = qty > 1`, `canInc = qty < MAX_QTY`. Lines whose slug is unknown to the catalog are still shown with the slug as title and price '—'.
  - `mountDrawer({ root: HTMLElement, cart, getCatalog: () => Catalog }): { open(), close(), render() }` — DOM per the spec sketch; Esc/backdrop/✕ close; focus trap; `body` scroll lock; empty → 'ตะกร้ายังว่าง' + disabled button; button text 'ชำระเงิน' → `location.href = '/checkout'`.
  - Landing behaviour (in `kan_app.js`): `FL` entries gain `slug`; on load `loadCatalog(createApi())` then update card add buttons / 3-pack thumbs for `in_stock` (disabled, label "หมด" on the card, thumbs not pickable) and `#buy .pr` from `bundle.price_satang`; `.add` click → `cart.addProduct(FL[i].slug)` inside the existing `fly` callback; `#buy` → `cart.addBundle('3-pack', pack.map(i => FL[i].slug))`; badge = `cart.count()` via `cart.onChange` (keep the existing badge animations, replacing `setCart`'s counter); `window` `storage` event → `cart.reload()`; `#basket` click → drawer open; new account chip (`<a class="chip" id="account" href="/orders" aria-label="คำสั่งซื้อของฉัน">` with a person icon, left of `#basket`); `?login=failed` → toast 'เข้าสู่ระบบไม่สำเร็จ ลองอีกครั้ง', `?login=cancelled` → 'ยกเลิกการเข้าสู่ระบบ', `?cart=open` → open drawer; each then removed via `history.replaceState`.

- [ ] **Step 1: Failing tests** (`drawer.test.mjs`, pure `drawerRows` only):

```
product row      [{kind:'product',slug:'medium-roast',qty:2}] → [{index:0,title:'Medium Roast',sub:null,qty:2,price:'฿780',canDec:true,canInc:true}]
bundle row       [{kind:'bundle',bundle:'3-pack',picks:['light-roast','medium-roast','dark-roast'],qty:1}] → title 'ชุด 3 ถุง', sub 'Light · Medium · Dark', price '฿1,050', canDec false
max qty          qty 99 → canInc false
unknown slug     slug 'old-roast' → title 'old-roast', price '—'
```

- [ ] **Step 2: Run `npm test`** — fail.
- [ ] **Step 3: Implement** `drawerRows`, `mountDrawer`, the CSS (right panel `min(420px, 100vw)`, full width under 768 px, slide via `transform`, no animation under `prefers-reduced-motion`; Thai font stack appended: `"Noto Sans Thai","Leelawadee UI",Thonburi,sans-serif`), and the `kan_app.js` wiring. Keep the `<div id="drawer">` markup in `kan_page.html` so both builds get it.
- [ ] **Step 4: Run `npm test`, `npm run build`.** Start the API (`cd server && npm run dev`, Postgres up, seeded) and `preview_start` `kan`; check: badge counts after adding a bag and a 3-pack, drawer shows both rows per the sketch, +/−/ลบ work, reload keeps the cart, `/?cart=open` opens the drawer, mobile width (375 px) full-width drawer, stop the API → page still works with fallback prices. Screenshot the drawer.
- [ ] **Step 5: Commit** `feat(web): cart drawer and live catalog on the landing page`.

---

### Task 6: Cart sync module

**Files:**
- Create: `src/web/sync.js`
- Test: `test/web/sync.test.mjs`

**Interfaces:**
- Consumes: `cart` (Task 1), `Catalog` (Task 4), `api` (Task 1).
- Produces: `syncCart({ api, cart, catalog }): Promise<{ priced, dropped: Line[] }>` — requires `catalog.live`; `DELETE /cart`; then for each local line in order: product → `POST /cart/items { product_id, qty }`; bundle → `POST /cart/items { bundle_slug, picks: [ids], qty }`; a line with any slug missing from `catalog.products` or whose POST rejects with `status === 422` is removed from the local cart and added to `dropped`; any other error rethrows; finally `priced = await api('/cart')`. Also `warningsByLine(priced): Map<itemId, string[]>` mapping each warning to the priced line(s) it concerns: `item_id` match, or for `product_id` the product line with that id and every bundle line whose picks include it; Thai text: `product_inactive` → `'<name> ไม่มีจำหน่ายแล้ว'`, `insufficient_stock` → `'<name> เหลือไม่พอ'` (name from the priced line / pick).

- [ ] **Step 1: Failing tests.**

```
'replaces server cart then adds lines in order'  recorded calls deepEqual [['DELETE','/cart'],['POST','/cart/items',{product_id:1,qty:2}],['POST','/cart/items',{bundle_slug:'3-pack',picks:[1,2,3],qty:1}],['GET','/cart']]
'unknown slug is dropped locally and reported'   dropped has the line; local cart no longer has it; no POST for it
'422 line is dropped, others continue'
'500 rethrows'                                  rejects with the ApiError
'not live catalog throws'                       loadCatalog fallback → rejects Error('catalog unavailable')
warningsByLine: insufficient_stock on product 2 → message on the product line with product_id 2 and on a bundle line whose picks contain product 2
```

- [ ] **Step 2: Run `npm test`** — fail. **Step 3: Implement.** **Step 4: Run `npm test`** — pass.
- [ ] **Step 5: Commit** `feat(web): cart sync against the API cart`.

---

### Task 7: Checkout page

**Files:**
- Modify: `src/checkout.html`, `src/checkout.js`, `src/site.css`
- Test: `test/web/checkout.test.mjs`

**Interfaces:**
- Consumes: everything above; `GET /me`, `/me/addresses`, `POST /me/addresses`, `POST /checkout`, `GET /orders/:no`, `POST /orders/:no/pay`, `GET /config`.
- Produces (pure, exported from `checkout.js` and unit-tested; the rest is DOM glue):
  - `validateAddress(fields): { ok: boolean, errors: { [field]: string } }` — required: `recipient_name, phone (^0[0-9]{8,9}$), line1, subdistrict, district, province, postal_code (^[0-9]{5}$)`; `line2` optional (empty → null). Error copy: 'กรุณากรอก', phone 'เบอร์โทรไม่ถูกต้อง', postal 'รหัสไปรษณีย์ 5 หลัก'.
  - `afterOrderCreated(orderNo, { cart, history })` — `cart.clear()` then `history.replaceState(null, '', '/checkout?order=' + encodeURIComponent(orderNo))`.
  - `createSubmitGuard(): (fn) => Promise` — while one call is pending, further calls return the same promise without calling `fn` again.
  - `countdown(expiresAtIso, nowMs): string` — `'mm:ss'`, `'00:00'` when past.
  - `pollUntilPaid({ api, orderNo, intervalMs = 4000, isVisible = () => true, sleep })` — resolves `'paid'` when `GET /orders/:no` status ≠ `pending_payment` and is `paid` (or later), `'closed'` when `cancelled`; skips fetches while not visible.
- Page behaviour exactly per the spec's "Checkout page" section (sections 1–4, resume mode `?order=`, PromptPay QR + countdown + polling, card via Omise.js loaded on demand with `Omise.setPublicKey(config.omise_public_key)` and `Omise.createToken('card', { name, number, expiration_month, expiration_year, security_code }, cb)`, 3-DS redirect to `authorize_uri`, failed → `failure_message`, thank-you view 'ขอบคุณครับ ได้รับคำสั่งซื้อแล้ว' with link `/orders/<no>`). Login button → `loginUrl(location.pathname + location.search)`. Summary lines from `priced.items`; bundle picks shown as `'<Name> ×<qty>'` joined by ' · '; shipping 0 → 'ส่งฟรี'; `warningsByLine` messages under lines; while warnings exist the order button is disabled and 'แก้ไขตะกร้า' links to `/?cart=open`; dropped lines notice 'บางรายการไม่มีจำหน่ายแล้ว และถูกนำออกจากตะกร้า'.

- [ ] **Step 1: Failing tests** for the five pure functions:

```
validateAddress: full valid → ok; phone '12345' → errors.phone 'เบอร์โทรไม่ถูกต้อง'; postal '1011' → 'รหัสไปรษณีย์ 5 หลัก'; missing district → 'กรุณากรอก'; line2 '' → ok
afterOrderCreated: fake cart.clear called; fake history.replaceState called with (null,'','/checkout?order=KAN-20261204-0001')
createSubmitGuard: guard(fn) twice before resolve → fn called once, both get same result; after resolve a new call runs fn again; after reject the guard is released
countdown: (now+125000) → '02:05'; past → '00:00'
pollUntilPaid: statuses pending,pending,paid → 'paid' after 3 fetches (fake sleep); cancelled → 'closed'; isVisible false then true → no fetch while hidden
```

- [ ] **Step 2: Run `npm test`** — fail. **Step 3: Implement** pure functions, then page markup/CSS/glue (styles reuse the landing tokens `--ink`, `--cream`, fonts from `/assets/fonts/`).
- [ ] **Step 4: Run `npm test`, `npm run build`.** Browser check via `preview_start kan` against the local API with Omise **test** keys in `server/.env`: signed-out view; LINE sign-in (needs the user's LINE channel with callback `http://localhost:5179/api/auth/line/callback` — if unavailable, stop and tell the user; do not fake a session); add address; PromptPay QR shows with countdown; reload after order creation lands on `?order=`; card success with Omise test card `4242 4242 4242 4242`, failure with `4111 1111 1114 0011`, 3-DS flow if enabled on the test account. Screenshot the QR view.
- [ ] **Step 5: Commit** `feat(web): checkout page with LINE sign-in, address and Omise payment`.

---

### Task 8: Orders page

**Files:**
- Modify: `src/orders.html`, `src/orders.js`, `src/site.css`
- Test: `test/web/orders.test.mjs`

**Interfaces:**
- Consumes: `statusLabel`, `formatBaht`, `api`, `loginUrl`, `errorText`; `GET /orders` (Task 2 fields), `GET /orders/:no`, `POST /orders/:no/cancel`, `POST /auth/logout`.
- Produces (pure, unit-tested):
  - `parseRoute(pathname): { view: 'list' } | { view: 'detail', orderNo }` — `/orders`, `/orders/` → list; `/orders/KAN-20261204-0001` → detail (decoded).
  - `formatThaiDate(iso): string` via `Intl.DateTimeFormat('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', year: 'numeric' })`.
  - `orderActions(order): { pay: boolean, cancel: boolean, tracking: string|null }` — pay/cancel only for `pending_payment`; tracking `'<carrier> · <tracking_no>'` when both present.
  - `awaitingCardResult(order, nowMs): boolean` — `pending_payment` and newest payment (by `created_at`) is `method 'card'`, `status 'pending'`, created ≤ 15 min before now.
- Page behaviour exactly per the spec's "Orders page" section (sign-in redirect on 401 to `loginUrl(location.pathname)`, header with logout, list rows, จ่ายต่อ → `/checkout?order=<no>`, ยกเลิก with `confirm('ยกเลิกคำสั่งซื้อนี้?')`, empty state 'ยังไม่มีคำสั่งซื้อ', detail with items/address/totals/tracking/timeline, 404 → 'ไม่พบคำสั่งซื้อนี้', card-return re-fetch every 3 s up to 30 s with 'กำลังตรวจสอบการชำระเงิน…').

- [ ] **Step 1: Failing tests** for the four pure functions (include: `parseRoute('/orders/KAN-20261204-0001')`; `orderActions` for shipped with carrier 'Kerry', tracking 'KEX1' → `{pay:false,cancel:false,tracking:'Kerry · KEX1'}`; `awaitingCardResult` true at 14 min, false at 16 min, false when newest is promptpay).
- [ ] **Step 2: Run `npm test`** — fail. **Step 3: Implement.** **Step 4: Run `npm test`, `npm run build`;** browser check: list, detail, cancel a pending order, จ่ายต่อ resumes checkout, logout, `/orders/KAN-00000000-0000` shows not-found. Screenshot the list.
- [ ] **Step 5: Commit** `feat(web): my orders page`.

---

### Task 9: Docs and full verification

**Files:**
- Create: `docs/deploy-storefront.md` (short: Cloudflare Pages settings — build `node src/kan_build.js`, output `site`, env `API_ORIGIN`; API env `APP_ORIGIN`, `API_BASE_URL=https://<name>.pages.dev/api`, `COOKIE_SECURE=true`, `TRUST_PROXY=true`; LINE callback URL; Omise webhook URL to the API host; local dev steps `npm run build && npm run dev` + API)

- [ ] **Step 1: Write the doc.**
- [ ] **Step 2: Run everything:** `npm test`, `cd server && npm test` — all green; `npm run build` clean.
- [ ] **Step 3: End-to-end in the browser** (local API, Omise test mode): add bag + 3-pack → drawer → ชำระเงิน → sign in → address → PromptPay order → mark the charge paid in the Omise test dashboard, then `POST http://localhost:3000/webhooks/omise` with `{"key":"charge.complete","data":{"id":"<chrg id>"}}` (the API re-fetches the charge) → checkout page flips to thank-you → order shows ชำระแล้ว on `/orders`. Report anything not verifiable (e.g. no LINE channel) to the user.
- [ ] **Step 4: Commit** `docs: storefront deploy guide`.
