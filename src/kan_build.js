// Builds ../kan.html: inlines fonts, the sprite sheet (kan/sheet.webp) and the script.
const fs = require('fs'), p = require('path'), d = __dirname;
const b64 = f => fs.readFileSync(p.join(d, f)).toString('base64');
const sheet = 'data:image/webp;base64,' + b64('kan/sheet.webp');
let h = fs.readFileSync(p.join(d, 'kan_page.html'), 'utf8');
h = h.replace('__CINZEL__', b64('cinzel.woff2')).replace('__INTER__', b64('inter.woff2'))
  .replace('__MONO400__', b64('mono400.woff2')).replace('__MONO500__', b64('mono500.woff2'))
  .split('__SHEET__').join(sheet);
const app = fs.readFileSync(p.join(d, 'kan_app.js'), 'utf8').split('__SHEET__').join(sheet);
h = h.replace('__APP__', () => app);
fs.writeFileSync(p.join(d, '..', 'kan.html'), h);
console.log('kan.html', (h.length / 1024).toFixed(0) + ' KB');

// claude.ai artifact copy: the host wraps the page in its own doctype/head/body skeleton.
const a = h
  .replace(/^<!doctype html>\s*<html[^>]*>\s*<head>\s*<meta charset="utf-8">\s*<meta name="viewport"[^>]*>\s*/i, '')
  .replace(/<\/head>\s*<body[^>]*>/i, '')
  .replace(/<\/body>\s*<\/html>\s*$/i, '');
fs.writeFileSync(p.join(d, '..', 'kan_artifact.html'), a);
console.log('kan_artifact.html', (a.length / 1024).toFixed(0) + ' KB', a.slice(0, 40).replace(/\n/g, ' '));
