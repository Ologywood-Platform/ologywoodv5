import { createHmac } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import type { Request } from 'express';
import { ENV } from '../_core/env';
import { getRequestClientIp } from '../utils/clientIp';
import { getDb, getPool } from '../db';
import { reserveSecurityBudget } from './securityOperationBudget';

/** Only receipt-linked new rows are retained/deleted; pre-repair history is untouched. */
export async function trackBoundedVenueProfileView(venueId: number, req: Request, userId?: number) {
  if (!ENV.cookieSecret) throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Profile tracking is temporarily unavailable.' });
  const identity = userId ? `user:${userId}` : `ip:${getRequestClientIp(req)}`;
  const viewerHash = createHmac('sha256', ENV.cookieSecret).update(`venue-view:v1:${venueId}:${identity}`).digest('hex');
  // Shared server-resolved IP, never a caller-supplied forwarded header. Hashes, not IPs, persist.
  // Bound aggregate admission before any viewer-specific scope can be allocated.
  await reserveSecurityBudget({ operation: 'views:global:day', subjectId: 'global', limit: 5000, windowSeconds: 86400 });
  if (!await getDb()) throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Profile tracking is temporarily unavailable.' });
  const pool = getPool();
  if (!pool) throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Profile tracking is temporarily unavailable.' });
  // Resolve existence before allocating a persistent per-venue quota scope.
  const [venues]: any = await pool.execute('SELECT id FROM venue_profiles WHERE id=? LIMIT 1', [venueId]);
  if (!venues.length) return { success: true, recorded: false };
  await reserveSecurityBudget({ operation: 'views:venue:day', subjectId: String(venueId), limit: 1000, windowSeconds: 86400 });
  const connection = await pool.getConnection();
  try {
    await connection.execute('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await connection.beginTransaction();
    // No DDL/fallback. Missing additive table aborts before a view is recorded.
    const [retired]: any = await connection.execute('SELECT viewId FROM security_venue_view_receipts WHERE createdAt < UTC_TIMESTAMP() - INTERVAL 90 DAY ORDER BY createdAt LIMIT 500 FOR UPDATE');
    if (retired.length) {
      const ids = retired.map((row: { viewId: number }) => row.viewId);
      const placeholders = ids.map(() => '?').join(',');
      await connection.execute(`DELETE FROM venue_profile_views WHERE id IN (${placeholders})`, ids);
      await connection.execute(`DELETE FROM security_venue_view_receipts WHERE viewId IN (${placeholders})`, ids);
    }
    const [claim]: any = await connection.execute('INSERT IGNORE INTO security_venue_view_receipts (venueId,viewerHash,viewDay,createdAt) VALUES (?,?,UTC_DATE(),UTC_TIMESTAMP())', [venueId, viewerHash]);
    if (claim.affectedRows !== 1) { await connection.commit(); return { success: true, recorded: false }; }
    const [view]: any = await connection.execute('INSERT INTO venue_profile_views (venueId,viewedAt) VALUES (?,UTC_TIMESTAMP())', [venueId]);
    await connection.execute('UPDATE security_venue_view_receipts SET viewId=? WHERE venueId=? AND viewerHash=? AND viewDay=UTC_DATE()', [view.insertId, venueId, viewerHash]);
    await connection.commit();
    return { success: true, recorded: true };
  } catch {
    await connection.rollback().catch(() => {});
    throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Profile tracking is temporarily unavailable.' });
  } finally { connection.release(); }
}
