import * as db from '../db';
import { hasPaidSubscriptionAccess } from '../../shared/subscriptionEntitlements';
import { resolveOwnerSubscription } from './ownerSubscriptionAccess';
import { resolveComplimentarySubscription } from './complimentaryAccessResolution';
import type { GrantState } from '../../shared/complimentaryAccess';
import { UploadAdmissionError } from '../middleware/uploadAdmission';

/** Read effective persisted access without the legacy complimentary reader's runtime DDL. */
export async function requirePerformanceUploadAccess(userId: number): Promise<void> {
  const user = await db.getUserById(userId);
  const billing = await db.getBillingSubscriptionByUserId(userId);
  let effective = resolveOwnerSubscription(user, billing);
  if (effective?.accessSource !== 'platform_owner') {
    const pool = db.getPool();
    if (!pool) throw new UploadAdmissionError('Upload access is temporarily unavailable', 503);
    try {
      const [rows] = await pool.execute('SELECT * FROM complimentary_access_grants WHERE userId=? LIMIT 1', [userId]);
      if (!Array.isArray(rows)) throw new Error('Invalid grant result');
      effective = resolveComplimentarySubscription(userId, effective, (rows[0] as GrantState | undefined) ?? null);
    } catch {
      throw new UploadAdmissionError('Upload access is temporarily unavailable', 503);
    }
  }
  if (!user || !hasPaidSubscriptionAccess(effective)) {
    throw new UploadAdmissionError('Performance Video upload requires a Starter, Professional, or Enterprise subscription', 403);
  }
}
