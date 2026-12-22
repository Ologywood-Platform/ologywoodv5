import express from 'express';
import { browserUploadRequest as request } from './testSupport/uploadOriginFixture';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  execute: vi.fn(),
  storagePut: vi.fn(),
  storageGet: vi.fn(),
  reserveSecurityBudget: vi.fn(),
  acquireSecurityLease: vi.fn(),
  releaseSecurityLease: vi.fn(),
}));

vi.mock('./_core/sdk', () => ({
  sdk: { authenticateRequest: mocks.authenticateRequest },
}));

vi.mock('./db', () => ({
  getPool: () => ({ execute: mocks.execute }),
}));

// Isolate only the shared durable transport, not upload admission or route logic.
vi.mock('./services/securityOperationBudget', () => ({
  reserveSecurityBudget: mocks.reserveSecurityBudget,
  acquireSecurityLease: mocks.acquireSecurityLease,
}));

vi.mock('./storage', () => ({
  storagePut: mocks.storagePut,
  storageGet: mocks.storageGet,
}));

import bookFilesRouter from './routes/bookFiles';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', bookFilesRouter);
  return app;
}

function ownedEbook() {
  return { id: 12, userId: 7, productCategory: 'book', bookFormat: 'ebook' };
}

function downloadAccess(overrides: Record<string, unknown> = {}) {
  return {
    id: 22,
    buyerUserId: 7,
    buyerEmail: 'reader@example.com',
    downloadCount: 0,
    maxDownloads: 5,
    status: 'active',
    paymentStatus: 'paid',
    ebookFileKey: 'ebooks/7/12/book.pdf',
    ebookFileName: 'book.pdf',
    ...overrides,
  };
}

function allowDownload(access = downloadAccess()) {
  mocks.execute
    .mockResolvedValueOnce([[access]])
    .mockResolvedValueOnce([{ affectedRows: 1 }])
    .mockResolvedValueOnce([[{ downloadCount: 1, maxDownloads: 5 }]]);
}

function expectNoDownloadDisclosure(body: unknown) {
  expect(body).not.toHaveProperty('downloadUrl');
  expect(body).not.toHaveProperty('ebookFileKey');
  expect(body).not.toHaveProperty('key');
  expect(body).not.toHaveProperty('url');
}

