# คู่มือ Storefront: รันบนเครื่อง และขึ้นระบบจริง

ระบบมี 2 ส่วน: หน้าเว็บ (static, สร้างด้วย `node src/kan_build.js` ไปที่ `site/`) กับ API (`server/`, Fastify + Postgres)
เบราว์เซอร์เรียก API ผ่าน path `/api/*` บนโดเมนเดียวกับหน้าเว็บ (proxy) เพื่อให้ cookie ล็อกอินเป็น first-party

## 1. รันบนเครื่อง

### 1.1 ฐานข้อมูล

```bash
cd server
npm install
npm run db:up        # docker compose up -d (Postgres 16 พอร์ต 5434)
npm run db:migrate
npm run db:seed
```

### 1.2 `server/.env`

สร้างไฟล์ `server/.env` (ไฟล์นี้ถูก gitignore ห้าม commit) ใส่ค่าตามนี้ ตัวที่เป็น `<...>` ให้เปลี่ยนเป็นค่าจริงของคุณเอง:

```
DATABASE_URL=postgres://kan:kan@localhost:5434/kan
APP_ORIGIN=http://localhost:5179
API_BASE_URL=http://localhost:5179/api
LINE_CHANNEL_ID=<LINE Login channel id>
LINE_CHANNEL_SECRET=<LINE Login channel secret>
OMISE_PUBLIC_KEY=<pkey_test_...>
OMISE_SECRET_KEY=<skey_test_...>
```

ค่า optional (มีค่าเริ่มต้น): `PORT` (3000), `COOKIE_SECURE` (false), `TRUST_PROXY` (false), `SESSION_TTL_DAYS` (30),
`LINE_CALLBACK_URL` (เริ่มต้น `${API_BASE_URL}/auth/line/callback`), `SHIPPING_FEE_SATANG` (5000),
`FREE_SHIPPING_MIN_SATANG` (100000), `ORDER_PAYMENT_TTL_MIN` (30), `ADMIN_LINE_USER_IDS` (คั่นด้วย comma)

- LINE: ที่ LINE Developers Console (LINE Login channel) ใส่ Callback URL = `http://localhost:5179/api/auth/line/callback`
- Omise: ใช้ **test keys** (`pkey_test_` / `skey_test_`) จาก Omise dashboard โหมด Test เท่านั้น

### 1.3 เริ่มระบบ

```bash
# terminal 1: API (อ่าน .env จากโฟลเดอร์ server)
cd server
npm run dev          # http://localhost:3000

# terminal 2: หน้าเว็บ (โฟลเดอร์ root)
npm run build
npm run dev          # http://localhost:5179  (/api ถูกส่งต่อไป API_ORIGIN, ค่าเริ่มต้น http://localhost:3000)
```

เปิด http://localhost:5179

### 1.4 จำลองการจ่าย PromptPay บนเครื่อง

Omise ส่ง webhook เข้า localhost ไม่ได้ ให้จำลองเอง:

1. สั่งซื้อและเลือก PromptPay จนได้ QR (จะมี charge id รูปแบบ `chrg_test_...`)
2. ใน Omise dashboard (โหมด Test) เปิด charge นั้นแล้วกด mark as paid
3. ยิง webhook เอง (API จะดึง charge จาก Omise ซ้ำเพื่อยืนยัน ไม่เชื่อ body):

```bash
curl -X POST http://localhost:3000/webhooks/omise \
  -H "Content-Type: application/json" \
  -d '{"key":"charge.complete","data":{"id":"<chrg id>"}}'
```

หน้า checkout จะเปลี่ยนเป็นหน้าขอบคุณ และ `/orders` แสดงสถานะ "ชำระแล้ว"

หมายเหตุ: เปิดหน้าเว็บบนเครื่องด้วย `http://localhost:5179` เท่านั้น ห้ามใช้ `127.0.0.1` (การตรวจ Origin จะตอบ 403)
ป้าย "หมดเวลาชำระ" ของหน้าเว็บ (`src/web/status.js`) สมมติว่า `ORDER_PAYMENT_TTL_MIN=30` ถ้าเปลี่ยนค่านี้ต้องแก้ทั้งสองที่พร้อมกัน

## 2. ขึ้นระบบจริง

### 2.1 Cloudflare Workers (หน้าเว็บ + proxy) — ตัวที่ใช้จริง

หน้า Create ของ Cloudflare ตอนนี้พาไปสร้าง Worker เป็นค่าเริ่มต้น repo จึงมี `wrangler.jsonc` + `worker/index.mjs`:
ไฟล์ใน `site/` เป็น static assets และ worker รันก่อนเฉพาะ `/api/*` (ส่งต่อไป `API_ORIGIN`) กับ `/orders/*` (ส่งหน้า orders)

| ตั้งค่า (Workers & Pages → Create → Import a repository) | ค่า |
|---|---|
| Project name | ตรงกับ `name` ใน `wrangler.jsonc` (`kan`) |
| Build command | `npm run build` |
| Deploy command | `npx wrangler deploy` |
| Variable (Settings → Variables and Secrets) | `API_ORIGIN` = origin ของ API ไม่มี `/api` ต่อท้าย |

URL ที่ได้คือ `https://kan.<subdomain ของบัญชี>.workers.dev` ใช้แทน `<name>.pages.dev` ในทุกค่าด้านล่าง

### 2.1b Cloudflare Pages (ทางเลือกเดิม)

| ตั้งค่า | ค่า |
|---|---|
| Build command | `node src/kan_build.js` |
| Build output directory | `site` |
| Root directory | root ของ repo (โฟลเดอร์ `functions/` ต้องอยู่ที่ root ของ repo) |
| Environment variable | `API_ORIGIN` = origin ของ API เช่น `https://api.example.com` (ไม่มี `/api` ต่อท้าย) |

