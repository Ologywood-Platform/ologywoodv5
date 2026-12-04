import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserSubscription } from '../drizzle/schema';
import type { GrantState } from '../shared/complimentaryAccess';
import { getEffectiveEduStatus, isEduVerificationEligible } from '../shared/eduPolicy';
import type { GrantHistoryEntry } from './services/billingAuthorizationGeneration';

// Only hand-authored in-memory SQL responses. Any accidental production DB access fails.
vi.mock('./db', () => ({
  getDb: () => { throw new Error('Release fixture must not access a database'); },
  getPool: () => { throw new Error('Release fixture must not access a database'); },
}));
import { entitlement } from './messaging/auth';
import { continuityEvidence, durableEntitlement, type ContinuityRow } from './services/messagingEntitlementContinuity';
import { mockSql } from './messaging/testSupport';

const NOW = Date.UTC(2026, 11, 4, 12);
const past = new Date(NOW - 86_400_000);
const future = new Date(NOW + 86_400_000);
const user = { id: 7, name: 'Offline fixture', email: 'ordinary@release.test', emailVerified: 1, openId: 'ordinary-fixture', createdAt: past };
function billing(patch: Partial<UserSubscription> = {}): UserSubscription {
  return { id: 1, userId: 7, tier: 'professional', status: 'active', stripeSubscriptionId: 'sub_OFFLINE_FIXTURE',
    stripeCustomerId: 'cus_OFFLINE_FIXTURE', stripePriceId: 'price_OFFLINE_FIXTURE', trialEndsAt: null,
    currentPeriodStart: past, currentPeriodEnd: future, cancelledAt: null, pausedAt: null, pauseExpiresAt: null,
    createdAt: past, updatedAt: past, ...patch };
}
function grant(patch: Partial<GrantState> = {}): GrantState {
  return { userId: 7, tier: 'enterprise', status: 'active', expiresAt: future, reason: 'Offline fixture only',
    grantedByUserId: 8, grantedAt: past, revision: 1, revokedAt: null, updatedAt: past, ...patch };
}
type Fixture = { actor?: Record<string, unknown>; subscription?: UserSubscription | null; grant?: GrantState | null;
  events?: GrantHistoryEntry[]; authorizationRevision?: number; readOnly?: boolean };
function fixture(input: Fixture = {}) {
  const state = { actor: { ...user }, subscription: null as UserSubscription | null, grant: null as GrantState | null,
    events: [] as GrantHistoryEntry[], authorizationRevision: 1, ...input };
  let continuity: ContinuityRow | null = { userId: 7, epoch: 'release-fixture', generation: 1,
    evidence: continuityEvidence(state.actor as any, state.subscription, state.grant, NOW, state.events.at(-1)?.id ?? 0, state.authorizationRevision).evidence };
  const mocked = mockSql((sql, values) => {
    expect(values[0]).toBe(7);
    if (sql.includes('FROM users')) return [state.actor];
    if (sql.includes('FROM user_subscriptions')) return state.subscription ? [state.subscription] : [];
    if (sql.includes('FROM complimentary_access_grants')) return state.grant ? [state.grant] : [];
    if (sql.includes('FROM billing_projections')) return [{ authorizationRevision: state.authorizationRevision }];
    if (sql.includes('FROM complimentary_access_events')) return [...state.events].sort((a,b) => b.id-a.id).slice(0,1);
    if (sql.includes('FROM messaging_entitlement_continuity')) return continuity ? [continuity] : [];
    throw new Error(`Unexpected SQL in offline source-precedence test: ${sql}`);
  });
  const run = mocked.s.run;
  mocked.s.run = async (query, values = []) => {
    if (query.startsWith('INSERT INTO messaging_entitlement_continuity')) continuity = { userId: 7, epoch: String(values[1]), generation: Number(values[2]), evidence: String(values[3]) };
    return run(query, values);
  };
  mocked.s.now = NOW;
  if (input.readOnly) Object.defineProperty(mocked.s, 'readOnly', { value: true });
  return { ...mocked, state, resolve: () => entitlement(mocked.s, 7),
    canonical: () => durableEntitlement(mocked.s, state.actor as any, state.subscription, state.grant, true) };
}
beforeEach(() => {
  // Unit configuration only; no QA/runtime owner identity or role is ever changed.
  vi.stubEnv('OWNER_OPEN_ID', 'offline-platform-owner');
  vi.stubEnv('OWNER_NAME', 'offline-legacy-owner');
  vi.stubEnv('OWNER_EMAIL', 'platform-owner@release.test');
});
afterEach(() => vi.unstubAllEnvs());

