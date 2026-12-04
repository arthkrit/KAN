import * as THREE from 'three';
import { createCart, CART_KEY } from './web/cart.js';
import { createApi } from './web/api.js';
import { formatBaht } from './web/money.js';
import { loadCatalog, FALLBACK_CATALOG } from './web/catalog.js';
import { mountDrawer } from './web/drawer.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

/* ================= data ================= */
/* Sprite sheet built by make_sheet.py from the product photos (embedded as a data URI at build time). */
const SHEET_URL = '__SHEET__';
const SW = 2016, SH = 1371;
/* Edit names, colours, tasting notes and back-label copy here. */
const FL = [
  { name: 'Light Roast',  slug: 'light-roast',  box: [24, 24, 640, 591],   col: '#a9b48e', accent: '#7d9159', bit: 0,
    notes: 'Jasmine • Citrus • Honey', body: 'bright acidity, a clean body and floral, citrus notes.' },
  { name: 'Medium Roast', slug: 'medium-roast', box: [688, 24, 640, 591],  col: '#d8b672', accent: '#d9a94e', bit: 1,
    notes: 'Caramel • Milk chocolate • Almond', body: 'a balanced body, gentle sweetness and caramel notes.' },
  { name: 'Dark Roast',   slug: 'dark-roast',   box: [1352, 24, 640, 591], col: '#c47a74', accent: '#b02a35', bit: 2,
    notes: 'Dark chocolate • Caramel • Roasted nuts', body: 'a rich body, low acidity and deep chocolatey notes.' },
];
const N = FL.length;
/* coffee-bean sprites: 0 light cluster, 1 medium cluster, 2 dark cluster, 3 single bean, 4 trio */
const BITS = [[24, 639, 300, 300], [348, 639, 300, 300], [672, 639, 300, 300], [996, 639, 300, 300], [1320, 639, 300, 300]];
const LOGO = [24, 963, 667, 384], MARK = [715, 963, 572, 154];
const NM2 = [['Light', 'Roast'], ['Medium', 'Roast'], ['Dark', 'Roast']];
const STEPS = [
  { h: ['Grown', 'up high'], c: ['1,000 – 1,600 m above sea level.', 'Northern Thailand.'], ang: 0 },
  { h: ['Picked', 'by hand'], c: ['Only ripe cherries.', 'Washed process.'], ang: 180 },
  { h: ['Roasted', 'to order'], c: ['Small batches.', 'Sealed with a one-way valve.'], ang: 360 },
  { h: null, c: null, ang: 720 },
];
const SLOTS = [[0, 0, 300, 0, 0], [300, 22, 232, 4, 16], [545, 46, 214, 8, 26], [770, 82, 198, 12, 34], [975, 122, 184, 15, 40]];
const BH = 591 / 640;
const D2R = Math.PI / 180;

/* ================= helpers ================= */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const fl = j => ((j % N) + N) % N;
const eio = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const sine = t => -(Math.cos(Math.PI * t) - 1) / 2;
function bez(x1, y1, x2, y2) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const X = t => ((ax * t + bx) * t + cx) * t, Y = t => ((ay * t + by) * t + cy) * t;
  return x => {
    if (x <= 0) return 0; if (x >= 1) return 1;
    let lo = 0, hi = 1, t = x;
    for (let i = 0; i < 26; i++) { const v = X(t); if (Math.abs(v - x) < 1e-6) break; if (v < x) lo = t; else hi = t; t = (lo + hi) / 2; }
    return Y(t);
  };
}
const glide = bez(.25, .75, .2, 1);
const entranceEase = bez(.16, 1, .3, 1);
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, t) => { const A = hex(a), B = hex(b); return `rgb(${A.map((v, i) => Math.round(lerp(v, B[i], t))).join(',')})`; };
const rgba = (h, a) => `rgba(${hex(h).join(',')},${a})`;
function spr(el, box, pad = 0) {
  let [x, y, w, h] = box; x -= pad; y -= pad; w += 2 * pad; h += 2 * pad;
  el.style.backgroundSize = `${SW / w * 100}% ${SH / h * 100}%`;
  el.style.backgroundPosition = `${x / (SW - w) * 100}% ${y / (SH - h) * 100}%`;
}
function sprMask(el, box) {
  const [x, y, w, h] = box;
  const s = `${SW / w * 100}% ${SH / h * 100}%`, p = `${x / (SW - w) * 100}% ${y / (SH - h) * 100}%`;
  el.style.webkitMaskSize = el.style.maskSize = s;
  el.style.webkitMaskPosition = el.style.maskPosition = p;
}

const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
const COARSE = matchMedia('(hover: none), (pointer: coarse)').matches;
const FINE = matchMedia('(hover: hover) and (pointer: fine)');
const root = document.documentElement, body = document.body;
body.classList.add('locked');
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
scrollTo(0, 0);

/* ================= DOM ================= */
const glc = $('#gl'), intro = $('#intro');
const nav = $('#nav'), pill = $('#pill'), hl = $('#pill .hl'), links = $$('#pill a'), badge = $('#badge'), basket = $('#basket');
const hero = $('#flavors'), revealEl = $('.reveal'), rings = $('.rings'), bitsWrap = $('.bits'), arc = $('.arc');
const titleEl = $('#title'), countEl = $('#count'), playBtn = $('#play'), autoBtn = $('#auto');
const inside = $('#inside'), inDark = $('.in-dark'), inNum = $('.in-num'), inNumSpan = $('.in-num span'), inBar = $('#inBar');
const inFront = $('#inFront'), ff = $('#inFront .ff'), headEl = $('.in-head'), capEl = $('.in-cap'), iconBtns = $$('.in-icons button'), stormEl = $('.storm');
const shop = $('#shop'), cardsWrap = $('.cards'), range = $('#range'), glow = $('.glow'), glowB = $('.glow .gb'), thumbsWrap = $('.thumbs'), buy = $('#buy'), buyLbl = $('#buy .lbl');

/* ================= state ================= */
let vw = innerWidth, vh = innerHeight;
let pos = -2.6, target = 1, tween = null, curFl = 1, entered = false;
let reveal = null, lastInteract = 0, autoOn = !RM;
let heroU = 1, heroSpread = 1, arcCx = 0, arcCy = 0, heroRatio = 1;
let step = 0, flip = { ang: 0, from: 0, to: 0, start: 0, dur: 1 };
let p1 = 0, p3 = 0, q = 0, poke = null, stripCentered = false, navAct = -1;
let cart = 0; /* badge count shown (the cart itself lives in `store`) */
const ss = { on: false, cur: 0, target: 0 };

/* ================= hero: bits ================= */
const BITDEF = [[.12, .20, 120, -18, 0], [.86, .18, 96, 22, 2], [.07, .74, 84, 12, 3], [.655, .15, 78, -10, 4], [.205, .885, 70, 30, 1]];
const bitEls = BITDEF.map(([x, y, , r, b], i) => {
  const el = document.createElement('div');
  el.className = 'spr bit' + ([1, 3, 4].includes(i) ? ' ph-hide' : '');
  el.style.left = x * 100 + '%'; el.style.top = y * 100 + '%'; el.style.setProperty('--r', r + 'deg');
  spr(el, BITS[b]); bitsWrap.append(el); return el;
});
function layoutBits() {
  const U = Math.min(vw / 1440, vh / 900), ph = vw < 820 ? 1.3 : 1;
  bitEls.forEach((el, i) => { const [, , s, , b] = BITDEF[i], bx = BITS[b]; const w = s * U * ph; el.style.width = w + 'px'; el.style.height = w * bx[3] / bx[2] + 'px'; });
}

