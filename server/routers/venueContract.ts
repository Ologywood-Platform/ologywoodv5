import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { randomBytes } from "node:crypto";
import { protectedProcedure, router } from "../_core/trpc";
import * as db from "../db";
import { storagePut } from "../storage";
import * as notif from "../services/notificationService";
import { sendEmail, sendContractForSignature, sendContractSigned } from "../email";
import { trustedCheckoutOrigin } from "../services/trustedOrigin";
import { escapeFanEmailHtml } from "../services/fanEmailFormatting";
import {
  createLegacyVenueContract, uploadLegacyVenueContractPdf, sendLegacyVenueContract, signLegacyVenueContract,
  markLegacyVenueContractViewed, updateLegacyVenueContract, deleteLegacyVenueContract, declineLegacyVenueContract,
  getMyVenueContractCandidates, type LegacyVenueContractResult,
} from "../services/legacyVenueContractService";

const venueContractId = z.number().int().positive().safe();
const bookingId = z.number().int().positive().safe();
const contractTitle = z.string().trim().min(1, "Contract title is required").max(255).refine((value) => !/[\u0000-\u001F\u007F]/.test(value), "Contract title contains invalid characters");
const contractDescription = z.string().trim().max(10_000).optional();
const contractExpiry = z.string().trim().min(10).max(40).refine((value) => Number.isFinite(Date.parse(value)), "Invalid expiration date");
const contractClause = z.object({
  label: z.string().trim().min(1).max(255),
  text: z.string().trim().min(1).max(5_000),
}).strict();
const contractData = z.object({
  clauses: z.array(contractClause).max(30).optional(),
  customTerms: z.string().trim().max(20_000).optional(),
  venueRep: z.string().trim().max(255).optional(),
  eventSpecifics: z.string().trim().max(10_000).optional(),
}).strict().refine((value) => JSON.stringify(value).length <= 40_000, "Contract data is too large");
const pdfFileName = z.string().trim().min(5).max(255).regex(/^[^/\\\u0000-\u001F]+\.pdf$/i, "A PDF filename is required");
const pdfBase64 = z.string().trim().min(8).max(14_000_000).refine((value) => /^[A-Za-z0-9+/]+={0,2}$/.test(value) && value.length % 4 === 0, "Invalid PDF data");
const signatureData = z.string().trim().min(1).max(1_000_000).refine((value) => !/[\u0000-\u001F\u007F]/.test(value), "Invalid signature data");

function decodePdf(value: string): Buffer {
  const buffer = Buffer.from(value, "base64");
  if (buffer.length === 0 || buffer.length > 10 * 1024 * 1024 || buffer.subarray(0, 5).toString("ascii") !== "%PDF-") {
    throw new TRPCError({ code: "BAD_REQUEST", message: "The uploaded file must be a valid PDF no larger than 10 MB" });
  }
  return buffer;
}
function isSignatureImage(value: string): boolean {
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || match[2].length % 4 !== 0) return false;
  const decoded = Buffer.from(match[2], "base64");
  return decoded.length > 0 && decoded.length <= 750 * 1024;
}
const signInput = z.object({
  venueContractId,
  signatureData,
  signerName: z.string().trim().min(1, "Name is required").max(255),
  signatureType: z.enum(["drawn", "typed"]),
}).strict().superRefine((value, refinement) => {
  if (value.signatureData.startsWith("data:image/") && !isSignatureImage(value.signatureData)) {
    refinement.addIssue({ code: z.ZodIssueCode.custom, path: ["signatureData"], message: "Invalid signature image" });
  } else if (value.signatureType === "drawn" && !isSignatureImage(value.signatureData)) {
    refinement.addIssue({ code: z.ZodIssueCode.custom, path: ["signatureData"], message: "Drawn signatures must be a valid signature image" });
  } else if (value.signatureType === "typed" && !value.signatureData.startsWith("data:image/") && value.signatureData.length > 255) {
    refinement.addIssue({ code: z.ZodIssueCode.custom, path: ["signatureData"], message: "Typed signatures are too long" });
  }
});

/** Read authorization uses booking owners, never the contract/profile ID as user authority. */
async function readParties(booking: any) {
  const artist = await db.getArtistProfileById(booking.artistId);
  const client = ["client_booking", "client"].includes(booking.bookingSource);
  const venue = client ? null : await db.getVenueProfileById(booking.venueId);
  const bookerUser = client ? await db.getUserById(booking.venueId) : null;
  return {
    artist,
    booker: client ? (bookerUser ? { ...bookerUser, userId: bookerUser.id, organizationName: bookerUser.name || booking.clientName || "Booker" } : null) : venue,
  };
}
function contractMatchesBooking(contract: any, booking: any) {
  return Number(contract.bookingId) === Number(booking.id) && Number(contract.artistId) === Number(booking.artistId) && Number(contract.venueId) === Number(booking.venueId);
}
function bookerName(booker: any) { return booker.organizationName || booker.name || booker.legalName || "Booker"; }

