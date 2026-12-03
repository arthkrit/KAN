const fs=require('fs'),p=require('path'),d=__dirname;
const b=f=>fs.readFileSync(p.join(d,f)).toString('base64');
let h=fs.readFileSync(p.join(d,'page.html'),'utf8');
h=h.replace('__ARCHIVO__',b('archivo.woff2')).replace('__INTER__',b('inter.woff2')).replace('__MONO400__',b('mono400.woff2')).replace('__MONO500__',b('mono500.woff2'));
h=h.replace('__APP__',()=>fs.readFileSync(p.join(d,'app.js'),'utf8'));
fs.writeFileSync(p.join(d,'..','stride.html'),h);
console.log('ok',h.length);
