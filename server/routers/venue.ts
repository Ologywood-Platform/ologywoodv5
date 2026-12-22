import { scheduleDateSchema, scheduleTimezoneSchema } from '../../shared/schedule';
import { setVenueScheduledDates, setVenueScheduledRecurringBlock } from '../services/bookingScheduleService';
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { randomUUID } from "node:crypto";
import { transaction } from "../messaging/store";
import { ensureMailbox } from "../messaging/auth";
import { createRequest } from "../messaging/requests";
import { publicProcedure, protectedProcedure, router } from "../_core/trpc";
import * as db from "../db";
import { getDb, getPool } from "../db";
import { storagePut } from "../storage";
import { sendVenueVerificationEmail, sendVenueVerificationConfirmationEmail, sendEmail } from "../email";
import * as notif from "../services/notificationService";
import { venueProfileViews, bookings } from "../../drizzle/schema";
import { eq, and, gte, sql, desc } from "drizzle-orm";
import { escapeFanEmailHtml as escapeHtml } from '../services/fanEmailFormatting';
import { safePublicFetch, validatePublicHttpUrl, PublicFetchError } from '../services/safePublicFetch';
import { reserveVenueVerificationEmailBudget } from '../services/performanceVerificationEmailBudget';
import { uploadBoundedProfilePhoto } from '../services/profilePhotoSecurity';
import { trackBoundedVenueProfileView } from '../services/profileViewSecurity';
import { limitAuthVerification } from '../services/authLifecycleLimits';
import { getRequestClientIp } from '../utils/clientIp';

const venueProfileId = z.number().int().safe().positive();
const venueLimit = z.number().int().min(1).max(100);
const venueOffset = z.number().int().min(0).max(1_000_000);
const boundedVenueText = z.string().trim().max(500);
const boundedVenueBio = z.string().trim().max(10_000);
const venueImageMime = z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const venueImageData = z.string().min(1).max(15_000_000);
const venueImageFileName = z.string().trim().min(1).max(255).regex(/^[^/\\]+$/, 'Invalid image filename');
const venuePhotoId = z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9-]+$/, 'Invalid photo ID');
const timeValue = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must use HH:MM');
const operatingDay = z.object({ open: timeValue, close: timeValue, closed: z.boolean() }).strict();
const operatingHours = z.object({
  monday: operatingDay, tuesday: operatingDay, wednesday: operatingDay,
  thursday: operatingDay, friday: operatingDay, saturday: operatingDay, sunday: operatingDay,
}).strict();
const amenities = z.record(z.string().trim().min(1).max(80), z.boolean()).refine((value) => Object.keys(value).length <= 100, 'Too many amenities');
const httpUrl = z.string().trim().url().max(2_000).refine((value) => {
  try { validatePublicHttpUrl(value); return true; } catch { return false; }
}, 'URL must use HTTP(S), without credentials, and point to a public host');
const calendarDate = scheduleDateSchema;
const publicCalendarUrl = httpUrl.refine((value) => {
  try { validatePublicHttpUrl(value); return true; } catch { return false; }
}, 'Calendar URL must point to a public host');
const MAX_CALENDAR_BYTES = 1024 * 1024;
const MAX_CALENDAR_EVENTS = 500;

function venueErrorKind(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

function decodeVenueImage(fileData: string, mimeType: z.infer<typeof venueImageMime>) {
  const dataUrlMatch = fileData.match(/^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (dataUrlMatch && dataUrlMatch[1].toLowerCase() !== mimeType) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Image MIME type does not match the data URL.' });
  }
  const base64Data = dataUrlMatch ? dataUrlMatch[2].replace(/\s/g, '') : fileData.replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64Data) || base64Data.length % 4 === 1) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid base64 image data.' });
  }
  const buffer = Buffer.from(base64Data, 'base64');
  if (buffer.length < 1 || buffer.length > 10_000_000) {
    throw new TRPCError({ code: 'PAYLOAD_TOO_LARGE', message: 'Venue image must be between 1 byte and 10 MB.' });
  }
  const extension = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' } as const)[mimeType];
  return { buffer, extension };
}

// Helper to check if user is a venue
const venueProcedure = protectedProcedure.use(async ({ ctx, next }) => {
  if (ctx.user.role !== 'venue' && ctx.user.role !== 'admin') {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Venue access required' });
  }
  return next({ ctx });
});