/* ================= hero: title / counter ================= */
const mctx = document.createElement('canvas').getContext('2d');
const measure = t => { mctx.font = '700 100px Cinzel'; return mctx.measureText(t).width || t.length * 70; };
const upName = f => FL[f].name.toUpperCase();
function titleSize(f) {
  const n = upName(f);
  if (vw < 820) {
    if (vh <= 500 && vw > vh) return 36;
    const lw = Math.max(...n.split(' ').map(measure));
    return Math.min(clamp(.125 * vw, 40, 64), (vw - 36) * 100 / lw);
  }
  const U = Math.min(vw / 1440, vh / 900);
  return Math.min(96 * U, 760 * U * 100 / measure(n));
}
function buildTitle(f) {
  const tl = document.createElement('span'); tl.className = 'tl';
  upName(f).split(' ').forEach((w, wi) => {
    if (wi) tl.append(' ');
    const wd = document.createElement('span'); wd.className = 'wd';
    for (const ch of w) { const c = document.createElement('span'); c.className = 'ch'; c.textContent = ch; wd.append(c); }
    tl.append(wd);
  });
  return tl;
}
const updTh = () => hero.style.setProperty('--th', titleEl.offsetHeight + 'px');
function setTitle(f, dir, anim) {
  const old = $$('.tl', titleEl);
  const prevSize = titleEl.style.fontSize;
  titleEl.style.fontSize = titleSize(f) + 'px';
  const tl = buildTitle(f); titleEl.append(tl);
  if (!anim || RM) { old.forEach(o => o.remove()); updTh(); return; }
  old.forEach(o => {
    o.classList.add('old'); o.setAttribute('aria-hidden', 'true'); o.style.fontSize = prevSize;
    const chs = $$('.ch', o);
    chs.forEach((c, i) => c.animate([{ transform: 'translateY(0)', opacity: 1 }, { transform: `translateY(${-110 * dir}%)`, opacity: 0 }],
      { duration: 300, delay: 11 * i, easing: 'cubic-bezier(.45,0,.75,.3)', fill: 'forwards' }));
    setTimeout(() => o.remove(), 320 + 11 * chs.length);
  });
  riseIn(tl, dir);
  updTh();
}
function riseIn(tl, dir) {
  $$('.ch', tl).forEach((c, i) => c.animate([{ transform: `translateY(${110 * dir}%)`, opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }],
    { duration: 620, delay: 120 + 22 * i, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'backwards' }));
}
function xfade(el, fn, out = 220, gap = 60, inn = 380) {
  if (RM) { fn(); return; }
  const tok = (el._tok || 0) + 1; el._tok = tok;
  if (el._a) el._a.cancel();
  const a = el.animate([{ translate: '0 0', opacity: 1 }, { translate: '0 -10px', opacity: 0 }], { duration: out, easing: 'cubic-bezier(.5,0,.75,0)', fill: 'forwards' });
  el._a = a;
  setTimeout(() => {
    if (el._tok !== tok) return;
    fn(); a.cancel();
    el._a = el.animate([{ translate: '0 14px', opacity: 0 }, { translate: '0 0', opacity: 1 }], { duration: inn, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'backwards' });
  }, out + gap);
}

/* ================= colour reveal ================= */
function setMask(r) {
  const f = Math.max(60, .35 * r);
  const m = `radial-gradient(circle at ${arcCx}px ${arcCy}px, #000 ${r - f}px, transparent ${r}px)`;
  revealEl.style.webkitMaskImage = m; revealEl.style.maskImage = m;
}
function startReveal(col) {
  finishReveal();
  if (RM) { root.style.setProperty('--flav', col); return; }
  revealEl.style.setProperty('--rv', col); revealEl.style.clipPath = 'none';
  reveal = { col, start: performance.now() };
  setMask(0);
}
function finishReveal() {
  if (!reveal) return;
  root.style.setProperty('--flav', reveal.col);
  revealEl.style.setProperty('--rv', 'transparent');
  revealEl.style.webkitMaskImage = ''; revealEl.style.maskImage = ''; revealEl.style.clipPath = '';
  reveal = null;
}

/* ================= flavour change ================= */
function flavourChange(f, dir) {
  if (f === curFl) return;
  curFl = f;
  setTitle(f, dir, true);
  xfade(countEl, () => { countEl.textContent = '0' + (f + 1); });
  startReveal(FL[f].col);
  cards.forEach((c, i) => c.el.classList.toggle('live', i === f));
  if (step === 3) {
    xfade(headEl, () => { headEl.innerHTML = headHTML(3); }, 240, 40, 460);
    xfade(capEl, () => { capEl.innerHTML = capHTML(3); }, 240, 40, 460);
  }
  assignPieces();
}
function goTo(t, o = {}) {
  if (!entered) return;
  finishReveal();
  const dir = Math.sign(t - pos) || Math.sign(t - target) || 1;
  target = t;
  lastInteract = performance.now();
  if (RM) { pos = t; tween = null; flavourChange(fl(t), dir); return; }
  const dist = Math.abs(t - pos);
  const dur = o.dur ?? 650 + 160 * Math.max(0, Math.ceil(dist - 1e-6) - 1);
  tween = { from: pos, to: t, start: performance.now(), dur, ease: glide, fired: !!o.fireNow, dir };
  if (o.fireNow) flavourChange(fl(t), dir);
}

/* ================= three.js ================= */
let renderer = null, scene, camera, ready = false;
const texF = [], texB = [];
const geoF = [], geoB = [];
let shadowGeo, shadowTex;
try {
  renderer = new THREE.WebGLRenderer({ canvas: glc, antialias: true, alpha: true });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setClearColor(0x000000, 0);
  root.classList.add('gl');
} catch (e) { renderer = null; }

