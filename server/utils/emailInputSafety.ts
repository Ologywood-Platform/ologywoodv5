/** Keep provider subjects single-line and free of C0/C1 controls and Unicode line separators. */
export function sanitizeEmailSubject(value: string): string {
  const subject = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/ +/g, ' ').trim().slice(0, 200);
  return subject || 'Ologywood notification';
}

/** Callers may shorten the default timeout, but cannot disable or unbound it. */
export function emailTransportTimeoutMs(requested?: number): number {
  return typeof requested === 'number' && Number.isFinite(requested) && requested > 0
    ? Math.min(Math.max(Math.floor(requested), 1), 30_000)
    : 10_000;
}
