import { TRPCError } from '@trpc/server';
import { hasPaidSubscriptionAccess } from '../../shared/subscriptionEntitlements';
import type { GrantState } from '../../shared/complimentaryAccess';
import { getBillingSubscriptionByUserId, getDb, getPool, getUserById } from '../db';
import { resolveOwnerSubscription } from './ownerSubscriptionAccess';
import { resolveComplimentarySubscription } from './complimentaryAccessResolution';

export const SAVED_RIDER_UPGRADE_MESSAGE = 'Rider Builder requires a Starter plan or higher. Please upgrade your subscription.';

/**
 * Saved structured templates are a paid writing tool, not the free managed
 * booking agreement. Resolve current stored access on every write, never a
 * client tier or role. Reuse the canonical pure owner/grant policy, but do not
 * call getSubscriptionByUserId: its legacy grant reader performs runtime DDL.
 * Missing/unavailable grant preparation fails closed; no fallback or cached tier.
 * Historical reads and removal/clearing operations intentionally do not use this.
 */
export async function requireSavedRiderWriteAccess(userId: number): Promise<void> {
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new TRPCError({ code: 'FORBIDDEN', message: SAVED_RIDER_UPGRADE_MESSAGE });
  }
  if (!await getDb()) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Rider access could not be checked. Please retry.' });
  const billing = await getBillingSubscriptionByUserId(userId);
  const user = await getUserById(userId);
  const owner = resolveOwnerSubscription(user, billing);
  let effective = owner;
  if (owner?.accessSource !== 'platform_owner') {
    const pool = getPool();
    if (!pool) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Rider access could not be checked. Please retry.' });
    try {
      const [rows] = await pool.execute('SELECT * FROM complimentary_access_grants WHERE userId=? LIMIT 1', [userId]);
      if (!Array.isArray(rows)) throw new Error('Invalid grant result');
      effective = resolveComplimentarySubscription(userId, owner, (rows[0] as GrantState | undefined) ?? null);
    } catch {
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Rider access could not be checked. Please retry.' });
    }
  }
  if (!user || !hasPaidSubscriptionAccess(effective)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: SAVED_RIDER_UPGRADE_MESSAGE });
  }
}
