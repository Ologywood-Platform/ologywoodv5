import { createHash, randomUUID } from 'node:crypto';
import type { User, UserSubscription } from '../../drizzle/schema';
import type { GrantState } from '../../shared/complimentaryAccess';
import { getEffectiveSubscriptionTier } from '../../shared/subscriptionEntitlements';
import { resolveOwnerSubscription } from './ownerSubscriptionAccess';
import { resolveComplimentarySubscription } from './complimentaryAccessResolution';
import type { Sql } from '../messaging/store';

type Identity = Pick<User, 'id' | 'openId' | 'email' | 'emailVerified'>;
export type ContinuityEvidence = {
  enterprise: boolean;
  source: string;
  /** End of proven continuous effective Enterprise, not a billing renewal date. */
  until: number | null;
  owner: string;
  billing: string;
  grant: string;
  eventId: number;
  billingRevision: number;
};
export type ContinuityRow = { userId: number; epoch: string; generation: number; evidence: ContinuityEvidence | string };
export const continuityKey = (epoch: string, generation: number) => digest({ continuity: 'effective-enterprise-v1', epoch, generation });
// MySQL binary JSON reorders object keys; compare canonical values, never the
// driver's textual property order (or every stable read would become a writer).
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',') + '}';
  return JSON.stringify(value) ?? 'null';
}
const digest = (value: unknown) => createHash('sha256').update(stable(value)).digest('hex');
const date = (value: unknown): number | null => value == null ? null : new Date(value as string).getTime();
const tierAt = (value: Parameters<typeof getEffectiveSubscriptionTier>[0], now: number) => getEffectiveSubscriptionTier(value, new Date(now));

/** Snapshot provenance includes configuration, not just today's matched owner boolean.
 * Changing a configured identity (including across instances) is conservatively a
 * new continuity boundary. No identity/session cache or runtime schema fallback. */
export function continuityEvidence(user: Identity, billing: UserSubscription | null, grant: GrantState | null,
  now: number, eventId: number, billingRevision: number) {
  const owner = resolveOwnerSubscription({ ...user, emailVerified: !!user.emailVerified }, billing);
  const effective = resolveComplimentarySubscription(user.id, owner, grant, new Date(now));
  const tier = tierAt(effective, now);
  const source = owner?.accessSource === 'platform_owner' ? 'platform_owner'
    : effective?.accessSource === 'complimentary_grant' ? 'complimentary_grant' : 'billing';
  let until: number | null = null;
  if (tier === 'enterprise' && source === 'complimentary_grant') {
    until = date(grant!.expiresAt);
    // A non-Stripe Enterprise trial/active subscription may independently cover
    // grant expiry. Stripe precedence is already enforced by the shared resolver.
    if (tierAt(billing, now) === 'enterprise') {
      const fallback = billing!.status === 'trialing' ? date(billing!.trialEndsAt) : null;
      until = until == null || fallback == null ? null : Math.max(until, fallback);
    }
  } else if (tier === 'enterprise' && source === 'billing' && billing?.status === 'trialing') until = date(billing.trialEndsAt);
  const evidence: ContinuityEvidence = {
    enterprise: tier === 'enterprise', source, until,
    owner: digest({ openId: process.env.OWNER_OPEN_ID ?? '', legacyOpenId: process.env.OWNER_NAME ?? '',
      email: (process.env.OWNER_EMAIL ?? 'garychisolm30@gmail.com').trim().toLowerCase(),
      // Identity provenance matters only when owner access is the effective source.
      identity: source === 'platform_owner' ? { openId: user.openId, email: user.email?.trim().toLowerCase(), verified: !!user.emailVerified } : null }),
    billing: digest(billing ? { tier: billing.tier, status: billing.status, stripe: billing.stripeSubscriptionId,
      trial: date(billing.trialEndsAt), end: billing.status === 'cancelled' ? date(billing.currentPeriodEnd) : null } : null),
    grant: digest(grant ? { tier: grant.tier, status: grant.status, expires: date(grant.expiresAt), revision: grant.revision } : null),
    eventId, billingRevision,
  };
  if (until != null && !Number.isFinite(until)) throw new Error('Invalid entitlement continuity deadline');
  return { tier, evidence };
}

/** Canonical writers call before and after mutation under the SAME user X lock.
 * This is a bounded effective-source timeline: generation never goes backwards,
 * old evidence is consumed once, and deadlines survive unobserved expiry/regrant.
 * An unexpected relevant source delta is UNKNOWN and fails closed, not guessed
 * from today's paid interval. Irrelevant grant deltas covered by the unchanged
 * paid/owner source do not become relevant again at renewal. */
