import { TRPCError } from '@trpc/server';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { ScheduleConnection } from './scheduleService';
import PDFDocument from 'pdfkit';
import { withBookingWorkflowLock } from './bookingWorkflowService';
import { encryptPrivateData } from './privateDataEncryption';
import { agreementAmountMinor, canonicalAgreementJson, flattenRiderData, parseRiderData } from './bookingAgreementService';

const checklist = () => new TRPCError({ code: 'CONFLICT', message: 'Use booking checklist to review, approve and sign the exact current agreement package.' });
const immutable = () => new TRPCError({ code: 'CONFLICT', message: 'Signed, confirmed or paid legacy terms cannot be changed. Use a formal agreement workflow for a new version.' });
async function rows(conn: ScheduleConnection, sql: string, args: any[] = []): Promise<any[]> {
  const [result] = await conn.execute<RowDataPacket[]>(sql, args); return result;
}
function assertMutable(booking: any, contract: any, signatures: any[]) {
  if (signatures.length || (contract && contract.status !== 'pending') || booking.status !== 'pending' ||
      (booking.paymentStatus && booking.paymentStatus !== 'unpaid') || booking.depositPaidAt || booking.finalPaidAt) throw immutable();
}
function roleFor(locked: any, actorId: number): 'artist' | 'venue' {
  const artistId = Number(locked.artist.userId), bookerId = Number(locked.booker.userId);
  if (!Number.isSafeInteger(artistId) || !Number.isSafeInteger(bookerId) || artistId === bookerId) throw new TRPCError({ code: 'FORBIDDEN', message: 'Two distinct actual booking parties are required.' });
  if (actorId === artistId) return 'artist';
  if (actorId === bookerId) return 'venue'; // Existing enum labels the client booker as venue; identity is the actual user.
  throw new TRPCError({ code: 'FORBIDDEN', message: 'Only actual booking parties can sign or revise this contract.' });
}
async function legacyLock<T>(bookingId: number, actorId: number, action: (conn: ScheduleConnection, locked: any, contract: any, signatures: any[], role: 'artist' | 'venue') => Promise<T>): Promise<T> {
  return withBookingWorkflowLock(bookingId, actorId, async (conn: ScheduleConnection, locked: any) => {
    if (locked.workflow) throw checklist();
    const role = roleFor(locked, actorId);
    const contracts = await rows(conn, 'SELECT * FROM contracts WHERE bookingId=? FOR UPDATE', [bookingId]);
    const contract = contracts[0] ?? null;
    const signatures = contract ? await rows(conn, 'SELECT * FROM signatures WHERE contractId=? ORDER BY id FOR UPDATE', [contract.id]) : [];
    return action(conn, locked, contract, signatures, role);
  });
}
async function createOnConnection(conn: ScheduleConnection, locked: any, metadata: Record<string, any>) {
  const booking = locked.booking;
  const templates = booking.riderTemplateId ? await rows(conn, 'SELECT * FROM rider_templates WHERE id=? FOR UPDATE', [booking.riderTemplateId]) : [];
  const template = templates[0];
  const data = template ? parseRiderData(template.templateData) : {
    performance_fee: booking.totalFee ?? null, event_date: booking.eventDate,
    event_name: booking.eventDetails ?? '', artist_name: locked.artist.artistName ?? locked.artist.name ?? '',
  };
  const contractData = { ...data, _legacyPresentation: { templateType: template?.templateType ?? 'simple_booking', templateName: template?.templateName ?? 'Booking terms' } };
  const [result] = await conn.execute<ResultSetHeader>(
    "INSERT INTO contracts (bookingId,artistId,venueId,riderTemplateId,contractData,status,templateVersion,nilTermsVersion,complianceSnapshot) VALUES (?,?,?,?,?,'pending',?,?,?)",
    [booking.id, booking.artistId, booking.venueId, booking.riderTemplateId ?? null, canonicalAgreementJson(contractData), metadata.templateVersion ?? null, metadata.nilTermsVersion ?? null,
      metadata.complianceSnapshot == null ? null : canonicalAgreementJson(metadata.complianceSnapshot)],
  );
  return { id: result.insertId, bookingId: booking.id, artistId: booking.artistId, venueId: booking.venueId,
    riderTemplateId: booking.riderTemplateId ?? null, contractData, status: 'pending', ...metadata };
}
export async function createLegacyRiderContract(bookingId: number, actorId: number, metadata: Record<string, any> = {}) {
  return legacyLock(bookingId, actorId, async (conn, locked, contract) => {
    if (contract) return contract;
    if (locked.booking.status !== 'pending') throw immutable();
    return createOnConnection(conn, locked, metadata);
  });
}
export async function signLegacyRiderContract(input: { bookingId: number; actorUserId: number; signerName: string; signatureData: string; signatureType: 'typed' | 'drawn'; ipAddress: string; metadata?: Record<string, any> }) {
  return legacyLock(input.bookingId, input.actorUserId, async (conn, locked, contract, signatures, signerRole) => {
    if (locked.booking.status === 'cancelled' || locked.booking.status === 'completed') throw immutable();
    if (contract?.status === 'fully_signed') throw immutable();
    if (signatures.some(s => Number(s.userId) === input.actorUserId || s.signerRole === signerRole)) {
      throw new TRPCError({ code: 'CONFLICT', message: 'You have already signed this contract.' });
    }
    // Never re-read a live reusable template when the contract already has its known snapshot.
    contract ??= await createOnConnection(conn, locked, input.metadata ?? {});
    const frozen = flattenRiderData(contract.contractData);
    let fee: number | null;
    try { fee = agreementAmountMinor(frozen.performance_fee ?? frozen.totalFee); }
    catch { throw new TRPCError({ code: 'BAD_REQUEST', message: 'Recorded contract fee is invalid. Review the stored terms before signing.' }); }
    if (fee === null) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Recorded contract fee is missing. Set and review the fee before signing.' });
    const legacyImage = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(input.signatureData);
    // Existing SignaturePad rasterizes typed names to PNG; retain that legacy input contract.
    if (input.signatureType === 'typed' && !legacyImage && input.signatureData.trim() !== input.signerName.trim()) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Typed signature must match the signer name or use the existing signature pad image.' });
    if (input.signatureType === 'drawn' && !legacyImage) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Drawn signature must be a PNG or JPEG data image.' });
    const [result] = await conn.execute<ResultSetHeader>(
      'INSERT INTO signatures (contractId,userId,signerRole,signerName,ipAddress,signatureData) VALUES (?,?,?,?,?,?)',
      [contract.id, input.actorUserId, signerRole, input.signerName.trim(), input.ipAddress.slice(0, 45), encryptPrivateData(input.signatureData)],
    );
    const artistSigned = signerRole === 'artist' || signatures.some(s => s.signerRole === 'artist' && Number(s.userId) === Number(locked.artist.userId));
    const bookerSigned = signerRole === 'venue' || signatures.some(s => s.signerRole === 'venue' && Number(s.userId) === Number(locked.booker.userId));
    const contractStatus = artistSigned && bookerSigned ? 'fully_signed' : artistSigned ? 'signed_by_artist' : 'signed_by_venue';
    await conn.execute('UPDATE contracts SET status=? WHERE id=?', [contractStatus, contract.id]);
    if (contractStatus === 'fully_signed') await conn.execute("UPDATE bookings SET riderStatus='signed' WHERE id=?", [input.bookingId]);
    // No post-sign financial projection changes or auto-checkout; providers stay outside this transaction.
    return { success: true, signatureId: result.insertId, contractStatus, signerRole };
  });
}
export async function proposeLegacyRiderRevision(input: { bookingId: number; actorUserId: number; changes: Record<string, any>; metadata?: Record<string, any> }) {
  return legacyLock(input.bookingId, input.actorUserId, async (conn, locked, contract, signatures, role) => {
    assertMutable(locked.booking, contract, signatures);
    contract ??= await createOnConnection(conn, locked, input.metadata ?? {});
    const [result] = await conn.execute<ResultSetHeader>("INSERT INTO rider_revisions (bookingId,contractId,proposedByUserId,proposedByRole,changes,status) VALUES (?,?,?,?,?,'pending')",
      [input.bookingId, contract.id, input.actorUserId, role, canonicalAgreementJson(input.changes)]);
    return { success: true, revisionId: result.insertId };
  });
}
export async function decideLegacyRiderRevision(input: { bookingId: number; revisionId: number; actorUserId: number; approve: boolean; reason?: string }) {
  return legacyLock(input.bookingId, input.actorUserId, async (conn, locked, contract, signatures, role) => {
    // Re-check signatures under actual transaction locks, even for a proposal created before signing.
    if (input.approve) assertMutable(locked.booking, contract, signatures);
    const revisions = await rows(conn, 'SELECT * FROM rider_revisions WHERE id=? AND bookingId=? FOR UPDATE', [input.revisionId, input.bookingId]);
    const revision = revisions[0];
    if (!revision || !contract || Number(revision.contractId) !== Number(contract.id)) throw new TRPCError({ code: 'NOT_FOUND', message: 'Revision not found.' });
    if (revision.status !== 'pending') throw new TRPCError({ code: 'CONFLICT', message: 'Revision already reviewed.' });
    if (Number(revision.proposedByUserId) === input.actorUserId || role === revision.proposedByRole) throw new TRPCError({ code: 'FORBIDDEN', message: 'Cannot review your own revision.' });
    if (input.approve) {
      const data = parseRiderData(contract.contractData), changes = parseRiderData(revision.changes);
      const target = data.formData == null ? data : parseRiderData(data.formData);
      for (const [key, change] of Object.entries(changes)) {
        if (['__proto__', 'prototype', 'constructor', '_legacyPresentation', 'formData'].includes(key)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid rider field.' });
        if (canonicalAgreementJson(target[key] ?? null) !== canonicalAgreementJson(change.oldValue ?? null)) throw new TRPCError({ code: 'CONFLICT', message: 'Stored rider terms changed. Propose a fresh revision.' });
        target[key] = change.newValue;
      }
      if (data.formData != null) data.formData = target;
      // Booking-specific terms only; do not mutate a reusable library template used by other bookings.
      await conn.execute('UPDATE contracts SET contractData=? WHERE id=?', [canonicalAgreementJson(data), contract.id]);
    }
    await conn.execute('UPDATE rider_revisions SET status=?,reviewedByUserId=?,reviewedAt=UTC_TIMESTAMP(),rejectionReason=? WHERE id=? AND status=\'pending\'',
      [input.approve ? 'approved' : 'rejected', input.actorUserId, input.reason ?? null, input.revisionId]);
    return { success: true };
  });
}
export async function setLegacyPerformanceFee(input: { bookingId: number; actorUserId: number; performanceFee: number; metadata?: Record<string, any> }) {
  return legacyLock(input.bookingId, input.actorUserId, async (conn, locked, contract, signatures, role) => {
    if (role !== 'venue') throw new TRPCError({ code: 'FORBIDDEN', message: 'Only the actual booker can set the performance fee.' });
    assertMutable(locked.booking, contract, signatures);
    const minor = agreementAmountMinor(input.performanceFee);
    if (minor === null) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Fee must be recorded.' });
    contract ??= await createOnConnection(conn, locked, input.metadata ?? {});
    const data = parseRiderData(contract.contractData), target = data.formData == null ? data : parseRiderData(data.formData);
    target.performance_fee = (minor / 100).toFixed(2);
    if (data.formData != null) data.formData = target;
    await conn.execute('UPDATE contracts SET contractData=? WHERE id=?', [canonicalAgreementJson(data), contract.id]);
    await conn.execute('UPDATE bookings SET totalFee=? WHERE id=?', [(minor / 100).toFixed(2), input.bookingId]);
    return { success: true, performanceFee: minor / 100 };
  });
}

/** New labelled reconstruction, never represented as original historical PDF bytes or hash. */
export function generateLegacyKnownSnapshotPdf(contract: Record<string, any>, signatures: Array<Record<string, any>>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({ size: 'A4', margin: 50,
      info: { Title: 'Legacy contract - reconstructed known snapshot', Subject: 'Stored contractData reconstruction, not verified original signed PDF' } });
    const chunks: Buffer[] = [];
    document.on('data', (chunk: Buffer) => chunks.push(chunk));
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.on('error', reject);
    document.fontSize(17).text('Legacy contract - reconstructed known snapshot');
    document.moveDown().fontSize(10).text('This newly rendered PDF uses stored contractData. It is not the exact original signed PDF, and no historical package or PDF hash is asserted.');
    document.moveDown().fontSize(12).text('Stored booking-specific contractData');
    document.moveDown().fontSize(9).text(canonicalAgreementJson(parseRiderData(contract.contractData)));
    document.moveDown().fontSize(12).text('Recorded template and NIL metadata');
    document.moveDown().fontSize(9).text(canonicalAgreementJson({ templateVersion: contract.templateVersion, nilTermsVersion: contract.nilTermsVersion,
      complianceSnapshot: contract.complianceSnapshot, legacyNilContentHash: contract.contentHash ?? null }));
    document.moveDown().fontSize(12).text('Separate recorded signature evidence');
    document.moveDown().fontSize(9).text(canonicalAgreementJson(signatures.map(s => ({ id: s.id, userId: s.userId,
      signerRole: s.signerRole, signerName: s.signerName, signedAt: s.signedAt }))));
    document.end();
  });
}
