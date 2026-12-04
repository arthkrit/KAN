// Builds site/ (deployable, separate assets) plus kan.html / kan_artifact.html (single-file previews).
const fs = require('fs'), p = require('path');
const SRC = __dirname;

const EXPORT_RE = /^export\s+(?:async\s+)?(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/gm;
const IMPORT_RE = /^[ \t]*import\s*\{([^}]*)\}\s*from\s*(['"])(\.{1,2}\/[^'"]+)\2\s*;?/gm;

// Inline relative `import { … } from './x.js'` statements. Each module becomes a scoped IIFE so its
// private top-level names cannot collide with the importer's; each module is evaluated once.
function inlineModules(code, fromDir, seen = new Set()) {
  const names = new Map(), decls = [], stack = new Set();
  const modVar = file => {
    if (stack.has(file)) throw new Error('inlineModules: import cycle through ' + file);
    if (names.has(file)) return names.get(file);
    const v = '__mod_' + p.basename(file, '.js').replace(/\W/g, '_') + '_' + names.size;
    names.set(file, v);
    if (!seen.has(file)) {
      seen.add(file);
      const text = fs.readFileSync(file, 'utf8');
      if (/^export\s+(default|\{|\*)/m.test(text)) throw new Error('inlineModules: unsupported export form in ' + file);
      const exported = [...text.matchAll(EXPORT_RE)].map(m => m[1]);
      stack.add(file);
      const body = rewrite(text.replace(/^export\s+/gm, ''), p.dirname(file));
      stack.delete(file);
      decls.push(`const ${v} = (() => {\n${body}\nreturn { ${exported.join(', ')} };\n})();`);
    }
    return v;
  };
  const rewrite = (src, dir) => src.replace(IMPORT_RE, (_, list, _q, spec) => {
    const file = p.resolve(dir, spec);
    const v = modVar(file);
    const parts = list.split(',').map(s => s.trim()).filter(Boolean).map(s => {
      const m = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(s);
      if (!m) throw new Error('inlineModules: unsupported import specifier "' + s + '" in ' + spec);
      return m[2] ? `${m[1]}: ${m[2]}` : m[1];
    });
    return `const { ${parts.join(', ')} } = ${v};`;
  });
  const marker = '/*__INLINE_MODULES__*/';
  let first = true;
  const out = rewrite(code, fromDir).replace(/^const \{ [^}]* \} = __mod_\w+;/m, m => (first ? (first = false, marker + m) : m));
  return out.replace(marker, () => decls.join('\n') + '\n');
}

function build({ outRoot }) {
  fs.rmSync(p.join(outRoot, 'site'), { recursive: true, force: true });
  const rd = f => fs.readFileSync(p.join(SRC, f));
  const b64 = f => rd(f).toString('base64');
  const write = (f, data) => { const t = p.join(outRoot, f); fs.mkdirSync(p.dirname(t), { recursive: true }); fs.writeFileSync(t, data); };
  const fonts = { CINZEL: 'cinzel', INTER: 'inter', MONO400: 'mono400', MONO500: 'mono500' };
  const page = rd('kan_page.html').toString('utf8');
  const appSrc = rd('kan_app.js').toString('utf8');
  const fontUrl = k => `url(data:font/woff2;base64,__${k}__)`;
  const fill = (h, fn) => { for (const k of Object.keys(fonts)) h = h.replace(fontUrl(k), () => fn(k)); return h; };

  // site/
  const webDir = p.join(SRC, 'web');
  let h = fill(page, k => `url(/assets/fonts/${fonts[k]}.woff2)`).split('__SHEET__').join('/assets/sheet.webp');
  h = h.replace('__APP__', () => '').replace(/<script type="module">\s*<\/script>/, '<script type="module" src="/assets/kan_app.js"></script>');
  write('site/index.html', h);
  write('site/checkout.html', rd('checkout.html'));
  write('site/orders.html', rd('orders.html'));
  write('site/_redirects', '/orders/*   /orders.html   200\n');
  write('site/assets/kan_app.js', appSrc.split('__SHEET__').join('/assets/sheet.webp'));
  write('site/assets/checkout.js', rd('checkout.js'));
  write('site/assets/orders.js', rd('orders.js'));
  write('site/assets/site.css', rd('site.css'));
  write('site/assets/sheet.webp', rd('kan/sheet.webp'));
  for (const f of Object.values(fonts)) write(`site/assets/fonts/${f}.woff2`, rd(f + '.woff2'));
  for (const f of fs.readdirSync(webDir).filter(f => f.endsWith('.js'))) write('site/assets/web/' + f, fs.readFileSync(p.join(webDir, f)));

  // single-file previews
  const sheet = 'data:image/webp;base64,' + b64('kan/sheet.webp');
  let s = fill(page, k => `url(data:font/woff2;base64,${b64(fonts[k] + '.woff2')})`).split('__SHEET__').join(sheet);
  const app = inlineModules(appSrc, SRC).split('__SHEET__').join(sheet);
  s = s.replace('__APP__', () => app);
  write('kan.html', s);
  const a = s
    .replace(/^<!doctype html>\s*<html[^>]*>\s*<head>\s*<meta charset="utf-8">\s*<meta name="viewport"[^>]*>\s*/i, '')
    .replace(/<\/head>\s*<body[^>]*>/i, '')
    .replace(/<\/body>\s*<\/html>\s*$/i, '');
  write('kan_artifact.html', a);
  return { kan: s.length, artifact: a.length };
}

module.exports = { build, inlineModules };

if (require.main === module) {
  const r = build({ outRoot: p.join(SRC, '..') });
  console.log('site/ written; kan.html', (r.kan / 1024).toFixed(0) + ' KB; kan_artifact.html', (r.artifact / 1024).toFixed(0) + ' KB');
}
