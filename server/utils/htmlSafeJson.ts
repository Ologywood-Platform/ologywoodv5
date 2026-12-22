/**
 * Serialize JSON at an HTML script sink, not during URL validation/encoding.
 * A literal '<' can end an HTML script element even inside a JSON string.
 * Unicode escapes preserve the original JSON value and existing URL encoding.
 */
export function htmlSafeJson(value: unknown): string {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError('Value is not JSON serializable');
  return json
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}
