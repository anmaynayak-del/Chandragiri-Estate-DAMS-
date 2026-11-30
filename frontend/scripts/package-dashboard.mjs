// Fallback for dashboard deployments when Wrangler cannot reach Cloudflare.
// Build first, then run `wrangler deploy --dry-run --outdir .dashboard-build`.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const esbuildPath = process.argv[2];
if (!esbuildPath) throw new Error('Pass the installed esbuild module path');
const { buildSync } = await import(pathToFileURL(path.resolve(esbuildPath)));
const root = path.resolve(import.meta.dirname, '..');
const build = path.join(root, '.dashboard-build');
const mime = { '.html': 'text/html; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
const assets = {};
const blobs = [];
const blobIndex = new Map();
const visit = (dir) => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) visit(full);
  else {
    const data = fs.readFileSync(full).toString('base64');
    if (!blobIndex.has(data)) { blobIndex.set(data, blobs.length); blobs.push(data); }
    assets['/' + path.relative(path.join(root, 'out'), full).replaceAll('\\', '/')] = [mime[path.extname(full)] || 'application/octet-stream', blobIndex.get(data)];
  }
} };
visit(path.join(root, 'out'));
fs.writeFileSync(path.join(build, 'assets.json'), JSON.stringify(assets));
fs.writeFileSync(path.join(build, 'blobs.json'), JSON.stringify(blobs));
fs.writeFileSync(path.join(build, 'dashboard-entry.js'), `
import base, { PasswordHasher } from './worker.js';
import assets from './assets.json';
import blobs from './blobs.json';
export { PasswordHasher };
export default {
  ...base,
  async fetch(request, env, ctx) {
    const original = env.ASSETS;
    const embedded = { async fetch(req) {
      const url = new URL(req.url); let pathname;
      try { pathname = decodeURIComponent(url.pathname); } catch { return new Response('Invalid path', { status: 400 }); }
      if (!pathname.endsWith('/') && assets[pathname + '/index.html']) { url.pathname += '/'; return Response.redirect(url, 308); }
      const file = assets[pathname] || assets[pathname + (pathname.endsWith('/') ? '' : '/') + 'index.html'];
      if (!file && original) return original.fetch(req);
      const result = file || assets['/404.html'];
      if (!result) return new Response('Not found', {status:404});
      const bytes = Buffer.from(blobs[result[1]], 'base64');
      return new Response(req.method === 'HEAD' ? null : bytes, {status:file ? 200 : 404, headers:{'Content-Type':result[0], 'Cache-Control':'no-store'}});
    }};
    return base.fetch(request, { ...env, ASSETS: embedded, GOOGLE_SHEETS_ID: env.GOOGLE_SHEETS_ID || '1CNHhm_DgTFuLj_BrZPThNmu2SyAse1gvRvEVN8nARYM' }, ctx);
  },
  scheduled(controller, env, ctx) { return base.scheduled(controller, { ...env, GOOGLE_SHEETS_ID: env.GOOGLE_SHEETS_ID || '1CNHhm_DgTFuLj_BrZPThNmu2SyAse1gvRvEVN8nARYM' }, ctx); }
};`);
buildSync({ entryPoints: [path.join(build, 'dashboard-entry.js')], outfile: path.join(build, 'dashboard-worker.js'), bundle: true, format: 'esm', platform: 'node', target: 'es2022', external: ['cloudflare:*', 'node:*'], minify: true, legalComments: 'none' });
const output = fs.readFileSync(path.join(build, 'dashboard-worker.js'));
console.log(JSON.stringify({ file: path.join(build, 'dashboard-worker.js'), bytes: output.length, gzipBytes: gzipSync(output).length, assets: Object.keys(assets).length }));
