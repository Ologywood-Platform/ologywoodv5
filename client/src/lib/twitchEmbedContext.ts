/** Twitch parents must come from the browser's embedding context, never event links or configuration. */
function validHostname(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 253
    && value.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

function httpsHostname(value: unknown, originOnly = false): string | null {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    const url = new URL(value);
    if (originOnly && (url.pathname !== '/' || url.search || url.hash)) return null;
    return url.protocol === 'https:' && !url.username && !url.password && validHostname(url.hostname)
      ? url.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Empty means no safe HTTPS player context; use the canonical external provider link instead. */
export function getTwitchEmbedParents(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    if (window.location.protocol !== 'https:' || !validHostname(window.location.hostname)) return [];
    const parents = new Set([window.location.hostname.toLowerCase()]);
    const ancestors = window.location.ancestorOrigins;
    if (ancestors?.length) {
      for (let index = 0; index < ancestors.length; index++) {
        const hostname = httpsHostname(ancestors[index], true);
        if (hostname) parents.add(hostname);
      }
    } else if (typeof document !== 'undefined') {
      // Browsers without ancestorOrigins expose the immediate enclosing origin via referrer.
      // A top-level navigation's referrer is not an embedding parent.
      if (window.parent !== window) {
        const hostname = httpsHostname(document.referrer);
        if (hostname) parents.add(hostname);
      }
    }
    return [...parents];
  } catch {
    return [];
  }
}
