import express from 'express';
import multer from 'multer';
import { browserUploadRequest as request } from './testSupport/uploadOriginFixture';
import http from 'node:http';
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const budget = vi.hoisted(() => ({ reserve: vi.fn(), acquire: vi.fn(), release: vi.fn() }));
vi.mock('./services/securityOperationBudget', () => ({ reserveSecurityBudget: budget.reserve, acquireSecurityLease: budget.acquire }));
import { admittedUpload, admittedDiskStorage, readAdmittedUploadFile, uploadRequestSignal } from './middleware/uploadAdmission';
import { assembleAdmittedUpload } from './services/admittedUploadAssembly';

const storage = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('./storage', () => ({ storageGet: storage.get }));
const authorize = async () => ({ user: { id: 7 } });
const directories = async () => (await readdir(tmpdir())).filter((name) => name.startsWith(`ologywood-admitted-upload-${process.pid}-`));
async function cleanupComplete() {
  await vi.waitFor(() => expect(budget.release).toHaveBeenCalledTimes(budget.acquire.mock.calls.length));
}
function boundedApp(options: { maxBodyBytes?: number; deadlineMs?: number } = {}) {
  const app = express();
  const handled = vi.fn(async (req: express.Request, res: express.Response) => {
    const bytes = await readAdmittedUploadFile(req, req.file!);
    res.json({ bytes: bytes.length });
  });
  const parser = multer({ storage: admittedDiskStorage(), limits: { fileSize: 1024, files: 1, fields: 1, parts: 2, fieldSize: 16 } }).single('file');
  app.post('/upload', admittedUpload({ authorize, heavy: true, disk: true, maxBodyBytes: 1024, ...options }, parser, handled));
  return { app, handled };
}
async function listen(app: express.Express) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as any).port;
  return { server, port };
}
function chunkedRequest(port: number, write: (req: http.ClientRequest) => void) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: '/upload', method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=BOUNDARY', Origin: 'https://www.ologywood.com' } }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode!, body }));
    });
    req.on('error', (error: any) => { if (error.code !== 'EPIPE' && error.code !== 'ECONNRESET') reject(error); });
    write(req);
  });
}
const header = '--BOUNDARY\r\nContent-Disposition: form-data; name="file"; filename="test.bin"\r\nContent-Type: application/octet-stream\r\n\r\n';

beforeEach(() => {
  vi.clearAllMocks();
  budget.reserve.mockResolvedValue(undefined);
  budget.acquire.mockResolvedValue(budget.release);
  budget.release.mockResolvedValue(undefined);
});