/* Outline of one pouch photo: for every pixel row its left/right edge, for every column its top/bottom edge. */
function outline(canvas) {
  const W = canvas.width, H = canvas.height;
  const a = canvas.getContext('2d').getImageData(0, 0, W, H).data;
  const L = new Int32Array(H).fill(-1), R = new Int32Array(H).fill(-1), T = new Int32Array(W).fill(-1), B = new Int32Array(W).fill(-1);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (a[(y * W + x) * 4 + 3] < 128) continue;
    if (L[y] < 0) L[y] = x; R[y] = x;
    if (T[x] < 0) T[x] = y; B[x] = y;
  }
  return { W, H, L, R, T, B };
}
function makeSurface(back, o) {
  /* Stand-up pouch shaped from the photo's own outline, so the front and back meet exactly at the
     visible edge (an edge-on pouch stays closed): flat sealed band at the top, soft pillow body, rounded bottom. */
  const g = new THREE.PlaneGeometry(1, BH, 72, 72);
  const P = g.attributes.position, UV = g.attributes.uv, TOP = .054, EDGE = .0004;
  const ss = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
  for (let i = 0; i < P.count; i++) {
    const u = UV.getX(i), v = UV.getY(i);
    const px = clamp(Math.round(u * (o.W - 1)), 0, o.W - 1), py = clamp(Math.round((1 - v) * (o.H - 1)), 0, o.H - 1);
    const l = o.L[py], r = o.R[py], t = o.T[px], b = o.B[px];
    let z = EDGE;
    if (l >= 0 && t >= 0 && px > l && px < r && py > t && py < b) {
      // distances to the visible edge as a fraction of the pouch width; the puff eases to zero
      // over the outer band so the alpha-cut edge lies where front and back already touch
      const dx = Math.min(px - l, r - px) / o.W, dt = (py - t) / o.W, db = (b - py) / o.W;
      if (dt >= TOP) {
        const k = ss(.015, .2, dx) * ss(0, .2, dt - TOP) * ss(.01, .16, db);
        z = EDGE + .09 * k + .003 * Math.sin(23 * u + 31 * v) * k;
      }
    }
    P.setZ(i, back ? -z : z);
    if (back) UV.setX(i, 1 - u);
  }
  if (back) { const I = g.index; for (let i = 0; i < I.count; i += 3) { const a = I.getX(i + 1); I.setX(i + 1, I.getX(i + 2)); I.setX(i + 2, a); } }
  g.computeVertexNormals();
  return g;
}
const mkCanvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
function makeTex(cv) { const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; }
function wrap(c, text, maxW) {
  const lines = []; let ln = '';
  text.split(' ').forEach(wd => { const t = ln ? ln + ' ' + wd : wd; if (c.measureText(t).width > maxW && ln) { lines.push(ln); ln = wd; } else ln = t; });
  lines.push(ln); return lines;
}
const track = (c, em) => { if ('letterSpacing' in c) c.letterSpacing = em ? `${em}px` : '0px'; };

function buildTextures(img) {
  const s = img.naturalWidth / SW;
  FL.forEach((f, i) => {
    const [x, y, w, h] = f.box;
    const W = Math.round(w * 1.125), H = Math.round(W * BH);
    const src = [x * s, y * s, w * s, h * s];
    const cf = mkCanvas(W, H); cf.getContext('2d').drawImage(img, ...src, 0, 0, W, H);
    texF[i] = makeTex(cf);
    const o = outline(cf);
    geoF[i] = makeSurface(false, o); geoB[i] = makeSurface(true, o);

    /* back label, drawn inside the mirrored silhouette (modelled on the KAN back-of-pack layout) */
    const cb = mkCanvas(W, H), c = cb.getContext('2d');
    c.save(); c.translate(W, 0); c.scale(-1, 1); c.drawImage(img, ...src, 0, 0, W, H); c.restore();
    c.globalCompositeOperation = 'source-atop';
    const band = H * .062;
    c.fillStyle = '#151515'; c.globalAlpha = .97; c.fillRect(0, band, W, H - band); c.globalAlpha = 1;
    const g = c.createLinearGradient(0, 0, W, 0);
    g.addColorStop(0, 'rgba(0,0,0,.25)'); g.addColorStop(.3, 'rgba(255,255,255,.05)'); g.addColorStop(.55, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(0,0,0,.3)');
    c.fillStyle = g; c.fillRect(0, band, W, H - band);
    c.fillStyle = 'rgba(255,255,255,.07)';
    c.fillRect(.04 * W, .095 * H, .92 * W, 2); c.fillRect(.04 * W, .11 * H, .92 * W, 2);

    const white = '#f3efe8', soft = 'rgba(243,239,232,.72)', acc = f.accent;
    c.textAlign = 'center'; c.textBaseline = 'middle';
    // one-way valve
    c.strokeStyle = 'rgba(255,255,255,.22)'; c.lineWidth = .004 * W;
    c.beginPath(); c.arc(W / 2, .19 * H, .04 * W, 0, Math.PI * 2); c.stroke();
    c.beginPath(); c.arc(W / 2, .19 * H, .026 * W, 0, Math.PI * 2); c.stroke();
    c.fillStyle = 'rgba(255,255,255,.22)';
    for (let k = 0; k < 5; k++) { const a = k / 5 * Math.PI * 2 - Math.PI / 2; c.beginPath(); c.arc(W / 2 + Math.cos(a) * .013 * W, .19 * H + Math.sin(a) * .013 * W, .0035 * W, 0, 7); c.fill(); }

    c.fillStyle = white;
    c.font = `500 ${.07 * W}px Cinzel`; track(c, .02 * W); c.fillText('KAN', W / 2, .29 * H);
    c.font = `500 ${.021 * W}px Inter`; track(c, .006 * W);
    c.fillText('MOUNTAIN ARABICA', W / 2, .345 * H); c.fillText('FROM NORTHERN THAILAND', W / 2, .375 * H);
    track(c, 0);
    c.fillStyle = soft; c.font = `400 ${.02 * W}px Inter`;
    wrap(c, `Grown in the highlands of Northern Thailand, our ${f.name.toLowerCase()} Arabica is handpicked and carefully processed to bring out ${f.body}`, .56 * W)
      .forEach((l, k) => c.fillText(l, W / 2, .43 * H + k * .034 * H));

    // info grid
    const L = .2 * W, R = .8 * W, M = W / 2, top = .545 * H, rh = .08 * H;
    c.fillStyle = acc;
    [0, 1, 2].forEach(k => c.fillRect(L, top + k * rh, R - L, Math.max(1.5, .003 * W)));
    c.fillRect(M, top + .012 * H, Math.max(1.5, .003 * W), 2 * rh - .024 * H);
    const cells = [['ORIGIN', 'NORTHERN THAILAND'], ['PROCESS', 'WASHED'], ['ALTITUDE', '1,000 – 1,600 MASL'], ['ROAST LEVEL', f.name.toUpperCase()]];
    cells.forEach(([a, b], k) => {
      const cx = k % 2 ? M + .03 * W : L + .03 * W, cy = top + Math.floor(k / 2) * rh + rh / 2;
      c.textAlign = 'left';
      c.fillStyle = soft; c.font = `600 ${.017 * W}px Inter`; track(c, .004 * W); c.fillText(a, cx, cy - .014 * H);
      c.fillStyle = white; c.font = `500 ${.018 * W}px Inter`; c.fillText(b, cx, cy + .014 * H);
    });
    c.textAlign = 'left';
    c.fillStyle = soft; c.font = `600 ${.017 * W}px Inter`; c.fillText('TASTING NOTES', L, .76 * H);
    c.fillStyle = white; c.font = `500 ${.02 * W}px Inter`; c.fillText(f.notes.toUpperCase(), L, .785 * H);
    c.fillStyle = acc; c.fillRect(L, .81 * H, R - L, Math.max(1.5, .003 * W));
    // roasted date + barcode
    c.fillStyle = soft; c.font = `600 ${.015 * W}px Inter`; c.fillText('ROASTED DATE', L, .84 * H);
    c.fillStyle = '#fff'; c.beginPath(); c.roundRect(L, .855 * H, .24 * W, .045 * H, .006 * W); c.fill();
    c.font = `400 ${.012 * W}px Inter`; c.fillStyle = soft; track(c, .002 * W); c.fillText('BEST BEFORE 12 MONTHS FROM ROASTED DATE', L, .92 * H);
    track(c, 0);
    const bx0 = .6 * W, bw0 = .2 * W, by0 = .83 * H;
    c.fillStyle = '#fff'; c.beginPath(); c.roundRect(bx0, by0, bw0, .1 * H, .006 * W); c.fill();
    c.fillStyle = '#111'; const r = rng(17 + i * 31); let bx = bx0 + .012 * W, on = true;
    while (bx < bx0 + bw0 - .012 * W) { const bw = (1 + Math.floor(r() * 3)) * .0028 * W; if (on) c.fillRect(bx, by0 + .01 * H, Math.min(bw, bx0 + bw0 - .012 * W - bx), .062 * H); bx += bw; on = !on; }
    c.textAlign = 'center'; c.font = `400 ${.013 * W}px "DM Mono"`; c.fillText(`8 859123 45${i}78${9 - i}`, bx0 + bw0 / 2, by0 + .085 * H);
    texB[i] = makeTex(cb);
  });
}

class Bar {
  constructor() {
    const opt = { transparent: true, side: THREE.DoubleSide, alphaTest: .5, roughness: .62, metalness: 0, clearcoat: .22, clearcoatRoughness: .55, envMapIntensity: .5 };
    this.mf = new THREE.MeshPhysicalMaterial(opt); this.mb = new THREE.MeshPhysicalMaterial(opt);
    this.g = new THREE.Group(); this.g.rotation.order = 'ZYX';
    this.f = new THREE.Mesh(undefined, this.mf); this.b = new THREE.Mesh(undefined, this.mb);
    this.f.userData.bar = this.b.userData.bar = this;
    this.g.add(this.f, this.b);
    this.sm = new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false });
    this.s = new THREE.Mesh(shadowGeo, this.sm); this.s.renderOrder = -1;
    scene.add(this.g, this.s);
    this.fl = -1; this.heroJ = null; this.hide();
  }
  setFl(f) {
    if (f === this.fl) return;
    const first = this.fl < 0;
    this.fl = f; this.mf.map = texF[f]; this.mb.map = texB[f];
    this.f.geometry = geoF[f]; this.b.geometry = geoB[f];
    if (first) { this.mf.needsUpdate = true; this.mb.needsUpdate = true; }
  }
  hide() { this.g.visible = false; this.s.visible = false; this.heroJ = null; }
  place(s) {
    if (s.op <= .01) { this.hide(); return; }
    const sc = s.h / BH, X = s.x - vw / 2, Y = vh / 2 - s.y;
    this.g.visible = true;
    this.g.position.set(X, Y, s.z);
    this.g.scale.set(sc * s.sx, sc * s.sy, sc);
    this.g.rotation.set(s.rx * D2R, s.ry * D2R, -s.rz * D2R);
    const at = Math.max(.02, .5 * s.op);
    this.mf.opacity = this.mb.opacity = s.op; this.mf.alphaTest = this.mb.alphaTest = at;
    const so = .5 * s.op * s.shadow;
    this.s.visible = so > .004;
    this.s.position.set(X, Y - .05 * s.h, s.z - .32 * s.h);
    this.s.scale.set(sc * s.sx * Math.max(.3, Math.abs(Math.cos(s.ry * D2R))), sc * s.sy, 1);
    this.s.rotation.z = -s.rz * D2R;
    this.sm.opacity = so;
  }
}

