export class StorageBodyLimitError extends Error {}

/** Enforces actual streamed bytes even with a missing or false Content-Length. */
export async function readBoundedStorageBody(response: Response, maxBytes: number, signal: AbortSignal): Promise<Buffer> {
  const length = response.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > maxBytes)) {
    await response.body?.cancel().catch(() => {});
    throw new StorageBodyLimitError('Storage response exceeds limit');
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const result = await reader.read();
      signal.throwIfAborted();
      if (result.done) break;
      total += result.value.byteLength;
      if (total > maxBytes) throw new StorageBodyLimitError('Storage response exceeds limit');
      chunks.push(Buffer.from(result.value));
    }
    return Buffer.concat(chunks, total);
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
    reader.releaseLock();
  }
}

type Asset = { buffer: Buffer; contentType: string; expires: number };
export class BoundedStorageAssetCache {
  private readonly entries = new Map<string, Asset>();
  private bytes = 0;
  constructor(private readonly maxEntries = 128, private readonly maxBytes = 8 * 1024 * 1024, private readonly ttlMs = 3_600_000, private readonly now = Date.now) {}
  private remove(key: string) { const old = this.entries.get(key); if (old) { this.bytes -= old.buffer.length; this.entries.delete(key); } }
  private prune() { for (const [key, value] of this.entries) if (value.expires <= this.now()) this.remove(key); }
  get(key: string): Asset | undefined {
    this.prune();
    const item = this.entries.get(key);
    if (item) { this.entries.delete(key); this.entries.set(key, item); }
    return item;
  }
  set(key: string, buffer: Buffer, contentType: string) {
    this.prune(); this.remove(key);
    if (key.length > 2048 || buffer.length >= 500 * 1024 || buffer.length > this.maxBytes) return;
    while (this.entries.size && (this.entries.size >= this.maxEntries || this.bytes + buffer.length > this.maxBytes)) this.remove(this.entries.keys().next().value!);
    this.entries.set(key, { buffer, contentType, expires: this.now() + this.ttlMs }); this.bytes += buffer.length;
  }
  get stats() { this.prune(); return { entries: this.entries.size, bytes: this.bytes }; }
}
