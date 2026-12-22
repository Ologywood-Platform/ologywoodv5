import { beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ authenticate: vi.fn(), execute: vi.fn(), ensure: vi.fn(), storage: vi.fn() }));
vi.mock('./_core/sdk', () => ({ sdk: { authenticateRequest: m.authenticate } }));
vi.mock('./db', () => ({ getPool: () => ({ execute: m.execute }) }));
vi.mock('./services/merchSchemaService', () => ({ ensureMerchItemsSchema: m.ensure }));
vi.mock('./storage', () => ({ storagePut: vi.fn(), storageGet: m.storage }));
// This suite invokes only GET /download. Upload registration and admission are
// unrelated side effects, covered by their own issue's real middleware tests.
vi.mock('./middleware/uploadAdmission', () => ({
  admittedDiskStorage: () => ({}), admittedUpload: () => vi.fn(),
  readAdmittedUploadFile: vi.fn(), uploadRequestSignal: vi.fn(), UploadAdmissionError: class extends Error {},
}));
import bookRouter from './routes/bookFiles';
const guest = { id: 22, buyerUserId: null, buyerEmail: 'reader@example.test', downloadCount: 0,
  maxDownloads: 5, status: 'active', paymentStatus: 'paid', ebookFileKey: 'ebooks/4/12/book.pdf', ebookFileName: 'book.pdf' };
const user = { id: 7, email: 'reader@example.test', emailVerified: false };
async function download() {
  const handle = (bookRouter as any).stack.find((layer: any) => layer.route?.path === '/download/:accessId').route.stack[0].handle;
  const response: any = { status: vi.fn(), json: vi.fn() }; response.status.mockReturnValue(response);
  await handle({ params: { accessId: '22' }, headers: {} }, response);
  return response;
}
beforeEach(() => {
  vi.resetAllMocks(); m.authenticate.mockResolvedValue(user);
  m.execute.mockResolvedValueOnce([[{ ...guest }]]).mockResolvedValueOnce([{ affectedRows: 1 }])
    .mockResolvedValueOnce([[{ downloadCount: 1, maxDownloads: 5 }]]);
  m.storage.mockResolvedValue({ url: 'https://storage.example.test/fixture' });
});
describe('actual eBook download ownership checks', () => {
  it.each([false, undefined, 'true', 'false'])('rejects unverified mailbox evidence %s', async emailVerified => {
    m.authenticate.mockResolvedValue({ ...user, emailVerified });
    expect((await download()).status).toHaveBeenCalledWith(403);
    expect(m.storage).not.toHaveBeenCalled(); expect(m.execute).toHaveBeenCalledTimes(1);
  });
  it.each([true, 1])('allows genuinely unbound verified mailbox evidence %s without any buyer claiming', async emailVerified => {
    m.authenticate.mockResolvedValue({ ...user, emailVerified });
    expect((await download()).json).toHaveBeenCalledWith(expect.objectContaining({ success: true, downloadsUsed: 1 }));
    expect(m.storage).toHaveBeenCalledWith('ebooks/4/12/book.pdf');
    expect(m.execute.mock.calls.filter(([sql]) => /^UPDATE /.test(sql))).toHaveLength(1);
    expect(m.execute.mock.calls[1][0]).not.toMatch(/SET\s+buyerUserId/i);
  });
  it.each([8, '8'])('rejects different bound buyer %s despite verified matching email', async buyerUserId => {
    m.execute.mockReset().mockResolvedValueOnce([[{ ...guest, buyerUserId }]]);
    m.authenticate.mockResolvedValue({ ...user, emailVerified: true });
    expect((await download()).status).toHaveBeenCalledWith(403);
    expect(m.storage).not.toHaveBeenCalled(); expect(m.execute).toHaveBeenCalledTimes(1);
  });
  it.each([7, '7'])('preserves immutable buyer %s despite mailbox or verification changes', async buyerUserId => {
    m.execute.mockReset().mockResolvedValueOnce([[{ ...guest, buyerUserId, buyerEmail: 'old@example.test' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]).mockResolvedValueOnce([[{ downloadCount: 1, maxDownloads: 5 }]]);
    expect((await download()).json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });
  it('requires authentication before repository read', async () => {
    m.authenticate.mockRejectedValue(new Error('unauthenticated'));
    expect((await download()).status).toHaveBeenCalledWith(401);
    expect(m.execute).not.toHaveBeenCalled(); expect(m.storage).not.toHaveBeenCalled();
  });
  it('fails closed on missing prepared tables without runtime DDL or storage', async () => {
    m.execute.mockReset().mockRejectedValue(Object.assign(new Error('missing table fixture'), { code: 'ER_NO_SUCH_TABLE' }));
    expect((await download()).status).toHaveBeenCalledWith(500);
    expect(m.ensure).not.toHaveBeenCalled(); expect(m.storage).not.toHaveBeenCalled();
    expect(m.execute).toHaveBeenCalledTimes(1);
    expect(m.execute.mock.calls[0][0]).toMatch(/^SELECT /);
  });
  it.each(['refunded', 'revoked'])('preserves %s revocation before media access', async status => {
    m.execute.mockReset().mockResolvedValueOnce([[{ ...guest, buyerUserId: 7, status }]]);
    expect((await download()).status).toHaveBeenCalledWith(404); expect(m.storage).not.toHaveBeenCalled();
  });
  it('preserves atomic download counter exhaustion', async () => {
    m.authenticate.mockResolvedValue({ ...user, emailVerified: true });
    m.execute.mockReset().mockResolvedValueOnce([[{ ...guest }]]).mockResolvedValueOnce([{ affectedRows: 0 }]);
    const response = await download();
    expect(response.status).toHaveBeenCalledWith(403);
    expect(response.json.mock.calls[0][0]).not.toHaveProperty('downloadUrl');
  });
});
