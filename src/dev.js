const http = require('http'), fs = require('fs'), path = require('path');
const { pathToFileURL } = require('url');

let proxyModule;
function loadProxy() {
  proxyModule = proxyModule || import(pathToFileURL(path.join(__dirname, 'web', 'proxy.js')).href);
  return proxyModule;
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

function resolveStatic(root, urlPath) {
  let p;
  try { p = decodeURIComponent(urlPath.split('?')[0]); } catch { return null; }
  if (p === '/') p = '/index.html';
  else if (p === '/checkout') p = '/checkout.html';
  else if (p === '/orders' || p.startsWith('/orders/')) p = '/orders.html';
  const base = path.resolve(root);
  const file = path.resolve(base, '.' + p);
  if (file !== base && !file.startsWith(base + path.sep)) return null;
  try { return fs.statSync(file).isFile() ? file : null; } catch { return null; }
}

function createDevServer({ root, apiOrigin }) {
  return http.createServer(async (req, res) => {
    try {
      if (req.url === '/api' || req.url.startsWith('/api/') || req.url.startsWith('/api?')) {
        const { proxy } = await loadProxy();
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = Buffer.concat(chunks);
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
          else if (v !== undefined) headers.set(k, v);
        }
        const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
        const request = new Request(`http://${req.headers.host || 'localhost'}${req.url}`, {
          method: req.method, headers, body: hasBody && body.length ? body : undefined,
        });
        const out = await proxy(request, apiOrigin);
        const outHeaders = {};
        out.headers.forEach((v, k) => { if (k !== 'set-cookie') outHeaders[k] = v; });
        const cookies = out.headers.getSetCookie
          ? out.headers.getSetCookie()
          : (out.headers.get('set-cookie') ? [out.headers.get('set-cookie')] : []);
        if (cookies.length) outHeaders['set-cookie'] = cookies;
        // fetch already decoded the body; drop encoding/length headers
        delete outHeaders['content-encoding']; delete outHeaders['content-length'];
        res.writeHead(out.status, out.statusText, outHeaders);
        res.end(Buffer.from(await out.arrayBuffer()));
        return;
      }
      const file = resolveStatic(root, req.url);
      if (!file) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); return; }
      res.writeHead(200, {
        'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'no-store',
      });
      const rs = fs.createReadStream(file);
      rs.on('error', () => {
        if (!res.headersSent) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); }
        else res.destroy();
      });
      rs.pipe(res);
    } catch (e) {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('Internal error');
    }
  });
}

module.exports = { resolveStatic, createDevServer };

if (require.main === module) {
  const apiOrigin = process.env.API_ORIGIN || 'http://localhost:3000';
  const port = 5179;
  createDevServer({ root: path.join(__dirname, '..', 'site'), apiOrigin }).listen(port, () => {
    console.log(`dev server http://localhost:${port} -> /api => ${apiOrigin}`);
  });
}