describe('release source precedence: actual entitlement function, mocked SQL, no RDS evidence', () => {
  it('fresh SQL alone controls access; missing subscription and grant are Free with no writes', async () => {
    const f = fixture();
    expect((await f.resolve()).tier).toBe('free');
    expect(f.writes).toEqual([]);
    expect(f.reads.map(r => r.query).join('\n')).toContain('FROM complimentary_access_events');
  });
  it.each([false, true])('locks fresh user/subscription/grant reads in readOnly=%s', async readOnly => {
    const f = fixture({ readOnly, subscription: billing() });
    expect((await f.resolve()).tier).toBe('professional');
    for (const table of ['users', 'user_subscriptions', 'complimentary_access_grants']) {
      const query = f.reads.find(r => r.query.includes(`FROM ${table} `))!.query;
      expect(query).toContain(readOnly ? 'LOCK IN SHARE MODE' : 'FOR UPDATE');
    }
    expect(f.writes).toEqual([]);
  });
  it.each(['active', 'trialing', 'past_due', 'paused', 'cancelled'] as const)('verified SQL owner email outranks raw %s billing and a lower grant', async status => {
    const f = fixture({ actor: { ...user, email: ' PLATFORM-OWNER@release.test ', emailVerified: 1 },
      subscription: billing({ status, tier: 'starter' }), grant: grant({ tier: 'starter' }) });
    const before = structuredClone(f.state);
    expect((await f.resolve()).tier).toBe('enterprise');
    expect(f.state).toEqual(before);
    expect(f.writes).toEqual([]);
  });
  it.each(['offline-platform-owner', 'offline-legacy-owner'])('configured immutable owner ID %s works without email override', async openId => {
    expect((await fixture({ actor: { ...user, openId, emailVerified: 0 }, subscription: null }).resolve()).tier).toBe('enterprise');
  });
  it('unverified owner-like email is not Enterprise', async () => {
    expect((await fixture({ actor: { ...user, email: 'platform-owner@release.test', emailVerified: 0 } }).resolve()).tier).toBe('free');
  });
  it('ordinary admin-like/name/id fixture claims are not owner entitlement', async () => {
    expect((await fixture({ actor: { ...user, role: 'admin', name: 'Platform Owner' } }).resolve()).tier).toBe('free');
  });
  it.each(['active', 'trialing', 'past_due', 'paused', 'cancelled'] as const)('existing Stripe %s identity takes precedence over an Enterprise grant', async status => {
    const f = fixture({ subscription: billing({ status, trialEndsAt: future }), grant: grant() });
    expect((await f.resolve()).tier).toBe(['active', 'trialing'].includes(status) ? 'professional' : 'free');
    expect(f.state.subscription!.stripeSubscriptionId).toBe('sub_OFFLINE_FIXTURE');
    expect(f.writes).toEqual([]);
  });
  it('cancelled billing with unknown period end remains unresolved, not complimentary', async () => {
    expect((await fixture({ subscription: billing({ status: 'cancelled', currentPeriodEnd: null }), grant: grant() }).resolve()).tier).toBe('free');
  });
  it.each(['starter', 'professional', 'enterprise'] as const)('ended cancellation permits the explicit %s grant', async tier => {
    expect((await fixture({ subscription: billing({ status: 'cancelled', currentPeriodEnd: past }), grant: grant({ tier }) }).resolve()).tier).toBe(tier);
  });
  it('a non-Stripe legacy trial may be replaced by an explicit complimentary grant', async () => {
    expect((await fixture({ subscription: billing({ status: 'trialing', stripeSubscriptionId: null, trialEndsAt: future }), grant: grant({ tier: 'starter' }) }).resolve()).tier).toBe('starter');
  });
  it.each([
    { status: 'revoked', expiresAt: future }, { status: 'active', expiresAt: past }, { status: 'active', expiresAt: new Date(NOW) },
  ] as const)('inactive grant does not confer paid access: %j', async patch => {
    expect((await fixture({ grant: grant({ ...patch }) }).resolve()).tier).toBe('free');
  });
  it('revoked grant falls back to a real underlying unexpired non-Stripe trial', async () => {
    expect((await fixture({ subscription: billing({ stripeSubscriptionId: null, status: 'trialing', trialEndsAt: future }), grant: grant({ status: 'revoked' }) }).resolve()).tier).toBe('professional');
  });
  it.each([null, past, new Date(NOW)])('trial deadline %j fails closed', async trialEndsAt => {
    expect((await fixture({ subscription: billing({ status: 'trialing', trialEndsAt }) }).resolve()).tier).toBe('free');
  });
  it('fresh successive SQL state changes are observed rather than using a session-tier cache', async () => {
    const f = fixture({ subscription: billing({ tier: 'enterprise' }) });
    expect((await f.resolve()).tier).toBe('enterprise');
    f.state.subscription = billing({ status: 'past_due', tier: 'enterprise' });
    expect((await f.resolve()).tier).toBe('free');
    f.state.subscription = null; f.state.grant = grant();
    expect((await f.resolve()).tier).toBe('enterprise');
  });
});

