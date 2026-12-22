import { afterEach, describe, expect, it, vi } from 'vitest';
import { isPlatformOwner } from './services/platformOwnerAccess';
import { hasComplimentaryOwnerAccess } from './services/ownerSubscriptionAccess';
import { canManageBlog } from './services/blogAdminService';
import { adminProcedure, router } from './_core/trpc';

const configuration = { openId: 'configured-owner', legacyOpenId: 'legacy-owner', email: 'owner@example.test', userId: 7 };
const owner = { id: 7, openId: 'linked-owner', email: 'owner@example.test', emailVerified: true, role: 'artist' };
afterEach(() => vi.unstubAllEnvs());

describe('enrolled owner identity security', () => {
  it('preserves configured immutable identity access', () => {
    expect(isPlatformOwner({ openId: 'configured-owner' }, configuration)).toBe(true);
    expect(isPlatformOwner({ openId: 'legacy-owner' }, configuration)).toBe(true);
  });
  it('preserves the enrolled verified creator owner and their tools', () => {
    expect(isPlatformOwner(owner, configuration)).toBe(true);
    expect(canManageBlog(owner, configuration)).toBe(true);
    expect(hasComplimentaryOwnerAccess(owner, configuration)).toBe(true);
  });
  it.each([false, undefined, null])('rejects the email fallback without verified ownership: %s', emailVerified => {
    expect(isPlatformOwner({ ...owner, emailVerified }, configuration)).toBe(false);
    expect(canManageBlog({ ...owner, emailVerified }, configuration)).toBe(false);
  });
  it('rejects another verified account and an identity lacking an enrolled ID', () => {
    expect(isPlatformOwner({ ...owner, id: 8 }, configuration)).toBe(false);
    expect(isPlatformOwner({ ...owner, id: undefined }, configuration)).toBe(false);
    expect(hasComplimentaryOwnerAccess({ ...owner, id: 8 }, configuration)).toBe(false);
  });
  it('does not infer verification from a provider label or truthy value', () => {
    expect(isPlatformOwner({ ...owner, emailVerified: 'true' as any }, configuration)).toBe(false);
    expect(isPlatformOwner({ ...owner, emailVerified: 1 as any }, configuration)).toBe(false);
  });
  it('rejects a changed email even on the fallback account', () => {
    expect(isPlatformOwner({ ...owner, email: 'changed@example.test' }, configuration)).toBe(false);
  });
  it('allows server-controlled enrollment configuration, not a claim of the old account', () => {
    expect(isPlatformOwner({ ...owner, id: 51 }, { ...configuration, userId: 51 })).toBe(true);
    expect(isPlatformOwner(owner, { ...configuration, userId: 51 })).toBe(false);
  });
  it.each(['', 'NaN', '7suffix', '0', '-1', '9007199254740992'])('fails closed on invalid enrollment configuration %s', value => {
    vi.stubEnv('OWNER_USER_ID', value);
    const { userId: _, ...withoutId } = configuration;
    expect(isPlatformOwner(owner, withoutId)).toBe(false);
  });
  it('requires an explicit nonempty owner email for the fallback', () => {
    expect(isPlatformOwner(owner, { ...configuration, email: '' })).toBe(false);
  });
});

describe('real administrator procedure boundary', () => {
  const administration = router({ check: adminProcedure.query(() => 'authorized') });
  function caller(user: any) { return administration.createCaller({ user, req: { headers: {} }, res: {} } as any); }
  function environment() {
    vi.stubEnv('OWNER_OPEN_ID', configuration.openId);
    vi.stubEnv('OWNER_NAME', configuration.legacyOpenId);
    vi.stubEnv('OWNER_EMAIL', configuration.email);
    vi.stubEnv('OWNER_USER_ID', '7');
  }
  it('accepts the enrolled verified owner through the actual middleware', async () => {
    environment();
    await expect(caller(owner).check()).resolves.toBe('authorized');
  });
  it('denies unverified and different-account email impersonation before the resolver', async () => {
    environment();
    await expect(caller({ ...owner, emailVerified: false }).check()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller({ ...owner, id: 8 }).check()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller(null).check()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('retains explicitly assigned administrator access without granting artists access', async () => {
    environment();
    await expect(caller({ id: 90, openId: 'staff', role: 'admin' }).check()).resolves.toBe('authorized');
    await expect(caller({ id: 90, openId: 'creator', role: 'artist' }).check()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
