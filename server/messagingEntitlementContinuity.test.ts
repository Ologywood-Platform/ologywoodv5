import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { continuityEvidence, continuityKey, durableEntitlement, type ContinuityRow } from './services/messagingEntitlementContinuity';
import { mockSql } from './messaging/testSupport';
import { entitlement, workspaceAccess } from './messaging/auth';
import type { UserSubscription } from '../drizzle/schema';
import type { GrantState } from '../shared/complimentaryAccess';
vi.mock('./db', () => ({ getDb: () => { throw new Error('No database in continuity unit fixture'); } }));
const NOW = Date.UTC(2026, 11, 4, 12);
const user = { id: 7, openId: 'ordinary', email: 'ordinary@example.test', emailVerified: true };
const paid = (): UserSubscription => ({ id: 1, userId: 7, tier: 'enterprise', status: 'active', stripeSubscriptionId: 'sub_fixture',
  stripeCustomerId: 'cus_fixture', stripePriceId: 'price_fixture', trialEndsAt: null, currentPeriodStart: new Date(NOW - 100),
  currentPeriodEnd: new Date(NOW + 100), cancelledAt: null, pausedAt: null, pauseExpiresAt: null, createdAt: new Date(0), updatedAt: new Date(0) });
const gift = (until: number | null = NOW + 100): GrantState => ({ userId: 7, tier: 'enterprise', status: 'active', expiresAt: until == null ? null : new Date(until),
  reason: 'Fixture only', grantedByUserId: 1, grantedAt: new Date(NOW - 100), revision: 1, revokedAt: null, updatedAt: new Date(0) });
function fixture(billing: UserSubscription | null = paid(), grant: GrantState | null = gift()) {
  const state = { user: { ...user }, billing, grant, eventId: grant ? 1 : 0, revision: 1, row: null as ContinuityRow | null, active: true, workspaceKey: '' };
  const mocked = mockSql((q) => {
    if (q.includes('FROM users')) return [state.user];
    if (q.includes('FROM user_subscriptions')) return state.billing ? [state.billing] : [];
    if (q.includes('FROM complimentary_access_grants')) return state.grant ? [state.grant] : [];
    if (q.includes('FROM billing_projections')) return [{ authorizationRevision: state.revision }];
    if (q.includes('FROM complimentary_access_events')) return state.eventId ? [{ id: state.eventId }] : [];
    if (q.includes('FROM messaging_entitlement_continuity')) return state.row ? [state.row] : [];
    if (q.includes('FROM messaging_workspaces')) return [{ id: 10, ownerUserId: 7, entitlementKey: state.workspaceKey, authRevision: 1 }];
    if (q.includes('FROM messaging_members')) return state.active ? [{ id: 9, userId: 8, role: 'agent', status: 'active' }] : [];
    return [];
  });
  mocked.s.now = NOW;
  const run = mocked.s.run;
  mocked.s.run = async (q, v = []) => {
    if (q.startsWith('INSERT INTO messaging_entitlement_continuity')) state.row = { userId: 7, epoch: String(v[1]), generation: Number(v[2]), evidence: String(v[3]) };
    if (q.startsWith('UPDATE messaging_members')) state.active = false;
    return run(q, v);
  };
  return { ...mocked, state, read: () => entitlement(mocked.s, 7),
    async mutate(work: () => void) {
      await durableEntitlement(mocked.s, state.user, state.billing, state.grant);
      work();
      return durableEntitlement(mocked.s, state.user, state.billing, state.grant, true);
    } };
}
beforeEach(() => { vi.stubEnv('OWNER_OPEN_ID', 'owner-fixture'); vi.stubEnv('OWNER_NAME', 'legacy-fixture'); vi.stubEnv('OWNER_EMAIL', 'owner@example.test'); });
afterEach(() => vi.unstubAllEnvs());