describe('release EDU is pricing eligibility, never an additional messaging entitlement source', () => {
  it.each([
    ['pending', null, null, 'pending', false], ['rejected', null, null, 'rejected', false],
    ['revoked', future, future, 'revoked', false], ['approved', future, future, 'active', true],
    ['approved', past, future, 'grace', true], ['approved', past, past, 'expired', false],
  ] as const)('%s / %s produces %s and cannot unlock Enterprise by itself', async (status, verifiedUntil, graceUntil, expected, eligible) => {
    const edu = { status, verifiedUntil, graceUntil };
    expect(getEffectiveEduStatus(edu, new Date(NOW))).toBe(expected);
    expect(isEduVerificationEligible(edu, new Date(NOW))).toBe(eligible);
    const f = fixture();
    expect((await f.resolve()).tier).toBe('free');
    expect(f.reads.some(r => /edu_verifications/.test(r.query))).toBe(false);
  });
  it('approved EDU does not upgrade paid Professional, nor remove existing paid Enterprise', async () => {
    const edu = { status: 'approved' as const, verifiedUntil: future, graceUntil: future };
    expect(isEduVerificationEligible(edu, new Date(NOW))).toBe(true);
    for (const tier of ['professional', 'enterprise'] as const) expect((await fixture({ subscription: billing({ tier }) }).resolve()).tier).toBe(tier);
  });
});

describe('release effective Enterprise continuity / authorization generations (mocked SQL)', () => {
  const initial: GrantHistoryEntry = { id: 1, action: 'grant', tier: 'enterprise', expiresAt: future, createdAt: past };
  it('renewal dates and uninterrupted same-tier source switches preserve the key', async () => {
    const paid = fixture({ subscription: billing({ tier: 'enterprise' }) });
    const first = await paid.resolve();
    paid.state.subscription!.currentPeriodEnd = new Date(NOW + 2 * 86_400_000);
    expect((await paid.resolve()).key).toBe(first.key);
    const comp = fixture({ grant: grant(), events: [initial] });
    expect((await comp.resolve()).key).toBe(first.key);
    comp.state.events.push({ ...initial, id: 2, createdAt: new Date(NOW), expiresAt: new Date(NOW + 3 * 86_400_000) });
    expect((await comp.canonical()).key).toBe(first.key);
  });
  it('actual complimentary loss/regrant changes the key even when no request observed the gap', async () => {
    const f = fixture({ grant: grant(), events: [initial] });
    const first = await f.resolve();
    f.state.events.push({ ...initial, id: 2, action: 'revoke', createdAt: new Date(NOW - 1000) },
      { ...initial, id: 3, createdAt: new Date(NOW) });
    expect((await f.resolve()).tier).toBe('enterprise');
    expect((await f.resolve()).key).not.toBe(first.key);
  });
  it.each(['paid', 'platform_owner'] as const)('irrelevant grant revocation preserves continuously entitled %s key', async source => {
    const f = fixture({ subscription: billing({ tier: 'enterprise' }), events: [initial],
      ...(source === 'platform_owner' ? { actor: { ...user, openId: 'offline-platform-owner' } } : {}) });
    const first = await f.resolve();
    f.state.events.push({ ...initial, id: 2, action: 'revoke', createdAt: new Date(NOW) });
    const after = await f.resolve();
    expect(first.tier).toBe('enterprise'); expect(after.tier).toBe('enterprise');
    expect(after.key).toBe(first.key);
    f.state.subscription!.currentPeriodEnd = new Date(NOW + 7 * 86_400_000);
    expect((await f.resolve()).key).toBe(first.key);
  });
});