let pool = [], traveller = null;
if (renderer) {
  scene = new THREE.Scene();
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(new RoomEnvironment(), .04).texture;
  scene.add(new THREE.AmbientLight(0xffffff, .55));
  const key = new THREE.DirectionalLight(0xffffff, 1.1); key.position.set(-.6, .9, 1.4); scene.add(key);
  camera = new THREE.PerspectiveCamera(45, 1, 10, 1000);
  shadowGeo = new THREE.PlaneGeometry(1.25, 1.04 * BH);
  const sc = mkCanvas(128, 128), sx = sc.getContext('2d');
  const rg = sx.createRadialGradient(64, 64, 0, 64, 64, 64);
  rg.addColorStop(0, 'rgba(30,18,40,.55)'); rg.addColorStop(.55, 'rgba(30,18,40,.22)'); rg.addColorStop(1, 'rgba(30,18,40,0)');
  sx.fillStyle = rg; sx.fillRect(0, 0, 128, 128);
  shadowTex = new THREE.CanvasTexture(sc);
  for (let i = 0; i < 11; i++) pool.push(new Bar());
  traveller = new Bar();

  const img = new Image(); img.crossOrigin = 'anonymous';
  const imgReady = new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
  img.src = SHEET_URL;
  const fontsReady = Promise.all([
    document.fonts.load('500 40px Cinzel'), document.fonts.load('700 40px Cinzel'), document.fonts.load('400 20px "DM Mono"'),
    document.fonts.load('400 20px Inter'), document.fonts.load('500 20px Inter'), document.fonts.load('600 20px Inter'),
  ]).catch(() => {});
  Promise.all([imgReady, fontsReady]).then(() => { buildTextures(img); ready = true; }).catch(() => root.classList.remove('gl'));
}