describe('durable effective Enterprise continuity', () => {
  it.each(['paid', 'owner'] as const)('irrelevant revoke under %s does not freeze delegation, including later renewals', async source => {
    const f = fixture();
    if (source === 'owner') f.state.user.openId = 'owner-fixture';
    f.state.workspaceKey = (await f.read()).key;
    await f.mutate(() => { f.state.grant!.status = 'revoked'; f.state.grant!.revision++; f.state.eventId++; });
    expect((await workspaceAccess(f.s, 8, 10)).enterprise).toBe(true);
    for (let i = 0; i < 3; i++) {
      await f.mutate(() => { f.state.billing!.currentPeriodStart = new Date(NOW + i * 1000); f.state.billing!.currentPeriodEnd = new Date(NOW + (i + 1) * 1000); });
      expect((await f.read()).key).toBe(f.state.workspaceKey);
    }
    expect(f.state.active).toBe(true);
    expect(f.writes.some(w => w.query.startsWith('UPDATE messaging_grants'))).toBe(false);
  });
  it('prior genuine grant loss followed by paid still freezes old staff and never restores', async () => {
    const f = fixture(null, gift(null)); f.state.workspaceKey = (await f.read()).key;
    await f.mutate(() => { f.state.grant!.status = 'revoked'; f.state.eventId++; });
    const loss = f.state.row!.generation;
    await f.mutate(() => { f.state.billing = paid(); });
    expect((await f.read()).tier).toBe('enterprise'); expect(f.state.row!.generation).toBe(loss);
    await expect(workspaceAccess(f.s, 8, 10)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(f.state.active).toBe(false);
  });
  it('expiry/regrant without an intervening read advances once and renewal cannot erase it', async () => {
    const f = fixture(null); const first = await f.read();
    f.s.now = NOW + 100;
    const renewed = await f.mutate(() => { f.state.grant = gift(NOW + 10000); f.state.grant.revision = 2; f.state.eventId++; });
    expect(renewed.key).not.toBe(first.key); const generation = f.state.row!.generation;
    await f.mutate(() => { f.state.billing = paid(); });
    expect((await f.read()).key).toBe(renewed.key); expect(f.state.row!.generation).toBe(generation);
  });
  it('early grant extension preserves generation; exact expiry is a loss', async () => {
    const f = fixture(null); const first = await f.read();
    f.s.now = NOW + 99;
    expect((await f.mutate(() => { f.state.grant!.expiresAt = new Date(NOW + 1000); f.state.grant!.revision++; f.state.eventId++; })).key).toBe(first.key);
    f.s.now = NOW + 1000;
    expect((await f.read()).key).not.toBe(first.key);
    const after = (await f.read()).key; expect((await f.read()).key).toBe(after);
  });
  it('uninterrupted grant-to-paid and paid-to-grant switches preserve effective continuity', async () => {
    const f = fixture(null, gift(null)); const key = (await f.read()).key;
    expect((await f.mutate(() => { f.state.billing = paid(); })).key).toBe(key);
    expect((await f.mutate(() => { f.state.billing!.status = 'cancelled'; f.state.billing!.currentPeriodEnd = new Date(NOW); })).key).toBe(key);
    expect((await f.read()).tier).toBe('enterprise');
  });
  it('source switch AFTER deadline preserves loss even though new paid is Enterprise', async () => {
    const f = fixture(null); const key = (await f.read()).key;
    f.s.now = NOW + 101;
    expect((await f.mutate(() => { f.state.billing = paid(); })).key).not.toBe(key);
  });
  it.each(['paused', 'past_due', 'cancelled'] as const)('paid %s then resume without messaging preserves genuine loss', async status => {
    const f = fixture(); const first = await f.read();
    await f.mutate(() => { f.state.billing!.status = status; f.state.billing!.currentPeriodEnd = new Date(NOW + 1000); f.state.revision++; });
    const resumed = await f.mutate(() => { f.state.billing!.status = 'active'; });
    expect(resumed.key).not.toBe(first.key); expect(resumed.tier).toBe('enterprise');
  });
  it('paid pause while configured owner remains Enterprise is irrelevant, including billing revision', async () => {
    const f = fixture(); f.state.user.openId = 'owner-fixture'; const key = (await f.read()).key;
    await f.mutate(() => { f.state.billing!.status = 'paused'; f.state.revision++; });
    expect((await f.read()).key).toBe(key);
  });
  it('finite trial deadline and reactivation cannot silently restore the old key', async () => {
    const f = fixture(paid(), null); f.state.billing!.status = 'trialing'; f.state.billing!.trialEndsAt = new Date(NOW + 10);
    const key = (await f.read()).key; f.s.now = NOW + 10;
    expect((await f.mutate(() => { f.state.billing!.status = 'active'; })).key).not.toBe(key);
  });
  it('covered legacy Enterprise fallback means grant expiry is irrelevant', async () => {
    const f = fixture(paid()); f.state.billing!.stripeSubscriptionId = null;
    const key = (await f.read()).key; f.s.now = NOW + 100;
    expect((await f.read()).key).toBe(key);
  });
  it('configuration provenance changes fail closed even if today still matches', async () => {
    const f = fixture(); f.state.user.openId = 'owner-fixture'; const key = (await f.read()).key;
    vi.stubEnv('OWNER_NAME', 'new-legacy-fixture');
    expect((await f.read()).key).not.toBe(key);
  });
  it('unknown unhooked relevant source changes fail closed; unrelated grant events under paid do not', async () => {
    const f = fixture(null, gift(null)); const key = (await f.read()).key;
    f.state.billing = paid(); // Simulates unknown old writer, not a proven atomic switch.
    expect((await f.read()).key).not.toBe(key);
    const paidKey = (await f.read()).key; f.state.eventId++;
    expect((await f.read()).key).toBe(paidKey);
  });
  it('bootstrap is a new durable epoch, never adopts legacy key or old history', async () => {
    const f = fixture(); const first = await f.read();
    expect(first.key).toBe(continuityKey(f.state.row!.epoch, 1));
    expect((await f.read()).key).toBe(first.key);
    expect(f.writes).toHaveLength(1);
  });
  it('missing schema and malformed evidence reject instead of silently using tier/cache', async () => {
    const f = fixture(); await f.read(); f.state.row!.evidence = '{}';
    await expect(f.read()).rejects.toThrow(/Invalid durable/);
    const { s } = mockSql(q => { if (q.includes('messaging_entitlement_continuity')) throw new Error('missing table'); return []; });
    await expect(durableEntitlement(s, user, paid(), null)).rejects.toThrow(/missing table/);
  });
  it('MySQL binary JSON property reordering does not turn stable readers into writers', async () => {
    const f = fixture(); const key = (await f.read()).key;
    const evidence = JSON.parse(f.state.row!.evidence as string);
    f.state.row!.evidence = Object.fromEntries(Object.entries(evidence).reverse()) as any;
    f.writes.length = 0;
    expect((await f.read()).key).toBe(key); expect(f.writes).toEqual([]);
  });
  it('stable current-lock read does not issue any write', async () => {
    const f = fixture(); await f.read(); f.writes.length = 0;
    Object.defineProperty(f.s, 'readOnly', { value: true });
    await f.read(); expect(f.writes).toEqual([]);
    expect(f.reads.filter(r => /messaging_entitlement_continuity|billing_projections|complimentary_access_events/.test(r.query)).every(r => /LOCK IN SHARE MODE|FOR UPDATE/.test(r.query))).toBe(true);
  });
});
