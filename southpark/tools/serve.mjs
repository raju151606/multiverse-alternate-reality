// Minimal static server for dist/ (or a given folder). Usage: node tools/serve.mjs [dir] [port]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.ktx2': 'image/ktx2', '.glb': 'model/gltf-binary', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.bin': 'application/octet-stream', '.md': 'text/plain' };
export function serve(dir, port = 0) {
  return new Promise(res => {
    const server = createServer(async (req, rsp) => {
      const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
      const file = path.endsWith('/') ? path + 'index.html' : path;
      try {
        const body = await readFile(join(dir, file));
        rsp.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
        rsp.end(body);
      } catch { rsp.writeHead(404); rsp.end('not found'); }
    });
    server.listen(port, '127.0.0.1', () => res({ server, url: `http://127.0.0.1:${server.address().port}/` }));
  });
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2] || new URL('../dist/', import.meta.url).pathname;
  const { url } = await serve(dir, +(process.argv[3] || 8080));
  console.log('serving', dir, 'at', url);
}
