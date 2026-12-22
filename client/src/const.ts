import { safeReturnPath } from '@shared/safeReturnPath';

export { COOKIE_NAME, ONE_YEAR_MS } from '@shared/const';

/** The server binds OAuth state to this browser before leaving for the provider. */
export const getLoginUrl = (returnPath?: string) => {
  try {
    const frontendOrigin = window.location.origin;
    let finalReturnPath = safeReturnPath(returnPath);
    if (!returnPath) {
      const refCode = new URLSearchParams(window.location.search).get('ref');
      if (refCode) finalReturnPath = `/get-started?ref=${encodeURIComponent(refCode)}`;
    }
    const params = new URLSearchParams({ origin: frontendOrigin, returnPath: finalReturnPath });
    return `${frontendOrigin}/api/auth/manus?${params.toString()}`;
  } catch {
    return '';
  }
};
