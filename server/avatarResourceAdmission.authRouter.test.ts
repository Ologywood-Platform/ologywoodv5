import sharp from 'sharp';
import { MySqlDialect } from 'drizzle-orm/mysql-core';
import { TRPCError } from '@trpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Keep the auth router, its real middleware, photo normalization, and resource
// admission real. Isolate only SQL, durable-budget, and external transports.
const f = vi.hoisted(() => ({
  getDb: vi.fn(), getPool: vi.fn(), update: vi.fn(), set: vi.fn(), where: vi.fn(),
  reserve: vi.fn(), lease: vi.fn(), releaseOwner: vi.fn(), releaseGlobal: vi.fn(),
  put: vi.fn(), unexpected: vi.fn(),
}));
vi.mock('./db', () => ({
  getDb: f.getDb, getPool: f.getPool,
  getArtistProfileByUserId: f.unexpected, getSubscriptionByUserId: f.unexpected,
}));
vi.mock('./storage', () => ({ storagePut: f.put, storageGet: f.unexpected }));
// SQL atomicity is covered with real pools; keep per-policy transport assertions.
vi.mock('./services/securityOperationBudget', () => ({ reserveSecurityBudget: f.reserve, reserveSecurityBudgets: async (policies: any[]) => { for (const policy of policies) await f.reserve(policy); }, acquireSecurityLease: f.lease }));
vi.mock('./_core/env', () => ({ ENV: { cookieSecret: 'avatar-fixture-not-a-live-secret', forgeApiUrl: '', forgeApiKey: '' } }));
vi.mock('./_core/sdk', () => ({ sdk: { createSessionToken: f.unexpected, requireRecentAuthentication: f.unexpected } }));
vi.mock('./email', () => ({ sendEmail: f.unexpected }));
vi.mock('./services/emailConfirmationService', () => ({ emailConfirmationService: {
  generateConfirmationToken: f.unexpected, verifyConfirmationToken: f.unexpected,
  sendConfirmationEmail: f.unexpected, sendResendConfirmationEmail: f.unexpected,
} }));
vi.mock('./services/freeTrialService', () => ({ FreeTrialService: { assignFreeTrialIfEligible: f.unexpected } }));
vi.mock('./services/pricingTierService', () => ({ getUserSubscription: f.unexpected, setTrialForBetaUser: f.unexpected }));
import { authRouter } from './routers/auth';
import { users } from '../drizzle/schema';

const validUser = { id: 41, role: 'user', email: 'avatar-owner@example.invalid', emailVerified: true, loginMethod: 'email' };
const tiny = { fileData: 'YWJj', fileName: 'avatar.png', mimeType: 'image/png' as const };
const operations = [
  'uploads:global:day', 'uploads:owner:day', 'uploads:owner:bytes:day',
  'uploads:owner:cumulative', 'uploads:owner:bytes:cumulative', 'uploads:global:bytes:day',
];
function caller(user: any = validUser) {
  return authRouter.createCaller({ user, req: { ip: '192.0.2.41', headers: {}, socket: { remoteAddress: '192.0.2.41' } }, res: {} } as any);
}
async function imageInput(color = 'blue') {
  const buffer = await sharp({ create: { width: 3, height: 2, channels: 3, background: color } }).png().withMetadata().toBuffer();
  return { fileData: buffer.toString('base64'), fileName: 'avatar.png', mimeType: 'image/png' as const };
}
function noUploadOrWrite() { expect(f.put).not.toHaveBeenCalled(); expect(f.update).not.toHaveBeenCalled(); }
function noAdmission() { expect(f.reserve).not.toHaveBeenCalled(); expect(f.lease).not.toHaveBeenCalled(); noUploadOrWrite(); }

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  f.unexpected.mockImplementation(() => { throw new Error('Unexpected non-avatar transport'); });
  f.getPool.mockImplementation(() => { throw new Error('Real SQL is forbidden in avatar router fixtures'); });
  f.getDb.mockResolvedValue({ update: f.update });
  f.update.mockReturnValue({ set: f.set });
  f.set.mockReturnValue({ where: f.where });
  f.where.mockResolvedValue([{ affectedRows: 1 }]);
  f.reserve.mockResolvedValue(undefined);
  f.releaseOwner.mockResolvedValue(undefined); f.releaseGlobal.mockResolvedValue(undefined);
  f.lease.mockImplementation(async ({ operation }) => operation === 'uploads:owner:active' ? f.releaseOwner : f.releaseGlobal);
  f.put.mockImplementation(async key => ({ key, url: `/manus-storage/${key}` }));
});
afterEach(() => { expect(f.unexpected).not.toHaveBeenCalled(); expect(f.getPool).not.toHaveBeenCalled(); vi.restoreAllMocks(); });