describe('issue 10 actual streaming middleware limits', () => {
  it('enforces actual aggregate bytes when Content-Length is absent, stops the parser, and removes partial disk data', async () => {
    const before = await directories();
    const { app, handled } = boundedApp({ maxBodyBytes: 256 });
    const { server, port } = await listen(app);
    try {
      const response = await chunkedRequest(port, (req) => {
        req.write(header);
        req.write(Buffer.alloc(512));
        // Deliberately leave the chunked upload open: rejection must not wait for EOF.
      });
      expect(response.status).toBe(413);
      expect(handled).not.toHaveBeenCalled();
      await cleanupComplete();
      expect(await directories()).toEqual(before);
    } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
  });
  it('bounds stalled multipart requests by a deadline and releases both leases only after cleanup', async () => {
    const before = await directories();
    const { app, handled } = boundedApp({ deadlineMs: 40 });
    const { server, port } = await listen(app);
    try {
      const response = await chunkedRequest(port, (req) => { req.write(header); req.write('partial'); });
      expect(response.status).toBe(408);
      expect(handled).not.toHaveBeenCalled();
      await cleanupComplete();
      expect(await directories()).toEqual(before);
    } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
  });
  it('cleans an aborted multipart upload without running its handler', async () => {
    const before = await directories();
    const { app, handled } = boundedApp();
    const { server, port } = await listen(app);
    try {
      const req = http.request({ hostname: '127.0.0.1', port, path: '/upload', method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=BOUNDARY', Origin: 'https://www.ologywood.com' } });
      req.on('error', () => {});
      req.write(header);
      req.write('partial');
      await vi.waitFor(() => expect(budget.acquire).toHaveBeenCalledTimes(2));
      await vi.waitFor(async () => expect((await directories()).length).toBe(before.length + 1));
      req.destroy();
      await cleanupComplete();
      expect(handled).not.toHaveBeenCalled();
      expect(await directories()).toEqual(before);
    } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
  });
  it('rejects a second heavy allocation while an admitted handler is still active, then permits a new request', async () => {
    const app = express();
    let complete!: () => void;
    const hold = new Promise<void>((resolve) => { complete = resolve; });
    let handled = 0;
    app.post('/upload', admittedUpload({ authorize, heavy: true, maxBodyBytes: 100 }, null, async (_req, res) => {
      handled += 1;
      await hold;
      res.json({ success: true });
    }));
    const first = request(app).post('/upload').send().then((result) => result);
    await vi.waitFor(() => expect(handled).toBe(1));
    expect((await request(app).post('/upload').send()).status).toBe(429);
    expect(handled).toBe(1);
    expect(budget.acquire).toHaveBeenCalledTimes(2);
    complete();
    expect((await first).status).toBe(200);
    await cleanupComplete();
    expect((await request(app).post('/upload').send()).status).toBe(200);
    await cleanupComplete();
  });
  it('releases an account lease when the shared global concurrency lease is denied', async () => {
    budget.acquire.mockResolvedValueOnce(budget.release).mockRejectedValueOnce(Object.assign(new Error('busy'), { status: 429 }));
    const { app, handled } = boundedApp();
    const response = await request(app).post('/upload').send();
    expect(response.status).toBe(429);
    await vi.waitFor(() => expect(budget.release).toHaveBeenCalledTimes(1));
    expect(handled).not.toHaveBeenCalled();
  });
  it('rejects excessive multipart file size and cleans the partial spool', async () => {
    const before = await directories();
    const { app, handled } = boundedApp({ maxBodyBytes: 4096 });
    const response = await request(app).post('/upload').attach('file', Buffer.alloc(1025), 'test.bin');
    expect(response.status).toBe(413);
    expect(handled).not.toHaveBeenCalled();
    await cleanupComplete();
    expect(await directories()).toEqual(before);
  });
  it('keeps provider storage work tied to the request deadline', async () => {
    const app = express();
    let aborted = false;
    app.post('/upload', admittedUpload({ authorize, maxBodyBytes: 100, deadlineMs: 30 }, null, async (req, _res) => {
      await new Promise<void>((resolve) => uploadRequestSignal(req).addEventListener('abort', () => { aborted = true; resolve(); }, { once: true }));
    }));
    expect((await request(app).post('/upload').send()).status).toBe(408);
    await cleanupComplete();
    expect(aborted).toBe(true);
  });
});

describe('issue 10 actual finalization service stream bounds', () => {
  it('rejects an oversized provider chunk without calling arrayBuffer and cancels the stream', async () => {
    storage.get.mockResolvedValue({ url: 'https://storage.test/chunk' });
    const cancelled = vi.fn();
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(9)); }, cancel: cancelled });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(stream)));
    try {
      await expect(assembleAdmittedUpload({ totalBytes: 8, chunkCount: 1, chunkKey: () => 'chunk', chunkBytes: () => 8, signal: new AbortController().signal })).rejects.toThrow('wrong size');
      expect(cancelled).toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
  it('rejects partial chunks and already-aborted assembly before outbound transport', async () => {
    storage.get.mockResolvedValue({ url: 'https://storage.test/chunk' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array(4))));
    try {
      await expect(assembleAdmittedUpload({ totalBytes: 8, chunkCount: 1, chunkKey: () => 'chunk', chunkBytes: () => 8, signal: new AbortController().signal })).rejects.toThrow('wrong size');
      storage.get.mockClear();
      await expect(assembleAdmittedUpload({ totalBytes: 8, chunkCount: 1, chunkKey: () => 'chunk', chunkBytes: () => 8, signal: AbortSignal.abort() })).rejects.toThrow();
      expect(storage.get).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
});
