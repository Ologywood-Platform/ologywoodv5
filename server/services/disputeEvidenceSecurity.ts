import { randomUUID } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import { getDb, getPool } from '../db';
import { storagePut } from '../storage';
import { reserveSecurityBudget } from './securityOperationBudget';
import { inspectUploadBase64, reserveUploadResources, UPLOAD_CUMULATIVE_SECONDS, withUploadAdmission } from './resourceUploadSecurity';

export async function uploadBoundedDisputeEvidence(userId: number, input: { disputeId: number; fileData: string; mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf' }) {
  const { encoded, bytes } = inspectUploadBase64(input.fileData, input.mimeType, 10_000_000);
  return withUploadAdmission(userId, async signal => {
    if (!await getDb()) throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Evidence storage is temporarily unavailable.' });
    const pool = getPool();
    if (!pool) throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Evidence storage is temporarily unavailable.' });
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows]: any = await connection.execute('SELECT id,reporterId,evidenceUrls,status FROM booking_disputes WHERE id=? FOR UPDATE', [input.disputeId]);
      const dispute = rows[0];
      if (!dispute) throw new TRPCError({ code: 'NOT_FOUND', message: 'Dispute not found.' });
      if (Number(dispute.reporterId) !== userId) throw new TRPCError({ code: 'FORBIDDEN', message: 'Only the reporter can upload evidence.' });
      if (!['open', 'under_review'].includes(dispute.status)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'This dispute no longer accepts evidence.' });
      let existing: unknown;
      try { existing = dispute.evidenceUrls ? JSON.parse(dispute.evidenceUrls) : []; } catch { throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Existing evidence requires review.' }); }
      if (!Array.isArray(existing) || existing.some(url => typeof url !== 'string') || existing.length >= 10) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'A dispute can have at most 10 evidence files.' });
      await reserveUploadResources(userId, bytes);
      await reserveSecurityBudget({ operation: 'evidence:dispute:count', subjectId: String(input.disputeId), limit: 10, windowSeconds: UPLOAD_CUMULATIVE_SECONDS });
      await reserveSecurityBudget({ operation: 'evidence:dispute:bytes', subjectId: String(input.disputeId), units: bytes, limit: 50_000_000, windowSeconds: UPLOAD_CUMULATIVE_SECONDS });
      const ext = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' } as const)[input.mimeType];
      const { url } = await storagePut(`dispute-evidence/${input.disputeId}/${randomUUID()}.${ext}`, Buffer.from(encoded, 'base64'), input.mimeType, { signal });
      const [updated]: any = await connection.execute('UPDATE booking_disputes SET evidenceUrls=? WHERE id=?', [JSON.stringify([...existing, url]), input.disputeId]);
      if (updated.affectedRows !== 1) throw new Error('Evidence was not persisted');
      await connection.commit();
      return { url, success: true };
    } catch (error) {
      await connection.rollback().catch(() => {});
      if (error instanceof TRPCError) throw error;
      throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Evidence storage is temporarily unavailable.' });
    } finally { connection.release(); }
  });
}
