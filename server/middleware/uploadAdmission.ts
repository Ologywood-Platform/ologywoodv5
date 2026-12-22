import type { Request, Response, RequestHandler } from 'express';
import type multer from 'multer';
import { mkdtemp, readFile, rm, unlink } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { getRequestClientIp } from '../utils/clientIp';
import { reserveSecurityBudget, acquireSecurityLease } from '../services/securityOperationBudget';
import { hasTrustedUploadOrigin } from '../services/uploadTrustedOrigin';

export class UploadAdmissionError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

type AdmissionState = { controller: AbortController; directory?: string; writes: Set<Promise<unknown>> };
const states = new WeakMap<Request, AdmissionState>();
// These are process safety bounds, not a replacement for the shared SQL leases.
let activeHeavy = 0;
let activeLight = 0;
const MiB = 1024 * 1024;

export function uploadRequestSignal(req: Request): AbortSignal {
  const state = states.get(req);
  if (!state) throw new UploadAdmissionError('Upload was not admitted', 503);
  return state.controller.signal;
}

function reject(req: Request, res: Response, status: number, message: string) {
  if (res.headersSent || res.destroyed) return;
  // Do not drain an arbitrarily long rejected upload or keep its socket alive.
  if (!req.complete) {
    res.setHeader('Connection', 'close');
    res.once('finish', () => req.destroy());
  }
  res.status(status).json({ error: message });
}

/** Install on upload route namespaces before global JSON/form body parsers. */
export const uploadOriginBoundary: RequestHandler = (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (!hasTrustedUploadOrigin(req)) {
    reject(req, res, 403, 'A trusted application Origin is required for uploads');
    return;
  }
  next();
};

export type UploadAdmissionOptions<T extends { user: { id: number } }> = {
  authorize: (req: Request) => Promise<T>;
  maxBodyBytes: number;
  heavy?: boolean;
  disk?: boolean;
  deadlineMs?: number;
  /** Reserve the signed total before final assembly, not merely the JSON token size. */
  budgetBytes?: (context: T) => number;
};

