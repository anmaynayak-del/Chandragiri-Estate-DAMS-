import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import '../../backend/dist/config/local.js';
import { app } from '../../backend/dist/app.js';
import { isVersionedAsset, IMMUTABLE_CACHE_CONTROL } from './cache-headers.mjs';

const root = resolve('out');
const port = Number(process.env.FRONTEND_PORT || 3000);
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.ico': 'image/x-icon', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('CDN-Cache-Control', 'no-store');
  res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', 'Thu, 01 Jan 1970 00:00:00 GMT');
  const pathname = new URL(req.url || '/', 'http://localhost').pathname;
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    app(req, res);
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end();
    return;
  }
  try {
    const path = decodeURIComponent(pathname);
    const filePath = resolve(join(root, path, path.endsWith('/') ? 'index.html' : ''));
    if (filePath !== root && !filePath.startsWith(root + sep)) {
      res.writeHead(403).end();
      return;
    }
    let target = filePath;
    if ((await stat(target)).isDirectory()) target = join(target, 'index.html');
    const data = await readFile(target);
    const extension = target.slice(target.lastIndexOf('.'));
    // Match production only after the file was found: never cache a missing
    // chunk or HTML error page under a fingerprinted asset URL.
    if (isVersionedAsset(path)) {
      for (const name of ['Cache-Control', 'CDN-Cache-Control', 'Cloudflare-CDN-Cache-Control']) {
        res.setHeader(name, IMMUTABLE_CACHE_CONTROL);
      }
      res.removeHeader('Pragma');
      res.removeHeader('Expires');
    }
    res.writeHead(200, { 'Content-Type': mime[extension] || 'application/octet-stream' });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch {
    const page = await readFile(join(root, '404.html')).catch(() => 'File not found');
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? undefined : page);
  }
}).listen(port, '127.0.0.1', () => console.log(`Chandragiri ready at http://127.0.0.1:${port}`));
