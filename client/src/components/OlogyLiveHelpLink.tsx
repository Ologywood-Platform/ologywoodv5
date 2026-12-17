import type { ReactNode } from 'react';
import type { OlogyLiveHelpPath } from '@shared/ologyLiveHelp';

/** Native navigation only: never submit forms or replace the current session/draft. */
export function OlogyLiveHelpLink({ href, children }: {
  href: OlogyLiveHelpPath;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-h-[44px] items-center rounded-md border px-3 py-2 text-sm text-primary underline underline-offset-4 hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
    >
      {children}<span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