describe('private eBook file routes', () => {
  beforeEach(() => {
    // A denied pre-parser request must not leave queued SQL fixtures for the next test.
    vi.resetAllMocks();
    mocks.authenticateRequest.mockResolvedValue({ id: 7, email: 'reader@example.com', emailVerified: true });
    mocks.execute.mockRejectedValue(new Error('Unexpected fixture SQL'));
    mocks.reserveSecurityBudget.mockResolvedValue(undefined);
    mocks.acquireSecurityLease.mockResolvedValue(mocks.releaseSecurityLease);
    mocks.releaseSecurityLease.mockResolvedValue(undefined);
    mocks.storagePut.mockImplementation(async (_key, _bytes, _mime, options) => {
      expect(options.signal).toBeInstanceOf(AbortSignal);
      expect(options.signal.aborted).toBe(false);
      return { key: 'ebooks/7/12/book.pdf', url: 'https://private.example/book.pdf' };
    });
    mocks.storageGet.mockResolvedValue({ key: 'ebooks/7/12/book.pdf', url: 'https://signed.example/download?token=secret' });
  });

  afterEach(async () => {
    // The actual admission middleware releases leases after disk-spool cleanup,
    // which can finish after Supertest observes the response.
    await vi.waitFor(() => {
      expect(mocks.releaseSecurityLease).toHaveBeenCalledTimes(mocks.acquireSecurityLease.mock.calls.length);
    });
  });

  it('requires authentication before accepting an eBook upload', async () => {
    mocks.authenticateRequest.mockRejectedValue(new Error('unauthorized'));

    const response = await request(makeApp())
      .post('/api/books/upload/12')
      .field('rightsConfirmed', 'true')
      .attach('ebook', Buffer.from('%PDF-1.7'), { filename: 'book.pdf', contentType: 'application/pdf' });

    expect(response.status).toBe(401);
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.reserveSecurityBudget).not.toHaveBeenCalled();
    expect(mocks.acquireSecurityLease).not.toHaveBeenCalled();
    expect(mocks.storagePut).not.toHaveBeenCalled();
  });

  it('requires an explicit rights affirmation before storing an eBook', async () => {
    mocks.execute.mockResolvedValueOnce([[ownedEbook()]]);

    const response = await request(makeApp())
      .post('/api/books/upload/12')
      .attach('ebook', Buffer.from('%PDF-1.7'), { filename: 'book.pdf', contentType: 'application/pdf' });

    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/own or control the rights/i);
    expect(mocks.storagePut).not.toHaveBeenCalled();
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expect(mocks.execute).toHaveBeenCalledWith(
      'SELECT id, userId, productCategory, bookFormat FROM merch_items WHERE id = ? LIMIT 1',
      [12],
    );
  });

  it('fails closed when the shared upload budget is unavailable', async () => {
    mocks.execute.mockResolvedValueOnce([[ownedEbook()]]);
    mocks.reserveSecurityBudget.mockRejectedValue(new Error('Fixture budget unavailable'));

    const response = await request(makeApp())
      .post('/api/books/upload/12')
      .field('rightsConfirmed', 'true')
      .attach('ebook', Buffer.from('%PDF-1.7'), { filename: 'book.pdf', contentType: 'application/pdf' });

    expect(response.status).toBe(503);
    expect(response.text).not.toContain('Fixture budget unavailable');
    expect(mocks.acquireSecurityLease).not.toHaveBeenCalled();
    expect(mocks.storagePut).not.toHaveBeenCalled();
    expect(mocks.execute).toHaveBeenCalledTimes(1);
  });

  it('stores an owned PDF under a private randomized key and returns no storage key or URL', async () => {
    mocks.execute
      .mockResolvedValueOnce([[ownedEbook()]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    const response = await request(makeApp())
      .post('/api/books/upload/12')
      .field('rightsConfirmed', 'true')
      .attach('ebook', Buffer.from('%PDF-1.7'), { filename: 'My Book.pdf', contentType: 'application/pdf' });

    expect(response.status).toBe(200);
    expect(mocks.storagePut).toHaveBeenCalledTimes(1);
    expect(mocks.storagePut).toHaveBeenCalledWith(
      expect.stringMatching(/^ebooks\/7\/12\/[0-9a-f-]+-My-Book\.pdf$/),
      Buffer.from('%PDF-1.7'),
      'application/pdf',
      { signal: expect.any(AbortSignal) },
    );
    expect(mocks.reserveSecurityBudget).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'upload.bytes.account', subjectId: '7', units: expect.any(Number),
    }));
    expect(mocks.acquireSecurityLease).toHaveBeenCalledWith({
      operation: 'upload.concurrent.heavy.account', subjectId: '7', limit: 1, ttlSeconds: 600,
    });
    expect(mocks.acquireSecurityLease).toHaveBeenCalledWith({
      operation: 'upload.concurrent.heavy.global', subjectId: 'global', limit: 2, ttlSeconds: 600,
    });
    expect(mocks.execute).toHaveBeenNthCalledWith(2,
      expect.stringMatching(/UPDATE merch_items[\s\S]*WHERE id = \? AND userId = \?/),
      [mocks.storagePut.mock.calls[0][0], 'My-Book.pdf', 8, 'application/pdf', 'pdf', 12, 7],
    );
    expect(response.body).toEqual({ success: true, fileName: 'My-Book.pdf', fileSize: 8, fileFormat: 'pdf' });
    expect(response.body).not.toHaveProperty('key');
    expect(response.body).not.toHaveProperty('url');
  });

  it('does not issue a download for another buyer', async () => {
    mocks.execute.mockResolvedValueOnce([[downloadAccess({ buyerUserId: 8, buyerEmail: 'other@example.com' })]]);

    const response = await request(makeApp()).get('/api/books/download/22');

    expect(response.status).toBe(403);
    expect(mocks.storageGet).not.toHaveBeenCalled();
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expectNoDownloadDisclosure(response.body);
  });

  it('does not let even a verified matching mailbox override another immutable buyer ID', async () => {
    mocks.execute.mockResolvedValueOnce([[downloadAccess({ buyerUserId: 8 })]]);

    const response = await request(makeApp()).get('/api/books/download/22');

    expect(response.status).toBe(403);
    expect(mocks.storageGet).not.toHaveBeenCalled();
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expectNoDownloadDisclosure(response.body);
  });

  it.each([undefined, false, 'true'])('rejects an unbound guest download without persisted mailbox verification (%s)', async (emailVerified) => {
    mocks.authenticateRequest.mockResolvedValue({ id: 7, email: 'reader@example.com', emailVerified });
    mocks.execute.mockResolvedValueOnce([[downloadAccess({ buyerUserId: null })]]);

    const response = await request(makeApp()).get('/api/books/download/22');

    expect(response.status).toBe(403);
    expect(mocks.storageGet).not.toHaveBeenCalled();
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expectNoDownloadDisclosure(response.body);
  });

  it('rejects an unbound guest download for a different verified mailbox', async () => {
    mocks.execute.mockResolvedValueOnce([[downloadAccess({ buyerUserId: null, buyerEmail: 'other@example.com' })]]);

    const response = await request(makeApp()).get('/api/books/download/22');

    expect(response.status).toBe(403);
    expect(mocks.storageGet).not.toHaveBeenCalled();
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expectNoDownloadDisclosure(response.body);
  });

  it('does not issue a download after refund revocation', async () => {
    mocks.execute.mockResolvedValueOnce([[downloadAccess({ status: 'refunded', paymentStatus: 'refunded' })]]);

    const response = await request(makeApp()).get('/api/books/download/22');

    expect(response.status).toBe(404);
    expect(mocks.storageGet).not.toHaveBeenCalled();
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    expectNoDownloadDisclosure(response.body);
  });

  it('enforces the download limit atomically before returning a signed URL', async () => {
    mocks.execute
      .mockResolvedValueOnce([[downloadAccess({ downloadCount: 4 })]])
      .mockResolvedValueOnce([{ affectedRows: 0 }]);

    const response = await request(makeApp()).get('/api/books/download/22');

    expect(response.status).toBe(403);
    expect(response.body.error).toMatch(/download limit reached/i);
    expectNoDownloadDisclosure(response.body);
    expect(mocks.execute).toHaveBeenCalledTimes(2);
    expect(mocks.execute).toHaveBeenNthCalledWith(2,
      expect.stringMatching(/UPDATE book_download_access[\s\S]*status = 'active' AND downloadCount < maxDownloads/),
      [22],
    );
  });

  it('returns a signed URL and safe counters only to the verified buyer', async () => {
    allowDownload();

    const response = await request(makeApp()).get('/api/books/download/22');

    expect(response.status).toBe(200);
    expect(mocks.storageGet).toHaveBeenCalledTimes(1);
    expect(mocks.storageGet).toHaveBeenCalledWith('ebooks/7/12/book.pdf');
    expect(mocks.execute).toHaveBeenCalledTimes(3);
    expect(response.body).toEqual({
      success: true,
      downloadUrl: 'https://signed.example/download?token=secret',
      fileName: 'book.pdf',
      downloadsUsed: 1,
      downloadsRemaining: 4,
    });
    expect(response.body).not.toHaveProperty('ebookFileKey');
  });

  it('permits the immutable bound buyer ID even when the account mailbox changed', async () => {
    mocks.authenticateRequest.mockResolvedValue({ id: 7, email: 'changed@example.com', emailVerified: false });
    allowDownload();

    const response = await request(makeApp()).get('/api/books/download/22');

    expect(response.status).toBe(200);
    expect(response.body.downloadUrl).toBe('https://signed.example/download?token=secret');
    expect(response.body).not.toHaveProperty('ebookFileKey');
  });

  it('permits an unbound guest purchase only for the verified matching mailbox', async () => {
    allowDownload(downloadAccess({ buyerUserId: null, buyerEmail: ' Reader@Example.COM ' }));

    const response = await request(makeApp()).get('/api/books/download/22');

    expect(response.status).toBe(200);
    expect(response.body.downloadUrl).toBe('https://signed.example/download?token=secret');
    expect(response.body).not.toHaveProperty('ebookFileKey');
  });
});