/** Notifications occur only after a successful legacy transaction, to its actual owners. */
async function notifySent(value: LegacyVenueContractResult, baseUrl: string) {
  const { contract, artist, booker } = value;
  notif.notifyContractReadyToSign({ recipientUserId: Number(artist.userId), otherPartyName: bookerName(booker), bookingId: contract.bookingId }).catch(() => {});
  try {
    if (artist.email) await sendContractForSignature({ to: artist.email, recipientName: artist.artistName || artist.name || "Artist",
      senderName: bookerName(booker), contractTitle: contract.title, contractUrl: `${baseUrl}/booking/${contract.bookingId}` });
  } catch { console.error("[VenueContract] Contract email delivery failed"); }
}
async function notifySigned(value: LegacyVenueContractResult & { signerRole: "artist" | "venue"; contractStatus: string }, baseUrl: string) {
  const { contract, artist, booker, signerRole, contractStatus } = value;
  try {
    if (contractStatus === "fully_signed") {
      for (const party of [artist, booker]) {
        notif.notifyContractFullySigned({ recipientUserId: Number(party.userId), bookingId: contract.bookingId }).catch(() => {});
        if (party.email) await sendContractSigned({ to: party.email, artistName: artist.artistName || artist.name || "Artist",
          venueName: bookerName(booker), contractTitle: contract.title });
      }
    } else {
      const recipient = signerRole === "venue" ? artist : booker;
      const senderName = signerRole === "venue" ? bookerName(booker) : artist.artistName || artist.name || "Artist";
      notif.notifyContractReadyToSign({ recipientUserId: Number(recipient.userId), otherPartyName: senderName, bookingId: contract.bookingId }).catch(() => {});
      if (recipient.email) await sendContractForSignature({ to: recipient.email,
        recipientName: signerRole === "venue" ? artist.artistName || artist.name || "Artist" : bookerName(booker), senderName,
        contractTitle: contract.title, contractUrl: `${baseUrl}/booking/${contract.bookingId}` });
    }
  } catch { console.error("[VenueContract] Signed email delivery failed"); }
}
async function enrich(contract: any, parties: Awaited<ReturnType<typeof readParties>>) {
  const sigs = await db.getVenueContractSignatures(contract.id);
  const artistSig = sigs.find(s => s.signerRole === "artist" && Number(s.userId) === Number(parties.artist?.userId));
  const venueSig = sigs.find(s => s.signerRole === "venue" && Number(s.userId) === Number(parties.booker?.userId));
  return { ...contract, venueName: parties.booker ? bookerName(parties.booker) : "Unknown Booker", artistName: parties.artist?.artistName || "Unknown Artist",
    artistSigned: !!artistSig, artistSignedAt: artistSig?.signedAt || null, artistSignerName: artistSig?.signerName || null,
    venueSigned: !!venueSig, venueSignedAt: venueSig?.signedAt || null, venueSignerName: venueSig?.signerName || null };
}

