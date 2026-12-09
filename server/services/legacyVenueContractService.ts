import { TRPCError } from '@trpc/server';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { getVenueContractById, getSubscriptionByUserId, getDb, getPool } from '../db';
import { withBookingWorkflowLock, type BookingWorkflowLockContext } from './bookingWorkflowService';
import type { ScheduleConnection } from './scheduleService';
import { encryptPrivateData } from './privateDataEncryption';

type Row = Record<string, any>;
type Role = 'artist' | 'venue';
export type LegacyVenueContractResult = {
  contract: Row; booking: Row; artist: Row; booker: Row;
};
const fail = (code: 'FORBIDDEN' | 'NOT_FOUND' | 'BAD_REQUEST' | 'CONFLICT' | 'INTERNAL_SERVER_ERROR', message: string): never => {
  throw new TRPCError({ code, message });
};
async function rows(conn: ScheduleConnection, sql: string, values: any[] = []): Promise<Row[]> {
  const [result] = await conn.execute<RowDataPacket[]>(sql, values);
  if (!Array.isArray(result)) fail('INTERNAL_SERVER_ERROR', 'Venue contracts are temporarily unavailable.');
  return result;
}
function decoded(row: Row): Row {
  if (typeof row.contractData !== 'string') return row;
  try { return { ...row, contractData: JSON.parse(row.contractData) }; }
  catch { return fail('CONFLICT', 'Stored contract data is invalid.'); }
}
function legacy(context: BookingWorkflowLockContext) {
  // A missing/unavailable marker table throws in the canonical wrapper; it is never legacy fallthrough.
  if (context.workflow) fail('CONFLICT', 'WORKFLOW_MUTATION_REQUIRED: Managed venue agreements are read-only. Use the booking checklist for package consent.');
}
function requireRole(context: BookingWorkflowLockContext, role: Role) {
  if (context.party !== (role === 'venue' ? 'booker' : 'artist')) {
    fail('FORBIDDEN', role === 'venue' ? 'Only the actual booker can manage venue contracts.' : 'Only the actual artist can perform this action.');
  }
}
function result(context: BookingWorkflowLockContext, contract: Row): LegacyVenueContractResult {
  return { contract, booking: context.booking, artist: context.artist, booker: context.booker };
}
async function current(conn: ScheduleConnection, id: number, bookingId: number): Promise<Row> {
  const [contract] = await rows(conn, 'SELECT * FROM venue_contracts WHERE id=? AND bookingId=? FOR UPDATE', [id, bookingId]);
  if (!contract) fail('NOT_FOUND', 'Contract not found.');
  return decoded(contract);
}
/** Only discovery uses db.ts. All revalidation and writes use the canonical transaction connection. */
async function contractLock<T>(id: number, actorId: number,
  callback: (conn: ScheduleConnection, context: BookingWorkflowLockContext, contract: Row, role: Role) => Promise<T>): Promise<T> {
  const initial = await getVenueContractById(id);
  if (!initial) return fail('NOT_FOUND', 'Contract not found.');
  return withBookingWorkflowLock(Number(initial.bookingId), actorId, async (conn, context) => {
    legacy(context); // Before signature reads/encryption, expiry/status writes, storage or notification work.
    const contract = await current(conn, id, Number(context.booking.id));
    if (Number(contract.artistId) !== Number(context.booking.artistId) || Number(contract.venueId) !== Number(context.booking.venueId)) {
      fail('CONFLICT', 'Contract parties no longer match this booking.');
    }
    const role: Role = context.party === 'artist' ? 'artist' : 'venue';
    return callback(conn, context, contract, role);
  });
}
function draft(contract: Row, message: string) {
  if (contract.status !== 'draft') fail('BAD_REQUEST', message);
}
// Fixed allowlist: no arbitrary identifiers, owner changes, status bypasses or user-supplied SQL.
const updateKeys = new Set(['title', 'description', 'contractData', 'expiresAt', 'fileUrl', 'contractType', 'status', 'sentAt', 'viewedAt']);
async function updateOnConnection(conn: ScheduleConnection, contract: Row, patch: Row): Promise<Row> {
  const keys = Object.keys(patch).filter(key => patch[key] !== undefined);
  if (keys.some(key => !updateKeys.has(key))) fail('BAD_REQUEST', 'Invalid venue contract update.');
  if (keys.length) {
    const values = keys.map(key => key === 'contractData' && patch[key] != null ? JSON.stringify(patch[key]) : patch[key]);
    await conn.execute(`UPDATE venue_contracts SET ${keys.map(key => '`' + key + '`=?').join(',')},updatedAt=UTC_TIMESTAMP() WHERE id=? AND bookingId=?`, [...values, contract.id, contract.bookingId]);
  }
  return current(conn, Number(contract.id), Number(contract.bookingId));
}
export async function createLegacyVenueContract(actorId: number, input: {
  bookingId: number; title: string; description?: string; contractType: 'uploaded_pdf' | 'platform_generated';
  contractData?: Row; expiresAt?: string;
}) {
  // Retain effective paid/complimentary/owner access semantics, without pool calls under locks.
  const subscription = await getSubscriptionByUserId(actorId);
  return withBookingWorkflowLock(input.bookingId, actorId, async (conn, context) => {
    legacy(context);
    requireRole(context, 'venue');
    const tier = subscription?.tier || 'free';
    if (tier === 'free' || tier === 'starter') fail('FORBIDDEN', 'Contracts & e-signatures require a Professional plan or higher. Please upgrade your subscription.');
    // Client bookings deliberately store a booker USER id; do not reinterpret it as a venue profile.
    const [inserted] = await conn.execute<ResultSetHeader>(
      "INSERT INTO venue_contracts (bookingId,venueId,artistId,title,description,contractType,contractData,status,expiresAt) VALUES (?,?,?,?,?,?,?,'draft',?)",
      [context.booking.id, context.booking.venueId, context.booking.artistId, input.title, input.description ?? null,
        input.contractType, input.contractData == null ? null : JSON.stringify(input.contractData), input.expiresAt ? new Date(input.expiresAt) : null],
    );
    if (!Number.isSafeInteger(inserted.insertId) || inserted.insertId <= 0) fail('INTERNAL_SERVER_ERROR', 'Could not create contract.');
    return current(conn, inserted.insertId, input.bookingId);
  });
}
export async function uploadLegacyVenueContractPdf(id: number, actorId: number, upload: (contract: Row) => Promise<string>) {
  return contractLock(id, actorId, async (conn, context, contract) => {
    requireRole(context, 'venue');
    draft(contract, 'Can only upload files to draft contracts');
    // This callback may do storage only, never database/pool calls or a nested transaction.
    const fileUrl = await upload(contract);
    return updateOnConnection(conn, contract, { fileUrl, contractType: 'uploaded_pdf' });
  });
}
export async function sendLegacyVenueContract(id: number, actorId: number) {
  return contractLock(id, actorId, async (conn, context, contract) => {
    requireRole(context, 'venue');
    if (!['draft', 'signed_by_venue'].includes(contract.status)) fail('BAD_REQUEST', 'Contract has already been sent');
    if (contract.contractType === 'uploaded_pdf' && !contract.fileUrl) fail('BAD_REQUEST', 'Please upload the contract PDF first');
    if (contract.contractType === 'platform_generated' && !contract.contractData) fail('BAD_REQUEST', 'Please fill in the contract details first');
    return result(context, await updateOnConnection(conn, contract, { status: 'sent', sentAt: new Date() }));
  });
}
export async function signLegacyVenueContract(id: number, actorId: number, input: { signerName: string; signatureData: string; ipAddress: string }) {
  return contractLock(id, actorId, async (conn, context, contract, signerRole) => {
    if (contract.expiresAt && new Date(contract.expiresAt).getTime() < Date.now()) {
      // Commit the preserved expiry transition, then the router returns BAD_REQUEST without notification.
      return { ...result(context, await updateOnConnection(conn, contract, { status: 'declined' })), expired: true as const };
    }
    const stages = signerRole === 'artist' ? ['sent', 'viewed', 'signed_by_venue'] : ['draft', 'sent', 'viewed', 'signed_by_artist'];
    if (!stages.includes(contract.status)) fail('BAD_REQUEST', 'This contract is not ready for signing');
    const signatures = await rows(conn, 'SELECT * FROM venue_contract_signatures WHERE venueContractId=? ORDER BY id FOR UPDATE', [id]);
    if (signatures.some(signature => Number(signature.userId) === actorId || signature.signerRole === signerRole)) fail('CONFLICT', 'You have already signed this contract');
    const [inserted] = await conn.execute<ResultSetHeader>(
      'INSERT INTO venue_contract_signatures (venueContractId,userId,signerRole,signerName,ipAddress,signatureData) VALUES (?,?,?,?,?,?)',
      [id, actorId, signerRole, input.signerName, input.ipAddress.slice(0, 45), encryptPrivateData(input.signatureData)],
    );
    if (!Number.isSafeInteger(inserted.insertId) || inserted.insertId <= 0) fail('INTERNAL_SERVER_ERROR', 'Could not sign contract.');
    const artistSigned = signerRole === 'artist' || signatures.some(s => s.signerRole === 'artist' && Number(s.userId) === Number(context.artist.userId));
    const bookerSigned = signerRole === 'venue' || signatures.some(s => s.signerRole === 'venue' && Number(s.userId) === Number(context.booker.userId));
    const contractStatus = artistSigned && bookerSigned ? 'fully_signed' : artistSigned ? 'signed_by_artist' : 'signed_by_venue';
    const updated = await updateOnConnection(conn, contract, { status: contractStatus });
    return { ...result(context, updated), expired: false as const, signatureId: inserted.insertId, signerRole, contractStatus };
  });
}
export async function markLegacyVenueContractViewed(id: number, actorId: number) {
  return contractLock(id, actorId, async (conn, context, contract) => {
    requireRole(context, 'artist');
    if (contract.status === 'sent' && !contract.viewedAt) await updateOnConnection(conn, contract, { status: 'viewed', viewedAt: new Date() });
    return { success: true };
  });
}
export async function updateLegacyVenueContract(id: number, actorId: number, input: { title?: string; description?: string | null; contractData?: Row; expiresAt?: string | null }) {
  return contractLock(id, actorId, async (conn, context, contract) => {
    requireRole(context, 'venue');
    draft(contract, 'Only draft contracts can be edited');
    const patch: Row = { ...input };
    if (input.expiresAt !== undefined) patch.expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
    return updateOnConnection(conn, contract, patch);
  });
}
export async function deleteLegacyVenueContract(id: number, actorId: number) {
  return contractLock(id, actorId, async (conn, context, contract) => {
    requireRole(context, 'venue');
    draft(contract, 'Only draft contracts can be deleted');
    await conn.execute('DELETE FROM venue_contract_signatures WHERE venueContractId=?', [id]);
    await conn.execute('DELETE FROM venue_contracts WHERE id=? AND bookingId=?', [id, contract.bookingId]);
    return { success: true };
  });
}
export async function declineLegacyVenueContract(id: number, actorId: number) {
  return contractLock(id, actorId, async (conn, context, contract) => {
    requireRole(context, 'artist');
    if (!['sent', 'viewed'].includes(contract.status)) fail('BAD_REQUEST', 'Cannot decline this contract');
    return result(context, await updateOnConnection(conn, contract, { status: 'declined' }));
  });
}

/** Read-only discovery. A client booker's user ID must never join to a venue profile. */
export async function getMyVenueContractCandidates(actorId: number): Promise<Row[]> {
  await getDb();
  const pool = getPool();
  if (!pool) return fail('INTERNAL_SERVER_ERROR', 'Venue contracts are temporarily unavailable.');
  const conn = await pool.getConnection();
  try {
    return await rows(conn, `SELECT c.* FROM venue_contracts c JOIN bookings b ON b.id=c.bookingId
      JOIN artist_profiles ap ON ap.id=b.artistId
      LEFT JOIN venue_profiles vp ON vp.id=b.venueId AND COALESCE(b.bookingSource,'') NOT IN ('client_booking','client')
      WHERE c.artistId=b.artistId AND c.venueId=b.venueId
      AND (ap.userId=? OR vp.userId=? OR (b.bookingSource IN ('client_booking','client') AND b.venueId=?))
      ORDER BY c.updatedAt DESC`, [actorId, actorId, actorId]);
  } finally { conn.release(); }
}
