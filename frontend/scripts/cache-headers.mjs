export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

export function isVersionedAsset(path) {
  if (!path.startsWith('/_next/static/')) return false;
  const name = path.slice(path.lastIndexOf('/') + 1);
  return /\.(?:js|css|woff2?|ttf|otf)$/.test(name) && /(?:^|[-.])[a-f0-9]{8,}(?=[-.]|$)/i.test(name);
}

export function buildCacheHeaders(base, paths) {
  const existingRules = base.split(/\r?\n/).filter(line => line.trim() && !/^\s|#/.test(line)).length;
  // Cloudflare accepts at most 100 rules. Excess assets remain safely no-store.
  const assets = [...new Set(paths.filter(isVersionedAsset))].sort().slice(0, Math.max(0, 100 - existingRules));
  const rules = assets.map(path => `${path}
  ! Cache-Control
  ! CDN-Cache-Control
  ! Cloudflare-CDN-Cache-Control
  ! Pragma
  ! Expires
  Cache-Control: ${IMMUTABLE_CACHE_CONTROL}
  CDN-Cache-Control: ${IMMUTABLE_CACHE_CONTROL}
  Cloudflare-CDN-Cache-Control: ${IMMUTABLE_CACHE_CONTROL}`);
  return { headers: `${base.trimEnd()}\n\n# Generated for this build's existing fingerprinted assets only.\n${rules.join('\n\n')}\n`, assets };
}
