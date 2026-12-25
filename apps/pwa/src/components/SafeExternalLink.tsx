import type { ReactNode } from 'react';
import { isSafeHttpUrl } from '@enformesis/shared';

interface SafeExternalLinkProps {
  href?: string | null;
  className?: string;
  children: ReactNode;
}

/**
 * Prevents stored javascript:/data: XSS on captured external URLs.
 */
export function SafeExternalLink({ href, className, children }: SafeExternalLinkProps) {
  if (!href || !isSafeHttpUrl(href)) {
    return <span className={className}>{children}</span>;
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className}>
      {children}
    </a>
  );
}
