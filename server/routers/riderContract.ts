import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { protectedProcedure, router } from '../_core/trpc';
import * as db from '../db';
import { getRiderTemplate } from '../services/riderTemplateService';
import { generateRiderHTML } from '../services/riderContractTemplate';
import { generateRiderPdf } from '../services/riderPdfService';
import { buildContractDataFromBooking, generateNILContractHTML } from '../services/nilContractGenerator';
import { NIL_CONTRACT_TEMPLATE_VERSION, NIL_TERMS_VERSION } from '../../shared/nilCompliance';
import { getContractSafeComplianceSnapshot } from '../services/nilComplianceService';
import { getBookingWorkflowSnapshot } from '../services/bookingWorkflowService';
import { escapeAgreementHtml, flattenRiderData, parseRiderData, renderLegacyContractSnapshot } from '../services/bookingAgreementService';
import { createLegacyRiderContract, signLegacyRiderContract, proposeLegacyRiderRevision, decideLegacyRiderRevision, setLegacyPerformanceFee, generateLegacyKnownSnapshotPdf } from '../services/legacyRiderContractService';
import * as notif from '../services/notificationService';
import { sendContractSigned, sendContractForSignature, sendRiderRevisionProposedEmail, sendRiderRevisionDecisionEmail } from '../email';

const bookingInput = z.object({ bookingId: z.number().int().positive() });
const checklist = () => new TRPCError({ code: 'CONFLICT', message: 'Use booking checklist to review, approve, sign and download the exact current agreement package.' });
async function access(bookingId: number, actorId: number) {
  const booking = await db.getBookingById(bookingId);
  if (!booking) throw new TRPCError({ code: 'NOT_FOUND', message: 'Booking not found.' });
  const artist = await db.getArtistProfileById(booking.artistId);
  const client = ['client_booking', 'client'].includes(booking.bookingSource ?? '');
  const booker = client ? await db.getUserById(booking.venueId) : await db.getVenueProfileById(booking.venueId);
  const artistUserId = Number(artist?.userId), bookerUserId = Number(client ? booker?.id : (booker as any)?.userId);
  if (!artist || !booker || artistUserId === bookerUserId || ![artistUserId, bookerUserId].includes(actorId)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Only actual booking parties can access this contract.' });
  }
  const snapshot = await getBookingWorkflowSnapshot(bookingId, actorId);
  if (snapshot.mode === 'unavailable') throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Booking checklist is temporarily unavailable. Please try again.' });
  return { booking, artist, booker, client, artistUserId, bookerUserId, role: actorId === artistUserId ? 'artist' as const : 'venue' as const, snapshot };
}
async function legacyAccess(bookingId: number, actorId: number) {
  const result = await access(bookingId, actorId);
  if (result.snapshot.mode !== 'legacy_unmanaged') throw checklist();
  return result;
}
async function nilMetadata(artistId: number) {
  const profile = await db.getArtistProfileById(artistId);
  return profile?.talentType === 'athlete' ? {
    templateVersion: NIL_CONTRACT_TEMPLATE_VERSION, nilTermsVersion: NIL_TERMS_VERSION,
    complianceSnapshot: await getContractSafeComplianceSnapshot(artistId),
  } : {};
}
async function presentation(bookingId: number, actorId: number) {
  const allowed = await legacyAccess(bookingId, actorId);
  const contract = await db.getContractByBookingId(bookingId);
  const signatures = contract ? await db.getSignaturesByContractId(contract.id) : [];
  // A status carrying signature evidence also protects a known snapshot if its signature rows are incomplete.
  const signed = signatures.length > 0 || (!!contract && contract.status !== 'pending');
  if (signed && contract) {
    return { ...allowed, contract, signatures, signed, riderTemplate: null,
      riderData: flattenRiderData(contract.contractData), html: renderLegacyContractSnapshot(contract),
      templateType: String(parseRiderData(contract.contractData)._legacyPresentation?.templateType ?? 'simple_booking'),
      templateName: 'Legacy contract — reconstructed known snapshot', presentationKind: 'legacy_known_snapshot' as const };
  }
  const riderTemplate = allowed.booking.riderTemplateId ? await getRiderTemplate(allowed.booking.riderTemplateId) : null;
  const riderData = flattenRiderData(contract ? contract.contractData : riderTemplate?.templateData);
  const metadata = contract ? parseRiderData(contract.contractData)._legacyPresentation : null;
  const templateType = metadata?.templateType ?? riderTemplate?.templateType ?? 'simple_booking';
  return { ...allowed, contract, signatures, signed, riderTemplate, riderData,
    html: generateRiderHTML(templateType, riderData), templateType,
    templateName: metadata?.templateName ?? riderTemplate?.templateName ?? 'Booking terms', presentationKind: 'legacy_unsigned_preview' as const };
}
const signatureProjection = (s: any) => ({ id: s.id, userId: s.userId, signerRole: s.signerRole, signerName: s.signerName, signatureData: s.signatureData, signedAt: s.signedAt });

