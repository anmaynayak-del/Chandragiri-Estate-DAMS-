export const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
  'CDN-Cache-Control': 'no-store',
  'Cloudflare-CDN-Cache-Control': 'no-store',
  Pragma: 'no-cache',
  Expires: 'Thu, 01 Jan 1970 00:00:00 GMT',
};

export function applyNoStoreHeaders(headers: Headers) {
  for (const [name, value] of Object.entries(NO_STORE_HEADERS)) headers.set(name, value);
  for (const name of ['ETag', 'Last-Modified', 'Age']) headers.delete(name);
  // Clear-Site-Data can block Chrome navigation while it scans the disk cache.
  // no-store keeps responses fresh without forcing a browser-wide cache scan.
  headers.delete('Clear-Site-Data');
  return headers;
}

export function freshAssetRequest(request: Request) {
  const headers = new Headers(request.headers);
  headers.delete('If-None-Match');
  headers.delete('If-Modified-Since');
  headers.set('Cache-Control', 'no-store');
  return new Request(request, { headers, cache: 'no-store' });
}
