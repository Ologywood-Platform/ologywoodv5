import { storageGet } from '../storage';
import { UploadAdmissionError } from '../middleware/uploadAdmission';

/** Fetch only expected bytes into a single admitted allocation, with no redirects. */
export async function assembleAdmittedUpload(options: {
  totalBytes: number;
  chunkCount: number;
  chunkKey: (index: number) => string;
  chunkBytes: (index: number) => number;
  signal: AbortSignal;
}): Promise<Buffer> {
  const { totalBytes, chunkCount, chunkKey, chunkBytes, signal } = options;
  signal.throwIfAborted();
  if (!Number.isSafeInteger(totalBytes) || totalBytes < 1 || totalBytes > 500 * 1024 * 1024 ||
      !Number.isSafeInteger(chunkCount) || chunkCount < 1 || chunkCount > 125) {
    throw new UploadAdmissionError('Invalid assembled upload size');
  }
  const assembled = Buffer.allocUnsafe(totalBytes);
  let offset = 0;
  for (let index = 0; index < chunkCount; index += 1) {
    signal.throwIfAborted();
    const expected = chunkBytes(index);
    if (!Number.isSafeInteger(expected) || expected < 1 || offset + expected > totalBytes) throw new UploadAdmissionError('Invalid upload chunk size');
    const chunkSignal = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
    const { url } = await storageGet(chunkKey(index), { signal: chunkSignal });
    const response = await fetch(url, { redirect: 'error', signal: chunkSignal });
    if (!response.ok || !response.body) throw new UploadAdmissionError('One or more upload chunks are missing. Please retry.');
    const reader = response.body.getReader();
    let received = 0;
    try {
      while (true) {
        chunkSignal.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > expected) throw new UploadAdmissionError('An upload chunk has the wrong size. Please retry.');
        assembled.set(value, offset + received - value.byteLength);
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (received !== expected) throw new UploadAdmissionError('An upload chunk has the wrong size. Please retry.');
    offset += received;
  }
  if (offset !== totalBytes) throw new UploadAdmissionError('The assembled upload size could not be verified');
  return assembled;
}
