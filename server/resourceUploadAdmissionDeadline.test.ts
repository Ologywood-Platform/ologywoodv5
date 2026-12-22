import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const transport = vi.hoisted(() => ({
  acquire: vi.fn(),
  reserve: vi.fn(),
}));
vi.mock('./services/securityOperationBudget', () => ({
  acquireSecurityLease: transport.acquire,
  reserveSecurityBudget: transport.reserve,
}));
vi.mock('./db', () => ({ getArtistProfileByUserId: vi.fn(), getSubscriptionByUserId: vi.fn() }));

import { withUploadAdmission } from './services/resourceUploadSecurity';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('upload admission absolute deadline', () => {
  let controller: AbortController;
  let ownerRelease: ReturnType<typeof vi.fn>;
  let globalRelease: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    controller = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    ownerRelease = vi.fn().mockResolvedValue(undefined);
    globalRelease = vi.fn().mockResolvedValue(undefined);
    transport.acquire.mockResolvedValueOnce(ownerRelease).mockResolvedValueOnce(globalRelease);
  });

  afterEach(() => vi.restoreAllMocks());

  it('uses one pre-acquisition deadline shorter than both durable leases', async () => {
    const work = vi.fn(async (signal: AbortSignal) => {
      expect(signal).toBe(controller.signal);
      expect(signal.aborted).toBe(false);
      return 'stored';
    });
    await expect(withUploadAdmission(701, work)).resolves.toBe('stored');
    expect(vi.mocked(AbortSignal.timeout).mock.calls).toEqual([[60_000]]);
    expect(vi.mocked(AbortSignal.timeout).mock.invocationCallOrder[0]).toBeLessThan(transport.acquire.mock.invocationCallOrder[0]);
    expect(transport.acquire.mock.calls.map(([policy]) => policy.ttlSeconds)).toEqual([90, 90]);
    expect(ownerRelease).toHaveBeenCalledOnce();
    expect(globalRelease).toHaveBeenCalledOnce();
  });

  it('does not acquire a global lease or invoke work after a late owner acknowledgment', async () => {
    const ownerAck = deferred<() => Promise<void>>();
    transport.acquire.mockReset().mockReturnValueOnce(ownerAck.promise);
    const work = vi.fn();
    const pending = withUploadAdmission(702, work);
    const rejection = expect(pending).rejects.toThrow('deadline');
    controller.abort(new Error('deadline'));
    ownerAck.resolve(ownerRelease);
    await rejection;
    expect(transport.acquire).toHaveBeenCalledOnce();
    expect(work).not.toHaveBeenCalled();
    expect(ownerRelease).toHaveBeenCalledOnce();
  });

  it('releases both leases without invoking work after a late global acknowledgment', async () => {
    const globalAck = deferred<() => Promise<void>>();
    transport.acquire.mockReset().mockResolvedValueOnce(ownerRelease).mockReturnValueOnce(globalAck.promise);
    const work = vi.fn();
    const pending = withUploadAdmission(703, work);
    const rejection = expect(pending).rejects.toThrow('deadline');
    await vi.waitFor(() => expect(transport.acquire).toHaveBeenCalledTimes(2));
    controller.abort(new Error('deadline'));
    globalAck.resolve(globalRelease);
    await rejection;
    expect(work).not.toHaveBeenCalled();
    expect(globalRelease).toHaveBeenCalledOnce();
    expect(ownerRelease).toHaveBeenCalledOnce();
  });

  it('rejects a late callback result instead of permitting subsequent metadata persistence', async () => {
    const work = vi.fn(async (signal: AbortSignal) => {
      expect(signal).toBe(controller.signal);
      controller.abort(new Error('deadline'));
      return { url: '/late-result' };
    });
    await expect(withUploadAdmission(704, work)).rejects.toThrow('deadline');
    expect(work).toHaveBeenCalledOnce();
    expect(globalRelease).toHaveBeenCalledOnce();
    expect(ownerRelease).toHaveBeenCalledOnce();
    // The process-local owner slot is released even when the callback finishes late.
    controller = new AbortController();
    transport.acquire.mockResolvedValueOnce(ownerRelease).mockResolvedValueOnce(globalRelease);
    vi.mocked(AbortSignal.timeout).mockReturnValue(controller.signal);
    await expect(withUploadAdmission(704, async () => 'retry')).resolves.toBe('retry');
  });
  it('does not acquire any durable lease if the deadline is already cancelled', async () => {
    controller.abort(new Error('deadline'));
    await expect(withUploadAdmission(705, vi.fn())).rejects.toThrow('deadline');
    expect(transport.acquire).not.toHaveBeenCalled();
  });
  it('bounds sequential rejected attempts before any further durable global writes', async () => {
    transport.acquire.mockReset().mockRejectedValue(new Error('fixture owner denial'));
    for (let i = 0; i < 60; i++) await expect(withUploadAdmission(706, vi.fn())).rejects.toThrow('fixture owner denial');
    await expect(withUploadAdmission(706, vi.fn())).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS', retryAfterSeconds: expect.any(Number) });
    expect(transport.acquire).toHaveBeenCalledTimes(60);
    expect(transport.acquire.mock.calls.every(([policy]) => policy.operation === 'uploads:owner:active')).toBe(true);
  });
  it('reopens an expired attempt window using the monotonic clock without resetting durable quotas', async () => {
    let now = 1_000_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    transport.acquire.mockReset().mockRejectedValue(new Error('fixture owner denial'));
    for (let i = 0; i < 60; i++) await expect(withUploadAdmission(707, vi.fn())).rejects.toThrow('fixture owner denial');
    await expect(withUploadAdmission(707, vi.fn())).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    now += 60_000;
    await expect(withUploadAdmission(707, vi.fn())).rejects.toThrow('fixture owner denial');
    expect(transport.acquire).toHaveBeenCalledTimes(61); expect(transport.reserve).not.toHaveBeenCalled();
  });
});