export const venueRouter = router({
  /**
   * Search venues with filters (public)
   */
  search: publicProcedure
    .input(
      z.object({
        location: boundedVenueText.optional(),
        searchQuery: boundedVenueText.optional(),
        venueType: boundedVenueText.optional(),
        minCapacity: z.number().int().min(0).max(2_000_000).optional(),
        maxCapacity: z.number().int().min(0).max(2_000_000).optional(),
        limit: venueLimit.default(20),
        offset: venueOffset.default(0),
      }).strict().refine((value) => value.minCapacity === undefined || value.maxCapacity === undefined || value.minCapacity <= value.maxCapacity, 'Minimum capacity cannot exceed maximum capacity')
    )
    .query(async ({ input }) => {
      try {
        const venues = await db.searchVenues({
          query: input.searchQuery,
          location: input.location,
          capacity: input.minCapacity,
          amenities: undefined,
          venueType: input.venueType,
          maxCapacity: input.maxCapacity,
        });
        return venues;
      } catch (error) {
        console.error('[Venue] Search error:', venueErrorKind(error));
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to search venues',
        });
      }
    }),

  /**
   * Get venue types (public)
   */
  getVenueTypes: publicProcedure.query(async () => {
    return [
      'Arena / Stadium',
      'Banquet Hall',
      'Bar / Lounge',
      'Church / Place of Worship',
      'Community Center',
      'Concert Hall',
      'Event Space',
      'Hotel Ballroom',
      'Nightclub',
      'Outdoor Amphitheater',
      'Private Estate',
      'Restaurant',
      'Rooftop',
      'Theater',
      'Warehouse',
      'Other',
    ];
  }),

  /**
   * Get current venue's profile (venue only)
   */
  getMyProfile: venueProcedure.query(async ({ ctx }) => {
    try {
      const profile = await db.getVenueProfileByUserId(ctx.user.id);
      return profile ?? null;
    } catch (error) {
      console.error('[Venue] Get profile error:', venueErrorKind(error));
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to fetch venue profile',
      });
    }
  }),

  /**
   * Get venue profile by ID (public)
   */
  getById: publicProcedure
    .input(z.object({ id: venueProfileId }).strict())
    .query(async ({ input }) => {
      try {
        const profile = await db.getVenueProfileById(input.id);
        return profile;
      } catch (error) {
        console.error('[Venue] Get by ID error:', venueErrorKind(error));
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to fetch venue profile',
        });
      }
    }),

  /**
   * Get venue profile by slug (public)
   */
  getBySlug: publicProcedure
    .input(z.object({ slug: z.string().trim().min(1).max(255).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*-?$/i, 'Invalid venue slug') }).strict())
    .query(async ({ input }) => {
      try {
        const database = await getDb();
        if (!database) return null;
        const { venueProfiles } = await import('../../drizzle/schema');
        const allVenues = await database
          .select()
          .from(venueProfiles);
        const slug = input.slug.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
        const found = allVenues.find((v: any) => {
          const vSlug = v.organizationName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').substring(0, 60);
          return vSlug.replace(/-+$/, '') === slug;
        });
        return found || null;
      } catch (error) {
      console.error('[Venue] Get by slug error:', venueErrorKind(error));
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to fetch venue profile by slug',
        });
      }
    }),

  /**
   * Create venue profile (venue only)
   */
  createProfile: venueProcedure
    .input(
      z.object({
        organizationName: z.string().trim().min(1, 'Organization name is required').max(200),
        contactName: boundedVenueText.optional(),
        contactPhone: z.string().trim().max(40).optional(),
        location: boundedVenueText.optional(),
        city: boundedVenueText.optional(),
        state: boundedVenueText.max(100).optional(),
        country: z.string().trim().length(2).regex(/^[A-Za-z]{2}$/).optional(),
        bio: boundedVenueBio.optional(),
        venueType: boundedVenueText.max(100).optional(),
        capacity: z.number().int().safe().positive().max(2_000_000).optional(),
        email: z.string().trim().email().max(320).optional(),
        amenities: amenities.optional(),
        operatingHours: operatingHours.optional(),
      }).strict()
    )
    .mutation(async ({ ctx, input }) => {
      try {
        // Block profile creation if email is not verified
        if (!ctx.user.emailVerified) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: 'Please verify your email address before creating a profile. Check your inbox for the verification link.',
          });
        }
        // Check if profile already exists
        const existing = await db.getVenueProfileByUserId(ctx.user.id);
        if (existing) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Venue profile already exists',
          });
        }

        // Build display location from structured fields
        const locationDisplay = [input.city, input.state].filter(Boolean).join(', ') || input.location || null;

        await db.createVenueProfile({
          userId: ctx.user.id,
          organizationName: input.organizationName,
          contactName: input.contactName || null,
          contactPhone: input.contactPhone || null,
          location: locationDisplay,
          city: input.city || null,
          state: input.state || null,
          country: input.country || 'US',
          bio: input.bio || null,
          venueType: input.venueType || null,
          capacity: input.capacity || null,
          email: input.email || null,
          amenities: input.amenities || null,
          operatingHours: input.operatingHours || null,
        } as any);

        const profile = await db.getVenueProfileByUserId(ctx.user.id);
        return { success: true, profile };
      } catch (error) {
        console.error('[Venue] Create profile error:', venueErrorKind(error));
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to create venue profile',
        });
      }
    }),

  /**
   * Update venue profile (venue only)
   */
  updateProfile: venueProcedure
    .input(
      z.object({
        organizationName: z.string().trim().min(1).max(200).optional(),
        contactName: boundedVenueText.optional(),
        contactPhone: z.string().trim().max(40).optional(),
        location: boundedVenueText.optional(),
        city: boundedVenueText.optional().nullable(),
        state: boundedVenueText.max(100).optional().nullable(),
        country: z.string().trim().length(2).regex(/^[A-Za-z]{2}$/).optional().nullable(),
        bio: boundedVenueBio.optional(),
        profilePhotoUrl: httpUrl.optional(),
        venueType: boundedVenueText.max(100).optional(),
        capacity: z.number().int().safe().positive().max(2_000_000).optional().nullable(),
        email: z.string().trim().email().max(320).optional().nullable(),
        amenities: amenities.optional().nullable(),
        operatingHours: operatingHours.optional().nullable(),
      }).strict()
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const profile = await db.getVenueProfileByUserId(ctx.user.id);
        if (!profile) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: 'Venue profile not found',
          });
        }

        await db.updateVenueProfile(profile.id, input as any);
        const updated = await db.getVenueProfileByUserId(ctx.user.id);
        return { success: true, profile: updated };
      } catch (error) {
        console.error('[Venue] Update profile error:', venueErrorKind(error));
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to update venue profile',
        });
      }
    }),

  /**
   * Upload venue profile photo (venue only)
   */
  uploadProfilePhoto: venueProcedure
    .input(
      z.object({
        fileData: venueImageData,
        fileName: venueImageFileName,
        mimeType: venueImageMime,
      }).strict()
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const profile = await db.getVenueProfileByUserId(ctx.user.id);
        if (!profile) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: 'Venue profile not found',
          });
        }

        const { url } = await uploadBoundedProfilePhoto(input, ctx.user.id, 'venue');

        // Save the photo URL to the venue profile
        await db.updateVenueProfile(profile.id, { profilePhotoUrl: url });

        return { url, success: true };
      } catch (error) {
        console.error('[Venue] Upload photo error:', venueErrorKind(error));
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to upload profile photo',
        });
      }
    }),

  /**
   * Upload a gallery photo (venue only)
   * Stores photos in the mediaGallery JSON field as an array of { url, caption, uploadedAt }
   */
  uploadGalleryPhoto: venueProcedure
    .input(
      z.object({
        fileData: venueImageData,
        fileName: venueImageFileName,
        mimeType: venueImageMime,
        caption: z.string().trim().max(500).optional(),
      }).strict()
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const profile = await db.getVenueProfileByUserId(ctx.user.id);
        if (!profile) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Venue profile not found' });
        }

        // Limit to 20 gallery photos
        const currentGallery = (profile.mediaGallery as any)?.photos || [];
        if (currentGallery.length >= 20) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Maximum 20 gallery photos allowed' });
        }

        const { buffer, extension: fileExtension } = decodeVenueImage(input.fileData, input.mimeType);

        // Generate unique file key
        const timestamp = Date.now();
        const randomSuffix = Math.random().toString(36).substring(7);
        const fileKey = `venue-gallery/${ctx.user.id}/${timestamp}-${randomSuffix}.${fileExtension}`;

        // Upload to S3
        const { url } = await storagePut(fileKey, buffer, input.mimeType);

        // Add to gallery array
        const newPhoto = {
          id: `${timestamp}-${randomSuffix}`,
          url,
          caption: input.caption || '',
          uploadedAt: new Date().toISOString(),
        };
        const updatedPhotos = [...currentGallery, newPhoto];

        await db.updateVenueProfile(profile.id, {
          mediaGallery: { photos: updatedPhotos } as any,
        });

        return { success: true, photo: newPhoto, totalPhotos: updatedPhotos.length };
      } catch (error) {
        console.error('[Venue] Upload gallery photo error:', venueErrorKind(error));
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Failed to upload gallery photo' });
      }
    }),

  /**
   * Delete a gallery photo (venue only)
   */
  deleteGalleryPhoto: venueProcedure
    .input(z.object({ photoId: venuePhotoId }).strict())
    .mutation(async ({ ctx, input }) => {
      try {
        const profile = await db.getVenueProfileByUserId(ctx.user.id);
        if (!profile) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Venue profile not found' });
        }

        const currentGallery = (profile.mediaGallery as any)?.photos || [];
        const updatedPhotos = currentGallery.filter((p: any) => p.id !== input.photoId);

        if (updatedPhotos.length === currentGallery.length) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Photo not found in gallery' });
        }

        await db.updateVenueProfile(profile.id, {
          mediaGallery: { photos: updatedPhotos } as any,
        });

        return { success: true, totalPhotos: updatedPhotos.length };
      } catch (error) {
        console.error('[Venue] Delete gallery photo error:', venueErrorKind(error));
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Failed to delete gallery photo' });
      }
    }),

  /**
   * Update gallery photo caption (venue only)
   */
  updateGalleryCaption: venueProcedure
    .input(z.object({ photoId: venuePhotoId, caption: z.string().trim().max(500) }).strict())
    .mutation(async ({ ctx, input }) => {
      try {
        const profile = await db.getVenueProfileByUserId(ctx.user.id);
        if (!profile) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Venue profile not found' });
        }

        const currentGallery = (profile.mediaGallery as any)?.photos || [];
        const updatedPhotos = currentGallery.map((p: any) =>
          p.id === input.photoId ? { ...p, caption: input.caption } : p
        );

        await db.updateVenueProfile(profile.id, {
          mediaGallery: { photos: updatedPhotos } as any,
        });

        return { success: true };
      } catch (error) {
        console.error('[Venue] Update gallery caption error:', venueErrorKind(error));
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Failed to update caption' });
      }
    }),

  /**
   * Reorder gallery photos (venue only)
   */
  reorderGalleryPhotos: venueProcedure
    .input(z.object({ photoIds: z.array(venuePhotoId).max(20).refine((ids) => new Set(ids).size === ids.length, 'Duplicate photo IDs are not allowed') }).strict())
    .mutation(async ({ ctx, input }) => {
      try {
        const profile = await db.getVenueProfileByUserId(ctx.user.id);
        if (!profile) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Venue profile not found' });
        }

        const currentGallery = (profile.mediaGallery as any)?.photos || [];
        const photoMap = new Map(currentGallery.map((p: any) => [p.id, p]));
        const reordered = input.photoIds
          .map((id: string) => photoMap.get(id))
          .filter(Boolean);

        // Add any photos not in the reorder list at the end
        const reorderedIds = new Set(input.photoIds);
        const remaining = currentGallery.filter((p: any) => !reorderedIds.has(p.id));

        await db.updateVenueProfile(profile.id, {
          mediaGallery: { photos: [...reordered, ...remaining] } as any,
        });

        return { success: true };
      } catch (error) {
        console.error('[Venue] Reorder gallery error:', venueErrorKind(error));
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Failed to reorder gallery' });
      }
    }),

  /**
   * Get gallery photos for a venue (public)
   */
  getGallery: publicProcedure
    .input(z.object({ venueId: venueProfileId }).strict())
    .query(async ({ input }) => {
      try {
        const profile = await db.getVenueProfileById(input.venueId);
        if (!profile) {
          return { photos: [] };
        }
        const photos = (profile.mediaGallery as any)?.photos || [];
        return { photos };
      } catch (error) {
        console.error('[Venue] Get gallery error:', venueErrorKind(error));
        return { photos: [] };
      }
    }),

  /**
   * Send venue email verification (venue only)
   */
  sendVerificationEmail: venueProcedure.mutation(async ({ ctx }) => {
    try {
      const profile = await db.getVenueProfileByUserId(ctx.user.id);
      if (!profile) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Venue profile not found',
        });
      }

      // This action sends only to the current account mailbox. Never resend to
      // an already verified account or an already verified venue profile.
      if (profile.emailVerified === true || ctx.user.emailVerified === true) {
        return { success: true, message: 'Email is already verified' };
      }

      const parsedEmail = z.string().trim().email().max(320).safeParse(ctx.user.email);
      if (!parsedEmail.success) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'User email not found',
        });
      }
      const userEmail = parsedEmail.data;

      await reserveVenueVerificationEmailBudget({
        actorUserId: ctx.user.id,
        recipientEmail: userEmail,
      });

      // Persist account-bound issuance + venue marker before any transport. The
      // canonical page redeems both atomically; the old venue URL has no page.
      const verificationToken = await db.issueVenueEmailVerification(ctx.user.id, profile.id, userEmail);
      const verificationLink = `${
        process.env.FRONTEND_URL || 'http://localhost:3000'
      }/verify-email?token=${encodeURIComponent(verificationToken)}`;

      // Send verification email
      const emailSent = await sendVenueVerificationEmail({
        venueEmail: userEmail,
        venueName: profile.organizationName,
        verificationToken,
        verificationLink,
      });

      if (!emailSent) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to send verification email',
        });
      }

      return { success: true, message: 'Verification email sent' };
    } catch (error) {
      console.error('[Venue] Send verification email error:', error instanceof Error ? error.constructor.name : typeof error);
      if (error instanceof TRPCError) throw error;
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to send verification email',
      });
    }
  }),

  /**
   * Verify venue email with token (public)
   */
  verifyEmail: publicProcedure
    .input(z.object({ token: z.string().trim().min(32).max(512) }).strict())
    .mutation(async ({ input, ctx }) => {
      await limitAuthVerification(getRequestClientIp(ctx.req), input.token);
      try {
        const verified = await db.consumeVenueEmailVerification(input.token);
        if (!verified) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: 'Invalid or expired verification token',
          });
        }

        // Use the address proven inside redemption, not a racing account re-read.
        // Transport failure must not turn committed verification into a failure.
        await sendVenueVerificationConfirmationEmail({
          venueEmail: verified.email,
          venueName: verified.profile.organizationName || 'Venue',
        }).catch(() => console.error('[Venue] Verification confirmation email failed'));

        return { success: true, message: 'Email verified successfully' };
      } catch (error) {
        console.error('[Venue] Verify email error:', venueErrorKind(error));
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to verify email',
        });
      }
    }),

  /** Contact is a consent request, never a placeholder booking or email blast. */
  contactVenue: protectedProcedure
    .input(z.object({venueId:venueProfileId,inquiryType:z.enum(['booking','general','availability','pricing']),subject:z.string().trim().min(1).max(200),message:z.string().trim().min(10).max(2000),preferredDate:calendarDate.optional(),idempotencyKey:z.string().min(8).max(100).regex(/^[A-Za-z0-9:_-]+$/).optional()}).strict())
    .mutation(async({ctx,input})=>{
      const mailbox=await transaction(s=>ensureMailbox(s,ctx.user.id));
      const result=await createRequest(ctx.user.id,{senderMailboxId:mailbox.id,recipient:{profileType:'venue',profileId:input.venueId},purpose:input.inquiryType==='general'?'general':'booking',intro:`${input.subject}\n\n${input.message}`,inquiry:input.preferredDate?{eventDate:input.preferredDate}:undefined,idempotencyKey:input.idempotencyKey??`legacy-${randomUUID()}`},ctx.req.ip||ctx.req.socket?.remoteAddress);
      return {...result,success:true,bookingId:0,message:'Request created; awaiting acceptance'};
    }),

  /**
   * Get blocked dates for the logged-in venue
   */
  getBlockedDates: venueProcedure
    .input(z.object({
      startDate: calendarDate.optional(),
      endDate: calendarDate.optional(),
    }).strict().optional())
    .query(async ({ ctx, input }) => {
      const venueProfile = await db.getVenueProfileByUserId(ctx.user.id);
      if (!venueProfile) throw new TRPCError({ code: 'NOT_FOUND', message: 'Venue profile not found' });
      return db.getVenueBlockedDates(venueProfile.id, input?.startDate, input?.endDate);
    }),

  /**
   * Block one or more dates
   */
  blockDates: venueProcedure
    .input(z.object({
      dates: z.array(scheduleDateSchema).min(1).max(91), // Whole-day blocks
      timezone: scheduleTimezoneSchema.default('UTC'),
      reason: z.string().trim().max(255).optional(),
    }).strict())
    .mutation(async ({ ctx, input }) => {
      const venueProfile = await db.getVenueProfileByUserId(ctx.user.id);
      if (!venueProfile) throw new TRPCError({ code: 'NOT_FOUND', message: 'Venue profile not found' });
      await setVenueScheduledDates(ctx.user.id, venueProfile.id, input.dates, true, input.reason, input.timezone);
      return { success: true, count: input.dates.length };
    }),

  /**
   * Get blocked dates for a venue (public - for venue profile display)
   */
  getBlockedDatesPublic: publicProcedure
    .input(z.object({
      venueId: venueProfileId,
      startDate: calendarDate.optional(),
      endDate: calendarDate.optional(),
    }).strict())
    .query(async ({ input }) => {
      const explicitDates = await db.getVenueBlockedDates(input.venueId, input.startDate, input.endDate);
      const recurringBlocks = await db.getVenueRecurringBlocks(input.venueId);
      // Return explicit dates + recurring day info for public view
      return {
        blockedDates: explicitDates.map(d => d.date),
        recurringBlockedDays: recurringBlocks.map(b => b.dayOfWeek), // 0=Sun, 6=Sat
      };
    }),

  /**
   * Unblock one or more dates
   */
  unblockDates: venueProcedure
    .input(z.object({
      dates: z.array(scheduleDateSchema).min(1).max(91), // Whole-day blocks
      timezone: scheduleTimezoneSchema.default('UTC'),
    }).strict())
    .mutation(async ({ ctx, input }) => {
      const venueProfile = await db.getVenueProfileByUserId(ctx.user.id);
      if (!venueProfile) throw new TRPCError({ code: 'NOT_FOUND', message: 'Venue profile not found' });
      await setVenueScheduledDates(ctx.user.id, venueProfile.id, input.dates, false, undefined, input.timezone);
      return { success: true, count: input.dates.length };
    }),

  // ─── Recurring Blocks ─────────────────────────────────────────────────────

  getRecurringBlocks: venueProcedure
    .query(async ({ ctx }) => {
      const venueProfile = await db.getVenueProfileByUserId(ctx.user.id);
      if (!venueProfile) throw new TRPCError({ code: 'NOT_FOUND', message: 'Venue profile not found' });
      return await db.getVenueRecurringBlocks(venueProfile.id);
    }),

  addRecurringBlock: venueProcedure
    .input(z.object({
      dayOfWeek: z.number().int().min(0).max(6), // 0=Sunday, 6=Saturday
      reason: z.string().trim().max(255).optional(),
    }).strict())
    .mutation(async ({ ctx, input }) => {
      const venueProfile = await db.getVenueProfileByUserId(ctx.user.id);
      if (!venueProfile) throw new TRPCError({ code: 'NOT_FOUND', message: 'Venue profile not found' });
      const block = await setVenueScheduledRecurringBlock(ctx.user.id, venueProfile.id, input.dayOfWeek, true, input.reason);
      return { success: true, block };
    }),

  removeRecurringBlock: venueProcedure
    .input(z.object({
      dayOfWeek: z.number().int().min(0).max(6),
    }).strict())
    .mutation(async ({ ctx, input }) => {
      const venueProfile = await db.getVenueProfileByUserId(ctx.user.id);
      if (!venueProfile) throw new TRPCError({ code: 'NOT_FOUND', message: 'Venue profile not found' });
      await setVenueScheduledRecurringBlock(ctx.user.id, venueProfile.id, input.dayOfWeek, false);
      return { success: true };
    }),

  getRecurringBlocksPublic: publicProcedure
    .input(z.object({ venueId: venueProfileId }).strict())
    .query(async ({ input }) => {
      return await db.getVenueRecurringBlocks(input.venueId);
    }),

  /**
   * Import events from a Google Calendar iCal URL as blocked dates
   */
  importCalendarBlocked: venueProcedure
    .input(z.object({
      icalUrl: publicCalendarUrl,
    }).strict())
    .mutation(async ({ ctx, input }) => {
      const venueProfile = await db.getVenueProfileByUserId(ctx.user.id);
      if (!venueProfile) throw new TRPCError({ code: 'NOT_FOUND', message: 'Venue profile not found' });

      // Validate every DNS address, pin the connection, refuse redirects and bound
      // actual streamed bytes + total DNS/connect/header/body time before parsing.
      let icalText: string;
      try {
        const { body } = await safePublicFetch(input.icalUrl, {
          maxBytes: MAX_CALENDAR_BYTES,
          timeoutMs: 10_000,
          accept: 'text/calendar, text/plain;q=0.9',
        });
        icalText = body.toString('utf8');
      } catch (error) {
        if (error instanceof PublicFetchError && error.code === 'TOO_LARGE') {
          throw new TRPCError({ code: 'PAYLOAD_TOO_LARGE', message: 'Calendar feed exceeds the 1 MB import limit.' });
        }
        if (error instanceof PublicFetchError && error.code === 'TIMEOUT') {
          throw new TRPCError({ code: 'TIMEOUT', message: 'Calendar fetch timed out. Please use a responsive public iCal feed.' });
        }
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Could not fetch calendar URL. Use a direct public HTTP(S) iCal link without redirects or credentials.' });
      }
      if (!/^BEGIN:VCALENDAR\s*$/m.test(icalText) || !/^END:VCALENDAR\s*$/m.test(icalText)) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'The URL did not return a valid iCal calendar.' });
      }

      // Reject oversized event sets (including past/invalid events) before any
      // scheduling writes. The byte ceiling also bounds split/regex allocations.
      const events: { summary: string; startDate: string }[] = [];
      const veventBlocks = icalText.split(/^BEGIN:VEVENT\s*$/m);
      if (veventBlocks.length - 1 > MAX_CALENDAR_EVENTS) {
        throw new TRPCError({ code: 'PAYLOAD_TOO_LARGE', message: 'Calendar feed exceeds the 500-event import limit.' });
      }
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const maxDate = new Date(today);
      maxDate.setDate(maxDate.getDate() + 90);

      for (let i = 1; i < veventBlocks.length; i++) {
        const block = veventBlocks[i];
        const endIdx = block.search(/^END:VEVENT\s*$/m);
        if (endIdx < 0) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Calendar contains an incomplete event.' });
        const content = block.substring(0, endIdx);

        // Extract DTSTART
        const dtStartMatch = content.match(/^DTSTART(?:;[^:\r\n]*)?:(\d{4})(\d{2})(\d{2})(?:T\d{6}Z?)?\s*$/m);
        if (!dtStartMatch) continue;

        const year = parseInt(dtStartMatch[1]);
        const month = parseInt(dtStartMatch[2]);
        const day = parseInt(dtStartMatch[3]);
        const eventDate = new Date(year, month - 1, day);
        if (eventDate.getFullYear() !== year || eventDate.getMonth() !== month - 1 || eventDate.getDate() !== day) continue;

        // Only import future events (next 90 days)
        if (eventDate < today || eventDate > maxDate) continue;

        // Extract SUMMARY
        const summaryMatch = content.match(/^SUMMARY:([^\r\n]+)/m);
        const summary = summaryMatch ? summaryMatch[1].trim().replace(/\\n/g, ' ').replace(/\\,/g, ',').slice(0, 245) : 'External event';

        const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        events.push({ summary, startDate: dateStr });
      }

      if (events.length === 0) {
        return { success: true, imported: 0, message: 'No upcoming events found in the calendar feed.' };
      }

      // Block the dates with the event summary as reason
      const datesToBlock = events.map(e => e.startDate);
      const uniqueDates = [...new Set(datesToBlock)];
      const reasons = events.reduce((acc, e) => {
        acc[e.startDate] = e.summary;
        return acc;
      }, {} as Record<string, string>);

      // Preserve existing commitments; report imported dates accurately when a closure conflicts.
      let imported = 0;
      for (const date of uniqueDates) {
        try {
          await setVenueScheduledDates(ctx.user.id, venueProfile.id, [date], true, `Calendar: ${reasons[date]}`.slice(0,255));
          imported++;
        } catch {
          // Skip duplicates silently
        }
      }

      return { success: true, imported, skipped: uniqueDates.length-imported, message: `Imported ${imported} dates as blocked. Existing commitments were not overridden.` };
    }),

  /**
   * Track a venue profile view (public)
   */
  trackProfileView: publicProcedure
    .input(z.object({ venueId: venueProfileId }).strict())
    .mutation(async ({ ctx, input }) => {
      return trackBoundedVenueProfileView(input.venueId, ctx.req, ctx.user?.id);
    }),

  /**
   * Get booking funnel metrics for a venue
   * Tracks: profile views → booking requests → confirmed bookings
   */
  getBookingFunnel: venueProcedure
    .input(z.object({
      days: z.enum(['7', '30', '90']).default('30'),
    }).strict().optional())
    .query(async ({ ctx, input }) => {
      const database = await getDb();
      if (!database) {
        return { profileViews: 0, bookingRequests: 0, confirmedBookings: 0, completedBookings: 0, conversionRates: { viewToRequest: 0, requestToConfirmed: 0, overall: 0 } };
      }

      const venueProfile = await db.getVenueProfileByUserId(ctx.user.id);
      if (!venueProfile) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Venue profile not found' });
      }

      const days = parseInt(input?.days || '30');
      const startDate = new Date();
      startDate.setDate(startDate.getDate() - days);

      // Profile views in period
      const viewsResult = await database
        .select({ count: sql<number>`COUNT(*)` })
        .from(venueProfileViews)
        .where(and(
          eq(venueProfileViews.venueId, venueProfile.id),
          gte(venueProfileViews.viewedAt, startDate)
        ));
      const profileViews = viewsResult[0]?.count || 0;

      // Booking requests (all bookings created in period)
      const requestsResult = await database
        .select({ count: sql<number>`COUNT(*)` })
        .from(bookings)
        .where(and(
          eq(bookings.venueId, venueProfile.id),
          sql`COALESCE(${bookings.bookingSource}, '') NOT IN ('client', 'client_booking')`,
          gte(bookings.createdAt, startDate)
        ));
      const bookingRequests = requestsResult[0]?.count || 0;

      // Confirmed bookings in period
      const confirmedResult = await database
        .select({ count: sql<number>`COUNT(*)` })
        .from(bookings)
        .where(and(
          eq(bookings.venueId, venueProfile.id),
          sql`COALESCE(${bookings.bookingSource}, '') NOT IN ('client', 'client_booking')`,
          eq(bookings.status, 'confirmed'),
          gte(bookings.createdAt, startDate)
        ));
      const confirmedBookings = confirmedResult[0]?.count || 0;

      // Completed bookings in period
      const completedResult = await database
        .select({ count: sql<number>`COUNT(*)` })
        .from(bookings)
        .where(and(
          eq(bookings.venueId, venueProfile.id),
          sql`COALESCE(${bookings.bookingSource}, '') NOT IN ('client', 'client_booking')`,
          eq(bookings.status, 'completed'),
          gte(bookings.createdAt, startDate)
        ));
      const completedBookings = completedResult[0]?.count || 0;

      // Calculate conversion rates
      const conversionRates = {
        viewToRequest: profileViews > 0 ? Math.round((bookingRequests / profileViews) * 100) : 0,
        requestToConfirmed: bookingRequests > 0 ? Math.round((confirmedBookings / bookingRequests) * 100) : 0,
        overall: profileViews > 0 ? Math.round((confirmedBookings / profileViews) * 100) : 0,
      };

      return { profileViews, bookingRequests, confirmedBookings, completedBookings, conversionRates };
    }),

  /**
   * Get availability summary for multiple venues (public)
   * Returns whether each venue has open dates in the next 30 days
   */
  getAvailabilitySummary: publicProcedure
    .input(z.object({ venueIds: z.array(venueProfileId).min(1).max(50).refine((ids) => new Set(ids).size === ids.length, 'Duplicate venue IDs are not allowed') }).strict())
    .query(async ({ input }) => {
      await getDb();
      const pool = getPool();
      if (!pool) return {};

      const results: Record<number, { hasOpenDates: boolean; blockedCount: number }> = {};
      const now = new Date();
      const thirtyDaysFromNow = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

      for (const venueId of input.venueIds) {
        try {
          // Count blocked dates in next 30 days
          const [blockedRows] = await pool.query(
            `SELECT COUNT(*) as cnt FROM venue_blocked_dates 
             WHERE venueProfileId = ? AND blockedDate BETWEEN ? AND ?`,
            [venueId, now.toISOString().split('T')[0], thirtyDaysFromNow.toISOString().split('T')[0]]
          );
          const blockedCount = (blockedRows as any)[0]?.cnt || 0;

          // Count confirmed bookings in next 30 days
          const [bookingRows] = await pool.query(
            `SELECT COUNT(*) as cnt FROM bookings 
             WHERE venueId = ? AND COALESCE(bookingSource, '') NOT IN ('client', 'client_booking') AND status = 'confirmed' AND eventDate BETWEEN ? AND ?`,
            [venueId, now.toISOString().split('T')[0], thirtyDaysFromNow.toISOString().split('T')[0]]
          );
          const confirmedCount = (bookingRows as any)[0]?.cnt || 0;

          // Count recurring blocks (days of week that are always blocked)
          const [recurringRows] = await pool.query(
            `SELECT COUNT(*) as cnt FROM venue_recurring_blocks 
             WHERE venueProfileId = ? AND isActive = 1`,
            [venueId]
          );
          const recurringCount = (recurringRows as any)[0]?.cnt || 0;

          // Total days in next 30 = 30, minus blocked + confirmed + (recurring * ~4 weeks)
          const totalBlocked = blockedCount + confirmedCount + (recurringCount * 4);
          results[venueId] = { hasOpenDates: totalBlocked < 25, blockedCount: totalBlocked };
        } catch {
          results[venueId] = { hasOpenDates: true, blockedCount: 0 };
        }
      }

      return results;
    }),

  /**
   * Get featured venues for homepage (public)
   * Returns top venues by review count and rating
   */
  getFeatured: publicProcedure
    .input(z.object({ limit: z.number().int().min(1).max(50).default(8) }).strict().optional().default({ limit: 8 }))
    .query(async ({ input }) => {
      const database = await getDb();
      if (!database) return [];

      try {
        const pool = getPool();
        if (!pool) return [];
        const [venues] = await pool.query(
          `SELECT * FROM venue_profiles 
           WHERE organizationName IS NOT NULL AND organizationName != ''
           ORDER BY reviewCount DESC, averageRating DESC, createdAt DESC
           LIMIT ?`,
          [input.limit]
        );

        return (venues as any[]).map(v => ({
          id: v.id,
          userId: v.userId,
          organizationName: v.organizationName,
          location: v.location,
          venueType: v.venueType,
          capacity: v.capacity,
          profilePhotoUrl: v.profilePhotoUrl,
          averageRating: v.averageRating,
          reviewCount: v.reviewCount,
        }));
      } catch (error) {
        console.error('[Venue] getFeatured error:', venueErrorKind(error));
        return [];
      }
    }),

  /**
   * Get the venue's iCal calendar feed URL for subscribing in external calendar apps
   */
  getCalendarFeedUrl: venueProcedure.query(async ({ ctx }) => {
    const venueProfile = await db.getVenueProfileByUserId(ctx.user.id);
    if (!venueProfile) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Venue profile not found' });
    }
    const crypto = await import('crypto');
    const JWT_SECRET = process.env.JWT_SECRET || 'fallback-secret';
    const token = crypto
      .createHmac('sha256', JWT_SECRET)
      .update(`venue-calendar-feed-${venueProfile.id}`)
      .digest('hex')
      .substring(0, 32);
    const baseUrl = process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`;
    return {
      feedUrl: `${baseUrl}/api/calendar/venue/${venueProfile.id}/events.ics?token=${token}`,
      venueId: venueProfile.id,
      token,
    };
  }),
});