const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
function pick(x, y) {
  if (!ready) return null;
  ndc.set(x / vw * 2 - 1, -(y / vh) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const objs = [];
  [...pool, traveller].forEach(b => { if (b.g.visible && b.heroJ != null) objs.push(b.f, b.b); });
  const hit = ray.intersectObjects(objs, false)[0];
  return hit ? hit.object.userData.bar : null;
}

/* ================= arc ================= */
function arcState(k, j, now, top) {
  const a = Math.min(Math.abs(k), 4), i = Math.floor(a), f = a - i, s0 = SLOTS[i], s1 = SLOTS[Math.min(i + 1, 4)];
  const L = n => lerp(s0[n], s1[n], f), sg = Math.sign(k);
  let y = top + arcCy + L(1) * heroU, rz = L(3) * sg;
  if (!RM) { const b = Math.sin(now / 4600 * 2 * Math.PI + 1.37 * j); y -= (.5 * b + .5) * 9 * heroU; rz += .4 * b; }
  return {
    x: arcCx + L(0) * sg * heroU * heroSpread, y, h: L(2) * heroU, rz, ry: L(4) * sg, rx: 0,
    z: -a * 34 * heroU, op: a <= 3.3 ? 1 : clamp(1 - (a - 3.3) / .6), sx: 1, sy: 1, shadow: 1,
  };
}
const KEYS = ['x', 'y', 'h', 'rz', 'ry', 'rx', 'z', 'op', 'sx', 'sy', 'shadow'];
const lerpS = (A, B, t) => { const o = {}; KEYS.forEach(k => o[k] = lerp(A[k], B[k], t)); return o; };

/* ================= section 2 ================= */
const headHTML = n => {
  if (n < 3) return STEPS[n].h.map(l => `<span>${l}</span>`).join('');
  return FL[curFl].name.split(' ').map(w => `<span${w.length > 9 ? ' style="font-size:.72em"' : ''}>${w}</span>`).join('');
};
const capHTML = n => (n < 3 ? STEPS[n].c : [FL[curFl].notes]).map(l => `<span>${l}</span>`).join('');
headEl.innerHTML = headHTML(0); capEl.innerHTML = capHTML(0);
function setStep(n) {
  step = n;
  iconBtns.forEach((b, i) => b.classList.toggle('on', i === n));
  const to = STEPS[n].ang, from = flip.ang;
  if (RM) flip = { ang: to, from: to, to, start: 0, dur: 1 };
  else flip = { ang: from, from, to, start: performance.now(), dur: 720 * clamp(Math.abs(to - from) / 180, .4, 2) };
  const delay = RM ? 0 : .38 * Math.min(flip.dur, 720);
  setTimeout(() => {
    xfade(headEl, () => { headEl.innerHTML = headHTML(step); }, 240, 40, 460);
    xfade(inNumSpan, () => { inNumSpan.textContent = '0' + (step + 1); }, 240, 40, 460);
    xfade(capEl, () => { capEl.innerHTML = capHTML(step); }, 240, 40, 460);
  }, delay);
}
iconBtns.forEach((b, i) => b.addEventListener('click', () => {
  const r = inside.getBoundingClientRect();
  smoothTo(r.top + scrollY + (i + .5) * .19 * (r.height - vh));
}));

/* storm pieces */
const pieces = [];
{
  const r = rng(4242);
  for (let i = 0; i < 20; i++) {
    const el = document.createElement('div'); el.className = 'spr piece'; stormEl.append(el);
    pieces.push({ el, a: r() * Math.PI * 2, ph: i / 20 + r() * .03, spin: (r() < .5 ? -1 : 1) * 360, size: .7 + r() * .7, own: r() < .7, rb: Math.floor(r() * 5), w: 0, h: 0, bit: -1 });
  }
}
function assignPieces() {
  const base = .085 * Math.min(vw, vh);
  pieces.forEach(p => {
    const b = p.own ? FL[curFl].bit : p.rb, bx = BITS[b];
    if (b !== p.bit) { p.bit = b; spr(p.el, bx); }
    p.w = base; p.h = base * bx[3] / bx[2];
    p.el.style.width = p.w + 'px'; p.el.style.height = p.h + 'px';
  });
}
function drawStorm() {
  const R = .55 * Math.hypot(vw, vh), cx = vw / 2, cy = vh / 2;
  pieces.forEach(p => {
    const s = clamp((q - .45 * p.ph) / .55);
    if (RM || q <= 0 || q >= 1 || s <= 0 || s >= 1) { p.el.style.display = 'none'; return; }
    const rad = (.06 + Math.pow(s, 1.5) * .95) * R;
    const x = cx + Math.cos(p.a) * rad, y = cy + Math.sin(p.a) * rad * .8;
    p.el.style.display = 'block';
    p.el.style.transform = `translate(${x - p.w / 2}px,${y - p.h / 2}px) scale(${(.2 + 1.7 * s) * p.size}) rotate(${p.spin * s}deg)`;
    p.el.style.opacity = Math.sin(Math.PI * s) * clamp(5 * q) * clamp(6 * (1 - q));
  });
}

/* ================= shop ================= */
const PLUS = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M8 2.5v11M2.5 8h11"/></svg>';
const cards = FL.map((f, i) => {
  const el = document.createElement('div');
  el.className = 'card' + (i === curFl ? ' live' : '');
  el.style.background = f.col;
  el.innerHTML = `<div class="nm disp"><span>${NM2[i][0]}</span><span>${NM2[i][1]}</span></div><div class="pk spr" role="img" aria-label="${f.name} bar"></div><button class="add" type="button" aria-label="Add a bag of ${f.name} to the cart">${PLUS}</button>`;
  cardsWrap.append(el);
  const pk = $('.pk', el); spr(pk, f.box);
  const c = { el, pk, tilt: { x: 0, y: 0 }, tilting: false, press: false };
  const apply = () => {
    const t = c.tilting ? `translateY(-8px) rotateX(${-c.tilt.y * 12}deg) rotateY(${c.tilt.x * 12}deg)` : '';
    el.style.transform = (t + (c.press ? ' scale(.97)' : '')) || '';
    el.classList.toggle('tilt', c.tilting);
  };
  el.addEventListener('pointermove', e => {
    if (!FINE.matches || e.pointerType !== 'mouse') return;
    const r = el.getBoundingClientRect();
    c.tilt = { x: clamp((e.clientX - r.left) / r.width - .5, -.5, .5), y: clamp((e.clientY - r.top) / r.height - .5, -.5, .5) };
    c.tilting = true; apply();
  });
  el.addEventListener('pointerleave', () => { c.tilt = { x: 0, y: 0 }; c.tilting = false; c.press = false; apply(); });
  el.addEventListener('pointerdown', () => { c.press = true; apply(); });
  el.addEventListener('pointerup', () => { c.press = false; apply(); });
  el.addEventListener('pointercancel', () => { c.press = false; apply(); });
  el.addEventListener('click', e => {
    const addBtn = e.target.closest('.add');
    if (addBtn) { if (!addBtn.disabled) { const slug = f.slug; fly([pk], () => store.addProduct(slug)); } return; }
    const r = pk.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
    if (RM) return;
    if (ready && el.classList.contains('live')) poke = { f: i, start: performance.now() };
    else pk.animate([{ scale: '1 1' }, { scale: '1.06 .93', offset: .3 }, { scale: '.97 1.04', offset: .6 }, { scale: '1 1' }], { duration: 500, easing: 'ease-out' });
  });
  return c;
});
function pokeScale(now, f) {
  if (!poke || poke.f !== f) return [1, 1];
  const t = (now - poke.start) / 500;
  if (t >= 1) { poke = null; return [1, 1]; }
  const K = [[0, 1, 1], [.3, 1.06, .93], [.6, .97, 1.04], [1, 1, 1]];
  let i = 0; while (t > K[i + 1][0]) i++;
  const u = sine((t - K[i][0]) / (K[i + 1][0] - K[i][0]));
  return [lerp(K[i][1], K[i + 1][1], u), lerp(K[i][2], K[i + 1][2], u)];
}

/* ================= cart / fly ================= */
function bump() { if (!RM) basket.animate([{ scale: 1 }, { scale: 1.18 }, { scale: 1 }], { duration: 320, easing: 'ease-out' }); }
function setCart(n) {
  const up = n > cart, was = badge.classList.contains('on');
  cart = n; badge.textContent = n;
  if (n <= 0) { badge.classList.remove('on'); return; }
  badge.classList.add('on');
  if (!up) return;
  if (!was) {
    if (!RM) badge.animate([{ scale: 0 }, { scale: 1.5, offset: .55 }, { scale: 1 }], { duration: 350, easing: 'ease-out' });
  } else if (!RM) badge.animate([{ scale: 1.5 }, { scale: 1 }], { duration: 350, easing: 'cubic-bezier(.34,1.56,.64,1)' });
}
function fly(srcs, done) {
  if (RM || !srcs.length) { done(); return; }
  const br = basket.getBoundingClientRect(), bx = br.left + br.width / 2, by = br.top + br.height / 2;
  let left = srcs.length;
  srcs.forEach((src, i) => {
    const r = src.getBoundingClientRect(), cs = getComputedStyle(src);
    const c = document.createElement('div'); c.className = 'fly';
    Object.assign(c.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', backgroundSize: cs.backgroundSize, backgroundPosition: cs.backgroundPosition });
    body.append(c);
    const dx = bx - (r.left + r.width / 2), dy = by - (r.top + r.height / 2);
    const k = Math.min(.2, 30 / r.height), lift = Math.min(160, .35 * Math.abs(dy) + 60);
    const a = c.animate([
      { transform: 'translate(0px,0px) scale(1) rotate(0deg)', opacity: 1 },
      { transform: `translate(${.4 * dx}px,${.4 * dy - lift}px) scale(${.45 + k}) rotate(-10deg)`, opacity: 1, offset: .45 },
      { transform: `translate(${dx}px,${dy}px) scale(${k}) rotate(-18deg)`, opacity: .15 },
    ], { duration: 900, delay: 120 * i, easing: 'cubic-bezier(.5,0,.2,1)', fill: 'both' });
    a.onfinish = () => { c.remove(); bump(); if (--left === 0) done(); };
  });
}

/* ================= builder ================= */
const SLOTPOS = [[50.2, 37], [34.8, 59.3], [64.8, 59.3]];
const XSVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/></svg>';
let pack = [null, null, null], touched = false, buyDone = false;
const slots = SLOTPOS.map(([x, y], i) => {
  const el = document.createElement('div'); el.className = 'slot'; el.style.left = x + '%'; el.style.top = y + '%';
  el.innerHTML = `<div class="sb spr"></div><button class="x" type="button" aria-label="Remove bar from slot ${i + 1}">${XSVG}</button>`;
  glow.append(el);
  $('.x', el).addEventListener('click', () => { if (pack[i] == null) return; touched = true; pack[i] = null; renderPack(); });
  return { el, sb: $('.sb', el) };
});
const thumbs = FL.map((f, i) => {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'th';
  b.setAttribute('aria-label', `Add ${f.name} to the pack`);
  b.innerHTML = `<span class="sq" style="background:${f.col}"><i class="spr"></i></span><span class="lb">${f.name}</span><span class="rg"></span>`;
  spr($('i', b), f.box);
  thumbsWrap.append(b);
  b.addEventListener('click', () => { touched = true; addFl(i); });
  return b;
});
function renderPack(changed = -1) {
  slots.forEach((s, i) => {
    const f = pack[i];
    s.el.classList.toggle('full', f != null);
    if (f != null) spr(s.sb, FL[f].box);
    if (i === changed && f != null && !RM) {
      const d = 40 * (vw < 820 ? .55 : vw / 1440);
      s.sb.animate([{ transform: `translateY(${-d}px) scale(.8)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 550, easing: 'cubic-bezier(.22,1,.36,1)' });
    }
  });
  thumbs.forEach((t, i) => {
    const n = pack.filter(v => v === i).length, rg = $('.rg', t);
    rg.classList.toggle('on', n > 0); rg.textContent = n === 1 ? '✓' : n > 1 ? n : '';
  });
  if (buyDone) return;
  const left = pack.filter(v => v == null).length;
  buy.disabled = left > 0 || !catalog.bundle;
  buyLbl.textContent = left ? `Pick ${left} more` : 'Add to cart';
}
function addFl(f) {
  if (!inStock(f)) return;
  const i = pack.indexOf(null); if (i < 0) return;
  pack[i] = f; renderPack(i);
  glow.style.setProperty('--g', rgba(FL[f].col, .72));
  if (!RM) glowB.animate([{ opacity: .55 }, { opacity: 1 }], { duration: 600, easing: 'ease-out' });
}
buy.addEventListener('click', () => {
  if (pack.includes(null) || buyDone) return;
  touched = true;
  const picks = pack.map(i => FL[i].slug);
  fly(slots.map(s => s.sb), () => store.addBundle('3-pack', picks));
  setTimeout(() => {
    pack = [null, null, null]; buyDone = true; renderPack();
    buy.classList.add('done'); buyLbl.textContent = 'Added to cart';
    setTimeout(() => { buyDone = false; buy.classList.remove('done'); renderPack(); }, 1600);
  }, 60);
});
renderPack();

/* ================= store: cart, catalog, drawer ================= */
const store = createCart();
let catalog = structuredClone(FALLBACK_CATALOG);
const inStock = f => { const p = catalog.products[FL[f].slug]; return !p || p.in_stock !== false; };
function applyCatalog() {
  FL.forEach(f => { const p = catalog.products[f.slug]; if (p && p.name) f.name = p.name; });
  cards.forEach((c, i) => {
    const add = $('.add', c.el), ok = inStock(i);
    add.disabled = !ok;
    if (ok) add.innerHTML = PLUS; else add.textContent = 'หมด';
    add.setAttribute('aria-label', ok ? `Add a bag of ${FL[i].name} to the cart` : `${FL[i].name} is out of stock`);
  });
  thumbs.forEach((t, i) => {
    t.disabled = !inStock(i);
    const nm = FL[i].name;
    t.setAttribute('aria-label', `Add ${nm} to the pack`);
    $('.lb', t).textContent = nm;
  });
  cards.forEach((c, i) => $('.pk', c.el).setAttribute('aria-label', `${FL[i].name} bar`));
  pack = pack.map(v => (v != null && !inStock(v) ? null : v));
  if (catalog.bundle) $('#buy .pr').textContent = formatBaht(catalog.bundle.price_satang);
  else $('#buy .pr').textContent = '—';
  renderPack();
}
const drawer = mountDrawer({ root: $('#drawer'), cart: store, getCatalog: () => catalog });
basket.addEventListener('click', () => drawer.open());
store.onChange(() => setCart(store.count()));
cart = store.count(); badge.textContent = cart; badge.classList.toggle('on', cart > 0);
addEventListener('storage', e => { if (e.key === null || e.key === CART_KEY) store.reload(); });
loadCatalog(createApi()).then(c => { catalog = c; applyCatalog(); drawer.render(); });
{
  const toast = $('#toast'); let tt = 0;
  const say = msg => { toast.textContent = msg; toast.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => toast.classList.remove('on'), 4000); };
  const qs = new URLSearchParams(location.search);
  const MSG = { failed: 'เข้าสู่ระบบไม่สำเร็จ ลองอีกครั้ง', cancelled: 'ยกเลิกการเข้าสู่ระบบ' };
  let dirty = false;
  if (MSG[qs.get('login')]) { say(MSG[qs.get('login')]); qs.delete('login'); dirty = true; }
  else if (qs.has('login')) { qs.delete('login'); dirty = true; }
  if (qs.get('cart') === 'open') { drawer.open(); qs.delete('cart'); dirty = true; }
  if (dirty) { const q = qs.toString(); history.replaceState(null, '', location.pathname + (q ? '?' + q : '') + location.hash); }
}

/* ================= reveals on scroll ================= */
const once = (el, thr, fn) => { const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { io.disconnect(); fn(); } }, { threshold: thr }); io.observe(el); };
$$('.rv').forEach(el => once(el, .18, () => el.classList.add('on')));
once(shop, .18, () => { $('.shop-cap').classList.add('on'); cards.forEach((c, i) => setTimeout(() => c.el.classList.add('on'), 80 * i)); });
once(range, .3, () => {
  if (touched) return;
  const s = fl(Math.round(target));
  [0, 1, 2].forEach(k => setTimeout(() => { if (!touched) addFl(fl(s + k)); }, 250 + 160 * k));
});

/* ================= nav ================= */
const secs = [hero, inside, shop, range];
function setNav(a) {
  navAct = a;
  links.forEach((l, i) => l.classList.toggle('on', i === a));
  placeHl();
  pill.classList.toggle('light', a === 2);
  pill.classList.toggle('dark', a === 3); nav.classList.toggle('dark', a === 3);
}
function placeHl() { const l = links[navAct] || links[0]; hl.style.left = l.offsetLeft + 'px'; hl.style.width = l.offsetWidth + 'px'; }
links.forEach((l, i) => l.addEventListener('click', e => { e.preventDefault(); smoothTo(secs[i].getBoundingClientRect().top + scrollY); }));
$('.brand').addEventListener('click', e => { e.preventDefault(); smoothTo(0); });
$('.dibs').addEventListener('click', e => { e.preventDefault(); smoothTo(range.getBoundingClientRect().top + scrollY); });

/* ================= smooth scroll ================= */
const maxScroll = () => root.scrollHeight - innerHeight;
function smoothTo(y) {
  y = clamp(y, 0, maxScroll());
  if (RM) { scrollTo(0, y); return; }
  if (COARSE) { scrollTo({ top: y, behavior: 'smooth' }); return; }
  if (!ss.on) ss.cur = scrollY;
  ss.target = y; ss.on = true;
}
addEventListener('wheel', e => {
  if (e.ctrlKey || RM || COARSE || body.classList.contains('locked') || body.classList.contains('dr-lock')) return;
  if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  e.preventDefault();
  let d = e.deltaY; if (e.deltaMode === 1) d *= 40; else if (e.deltaMode === 2) d *= innerHeight;
  if (!ss.on) { ss.cur = scrollY; ss.target = scrollY; ss.on = true; }
  ss.target = clamp(ss.target + d, 0, maxScroll());
}, { passive: false });
addEventListener('pointerdown', () => { ss.on = false; }, true);

/* ================= hero input ================= */
let down = null, dragging = false, vel = 0;
const slotPx = () => 245 * heroU * heroSpread;
arc.addEventListener('pointerdown', e => {
  if (e.button !== 0 || !entered) return;
  down = { x: e.clientX, y: e.clientY, id: e.pointerId, lx: e.clientX, lt: performance.now() };
  vel = 0; lastInteract = performance.now();
});
arc.addEventListener('pointermove', e => {
  if (!down) {
    if (e.pointerType === 'mouse' && !dragging) arc.style.cursor = pick(e.clientX, e.clientY) ? 'pointer' : 'grab';
    return;
  }
  const now = performance.now();
  if (!dragging) {
    if (Math.abs(e.clientX - down.x) <= 6) return;
    dragging = true; tween = null;
    down.sx = e.clientX; down.pos0 = pos;
    try { arc.setPointerCapture(e.pointerId); } catch (_) {}
    body.classList.add('dragging');
  }
  pos = down.pos0 - (e.clientX - down.sx) / slotPx();
  const dt = Math.max(1, now - down.lt), sample = -(e.clientX - down.lx) / slotPx() / dt;
  vel = lerp(vel, sample, .4); down.lx = e.clientX; down.lt = now;
  lastInteract = now;
});
function release(cancel) {
  if (!down) return;
  const wasDrag = dragging;
  if (dragging) {
    dragging = false; body.classList.remove('dragging');
    if (!(cancel && Math.abs(pos - Math.round(pos)) <= .02)) {
      const to = Math.round(pos + clamp(vel * 220, -2, 2));
      goTo(to, { dur: Math.max(380, 650 * Math.min(1, Math.abs(to - pos) + .35)), fireNow: true });
    } else { pos = Math.round(pos); goTo(pos, { fireNow: true }); }
  }
  down = null;
  return wasDrag;
}
arc.addEventListener('pointerup', e => {
  const d = down; const wasDrag = release(false);
  if (!wasDrag && d) { const b = pick(e.clientX, e.clientY); if (b && b.heroJ != null) goTo(target + (b.heroJ - Math.round(target))); }
});
arc.addEventListener('pointercancel', () => release(true));
playBtn.addEventListener('click', () => goTo(target + 1));
autoBtn.addEventListener('click', () => { autoOn = !autoOn; autoBtn.setAttribute('aria-pressed', autoOn); lastInteract = performance.now(); });
if (!autoOn) autoBtn.setAttribute('aria-pressed', 'false');
addEventListener('keydown', e => {
  ss.on = false;
  if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && entered && !body.classList.contains('dr-lock') && heroRatio >= .5 && !e.altKey && !e.metaKey && !e.ctrlKey) {
    e.preventDefault(); goTo(target + (e.key === 'ArrowRight' ? 1 : -1));
  }
});

/* ================= intro ================= */
/* Logo intro: the KAN mark pops in on black, holds, then the hero enters. */
let logoShown = false;
const T = [];
spr($('.stamp i'), LOGO);
$$('.mark-m').forEach(el => sprMask(el, MARK));
function showLogo() {
  if (logoShown || entered) return;
  logoShown = true;
  intro.classList.add('logo');
  T.push(setTimeout(enterHero, 900 + 1100));
}
function enterHero() {
  if (entered) return;
  entered = true; T.forEach(clearTimeout);
  intro.classList.add('out'); setTimeout(() => { intro.style.display = 'none'; }, RM ? 0 : 600);
  body.classList.remove('locked');
  nav.classList.add('in'); pill.classList.add('in');
  lastInteract = performance.now();
  if (RM) {
    pos = 1; rings.style.opacity = 1; [playBtn, countEl, autoBtn].forEach(el => el.style.opacity = 1);
    bitEls.forEach(el => el.style.opacity = .55);
    return;
  }
  rings.animate([{ opacity: 0, scale: .85 }, { opacity: 1, scale: 1 }], { duration: 1100, easing: 'ease-out', fill: 'forwards' });
  [[playBtn, 500], [countEl, 620], [autoBtn, 740]].forEach(([el, d]) => { el.style.opacity = 1; el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 600, delay: d, easing: 'ease-out', fill: 'backwards' }); });
  tween = { from: -2.6, to: 1, start: performance.now(), dur: 1700, ease: entranceEase, fired: true, dir: 1 };
  const tl = $('.tl', titleEl); if (tl) riseIn(tl, 1);
  bitEls.forEach((el, i) => {
    el.animate([{ opacity: 0 }, { opacity: .6 }], { duration: 900, delay: 300 + 90 * i, easing: 'ease-out', fill: 'forwards' });
    const sx = (i % 2 ? 1 : -1) * (12 + i % 3), rot = (i % 2 ? -1 : 1) * (10 + i % 3);
    el.animate([{ transform: 'translate(0px,0px) rotate(0deg)' }, { transform: `translate(${sx}px,${-(22 + 3 * i)}px) rotate(${rot}deg)` }, { transform: 'translate(0px,0px) rotate(0deg)' }],
      { duration: 7000 + 900 * i, iterations: Infinity, easing: 'ease-in-out', composite: 'add' });
  });
}
$('#skip').addEventListener('click', enterHero);
if (RM) enterHero();
else {
  T.push(setTimeout(showLogo, 250));
  T.push(setTimeout(enterHero, 6000));
}

/* ================= layout ================= */
function resize() {
  vw = innerWidth; vh = innerHeight;
  const phone = vw < 820;
  root.style.setProperty('--k', phone ? Math.min(vw / 390, vh / 780) : Math.min(vw / 1440, vh / 900));
  if (renderer) {
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, phone ? 1.75 : 2));
    renderer.setSize(vw, vh, false);
    glc.style.height = vh + 'px';
    const D = clamp(1500 * Math.min(vw / 1440, vh / 900), 1000, 2200);
    camera.position.set(0, 0, D); camera.aspect = vw / vh;
    camera.fov = 2 * Math.atan(vh / 2 / D) / D2R; camera.near = 10; camera.far = 4 * D;
    camera.updateProjectionMatrix();
  }
  layoutBits(); assignPieces();
  titleEl.style.fontSize = titleSize(curFl) + 'px'; $$('.tl.old', titleEl).forEach(o => o.remove());
  updTh();
  if (navAct >= 0) placeHl();
}
addEventListener('resize', resize);
setTitle(curFl, 1, false);
resize();
document.fonts.ready.then(() => { titleEl.style.fontSize = titleSize(curFl) + 'px'; updTh(); if (navAct >= 0) placeHl(); });

/* ================= frame loop ================= */
let last = performance.now();
function frame(now) {
  const dt = Math.min(64, now - last); last = now;


  if (ss.on) {
    ss.cur += (ss.target - ss.cur) * (1 - Math.exp(-dt / 120));
    if (Math.abs(ss.target - ss.cur) < .5) { ss.cur = ss.target; ss.on = false; }
    scrollTo(0, ss.cur);
  }

  if (tween) {
    const t = clamp((now - tween.start) / tween.dur);
    pos = lerp(tween.from, tween.to, tween.ease(t));
    if (!tween.fired && t >= .12) { tween.fired = true; flavourChange(fl(Math.round(target)), tween.dir); }
    if (t >= 1) { pos = tween.to; tween = null; }
  }

  // hero geometry
  const hr = hero.getBoundingClientRect(), H = hr.height, phone = vw < 820;
  heroU = phone ? Math.min(vw / 560, H / 980) : Math.min(vw / 1440, H / 900);
  heroSpread = phone ? 1.02 : 1;
  arcCx = vw / 2; arcCy = phone ? .4 * H : H / 2 - 78 * heroU;
  heroRatio = clamp((Math.min(hr.bottom, vh) - Math.max(hr.top, 0)) / H);

  if (reveal) {
    const t = clamp((now - reveal.start) / 420);
    const R = 1.45 * Math.max(Math.hypot(arcCx, arcCy), Math.hypot(vw - arcCx, arcCy), Math.hypot(arcCx, H - arcCy), Math.hypot(vw - arcCx, H - arcCy));
    setMask(R * glide(t));
    if (t >= 1) finishReveal();
  }

  // section 2 progress
  const ir = inside.getBoundingClientRect(), sr = shop.getBoundingClientRect();
  p1 = clamp(1 - ir.top / vh);
  p3 = clamp((vh - sr.top) / (.7 * vh));
  const p = clamp(-ir.top / (ir.height - vh));
  q = clamp((p - .76) / .24);
  const ns = Math.floor(Math.min(p, .759) / .19);
  if (ns !== step) setStep(ns);
  if (flip.ang !== flip.to) { const t = clamp((now - flip.start) / flip.dur); flip.ang = lerp(flip.from, flip.to, sine(t)); if (t >= 1) flip.ang = flip.to; }

  // front layer
  const vis = ir.top < vh && ir.bottom > 0;
  inFront.style.visibility = vis ? 'visible' : 'hidden';
  if (vis) {
    const pinY = ir.top > 0 ? ir.top : (ir.bottom < vh ? ir.bottom - vh : 0);
    inFront.style.transform = `translateY(${pinY}px)`;
    const fo = 1 - clamp(4 * q);
    ff.style.opacity = fo; inNum.style.opacity = fo;
    inDark.style.opacity = clamp(3.5 * q) * .42;
    drawStorm();
  }

  // bars
  if (ready) {
    const jT = Math.round(target), base = Math.floor(pos), fade = 1 - clamp(1.6 * p1);
    let pi = 0;
    for (let j = base - 5; j <= base + 5 && pi < pool.length; j++) {
      if (j === jT) continue;
      const b = pool[pi++];
      if (fade <= .01) { b.hide(); continue; }
      const s = arcState(j - pos, j, now, hr.top); s.op *= fade;
      b.setFl(fl(j)); b.place(s); b.heroJ = b.g.visible ? j : null;
    }
    for (; pi < pool.length; pi++) pool[pi].hide();

    let st = arcState(jT - pos, jT, now, hr.top);
    if (p1 > 0) {
      const r = inBar.getBoundingClientRect();
      const spin = RM ? 0 : 720 * q, bob = RM ? 0 : Math.sin(now / 2600 * 2 * Math.PI) * 6;
      const B = { x: r.left + r.width / 2, y: r.top + r.height / 2 + bob, h: r.height, rz: 14, ry: flip.ang + spin, rx: 0, z: 0, op: 1, sx: 1, sy: 1, shadow: 1 };
      st = lerpS(st, B, eio(p1));
      if (p3 > 0) {
        const c = cards[fl(jT)], pr = c.pk.getBoundingClientRect(), [sx, sy] = pokeScale(now, fl(jT));
        const C = { x: pr.left + pr.width / 2, y: pr.top + pr.height / 2, h: pr.height, rz: 0, ry: Math.round(B.ry / 360) * 360 + c.tilt.x * 14, rx: -c.tilt.y * 14, z: 30, op: 1, sx, sy, shadow: .7 };
        st = lerpS(B, C, eio(p3));
        if (phone && !stripCentered) {
          stripCentered = true;
          cardsWrap.scrollTo({ left: c.el.offsetLeft - (cardsWrap.clientWidth - c.el.offsetWidth) / 2, behavior: RM ? 'auto' : 'smooth' });
        }
      }
    }
    traveller.setFl(fl(jT)); traveller.place(st);
    traveller.heroJ = (p1 < .02 && traveller.g.visible) ? jT : null;
  }

  // autoplay
  if (entered && autoOn && !RM && !down && now - lastInteract >= 3200 && heroRatio >= .6 && !document.hidden) goTo(target + 1);

  // nav
  let act = 0; secs.forEach((s, i) => { if (s.getBoundingClientRect().top < .35 * vh) act = i; });
  if (act !== navAct) setNav(act);

  if (renderer) renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
