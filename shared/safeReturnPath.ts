const MAX_RETURN_PATH_LENGTH = 512;
const MAX_DECODE_PASSES = 8;
const RETURN_PATH_BASE = 'https://return-path.invalid';
// Backslashes are URL separators in browsers. Controls must not survive at any
// decoding layer, including inside a query or fragment.
const UNSAFE_CHARACTERS = /[\\\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

function isSafeInternalPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_RETURN_PATH_LENGTH) return false;

  let decoded = value;
  for (let pass = 0; pass < MAX_DECODE_PASSES; pass += 1) {
    if (!decoded.startsWith('/') || decoded.startsWith('//') || UNSAFE_CHARACTERS.test(decoded)) return false;
    try {
      const parsed = new URL(decoded, RETURN_PATH_BASE);
      if (parsed.origin !== RETURN_PATH_BASE || parsed.pathname.startsWith('//')) return false;
      const next = decodeURIComponent(decoded);
      if (next === decoded) return true;
      decoded = next;
    } catch {
      // Malformed encodings are ambiguous to downstream decoders: fail closed.
      return false;
    }
  }
  // Do not accept an arbitrarily nested encoding we have not fully checked.
  return false;
}

/**
 * Return an unchanged, safe root-relative path, never an origin or URL scheme.
 * Validate every decoding layer but do not decode the returned path: invitation
 * tokens, referral codes, query delimiters and fragments retain their meaning.
 * The fallback is validated too, so a caller cannot introduce another redirect.
 */
export function safeReturnPath(value: unknown, fallback = '/'): string {
  if (isSafeInternalPath(value)) return value;
  return isSafeInternalPath(fallback) ? fallback : '/';
}