/** Origin, then authentication/authorization, before budgets, temp files or route parsing. */
export function admittedUpload<T extends { user: { id: number } }>(
  options: UploadAdmissionOptions<T>,
  parser: RequestHandler | null,
  handler: (req: Request, res: Response, context: T) => Promise<unknown>,
): RequestHandler {
  return async (req, res) => {
    // Recheck here even when mounted without the runtime's pre-parser guard.
    // No auth synchronization, state, timer, quota or disk allocation on denial.
    if (!hasTrustedUploadOrigin(req)) {
      reject(req, res, 403, 'A trusted application Origin is required for uploads');
      return;
    }
    const controller = new AbortController();
    const state: AdmissionState = { controller, writes: new Set() };
    states.set(req, state);
    let claimedLocal = false;
    let received = 0;
    let parsing = false;
    const releases: Array<() => Promise<unknown>> = [];
    const fail = (status: number, message: string) => {
      if (!controller.signal.aborted) controller.abort(new UploadAdmissionError(message, status));
      reject(req, res, status, message);
      // Terminate multer/raw parsing now, even for a chunked body that never ends.
      if (parsing) req.emit('error', controller.signal.reason);
    };
    const timer = setTimeout(() => fail(408, 'Upload deadline exceeded. Please try again.'), options.deadlineMs ?? 180_000);
    timer.unref();
    const onAbort = () => controller.abort(new UploadAdmissionError('Upload cancelled', 400));
    const onClose = () => { if (!res.writableFinished) onAbort(); };
    const onData = (chunk: Buffer) => {
      received += chunk.length;
      if (received > options.maxBodyBytes) fail(413, 'Upload body exceeds the allowed size');
    };
    req.once('aborted', onAbort);
    res.once('close', onClose);
    try {
      const context = await options.authorize(req);
      controller.signal.throwIfAborted();
      const length = req.headers['content-length'];
      if (length !== undefined && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)))) {
        throw new UploadAdmissionError('Invalid upload length');
      }
      if (length !== undefined && Number(length) > options.maxBodyBytes) {
        throw new UploadAdmissionError('Upload body exceeds the allowed size', 413);
      }
      const encoding = req.headers['content-encoding'];
      if (encoding && encoding !== 'identity') throw new UploadAdmissionError('Compressed upload bodies are not supported', 415);
      if ((options.heavy ? activeHeavy >= 1 : activeLight >= 8)) {
        throw new UploadAdmissionError('Uploads are busy. Please retry shortly.', 429);
      }
      if (options.heavy) activeHeavy += 1; else activeLight += 1;
      claimedLocal = true;
      const subjectId = String(context.user.id);
      const ip = getRequestClientIp(req);
      const bytes = options.budgetBytes?.(context) ?? (length === undefined ? options.maxBodyBytes : Number(length));
      if (!Number.isSafeInteger(bytes) || bytes < 0) throw new UploadAdmissionError('Invalid upload size');
      await reserveSecurityBudget({ operation: 'upload.requests.account', subjectId, units: 1, limit: 1200, windowSeconds: 3600 });
      await reserveSecurityBudget({ operation: 'upload.requests.ip', subjectId: ip, units: 1, limit: 2400, windowSeconds: 3600 });
      await reserveSecurityBudget({ operation: 'upload.bytes.account', subjectId, units: Math.max(1, bytes), limit: 2 * 1024 * MiB, windowSeconds: 86400 });
      await reserveSecurityBudget({ operation: 'upload.bytes.ip', subjectId: ip, units: Math.max(1, bytes), limit: 4 * 1024 * MiB, windowSeconds: 86400 });
      // No refunds on failed requests: failures cannot be used to spend repeatedly.
      const concurrency = options.heavy ? 'heavy' : 'light';
      for (const leaseInput of [
        { operation: `upload.concurrent.${concurrency}.account`, subjectId, limit: options.heavy ? 1 : 2 },
        { operation: `upload.concurrent.${concurrency}.global`, subjectId: 'global', limit: options.heavy ? 2 : 16 },
      ]) {
        const lease = await acquireSecurityLease({ ...leaseInput, ttlSeconds: 600 });
        releases.push(lease);
        controller.signal.throwIfAborted();
      }
      if (options.disk) state.directory = await mkdtemp(join(tmpdir(), `ologywood-admitted-upload-${process.pid}-`));
      controller.signal.throwIfAborted();
      // Observes actual wire bytes, including multipart fields and framing. For the
      // bounded JSON start/finalize routes the global JSON parser already ran.
      if (parser) {
        await new Promise<void>((resolve, rejectParser) => {
          parsing = true;
          const abortParser = () => rejectParser(controller.signal.reason);
          controller.signal.addEventListener('abort', abortParser, { once: true });
          req.on('data', onData);
          parser(req, res, (error?: any) => {
            parsing = false;
            req.off('data', onData);
            controller.signal.removeEventListener('abort', abortParser);
            if (controller.signal.aborted) rejectParser(controller.signal.reason);
            else if (error) rejectParser(new UploadAdmissionError(error.message || 'Invalid upload body', error.code === 'LIMIT_FILE_SIZE' ? 413 : 400));
            else resolve();
          });
        });
      }
      controller.signal.throwIfAborted();
      await handler(req, res, context);
    } catch (error: any) {
      const status = error?.code === 'LIMIT_FILE_SIZE' ? 413
        : error?.code?.startsWith('LIMIT_') ? 400
        : Number(error?.status ?? error?.statusCode) || (error?.code === 'TOO_MANY_REQUESTS' ? 429 : 503);
      if (status === 429 && !res.headersSent) res.setHeader('Retry-After', String(Math.max(1, Math.ceil(Number(error?.retryAfterSeconds) || 60))));
      const message = status === 503 ? 'Upload admission temporarily unavailable. Please retry later.'
        : error instanceof Error ? error.message : 'Upload rejected';
      reject(req, res, status >= 400 && status <= 599 ? status : 503, message);
    } finally {
      clearTimeout(timer);
      // Cancels disk pipelines and any storage transport linked to the request.
      if (!controller.signal.aborted) controller.abort();
      req.off('data', onData);
      req.off('aborted', onAbort);
      res.off('close', onClose);
      await Promise.allSettled([...state.writes]);
      if (state.directory) await rm(state.directory, { recursive: true, force: true }).catch(() => {});
      // Release only once the parser/handler settles, never merely on response close.
      for (const release of releases.reverse()) await release().catch(() => {});
      if (claimedLocal) { if (options.heavy) activeHeavy -= 1; else activeLight -= 1; }
      states.delete(req);
    }
  };
}

/** Bounded disk storage; aborts close both streams, including partial files. */
export function admittedDiskStorage(): multer.StorageEngine {
  return {
    _handleFile(req, file, callback) {
      const state = states.get(req);
      if (!state?.directory) return callback(new UploadAdmissionError('Upload was not admitted', 503));
      const path = join(state.directory, randomUUID());
      const output = createWriteStream(path, { flags: 'wx', mode: 0o600 });
      const write = pipeline(file.stream, output, { signal: state.controller.signal })
        .then(() => callback(null, { path, size: output.bytesWritten, destination: state.directory }))
        .catch((error) => { void unlink(path).catch(() => {}); callback(error); });
      state.writes.add(write);
      void write.finally(() => state.writes.delete(write));
    },
    _removeFile(_req, file, callback) { unlink(file.path).then(() => callback(null), (error) => callback(error?.code === 'ENOENT' ? null : error)); },
  };
}

/** The existing provider helper needs a Buffer. Allocate only after admission and validation. */
export async function readAdmittedUploadFile(req: Request, file: Express.Multer.File): Promise<Buffer> {
  uploadRequestSignal(req).throwIfAborted();
  return readFile(file.path, { signal: uploadRequestSignal(req) });
}
