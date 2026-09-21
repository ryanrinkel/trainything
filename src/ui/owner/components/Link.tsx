/**
 * An internal link (plan §12, "Tech"): a real `<a href>` so it can be
 * middle-clicked, copied and read by a screen reader, with a click handler
 * that keeps navigation in the page.
 *
 * Modified clicks (new tab, new window, download) are left to the browser.
 */
import type { MouseEvent, ReactNode } from 'react';
import { navigate } from '../router.js';

export function Link({
  href,
  className,
  children,
  ariaCurrent,
}: {
  href: string;
  className?: string;
  children: ReactNode;
  ariaCurrent?: 'page' | 'true';
}) {
  const onClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (event.defaultPrevented) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(href);
  };

  return (
    <a href={href} className={className} onClick={onClick} aria-current={ariaCurrent}>
      {children}
    </a>
  );
}
