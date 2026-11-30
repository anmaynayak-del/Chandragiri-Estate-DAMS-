import type { AnchorHTMLAttributes } from 'react';
import { pageHref } from '../lib/navigation';

type PageLinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & { href: string };

// A document navigation loads the complete exported page in one request.
// Native link behavior (new tabs, keyboard use and history) stays intact.
export default function PageLink({ href, ...props }: PageLinkProps) {
  return <a {...props} href={pageHref(href)} />;
}
