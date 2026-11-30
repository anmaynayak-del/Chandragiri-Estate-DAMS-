// Cloudflare serves this application as static HTML. Use its canonical page
// URLs so navigation does not wait for a separate Next.js route-data request.
export function pageHref(href: string): string {
  const boundary = href.search(/[?#]/);
  const path = boundary === -1 ? href : href.slice(0, boundary);
  const suffix = boundary === -1 ? '' : href.slice(boundary);
  return `${path.endsWith('/') ? path : `${path}/`}${suffix}`;
}

export function replacePage(href: string): void {
  window.location.replace(pageHref(href));
}