`functions/api/[[path]].js` จะส่งต่อทุก request ที่ขึ้นต้นด้วย `/api/` ไปยัง `API_ORIGIN`

### 2.2 API host (Node 18.19+ ที่ไหนก็ได้ที่รัน `npm start` ในโฟลเดอร์ `server/` และต่อ Postgres ได้)

รัน `npm run db:migrate` กับฐานข้อมูลจริงก่อนครั้งแรก แล้วตั้ง env:

```
DATABASE_URL=<Postgres จริง>
APP_ORIGIN=https://<name>.pages.dev
API_BASE_URL=https://<name>.pages.dev/api
COOKIE_SECURE=true
TRUST_PROXY=true
LINE_CHANNEL_ID=<...>
LINE_CHANNEL_SECRET=<...>
OMISE_PUBLIC_KEY=<...>
OMISE_SECRET_KEY=<...>
```

- ใช้ **live keys** ของ Omise เฉพาะตอน go-live จริง ก่อนหน้านั้นใช้ test keys
- LINE Login channel: Callback URL = `https://<name>.pages.dev/api/auth/line/callback`
- เมื่อ `TRUST_PROXY=true` API host ยังถูกเรียกตรงได้ (จำเป็นสำหรับ Omise webhook) ผู้เรียกตรงจึงปลอม `x-forwarded-for` ได้ (กระทบเฉพาะ IP ใน session log) ถ้าต้องการ ให้จำกัด host ให้รับเฉพาะ IP ของ Cloudflare
- Omise webhook (Dashboard > Webhooks): ชี้ตรงไปที่ API host ไม่ผ่าน Pages: `https://<API host>/webhooks/omise`

### 2.3 ตัวที่เลือกใช้: Vercel (API) + Neon (Postgres) แพ็กเกจฟรี

- **Neon:** สร้าง project region Singapore ใช้ connection string แบบ **pooled** (host มีคำว่า `-pooler`)
  ถ้ามี `&channel_binding=require` ต่อท้ายให้ลบออก
- **Vercel:** Add New → Project → import repo นี้ ตั้ง **Root Directory = `server`** (Framework: Other)
  ที่เหลืออ่านจาก `server/vercel.json`: region `sin1` (Singapore), ทุก path ส่งเข้า `server/api/index.js`
  ใส่ env ตาม 2.2 ทั้งหมดใน Settings → Environment Variables (ค่าลับกรอกที่ Vercel เท่านั้น)
- **migration:** build command รัน `migrate` + `seed` กับ `DATABASE_URL` ทุกครั้งที่ deploy (รันซ้ำได้ ไม่ทับข้อมูลเดิม)
  ระวัง: preview deployment (push branch อื่น) ก็รันกับฐานข้อมูลเดียวกันถ้าตั้ง env ให้ Preview ด้วย ให้ตั้ง env เฉพาะ Production
- **ยกเลิกออเดอร์หมดเวลา:** Vercel ไม่มี process ค้าง จึงไม่มี timer 60 วินาทีแบบ `server.js`
  `src/jobs/lazyExpire.js` จะรันงานนี้ตอนต้น request (ไม่เกินนาทีละครั้งต่อ instance) ออเดอร์ค้างจะถูกยกเลิกและคืนสต็อก
  เมื่อมีคนใช้ร้านครั้งถัดไป ไม่ต้องตั้ง cron และไม่ปลุกฐานข้อมูลตอนไม่มีคนใช้
- สต็อกเริ่มต้นเป็น 0 ทุกตัว (ยังไม่มีหน้า admin) ให้ตั้งใน Neon → SQL Editor:
  `update products set stock_qty = 20 where slug in ('light-roast','medium-roast','dark-roast');`
- จากนั้นตั้ง `API_ORIGIN` ของ Worker = URL ของ Vercel (เช่น `https://kan-api.vercel.app`)
  และ Omise webhook = `https://<vercel url>/webhooks/omise`

## 3. ตรวจสอบหลังขึ้นระบบ

- [ ] `https://<name>.pages.dev/` เปิดได้ สินค้าแสดงครบ
- [ ] `https://<name>.pages.dev/api/...` ตอบจาก API (ไม่ใช่ 404 ของ Pages) และ `API_ORIGIN` ถูกตั้งแล้ว
- [ ] กดชำระเงิน แล้วล็อกอิน LINE ได้ และกลับมาหน้า checkout (callback URL ตรงกับที่ตั้งใน LINE Console)
- [ ] cookie ล็อกอินถูกตั้ง (เช็คใน DevTools ว่า Secure) และรีเฟรชแล้วยังล็อกอินอยู่
- [ ] สร้างออเดอร์ PromptPay (ใช้ test keys ก่อน) ได้ QR
- [ ] หลังจ่าย Omise ส่ง webhook สำเร็จ (ดูใน Omise dashboard) หน้า checkout เป็นหน้าขอบคุณ และ `/orders` แสดง "ชำระแล้ว"
- [ ] เปิด `https://<name>.pages.dev/orders/KAN-…` ตรง ๆ: URL ต้องคงอยู่และแสดงรายละเอียดออเดอร์ ถ้า Pages redirect หรือแสดงหน้ารายการ ให้แก้กฎใน `site/_redirects` (ที่ `src/kan_build.js`) เป็น `/orders/*   /orders   200` (พร้อมแก้ `test/web/build.test.mjs` และบรรทัดใน spec)
- [ ] สลับเป็น live keys เฉพาะเมื่อทุกข้อบนผ่าน แล้วทดสอบสั่งซื้อจริงยอดเล็ก 1 ครั้ง
