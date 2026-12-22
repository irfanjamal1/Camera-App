// Static server for the tests: /app/ is the repository root (the built app), /fx/ the fixtures.
// No caching, correct MIME types, local connections only. /hits lists the files served since the last look.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST = path.dirname(fileURLToPath(import.meta.url));
const roots = { app: path.resolve(TEST, '..'), fx: path.join(TEST, 'fixtures') };
const port = Number(process.argv[2] || 8765);
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.tflite': 'application/octet-stream', '.mp4': 'video/mp4' };

let hits = [];
http
  .createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/hits') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(hits));
      hits = [];
      return;
    }
    if (p.endsWith('/')) p += 'index.html';
    const [, mount, ...rest] = p.split('/');
    const root = roots[mount];
    const file = root ? path.join(root, ...rest) : null;
    if (!file || !file.startsWith(root + path.sep)) {
      res.writeHead(404);
      return res.end('not found');
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404);
        return res.end('not found');
      }
      res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      hits.push({ path: p, bytes: data.length });
      res.end(data);
    });
  })
  .listen(port, '127.0.0.1');