export const venueContractRouter = router({
  create: protectedProcedure
    .input(z.object({ bookingId, title: contractTitle, description: contractDescription,
      contractType: z.enum(["uploaded_pdf", "platform_generated"]).default("platform_generated"),
      contractData: contractData.optional(), expiresAt: contractExpiry.optional(),
    }).strict())
    .mutation(async ({ ctx, input }) => createLegacyVenueContract(ctx.user.id, input)),

  uploadPdf: protectedProcedure
    .input(z.object({ venueContractId, fileData: pdfBase64, fileName: pdfFileName, mimeType: z.literal("application/pdf") }).strict())
    .mutation(async ({ ctx, input }) => uploadLegacyVenueContractPdf(input.venueContractId, ctx.user.id, async contract => {
      const buffer = decodePdf(input.fileData);
      const randomSuffix = randomBytes(8).toString("hex");
      const fileKey = `venue-contracts/${contract.venueId}/${input.fileName}-${randomSuffix}`;
      const { url } = await storagePut(fileKey, buffer, input.mimeType);
      return url;
    })),

  send: protectedProcedure
    .input(z.object({ venueContractId }).strict())
    .mutation(async ({ ctx, input }) => {
      const value = await sendLegacyVenueContract(input.venueContractId, ctx.user.id);
      await notifySent(value, trustedCheckoutOrigin(undefined, ctx.req?.headers?.origin));
      return value.contract;
    }),

  sign: protectedProcedure
    .input(signInput)
    .mutation(async ({ ctx, input }) => {
      const ipAddress = (ctx.req?.headers?.["x-forwarded-for"] as string)?.split(",")[0]?.trim() || ctx.req?.socket?.remoteAddress || "unknown";
      const value = await signLegacyVenueContract(input.venueContractId, ctx.user.id, { ...input, ipAddress });
      if (value.expired) throw new TRPCError({ code: "BAD_REQUEST", message: "This contract has expired and can no longer be signed" });
      await notifySigned(value, trustedCheckoutOrigin(undefined, ctx.req?.headers?.origin));
      return { success: true, signatureId: value.signatureId, contractStatus: value.contractStatus, signerRole: value.signerRole };
    }),

  markViewed: protectedProcedure
    .input(z.object({ venueContractId }).strict())
    .mutation(async ({ ctx, input }) => markLegacyVenueContractViewed(input.venueContractId, ctx.user.id)),

  getForBooking: protectedProcedure
    .input(z.object({ bookingId }).strict())
    .query(async ({ ctx, input }) => {
      const booking = await db.getBookingById(input.bookingId);
      if (!booking) throw new TRPCError({ code: "NOT_FOUND", message: "Booking not found" });
      const parties = await readParties(booking);
      const isArtist = Number(parties.artist?.userId) === ctx.user.id;
      const isVenue = Number(parties.booker?.userId) === ctx.user.id;
      const isAdmin = ctx.user.role === "admin";
      if (!isArtist && !isVenue && !isAdmin) throw new TRPCError({ code: "FORBIDDEN", message: "Not authorized to view these contracts" });
      const contracts = await db.getVenueContractsByBookingId(input.bookingId);
      return Promise.all(contracts.filter(contract => contractMatchesBooking(contract, booking)).map(contract => enrich(contract, parties)));
    }),

  getMyContracts: protectedProcedure.query(async ({ ctx }) => {
    // SQL candidate selection excludes client IDs from venue-profile joins. Revalidate before enrichment.
    const candidates = await getMyVenueContractCandidates(ctx.user.id);
    const enriched = [];
    for (const contract of candidates) {
      const booking = await db.getBookingById(contract.bookingId);
      if (!booking || !contractMatchesBooking(contract, booking)) continue;
      const parties = await readParties(booking);
      if (Number(parties.artist?.userId) !== ctx.user.id && Number(parties.booker?.userId) !== ctx.user.id) continue;
      const item = await enrich(contract, parties);
      // Preserve the dashboard response; do not add raw signature data or contractData to this listing.
      const { contractData: _data, expiresAt: _expiry, venueId: _venue, artistId: _artist, ...summary } = item;
      enriched.push({ ...summary, eventDate: booking.eventDate || null, eventDetails: booking.eventDetails || null,
        totalFee: booking.totalFee || null, bookingStatus: booking.status || null });
    }
    enriched.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    return enriched;
  }),

  update: protectedProcedure
    .input(z.object({ venueContractId, title: contractTitle.optional(), description: contractDescription.nullable().optional(),
      contractData: contractData.optional(), expiresAt: contractExpiry.nullable().optional(),
    }).strict())
    .mutation(async ({ ctx, input }) => {
      const { venueContractId: id, ...patch } = input;
      return updateLegacyVenueContract(id, ctx.user.id, patch);
    }),

  delete: protectedProcedure
    .input(z.object({ venueContractId }).strict())
    .mutation(async ({ ctx, input }) => deleteLegacyVenueContract(input.venueContractId, ctx.user.id)),

  decline: protectedProcedure
    .input(z.object({ venueContractId }).strict())
    .mutation(async ({ ctx, input }) => {
      const { contract, artist: artistProfile, booker } = await declineLegacyVenueContract(input.venueContractId, ctx.user.id);
      const venueProfile: Record<string, any> = { ...booker, organizationName: bookerName(booker) };
      notif.notifyVenueContractDeclined({ venueUserId: Number(venueProfile.userId), artistName: artistProfile.artistName || artistProfile.name || "Artist",
        contractTitle: contract.title, bookingId: contract.bookingId }).catch(() => {});
      try {
        if (venueProfile.email) await sendEmail({ to: venueProfile.email,
          subject: `Contract Declined: ${contract.title}`.replace(/[\r\n]/g, " "),
          html: `<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
            <h1>Contract Declined</h1>
            <p>Hi ${escapeFanEmailHtml(venueProfile.organizationName)},</p>
            <p><strong>${escapeFanEmailHtml(artistProfile.artistName)}</strong> has declined your venue agreement: <strong>"${escapeFanEmailHtml(contract.title)}"</strong>.</p>
            <p>You may want to reach out to discuss terms or send a revised contract.</p>
            <a href="${trustedCheckoutOrigin(undefined, ctx.req?.headers?.origin)}/booking/${contract.bookingId}">View Booking</a>
          </div>` });
      } catch { console.error("[VenueContract] Decline email delivery failed"); }
      return { success: true };
    }),
});