function partyName(allowed: Awaited<ReturnType<typeof access>>, role = allowed.role): string {
  return role === 'artist' ? allowed.artist.artistName : (allowed.booker as any).organizationName ?? (allowed.booker as any).name ?? allowed.booking.clientName ?? 'Booker';
}
async function notifySignature(allowed: Awaited<ReturnType<typeof access>>, status: string) {
  try {
    const bookingId = allowed.booking.id, artistName = partyName(allowed, 'artist'), venueName = partyName(allowed, 'venue');
    const artistUser = await db.getUserById(allowed.artistUserId), bookerUser = await db.getUserById(allowed.bookerUserId);
    const title = `Rider Contract - Booking #${bookingId}`;
    if (status === 'fully_signed') {
      for (const user of [artistUser, bookerUser]) if (user?.email) await sendContractSigned({ to: user.email, artistName, venueName, contractTitle: title });
    } else {
      const recipient = allowed.role === 'artist' ? bookerUser : artistUser;
      if (recipient?.email) await sendContractForSignature({ to: recipient.email,
        recipientName: allowed.role === 'artist' ? venueName : artistName, senderName: partyName(allowed),
        contractTitle: title, contractUrl: `${process.env.BASE_URL || 'https://www.ologywood.com'}/booking/${bookingId}` });
    }
  } catch (error) { console.error('[RiderContract] Signature email notification failed', error); }
}
async function notifyRevision(allowed: Awaited<ReturnType<typeof access>>, revision: Record<string, any>, decision?: 'approved' | 'rejected', reason?: string) {
  try {
    const bookingId = allowed.booking.id, name = partyName(allowed);
    const recipientUserId = decision ? Number(revision.proposedByUserId) : allowed.role === 'artist' ? allowed.bookerUserId : allowed.artistUserId;
    const user = await db.getUserById(recipientUserId);
    if (!decision) {
      const changes = parseRiderData(revision.changes), fieldCount = Object.keys(changes).length;
      await notif.notifyRiderRevisionProposed({ recipientUserId, proposerName: name, bookingId, fieldCount });
      if (user?.email) await sendRiderRevisionProposedEmail({ recipientEmail: user.email,
        recipientName: escapeAgreementHtml(user.name ?? 'Booker'), proposerName: escapeAgreementHtml(name), bookingId, fieldCount,
        changeLabels: Object.values(changes).map(change => escapeAgreementHtml(change.label)) });
    } else {
      if (decision === 'approved') await notif.notifyRiderRevisionApproved({ recipientUserId, approverName: name, bookingId });
      else await notif.notifyRiderRevisionRejected({ recipientUserId, rejecterName: name, bookingId, reason });
      if (user?.email) await sendRiderRevisionDecisionEmail({ recipientEmail: user.email,
        recipientName: escapeAgreementHtml(user.name ?? 'User'), deciderName: escapeAgreementHtml(name), bookingId, decision,
        ...(reason ? { reason: escapeAgreementHtml(reason) } : {}) });
    }
  } catch (error) { console.error('[RiderContract] Revision notification failed', error); }
}