describe('actual auth.uploadCustomAvatar resource admission', () => {
  it('rejects anonymous callers before SQL, budget or storage work', async () => {
    await expect(caller(null).uploadCustomAvatar(tiny)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(f.getDb).not.toHaveBeenCalled(); noAdmission();
  });

  it.each([false, undefined, null, 0, 1, 'true'])('requires boolean-true verified email, not %s or an OAuth provider label', async emailVerified => {
    await expect(caller({ ...validUser, emailVerified, loginMethod: 'google', oauthProvider: 'google' }).uploadCustomAvatar(tiny)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.getDb).not.toHaveBeenCalled(); noAdmission();
  });

  it('does not exempt an unverified privileged account', async () => {
    await expect(caller({ ...validUser, role: 'admin', emailVerified: false }).uploadCustomAvatar(tiny)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    noAdmission();
  });

  it('checks metadata database availability before admission or storage', async () => {
    f.getDb.mockResolvedValueOnce(null);
    await expect(caller().uploadCustomAvatar(tiny)).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    noAdmission();
  });

  it.each([
    { fileData: 'YWJj!', mimeType: 'image/png' },
    { fileData: 'YR==', mimeType: 'image/png' },
    { fileData: 'YWJ', mimeType: 'image/png' },
    { fileData: 'data:image/jpeg;base64,YWJj', mimeType: 'image/png' },
    { fileData: 'data:image/png;other;base64,YWJj', mimeType: 'image/png' },
  ])('rejects malformed/noncanonical base64 before quota or decoding (%j)', async patch => {
    await expect(caller().uploadCustomAvatar({ ...tiny, ...patch } as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    noAdmission();
  });

  it.each([
    { fileData: 'A'.repeat(2_800_004) },
    { fileData: '' },
    { fileName: '../other-user.png' },
    { mimeType: 'image/svg+xml' },
    { userId: 99 },
  ])('preserves bounded strict avatar input schema (%j)', async patch => {
    await expect(caller().uploadCustomAvatar({ ...tiny, ...patch } as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    noAdmission();
  });

  it.each(operations)('denies exhausted %s quota before image decoding, storage or metadata writes', async denied => {
    f.reserve.mockImplementation(async policy => { if (policy.operation === denied) throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'Fixture quota exhausted' }); });
    // Deliberately not an image: quota failure must precede image validation.
    await expect(caller().uploadCustomAvatar(tiny)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(f.reserve.mock.calls.map(([policy]) => policy.operation)).toEqual(operations.slice(0, operations.indexOf(denied) + 1));
    expect(f.releaseOwner).toHaveBeenCalledTimes(1); expect(f.releaseGlobal).toHaveBeenCalledTimes(1); noUploadOrWrite();
  });

  it('fails closed when shared budget preparation/transport is unavailable', async () => {
    f.reserve.mockRejectedValueOnce(new TRPCError({ code: 'SERVICE_UNAVAILABLE' }));
    await expect(caller().uploadCustomAvatar(tiny)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(f.reserve).toHaveBeenCalledTimes(1); noUploadOrWrite();
    expect(f.releaseOwner).toHaveBeenCalledTimes(1); expect(f.releaseGlobal).toHaveBeenCalledTimes(1);
  });

  it.each(['uploads:owner:active', 'uploads:global:active'])('honors durable %s lease denial without a local fallback', async denied => {
    f.lease.mockImplementation(async ({ operation }) => {
      if (operation === denied) throw new TRPCError({ code: 'TOO_MANY_REQUESTS' });
      return f.releaseOwner;
    });
    await expect(caller().uploadCustomAvatar(tiny)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(f.reserve).not.toHaveBeenCalled(); noUploadOrWrite();
    expect(f.releaseOwner).toHaveBeenCalledTimes(denied === 'uploads:global:active' ? 1 : 0);
  });

  it('charges invalid image bytes/counts, but writes no object or metadata and releases admission', async () => {
    await expect(caller().uploadCustomAvatar(tiny)).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Invalid image or image dimensions exceed the limit.' });
    expect(f.reserve).toHaveBeenCalledTimes(6);
    for (const [policy] of f.reserve.mock.calls.filter(([policy]) => policy.operation.includes(':bytes:'))) expect(policy.units).toBe(3);
    expect(f.releaseOwner).toHaveBeenCalledTimes(1); expect(f.releaseGlobal).toHaveBeenCalledTimes(1); noUploadOrWrite();
  });

  it('rejects valid but over-dimension images before object persistence', async () => {
    const oversized = await sharp({ create: { width: 4001, height: 4000, channels: 3, background: 'white' } }).png().toBuffer();
    await expect(caller().uploadCustomAvatar({ ...tiny, fileData: oversized.toString('base64') })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.reserve).toHaveBeenCalledTimes(6); noUploadOrWrite();
  });

  it('normalizes a legitimate verified basic-user avatar and updates only that user after durable admission', async () => {
    const input = await imageInput();
    const result = await caller().uploadCustomAvatar(input);
    expect(result).toEqual({ success: true, url: expect.stringMatching(/^\/manus-storage\/avatar-profile-photos\/41\/current\.webp\?v=/) });
    expect(f.lease.mock.calls.map(([policy]) => policy)).toEqual([
      { operation: 'uploads:owner:active', subjectId: '41', limit: 1, ttlSeconds: 90 },
      { operation: 'uploads:global:active', subjectId: 'global', limit: 8, ttlSeconds: 90 },
    ]);
    expect(f.reserve.mock.calls.map(([policy]) => policy)).toEqual([
      { operation: 'uploads:global:day', subjectId: 'global', limit: 10_000, windowSeconds: 86_400 },
      { operation: 'uploads:owner:day', subjectId: '41', limit: 30, windowSeconds: 86_400 },
      { operation: 'uploads:owner:bytes:day', subjectId: '41', units: Buffer.from(input.fileData, 'base64').length, limit: 250 * 1024 * 1024, windowSeconds: 86_400 },
      { operation: 'uploads:owner:cumulative', subjectId: '41', limit: 500, windowSeconds: 315_360_000 },
      { operation: 'uploads:owner:bytes:cumulative', subjectId: '41', units: Buffer.from(input.fileData, 'base64').length, limit: 2 * 1024 * 1024 * 1024, windowSeconds: 315_360_000 },
      { operation: 'uploads:global:bytes:day', subjectId: 'global', units: Buffer.from(input.fileData, 'base64').length, limit: 10 * 1024 * 1024 * 1024, windowSeconds: 86_400 },
    ]);
    expect(f.put).toHaveBeenCalledWith('avatar-profile-photos/41/current.webp', expect.any(Buffer), 'image/webp', { signal: expect.any(AbortSignal) });
    const metadata = await sharp(f.put.mock.calls[0][1]).metadata();
    expect(metadata).toMatchObject({ format: 'webp', width: 3, height: 2 });
    expect(metadata.exif).toBeUndefined(); expect(metadata.icc).toBeUndefined();
    expect(f.update).toHaveBeenCalledWith(users); expect(f.set).toHaveBeenCalledWith({ customAvatarUrl: result.url });
    const ownerWrite = new MySqlDialect().sqlToQuery(f.where.mock.calls[0][0]);
    expect(ownerWrite.sql).toContain('`users`.`id` = ?'); expect(ownerWrite.params).toEqual([41]);
    expect(f.reserve.mock.invocationCallOrder.at(-1)).toBeLessThan(f.put.mock.invocationCallOrder[0]);
    expect(f.put.mock.invocationCallOrder[0]).toBeLessThan(f.update.mock.invocationCallOrder[0]);
    expect(f.releaseOwner).toHaveBeenCalledTimes(1); expect(f.releaseGlobal).toHaveBeenCalledTimes(1);
  });

  it('accepts canonical image data URLs without changing owner admission', async () => {
    const input = await imageInput();
    expect((await caller().uploadCustomAvatar({ ...input, fileData: `data:image/png;base64,${input.fileData}` })).success).toBe(true);
    expect(f.reserve).toHaveBeenCalledTimes(6); expect(f.put).toHaveBeenCalledTimes(1);
  });

  it('reuses one avatar-only key across replacements without deleting historical objects', async () => {
    const first = await caller().uploadCustomAvatar(await imageInput('blue'));
    const second = await caller().uploadCustomAvatar(await imageInput('red'));
    expect(first.url).not.toBe(second.url);
    expect(f.put.mock.calls.map(([key]) => key)).toEqual(['avatar-profile-photos/41/current.webp', 'avatar-profile-photos/41/current.webp']);
    expect(f.reserve).toHaveBeenCalledTimes(12); expect(f.set.mock.calls.map(([data]) => Object.keys(data))).toEqual([['customAvatarUrl'], ['customAvatarUrl']]);
  });

  it('preserves an absolute provider-signed URL exactly', async () => {
    const url = 'https://fixture-storage.invalid/avatar?signature=keep&expires=123';
    f.put.mockResolvedValueOnce({ key: 'avatar-profile-photos/41/current.webp', url });
    expect(await caller().uploadCustomAvatar(await imageInput())).toEqual({ success: true, url });
    expect(f.set).toHaveBeenCalledWith({ customAvatarUrl: url });
  });

  it('does not update metadata after storage failure and retains failed-attempt reservations', async () => {
    f.put.mockRejectedValueOnce(new Error('Fixture storage failure'));
    await expect(caller().uploadCustomAvatar(await imageInput())).rejects.toThrow();
    expect(f.reserve).toHaveBeenCalledTimes(6); expect(f.update).not.toHaveBeenCalled();
    expect(f.releaseOwner).toHaveBeenCalledTimes(1); expect(f.releaseGlobal).toHaveBeenCalledTimes(1);
  });

  it('does not return success after metadata persistence fails, and a retry reuses the same key', async () => {
    f.where.mockRejectedValueOnce(new Error('Fixture metadata persistence failure'));
    const input = await imageInput();
    await expect(caller().uploadCustomAvatar(input)).rejects.toThrow();
    expect((await caller().uploadCustomAvatar(input)).success).toBe(true);
    expect(f.put.mock.calls.map(([key]) => key)).toEqual(['avatar-profile-photos/41/current.webp', 'avatar-profile-photos/41/current.webp']);
    expect(f.reserve).toHaveBeenCalledTimes(12);
  });

  it('rejects overlapping owner work without queueing another upload or reservation', async () => {
    let finish!: (value: { key: string; url: string }) => void;
    f.put.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const input = await imageInput();
    const active = caller().uploadCustomAvatar(input);
    try {
      await vi.waitFor(() => expect(f.put).toHaveBeenCalledTimes(1));
      await expect(caller().uploadCustomAvatar(input)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
      expect(f.lease).toHaveBeenCalledTimes(2); expect(f.reserve).toHaveBeenCalledTimes(6); expect(f.put).toHaveBeenCalledTimes(1);
    } finally {
      finish({ key: 'avatar-profile-photos/41/current.webp', url: '/manus-storage/avatar-profile-photos/41/current.webp' });
      await active;
    }
  });
});
