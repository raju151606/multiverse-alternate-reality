// Serves export/web and loads it in headless Chromium; waits for the spike's RESULT line in the console.
const { chromium } = require('playwright');
const http = require('http'); const fs = require('fs'); const path = require('path');
const root = path.join(__dirname, '../export/web');
const types = { '.html': 'text/html', '.js': 'application/javascript', '.wasm': 'application/wasm', '.pck': 'application/octet-stream', '.png': 'image/png' };
const srv = http.createServer((q, r) => {
  const f = path.join(root, decodeURIComponent(q.url.split('?')[0]).replace(/^\/$/, '/index.html'));
  if (!f.startsWith(root) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
}).listen(0, '127.0.0.1', async () => {
  const port = srv.address().port;
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-precise-memory-info'] });
  const p = await b.newPage(); const lines = [];
  let done; const finished = new Promise(res => (done = res));
  p.on('console', m => { const t = m.text(); lines.push(t); console.log('[page]', t); if (t.startsWith('RESULT:')) done(); });
  p.on('pageerror', e => console.log('[pageerror]', e.message));
  const t0 = Date.now();
  await p.goto(`http://127.0.0.1:${port}/index.html`);
  await Promise.race([finished, new Promise(r => setTimeout(r, 90000))]);
  console.log('load-to-result ms', Date.now() - t0);
  await p.screenshot({ path: path.join(__dirname, '../export/web-screenshot.png') });
  await b.close(); srv.close();
  process.exit(lines.some(l => l.startsWith('RESULT: PASS')) ? 0 : 1);
});