export const riderContractRouter = router({
  getForBooking: protectedProcedure.input(bookingInput).query(async ({ ctx, input }) => {
    const allowed = await access(input.bookingId, ctx.user.id);
    if (allowed.snapshot.mode === 'managed') {
      // No mutable legacy rider or historical signature is presented as canonical consent.
      return { contract: null, riderTemplate: null, riderData: {}, signatures: [],
        booking: allowed.booking, currentUserRole: allowed.role, managed: true, workflowSnapshot: allowed.snapshot };
    }
    const view = await presentation(input.bookingId, ctx.user.id);
    return { contract: view.contract, riderTemplate: view.riderTemplate, riderData: view.riderData,
      signatures: view.signatures.map(signatureProjection), booking: view.booking, currentUserRole: view.role,
      managed: false, presentationKind: view.presentationKind };
  }),
  createContract: protectedProcedure.input(bookingInput).mutation(async ({ ctx, input }) => {
    const allowed = await legacyAccess(input.bookingId, ctx.user.id);
    return createLegacyRiderContract(input.bookingId, ctx.user.id, await nilMetadata(allowed.booking.artistId));
  }),
  sign: protectedProcedure.input(bookingInput.extend({
    signatureData: z.string().min(1, "Signature is required").max(8_000_000, "Signature is too large"),
    signerName: z.string().trim().min(1, "Name is required").max(200, "Name is too long"), signatureType: z.enum(['drawn', 'typed']),
  })).mutation(async ({ ctx, input }) => {
    const allowed = await legacyAccess(input.bookingId, ctx.user.id);
    const forwarded = ctx.req?.headers?.['x-forwarded-for'];
    const ipAddress = (typeof forwarded === 'string' ? forwarded.split(',')[0]?.trim() : '') || ctx.req?.socket?.remoteAddress || 'unknown';
    const result = await signLegacyRiderContract({ ...input, actorUserId: ctx.user.id, ipAddress, metadata: await nilMetadata(allowed.booking.artistId) });
    // Notifications are outside locks. Signing never creates provider checkout or changes financial terms.
    const other = allowed.role === 'artist' ? allowed.bookerUserId : allowed.artistUserId;
    if (result.contractStatus === 'fully_signed') {
      for (const recipientUserId of [allowed.artistUserId, allowed.bookerUserId]) notif.notifyContractFullySigned({ recipientUserId, bookingId: input.bookingId }).catch(() => {});
    } else notif.notifyContractReadyToSign({ recipientUserId: other, bookingId: input.bookingId,
      otherPartyName: allowed.role === 'artist' ? allowed.artist.artistName : (allowed.booker as any).organizationName ?? (allowed.booker as any).name ?? 'Booker' }).catch(() => {});
    await notifySignature(allowed, result.contractStatus);
    return result;
  }),
  getRiderPreview: protectedProcedure.input(bookingInput).query(async ({ ctx, input }) => {
    const view = await presentation(input.bookingId, ctx.user.id);
    return { html: view.html, templateName: view.templateName, templateType: view.templateType, riderData: view.riderData,
      signatures: view.signatures.map(signatureProjection), contractStatus: view.contract?.status ?? 'pending',
      presentationKind: view.presentationKind, originalPdfUrl: view.signed ? view.contract?.pdfUrl ?? null : null };
  }),
  verify: protectedProcedure.input(z.object({ contractId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const contract = await db.getContractById(input.contractId);
    if (!contract) throw new TRPCError({ code: 'NOT_FOUND', message: 'Contract not found.' });
    const allowed = await legacyAccess(contract.bookingId, ctx.user.id);
    const signatures = await db.getSignaturesByContractId(contract.id);
    const artistSig = signatures.find(s => s.signerRole === 'artist' && Number(s.userId) === allowed.artistUserId);
    const bookerSig = signatures.find(s => s.signerRole === 'venue' && Number(s.userId) === allowed.bookerUserId);
    const evidence = (s: any) => s ? { signerName: s.signerName, signedAt: s.signedAt, evidenceRecorded: true, verified: false } : null;
    return { contractId: contract.id, bookingId: contract.bookingId, status: contract.status,
      isFullySigned: !!artistSig && !!bookerSig, artistSignature: evidence(artistSig), venueSignature: evidence(bookerSig),
      createdAt: contract.createdAt, presentationKind: 'legacy_known_snapshot', historicalPackageHash: null,
      legacyNilContentHash: contract.contentHash ?? null };
  }),
  proposeRevision: protectedProcedure.input(bookingInput.extend({ changes: z.record(z.string().min(1).max(100), z.object({
    oldValue: z.any(), newValue: z.any(), label: z.string().trim().min(1).max(200),
  }).strict()).refine(v => Object.keys(v).length <= 100, 'At most 100 fields per revision.') })).mutation(async ({ ctx, input }) => {
    const allowed = await legacyAccess(input.bookingId, ctx.user.id);
    const result = await proposeLegacyRiderRevision({ ...input, actorUserId: ctx.user.id, metadata: await nilMetadata(allowed.booking.artistId) });
    await notifyRevision(allowed, { changes: input.changes });
    return result;
  }),
  getRevisions: protectedProcedure.input(bookingInput).query(async ({ ctx, input }) => {
    await legacyAccess(input.bookingId, ctx.user.id);
    return db.getRiderRevisionsByBookingId(input.bookingId);
  }),
  approveRevision: protectedProcedure.input(z.object({ revisionId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const revision = await db.getRiderRevisionById(input.revisionId);
    if (!revision) throw new TRPCError({ code: 'NOT_FOUND', message: 'Revision not found.' });
    const allowed = await legacyAccess(revision.bookingId, ctx.user.id);
    const result = await decideLegacyRiderRevision({ bookingId: revision.bookingId, revisionId: input.revisionId, actorUserId: ctx.user.id, approve: true });
    await notifyRevision(allowed, revision, 'approved');
    return result;
  }),
  rejectRevision: protectedProcedure.input(z.object({ revisionId: z.number().int().positive(), reason: z.string().trim().max(2000).optional() })).mutation(async ({ ctx, input }) => {
    const revision = await db.getRiderRevisionById(input.revisionId);
    if (!revision) throw new TRPCError({ code: 'NOT_FOUND', message: 'Revision not found.' });
    const allowed = await legacyAccess(revision.bookingId, ctx.user.id);
    const result = await decideLegacyRiderRevision({ bookingId: revision.bookingId, revisionId: input.revisionId, actorUserId: ctx.user.id, approve: false, reason: input.reason });
    await notifyRevision(allowed, revision, 'rejected', input.reason);
    return result;
  }),
  downloadPdf: protectedProcedure.input(bookingInput).mutation(async ({ ctx, input }) => {
    const view = await presentation(input.bookingId, ctx.user.id);
    if (view.signed && view.contract) {
      const pdf = await generateLegacyKnownSnapshotPdf(view.contract, view.signatures);
      return { pdf: pdf.toString('base64'), filename: `legacy-contract-${input.bookingId}-reconstructed-known-snapshot.pdf`,
        originalPdfUrl: view.contract.pdfUrl ?? null, presentationKind: view.presentationKind };
    }
    const pdf = await generateRiderPdf({ templateId: view.templateType, data: view.riderData, signatures: [], contractStatus: 'pending' });
    return { pdf: pdf.toString('base64'), filename: `rider-booking-${input.bookingId}.pdf`, presentationKind: view.presentationKind };
  }),
  setPerformanceFee: protectedProcedure.input(bookingInput.extend({ performanceFee: z.number().finite().min(0).max(1000000) })).mutation(async ({ ctx, input }) => {
    const allowed = await legacyAccess(input.bookingId, ctx.user.id);
    return setLegacyPerformanceFee({ ...input, actorUserId: ctx.user.id, metadata: await nilMetadata(allowed.booking.artistId) });
  }),
  generateNILContract: protectedProcedure.input(bookingInput).query(async ({ ctx, input }) => {
    const view = await presentation(input.bookingId, ctx.user.id);
    if (view.signed) return { html: view.html, contractData: parseRiderData(view.contract?.contractData), contractId: String(view.contract?.id), presentationKind: view.presentationKind };
    const contractData = buildContractDataFromBooking({ booking: view.booking, riderData: view.riderData, artistProfile: view.artist,
      venueProfile: view.client ? null : view.booker, bookingType: view.booking.bookingType || undefined });
    return { html: generateNILContractHTML(contractData), contractData, contractId: contractData.contractId, presentationKind: 'legacy_unsigned_preview' };
  }),
  downloadNILContractPdf: protectedProcedure.input(bookingInput).mutation(async ({ ctx, input }) => {
    const view = await presentation(input.bookingId, ctx.user.id);
    if (view.signed && view.contract) {
      const pdf = await generateLegacyKnownSnapshotPdf(view.contract, view.signatures);
      return { pdf: pdf.toString('base64'), filename: `legacy-contract-${input.bookingId}-reconstructed-known-snapshot.pdf`,
        originalPdfUrl: view.contract.pdfUrl ?? null, presentationKind: view.presentationKind };
    }
    const contractData = buildContractDataFromBooking({ booking: view.booking, riderData: view.riderData, artistProfile: view.artist,
      venueProfile: view.client ? null : view.booker, bookingType: view.booking.bookingType || undefined });
    const html = generateNILContractHTML(contractData);
    const pdf = await generateRiderPdf({ templateId: 'nil_contract', data: { ...view.riderData, _nilContractHtml: html }, signatures: [], contractStatus: 'pending', customHtml: html });
    return { pdf: pdf.toString('base64'), filename: `nil-contract-${input.bookingId}.pdf`, presentationKind: 'legacy_unsigned_preview' };
  }),
});
