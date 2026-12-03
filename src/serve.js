const http=require('http'),fs=require('fs'),p=require('path');
http.createServer((q,r)=>{const f=p.join(__dirname,'..',process.argv[2]||'stride.html');r.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'});fs.createReadStream(f).pipe(r);}).listen(+process.argv[3]||5178);