export function advanceContinuity(previous: ContinuityEvidence, next: ContinuityEvidence, now: number, canonicalMutation = false) {
  const elapsed = previous.enterprise && previous.until != null && previous.until <= now;
  const ownerChanged = previous.owner !== next.owner;
  const observedLoss = previous.enterprise && !next.enterprise;
  const sourceDelta = previous.billing !== next.billing || previous.grant !== next.grant
    || previous.eventId !== next.eventId || previous.billingRevision !== next.billingRevision;
  const sameOwnerCoverage = previous.enterprise && next.enterprise && previous.source === 'platform_owner'
    && next.source === 'platform_owner' && !ownerChanged;
  const sameBillingCoverage = previous.enterprise && next.enterprise && previous.source === 'billing'
    && next.source === 'billing' && previous.billing === next.billing && previous.billingRevision === next.billingRevision;
  const unknown = !canonicalMutation && sourceDelta && !sameOwnerCoverage && !sameBillingCoverage;
  return elapsed || observedLoss || ownerChanged || unknown ? 1 : 0;
}

export async function durableEntitlement(s: Sql, user: Identity, billing: UserSubscription | null, grant: GrantState | null,
  canonicalMutation = false) {
  // Locking/current reads even if a caller established an earlier MVCC snapshot.
  const [projection] = await s.rows<{ authorizationRevision: number }>(
    'SELECT authorizationRevision FROM billing_projections WHERE userId=? LOCK IN SHARE MODE', [user.id]);
  const events = await s.rows<{ id: number }>(
    'SELECT id FROM complimentary_access_events WHERE userId=? ORDER BY id DESC LIMIT 1 LOCK IN SHARE MODE', [user.id]);
  const { tier, evidence } = continuityEvidence(user, billing, grant, s.now, events[0]?.id ?? 0, projection?.authorizationRevision ?? 1);
  const [row] = await s.rows<ContinuityRow>(
    `SELECT * FROM messaging_entitlement_continuity WHERE userId=? ${s.readOnly ? 'LOCK IN SHARE MODE' : 'FOR UPDATE'}`, [user.id]);
  const epoch = row?.epoch ?? randomUUID();
  let generation = row?.generation ?? 1;
  const old: ContinuityEvidence | null = row ? (typeof row.evidence === 'string' ? JSON.parse(row.evidence) : row.evidence) : null;
  // Malformed durable evidence is a hard failure; never bootstrap over corruption.
  if (row && (!old || typeof row.epoch !== 'string' || !row.epoch || typeof old.source !== 'string'
    || typeof old.enterprise !== 'boolean' || !Number.isSafeInteger(generation) || generation < 1
    || typeof old.owner !== 'string' || typeof old.billing !== 'string' || typeof old.grant !== 'string'
    || !Number.isSafeInteger(old.eventId) || !Number.isSafeInteger(old.billingRevision)
    || (old.until !== null && !Number.isFinite(old.until)))) throw new Error('Invalid durable entitlement continuity evidence');
  if (old) generation += advanceContinuity(old, evidence, s.now, canonicalMutation);
  if (!row || digest(old) !== digest(evidence)) {
    // s.run promotes a speculative read BEFORE SQL, rolls back all S locks and
    // recomputes this entire authorization under the existing security X gate.
    await s.run('INSERT INTO messaging_entitlement_continuity (userId,epoch,generation,evidence) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE generation=VALUES(generation),evidence=VALUES(evidence)',
      [user.id, epoch, generation, JSON.stringify(evidence)]);
  }
  return { tier, key: continuityKey(epoch, generation) };
}

/** Adapter for canonical SQL writers. Caller MUST already hold users.id FOR
 * UPDATE, and MUST invoke once before and once after its atomic source write.
 * Never acquires the messaging gate (which would invert the established order). */
export async function reconcileContinuity(connection: { execute: (...args: any[]) => Promise<any> }, userId: number,
  canonicalMutation = false) {
  const [[clock]] = await connection.execute('SELECT CAST(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))*1000 AS UNSIGNED) now');
  if (!Number.isSafeInteger(Number(clock?.now))) throw new Error('Invalid entitlement continuity clock');
  const s: Sql = {
    now: Number(clock.now),
    async rows<T>(query: string, values: unknown[] = []) { const [rows] = await connection.execute(query, values); return rows as T[]; },
    async run(query, values = []) { const [result] = await connection.execute(query, values); return result; },
  };
  const [user] = await s.rows<Identity>('SELECT id,openId,email,emailVerified FROM users WHERE id=? FOR UPDATE', [userId]);
  if (!user) throw new Error('Entitlement continuity owner missing');
  const [billing] = await s.rows<UserSubscription>('SELECT * FROM user_subscriptions WHERE userId=? FOR UPDATE', [userId]);
  const [grant] = await s.rows<GrantState>('SELECT * FROM complimentary_access_grants WHERE userId=? FOR UPDATE', [userId]);
  return durableEntitlement(s, user, billing ?? null, grant ?? null, canonicalMutation);
}
