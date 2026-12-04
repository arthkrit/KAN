import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { build, inlineModules } = require('../../src/kan_build.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kan-build-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const rd = (...p) => fs.readFileSync(path.join(tmp, ...p), 'utf8');
build({ outRoot: tmp });

test('site has every file', () => {
  for (const f of ['index.html', 'checkout.html', 'orders.html', '_redirects', 'assets/kan_app.js',
    'assets/sheet.webp', 'assets/fonts/inter.woff2', 'assets/web/cart.js', 'assets/site.css']) {
    assert.ok(fs.existsSync(path.join(tmp, 'site', f)), f);
  }
  assert.ok(!fs.existsSync(path.join(tmp, 'site/assets/web/package.json')));
});

test('site index uses asset urls', () => {
  const h = rd('site/index.html');
  assert.ok(h.includes('/assets/sheet.webp'));
  assert.ok(h.includes('src="/assets/kan_app.js"'));
  assert.ok(h.includes('importmap'));
  assert.ok(!/__[A-Z0-9]+__/.test(h));
  assert.ok(!h.includes('base64,'));
  assert.ok(!/__[A-Z0-9]+__/.test(rd('site/assets/kan_app.js')));
});

test('_redirects exact', () => {
  assert.equal(rd('site/_redirects'), '/orders/*   /orders.html   200\n');
});

test('preview is single-file', () => {
  for (const f of ['kan.html', 'kan_artifact.html']) {
    const h = rd(f);
    assert.ok(!h.includes("from './web/"), f);
    assert.ok(!h.includes('src="/assets/'), f);
    assert.ok(h.includes('kan_cart_v1'), f);
    assert.ok(h.includes('importmap'), f);
  }
});

test('no deploy dir', () => {
  assert.ok(!fs.existsSync(path.join(tmp, 'deploy')));
});

function tempDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kan-inline-'));
  for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, n), t);
  return dir;
}
const run = (code, expr) => new Function(code + '\nreturn ' + expr + ';')();

test('inlineModules inlines once, scoped, and runs', () => {
  const dir = tempDir({
    'a.js': "import { b } from './b.js';\nexport const a = b + 1;",
    'b.js': 'export const b = 1;',
  });
  try {
    const out = inlineModules("import { a } from './a.js';\nconst z = a;", dir);
    assert.equal(out.split('const b = 1;').length - 1, 1);
    assert.ok(out.includes('const a = b + 1;'));
    assert.ok(!/\bimport\b|\bexport\b/.test(out));
    assert.equal(run(out, 'a'), 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('shared dependency is evaluated once', () => {
  const dir = tempDir({
    'a.js': "import { c } from './c.js';\nexport const a = c + 1;",
    'b.js': "import { c } from './c.js';\nexport const b = c + 2;",
    'c.js': 'export const c = 10;',
  });
  try {
    const out = inlineModules("import { a } from './a.js';\nimport { b } from './b.js';", dir);
    assert.equal(out.split('const c = 10;').length - 1, 1);
    assert.equal(run(out, 'a + b'), 23);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('private clamp in two modules does not collide', () => {
  const dir = tempDir({
    'x.js': 'const clamp = (n) => n + 1;\nexport const x = clamp(1);',
    'y.js': 'const clamp = (n) => n * 10;\nexport const y = clamp(2);',
  });
  try {
    const out = inlineModules("import { x } from './x.js';\nimport { y } from './y.js';\nconst clamp = 5;", dir);
    assert.equal(run(out, '[x, y, clamp]').join(), '2,20,5');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('aliased import', () => {
  const dir = tempDir({ 'a.js': 'export const a = 3;' });
  try {
    assert.equal(run(inlineModules("import { a as q } from './a.js';", dir), 'q'), 3);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('inlineModules rejects import cycles', () => {
  const dir = tempDir({
    'a.js': "import { b } from './b.js';\nexport const a = b;",
    'b.js': "import { a } from './a.js';\nexport const b = a;",
  });
  try {
    assert.throws(() => inlineModules("import { a } from './a.js';", dir), /cycle/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('build removes stale site files', () => {
  const t2 = fs.mkdtempSync(path.join(os.tmpdir(), 'kan-build2-'));
  try {
    build({ outRoot: t2 });
    const stray = path.join(t2, 'site/assets/web/stale.js');
    fs.writeFileSync(stray, 'x');
    build({ outRoot: t2 });
    assert.ok(!fs.existsSync(stray));
    assert.ok(fs.existsSync(path.join(t2, 'site/assets/web/cart.js')));
  } finally { fs.rmSync(t2, { recursive: true, force: true }); }
});
