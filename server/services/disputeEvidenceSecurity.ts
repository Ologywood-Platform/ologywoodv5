import { randomUUID } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import type { PoolConnection } from 'mysql2/promise';
import { getDb, getPool } from '../db';
import { storagePut } from '../storage';
import { inspectUploadBase64, reserveUploadResources, UPLOAD_CUMULATIVE_SECONDS, withUploadAdmission } from './resourceUploadSecurity';

const unavailable = () => new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Evidence storage is temporarily unavailable.' });

function evidenceUrls(dispute: any, userId: number): string[] {
  if (!dispute) throw new TRPCError({ code: 'NOT_FOUND', message: 'Dispute not found.' });
  if (Number(dispute.reporterId) !== userId) throw new TRPCError({ code: 'FORBIDDEN', message: 'Only the reporter can upload evidence.' });
  if (!['open', 'under_review'].includes(dispute.status)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'This dispute no longer accepts evidence.' });
  let existing: unknown;
  try { existing = dispute.evidenceUrls ? JSON.parse(dispute.evidenceUrls) : []; } catch { throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Existing evidence requires review.' }); }
  if (!Array.isArray(existing) || existing.some(url => typeof url !== 'string') || existing.length >= 10) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'A dispute can have at most 10 evidence files.' });
  return existing;
}

/** Short SQL-only section. No storage, quota reservation, or nested pool use. */
async function withLockedDispute<T>(disputeId: number, signal: AbortSignal, work: (connection: PoolConnection, dispute: any) => Promise<T>): Promise<T> {
  let connection: PoolConnection | undefined;
  let started = false;
  try {
    signal.throwIfAborted();
    if (!await getDb()) throw unavailable();
    const pool = getPool();
    if (!pool) throw unavailable();
    signal.throwIfAborted();
    connection = await pool.getConnection();
    signal.throwIfAborted();
    await connection.beginTransaction();
    started = true;
    const [rows]: any = await connection.execute('SELECT id,reporterId,evidenceUrls,status FROM booking_disputes WHERE id=? FOR UPDATE', [disputeId]);
    signal.throwIfAborted();
    const result = await work(connection, rows[0]);
    signal.throwIfAborted();
    await connection.commit();
    return result;
  } catch (error) {
    if (started && connection) await connection.rollback().catch(() => {});
    if (error instanceof TRPCError) throw error;
    throw unavailable();
  } finally { connection?.release(); }
}

export async function uploadBoundedDisputeEvidence(userId: number, input: { disputeId: number; fileData: string; mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf' }) {
  if (!Number.isSafeInteger(input.disputeId) || input.disputeId < 1) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid dispute.' });
  const { encoded, bytes } = inspectUploadBase64(input.fileData, input.mimeType, 10_000_000);
  return withUploadAdmission(userId, async signal => {
    // Optimistic preflight: release the connection before any nested admission or
    // provider work. This snapshot is NEVER used as the final append's base.
    await withLockedDispute(input.disputeId, signal, async (_connection, dispute) => { evidenceUrls(dispute, userId); });
    signal.throwIfAborted();
    // These persisted no-refund counts are bounded attempt receipts, not pending
    // DB locks. Failed/unreferenced objects still spend all eight scopes atomically.
    await reserveUploadResources(userId, bytes, [
      { operation: 'evidence:dispute:count', subjectId: String(input.disputeId), limit: 10, windowSeconds: UPLOAD_CUMULATIVE_SECONDS },
      { operation: 'evidence:dispute:bytes', subjectId: String(input.disputeId), units: bytes, limit: 50_000_000, windowSeconds: UPLOAD_CUMULATIVE_SECONDS },
    ]);
    signal.throwIfAborted();
    const ext = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' } as const)[input.mimeType];
    let url: string;
    try {
      ({ url } = await storagePut(`dispute-evidence/${input.disputeId}/${randomUUID()}.${ext}`, Buffer.from(encoded, 'base64'), input.mimeType, { signal }));
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      throw unavailable();
    }
    signal.throwIfAborted();
    // Re-read current reporter/status/count under the lock and append once. A
    // concurrent append is retained; a closed/full/reassigned dispute fails closed.
    await withLockedDispute(input.disputeId, signal, async (connection, dispute) => {
      const existing = evidenceUrls(dispute, userId);
      signal.throwIfAborted();
      const [updated]: any = await connection.execute('UPDATE booking_disputes SET evidenceUrls=? WHERE id=?', [JSON.stringify([...existing, url]), input.disputeId]);
      if (updated.affectedRows !== 1) throw unavailable();
    });
    // No storage delete API exists. On late/failed finalization retain the charged
    // receipt (including crashes), bounding new unreferenced evidence to 10 files /
    // 50 MB per dispute per cumulative horizon. Never retry storage automatically
    // or refund these receipts. Historical/orphan deletion needs separately
    // reviewed provider cleanup; do not delete an object after an ambiguous commit.
    return { url, success: true };
  });
}
