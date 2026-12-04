import { deferredStripe } from '../services/deferredStripe';
import { getDefaultStripeApiKey } from '../services/stripeWebhookMode';
/**
 * Release Router — White Label Release feature
 * tRPC endpoints for managing single-track releases.
 * Gated behind paid subscription tiers (Starter: 2 active, Professional: unlimited).
 */

import { router, protectedProcedure, publicProcedure } from "../_core/trpc";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import * as db from "../db";
import * as email from "../email";
import { hasFeatureAccess, canCreateRelease, getUserSubscription, PRICING_TIERS, type PricingTier } from "../services/pricingTierService";
import { sendArtistUpdate } from "../services/artistUpdateService";
import { storageGet } from "../storage";
import Stripe from "stripe";
import { getEmailLogoImage } from "../../shared/emailBranding";
import {
  aiDisclosureInputShape,
  EMPTY_AI_DISCLOSURE_DB,
  normalizeAiDisclosure,
} from "../services/aiReleaseDisclosure";
import { selectUniquePlayablePurchases } from "../services/myOlogyReleaseLibrary";
import {
  getMusicReleaseDescriptionForEditForUser,
  updateMusicReleaseDescriptionForUser,
} from "../services/musicReleaseDescriptionService";
import { getPublicMusicSingle, PublicMusicReleaseUnavailableError } from "../services/musicReleasePublicService";
import { escapeFanEmailHtml, safeFanEmailHref, sanitizeFanEmailSubject } from "../services/fanEmailFormatting";
import { trustedCheckoutOrigin } from "../services/trustedOrigin";
import { captureCheckoutFanEmailBestEffort } from "../services/purchaseFulfillmentSafety";
import { commitReleasePurchase } from "../services/releasePurchaseFulfillmentService";
import { getStripeClientForWebhookMode } from "../services/stripeWebhookMode";

const stripe = deferredStripe(() => new Stripe(getDefaultStripeApiKey(), {
  apiVersion: "2025-12-15.clover",
}));

function parsePositiveMetadataId(value: string | undefined): number | null {
  if (!value || !/^[1-9]\d*$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

// Helper to resolve S3 keys to presigned URLs for a release
async function withUrls(release: any) {
  const result = { ...release, coverArtUrl: null as string | null, previewUrl: null as string | null, audioUrl: null as string | null };
  try {
    if (release.coverArtKey) {
      const { url } = await storageGet(release.coverArtKey);
      result.coverArtUrl = url;
    }
    if (release.previewFileKey) {
      const { url } = await storageGet(release.previewFileKey);
      result.previewUrl = url;
    }
    if (release.audioFileKey) {
      const { url } = await storageGet(release.audioFileKey);
      result.audioUrl = url;
    }
  } catch (error) {
    console.error("[Release] Failed to resolve S3 URLs", { kind: error instanceof Error ? error.name : 'UnknownError' });
  }
  return result;
}

async function publicReleaseView(release: any) {
  const { audioFileKey, previewFileKey, audioUrl, previewUrl, ...metadata } = release;
  let coverArtUrl: string | null = null;
  if (release.coverArtKey) {
    try {
      coverArtUrl = (await storageGet(release.coverArtKey)).url;
    } catch (error) {
      console.error('[Release] Failed to resolve public cover art', { kind: error instanceof Error ? error.name : 'UnknownError' });
    }
  }
  return { ...metadata, audioFileKey: null, previewFileKey: null, audioUrl: null, previewUrl: null,
    hasPreview: Boolean(previewFileKey || audioFileKey), coverArtUrl };
}

// Helper to check if user is an artist
const artistProcedure = protectedProcedure.use(async ({ ctx, next }) => {
  if (ctx.user.role !== "artist" && ctx.user.role !== "admin") {
    throw new TRPCError({ code: "FORBIDDEN", message: "Artist access required" });
  }
  return next({ ctx });
});

export const releaseRouter = router({
  /** Public-only single page, including for a signed-in owner; never returns paid media. */
  getPublicSingle: publicProcedure
    .input(z.object({ id: z.number().int().safe().positive() }).strict())
    .query(async ({ input }) => {
      try {
        const release = await getPublicMusicSingle(input.id);
        if (!release) throw new TRPCError({ code: 'NOT_FOUND', message: 'Release not found' });
        return release;
      } catch (error) {
        if (error instanceof PublicMusicReleaseUnavailableError) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Release temporarily unavailable' });
        throw error;
      }
    }),

  /** Minimal, ownership-scoped description state for the post-release editor. */
  getDescriptionForEdit: artistProcedure
    .input(z.object({ id: z.number().int().safe().positive() }).strict())
    .query(async ({ ctx, input }) => {
      return getMusicReleaseDescriptionForEditForUser(ctx.user.id, input.id);
    }),

  /** Description-only optimistic update; all release commerce/media fields are excluded. */
  updateDescription: artistProcedure
    .input(z.object({
      id: z.number().int().safe().positive(),
      description: z.string().max(2000),
      expectedDescription: z.string().max(2000).nullable(),
    }).strict())
    .mutation(async ({ ctx, input }) => {
      return updateMusicReleaseDescriptionForUser(ctx.user.id, input);
    }),

  /**
   * Check if artist can create a new release (tier gating).
   */
  canCreate: artistProcedure.query(async ({ ctx }) => {
    const hasAccess = await hasFeatureAccess(ctx.user.id, "whiteLabel");
    if (!hasAccess) {
      return {
        allowed: false,
        hasAccess: false,
        message: "Upgrade to Starter or Professional to sell music through White Label Release.",
        maxAllowed: 0,
        currentCount: 0,
      };
    }

    const profile = await db.getArtistProfileByUserId(ctx.user.id);
    if (!profile) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Artist profile not found" });
    }

    const activeCount = await db.getActiveReleaseCount(profile.id);
    const result = await canCreateRelease(ctx.user.id, activeCount);
    return { ...result, hasAccess: true };
  }),

  /**
   * Create a new release (draft).
   */
  create: artistProcedure
    .input(
      z.object({
        title: z.string().min(1, "Title is required").max(255),
        description: z.string().max(2000).optional(),
        genre: z.string().max(100).optional(),
        audioFileKey: z.string().trim().min(1, "Audio file is required").max(1024),
        previewFileKey: z.string().trim().max(1024).optional(),
        coverArtKey: z.string().trim().min(1, "Cover art is required").max(1024),
        durationSeconds: z.number().int().nonnegative().max(3_600).default(0),
        fileFormat: z.string().trim().max(10),
        fileSizeBytes: z.number().int().nonnegative().max(500_000_000).default(0),
        priceInCents: z.number().int().min(50, "Minimum price is $0.50").max(10_000_000),
        currency: z.string().trim().length(3).regex(/^[A-Za-z]{3}$/).default("usd"),
        allowPayWhatYouWant: z.boolean().default(false),
        rightsCertified: z.boolean(),
        rightsCertifiedAt: z.string().trim().max(100).optional(),
        ...aiDisclosureInputShape,
      }).strict()
    )
    .mutation(async ({ ctx, input }) => {
      // Verify artist profile
      const profile = await db.getArtistProfileByUserId(ctx.user.id);
      if (!profile) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Artist profile not found" });
      }

      // Check tier access
      const hasAccess = await hasFeatureAccess(ctx.user.id, "whiteLabel");
      if (!hasAccess) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Upgrade to Starter or Professional to create releases.",
        });
      }

      // Check release limit
      const activeCount = await db.getActiveReleaseCount(profile.id);
      const canCreate = await canCreateRelease(ctx.user.id, activeCount);
      if (!canCreate.allowed) {
        throw new TRPCError({ code: "FORBIDDEN", message: canCreate.reason });
      }

      // Verify rights certification
      if (!input.rightsCertified) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "You must certify that you own the rights to this music.",
        });
      }

      // Check pay-what-you-want is only for Professional tier
      if (input.allowPayWhatYouWant) {
        const hasAdvanced = await hasFeatureAccess(ctx.user.id, "whiteLabelAdvanced");
        if (!hasAdvanced) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Pay-what-you-want pricing is available on the Professional plan.",
          });
        }
      }

      const aiDisclosure = normalizeAiDisclosure(input) ?? EMPTY_AI_DISCLOSURE_DB;
      const release = await db.createRelease({
        artistId: profile.id,
        title: input.title,
        description: input.description || null,
        genre: input.genre || null,
        audioFileKey: input.audioFileKey,
        previewFileKey: input.previewFileKey || null,
        coverArtKey: input.coverArtKey,
        durationSeconds: input.durationSeconds,
        fileFormat: input.fileFormat,
        fileSizeBytes: input.fileSizeBytes,
        priceInCents: input.priceInCents,
        currency: input.currency,
        allowPayWhatYouWant: input.allowPayWhatYouWant,
        rightsCertified: true,
        rightsCertifiedAt: new Date(),
        ...aiDisclosure,
        status: "draft",
      });

      return release;
    }),

  /**
   * Update a draft release.
   */
  update: artistProcedure
    .input(
      z.object({
        id: z.number().int().safe().positive(),
        title: z.string().trim().min(1).max(255).optional(),
        description: z.string().max(2000).optional(),
        genre: z.string().trim().max(100).optional(),
        audioFileKey: z.string().trim().min(1).max(1024).optional(),
        previewFileKey: z.string().trim().max(1024).optional(),
        coverArtKey: z.string().trim().min(1).max(1024).optional(),
        durationSeconds: z.number().int().positive().max(3_600).optional(),
        fileFormat: z.string().trim().max(10).optional(),
        fileSizeBytes: z.number().int().positive().max(500_000_000).optional(),
        priceInCents: z.number().int().min(50).max(10_000_000).optional(),
        allowPayWhatYouWant: z.boolean().optional(),
        ...aiDisclosureInputShape,
      }).strict()
    )
    .mutation(async ({ ctx, input }) => {
      const profile = await db.getArtistProfileByUserId(ctx.user.id);
      if (!profile) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Artist profile not found" });
      }

      const release = await db.getReleaseById(input.id);
      if (!release || release.artistId !== profile.id) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Release not found" });
      }

      if (release.status !== "draft" && release.status !== "archived") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Only draft or archived releases can be edited. Unpublish first to make changes.",
        });
      }

      // Check pay-what-you-want tier gating
      if (input.allowPayWhatYouWant) {
        const hasAdvanced = await hasFeatureAccess(ctx.user.id, "whiteLabelAdvanced");
        if (!hasAdvanced) {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "Pay-what-you-want pricing is available on the Professional plan.",
          });
        }
      }

      const aiDisclosure = normalizeAiDisclosure(input, release);
      const { id, ...updateData } = input;
      if (aiDisclosure) Object.assign(updateData, aiDisclosure);
      const updated = await db.updateRelease(id, updateData as any);
      return updated;
    }),

  /**
   * Publish a draft release (makes it visible on profile and purchasable).
   */
  publish: artistProcedure
    .input(z.object({ id: z.number().int().safe().positive() }).strict())
    .mutation(async ({ ctx, input }) => {
      const profile = await db.getArtistProfileByUserId(ctx.user.id);
      if (!profile) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Artist profile not found" });
      }

      const release = await db.getReleaseById(input.id);
      if (!release || release.artistId !== profile.id) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Release not found" });
      }

      if (release.status !== "draft" && release.status !== "archived") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Only draft or archived releases can be published.",
        });
      }

      if (!release.rightsCertified) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "You must certify rights before publishing.",
        });
      }

      const updated = await db.updateRelease(input.id, {
        status: "published",
        publishedAt: new Date(),
      });

      // Notify followers about the new release (fire-and-forget)
      try {
        const artistName = profile.artistName || "An artist you follow";
        await sendArtistUpdate(
          ctx.user.id,
          `New Release: ${release.title}`,
          `${artistName} just released a new single "${release.title}"${release.genre ? ` (${release.genre})` : ""}! Check it out on their profile and support their music.\n\nPrice: $${(release.priceInCents / 100).toFixed(2)}`
        );
      } catch (e) {
        // Don't fail the publish if notification fails
        console.error("[Release] Failed to notify followers:", e);
      }

      return updated;
    }),

  /**
   * Unpublish a release (returns to draft, removes from profile).
   */
  unpublish: artistProcedure
    .input(z.object({ id: z.number().int().safe().positive() }).strict())
    .mutation(async ({ ctx, input }) => {
      const profile = await db.getArtistProfileByUserId(ctx.user.id);
      if (!profile) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Artist profile not found" });
      }

      const release = await db.getReleaseById(input.id);
      if (!release || release.artistId !== profile.id) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Release not found" });
      }

      if (release.status !== "published") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Only published releases can be unpublished.",
        });
      }

      const updated = await db.updateRelease(input.id, {
        status: "draft",
        publishedAt: null,
      });

      return updated;
    }),

  /**
   * Archive a release (soft delete — keeps purchase records intact).
   */
  archive: artistProcedure
    .input(z.object({ id: z.number().int().safe().positive() }).strict())
    .mutation(async ({ ctx, input }) => {
      const profile = await db.getArtistProfileByUserId(ctx.user.id);
      if (!profile) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Artist profile not found" });
      }

      const release = await db.getReleaseById(input.id);
      if (!release || release.artistId !== profile.id) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Release not found" });
      }

      const updated = await db.updateRelease(input.id, { status: "archived" });
      return updated;
    }),

  /**
   * Delete a draft release (hard delete — only for drafts with no sales).
   */
  delete: artistProcedure
    .input(z.object({ id: z.number().int().safe().positive() }).strict())
    .mutation(async ({ ctx, input }) => {
      const profile = await db.getArtistProfileByUserId(ctx.user.id);
      if (!profile) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Artist profile not found" });
      }

      const release = await db.getReleaseById(input.id);
      if (!release || release.artistId !== profile.id) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Release not found" });
      }

      if (release.status !== "draft" && release.status !== "archived") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Only draft or archived releases can be deleted.",
        });
      }

      if (release.totalSales > 0) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Cannot delete a release with existing sales. Archive it instead.",
        });
      }

      await db.deleteRelease(input.id);
      return { success: true };
    }),

  /**
   * Get all releases for the current artist (dashboard view).
   */
  getMyReleases: artistProcedure.query(async ({ ctx }) => {
    const profile = await db.getArtistProfileByUserId(ctx.user.id);
    if (!profile) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Artist profile not found" });
    }

    const releases = await db.getReleasesByArtistId(profile.id);
    return await Promise.all(releases.map(withUrls));
  }),

  /**
   * Get a single release by ID (for editing or detail view).
   */
  getById: publicProcedure
    .input(z.object({ id: z.number().int().safe().positive() }).strict())
    .query(async ({ ctx, input }) => {
      const release = await db.getReleaseById(input.id);
      if (!release) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Release not found" });
      }
      const profile = ctx.user ? await db.getArtistProfileByUserId(ctx.user.id) : null;
      if (profile?.id === release.artistId) return withUrls(release);
      if (release.status !== 'published') throw new TRPCError({ code: 'NOT_FOUND', message: 'Release not found' });
      return publicReleaseView(release);
    }),

  /**
   * Get published releases for an artist (public profile view).
   */
  getByArtist: publicProcedure
    .input(z.object({ artistId: z.number().int().safe().positive() }).strict())
    .query(async ({ input }) => {
      const releases = await db.getPublishedReleasesByArtistId(input.artistId);
      return await Promise.all(releases.map(publicReleaseView));
    }),

  /**
   * Get sales stats for the current artist.
   */
  getSalesStats: artistProcedure.query(async ({ ctx }) => {
    const profile = await db.getArtistProfileByUserId(ctx.user.id);
    if (!profile) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Artist profile not found" });
    }

    return await db.getArtistReleaseSalesStats(profile.id);
  }),

  /**
   * Get purchases for a specific release (artist sales view).
   */
  getPurchases: artistProcedure
    .input(z.object({ releaseId: z.number().int().safe().positive() }).strict())
    .query(async ({ ctx, input }) => {
      const profile = await db.getArtistProfileByUserId(ctx.user.id);
      if (!profile) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Artist profile not found" });
      }

      // Verify the release belongs to this artist
      const release = await db.getReleaseById(input.releaseId);
      if (!release || release.artistId !== profile.id) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Release not found" });
      }

      return await db.getPurchasesByReleaseId(input.releaseId);
    }),

  // ============= TRACK REVIEW ENDPOINTS =============

  /**
   * Get reviews for a release (public).
   * Returns reviews with reviewer info and aggregate stats.
   */
  getReviews: publicProcedure
    .input(z.object({ releaseId: z.number().int().safe().positive() }).strict())
    .query(async ({ input }) => {
      const [reviews, stats] = await Promise.all([
        db.getReviewsByReleaseId(input.releaseId),
        db.getReleaseReviewStats(input.releaseId),
      ]);

      // Enrich reviews with user info
      const enrichedReviews = await Promise.all(
        reviews.map(async (review) => {
          const user = await db.getUserById(review.userId);
          return {
            ...review,
            reviewerName: user?.name || user?.email?.split('@')[0] || 'Anonymous',
          };
        })
      );

      return {
        reviews: enrichedReviews,
        avgRating: Math.round(stats.avgRating * 10) / 10,
        reviewCount: stats.reviewCount,
      };
    }),

  /**
   * Check if the current user can review a release (has purchased + hasn't reviewed yet).
   */
  canReview: protectedProcedure
    .input(z.object({ releaseId: z.number().int().safe().positive() }).strict())
    .query(async ({ ctx, input }) => {
      const hasPurchased = await db.hasUserPurchasedRelease(ctx.user.id, input.releaseId);
      if (!hasPurchased) {
        return { canReview: false, reason: 'purchase_required', existingReview: null };
      }

      const existingReview = await db.getUserReviewForRelease(ctx.user.id, input.releaseId);
      if (existingReview) {
        return { canReview: false, reason: 'already_reviewed', existingReview };
      }

      return { canReview: true, reason: null, existingReview: null };
    }),

  /**
   * Create a review (purchase-gated, one per user per release).
   */
  createReview: protectedProcedure
    .input(
      z.object({
        releaseId: z.number().int().safe().positive(),
        rating: z.number().int().min(1).max(5),
        reviewText: z.string().max(280).optional(),
      }).strict()
    )
    .mutation(async ({ ctx, input }) => {
      // Verify purchase
      const hasPurchased = await db.hasUserPurchasedRelease(ctx.user.id, input.releaseId);
      if (!hasPurchased) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'You must purchase this release before leaving a review.',
        });
      }

      // Check for existing review
      const existing = await db.getUserReviewForRelease(ctx.user.id, input.releaseId);
      if (existing) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'You have already reviewed this release.',
        });
      }

      const review = await db.createTrackReview({
        releaseId: input.releaseId,
        userId: ctx.user.id,
        rating: input.rating,
        reviewText: input.reviewText,
      });

      return review;
    }),

  /**
   * Update your own review.
   */
  updateReview: protectedProcedure
    .input(
      z.object({
        reviewId: z.number().int().safe().positive(),
        rating: z.number().int().min(1).max(5).optional(),
        reviewText: z.string().max(280).optional(),
      }).strict()
    )
    .mutation(async ({ ctx, input }) => {
      const review = await db.getTrackReviewById(input.reviewId);
      if (!review) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Review not found' });
      }
      if (review.userId !== ctx.user.id) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'You can only edit your own reviews' });
      }

      const updateData: { rating?: number; reviewText?: string } = {};
      if (input.rating !== undefined) updateData.rating = input.rating;
      if (input.reviewText !== undefined) updateData.reviewText = input.reviewText;

      await db.updateTrackReview(input.reviewId, updateData);
      return await db.getTrackReviewById(input.reviewId);
    }),

  /**
   * Delete your own review (or artist can delete reviews on their releases).
   */
  deleteReview: protectedProcedure
    .input(z.object({ reviewId: z.number().int().safe().positive() }).strict())
    .mutation(async ({ ctx, input }) => {
      const review = await db.getTrackReviewById(input.reviewId);
      if (!review) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Review not found' });
      }

      // Allow deletion by the reviewer or the release artist
      if (review.userId !== ctx.user.id) {
        // Check if the current user is the artist who owns this release
        const profile = await db.getArtistProfileByUserId(ctx.user.id);
        const release = await db.getReleaseById(review.releaseId);
        if (!profile || !release || release.artistId !== profile.id) {
          throw new TRPCError({ code: 'FORBIDDEN', message: 'You can only delete your own reviews' });
        }
      }

      await db.deleteTrackReview(input.reviewId);
      return { success: true };
    }),

  /**
   * Get all purchases for the current user (My Purchases page).
   */
  myPurchases: protectedProcedure.query(async ({ ctx }) => {
    const purchases = await db.getUserPurchases(ctx.user.id, ctx.user.email || undefined);
    // Resolve cover art URLs for each release
    const results = await Promise.all(
      purchases.map(async (p) => {
        let coverArtUrl: string | null = null;
        if (p.release?.coverArtKey) {
          try {
            const { url } = await storageGet(p.release.coverArtKey);
            coverArtUrl = url;
          } catch {}
        }
        return {
          id: p.id,
          releaseId: p.releaseId,
          amountPaidCents: p.amountPaidCents,
          downloadCount: p.downloadCount,
          maxDownloads: p.maxDownloads,
          purchasedAt: p.purchasedAt,
          release: p.release ? {
            title: p.release.title,
            artistId: p.release.artistId,
            genre: p.release.genre,
            fileFormat: p.release.fileFormat,
            durationSeconds: p.release.durationSeconds,
            coverArtUrl,
          } : null,
        };
      })
    );
    return results;
  }),

  /**
   * Get purchase details by Stripe session ID (for success page).
   */
  /**
   * Verify and create purchase from Stripe session (webhook fallback).
   * If the webhook hasn't processed the event yet, this queries Stripe directly.
   */
  verifyPurchase: publicProcedure
    .input(z.object({ sessionId: z.string().trim().min(1).max(255).regex(/^cs_(?:test|live)_[A-Za-z0-9]+$/, "Invalid Stripe checkout session ID") }).strict())
    .mutation(async ({ ctx, input }) => {
      // First check if purchase already exists
      const existing = await db.getPurchaseBySessionId(input.sessionId);
      if (existing) {
        const isGuestPurchase = existing.buyerUserId === null;
        const isOwner = isGuestPurchase || Boolean(ctx.user && (
          existing.buyerUserId === ctx.user.id ||
          (ctx.user.email && existing.buyerEmail?.toLowerCase() === ctx.user.email.toLowerCase())
        ));
        if (!isOwner) return { status: 'not_found' as const, purchaseId: null };
        return { status: 'already_exists' as const, purchaseId: existing.id };
      }

      // Query Stripe for the session
      try {
        const checkoutStripe = getStripeClientForWebhookMode(input.sessionId.startsWith('cs_test_') ? 'test' : 'live');
        const session = await checkoutStripe.checkout.sessions.retrieve(input.sessionId);
        
        if (session.payment_status !== 'paid' || session.mode !== 'payment' || !session.payment_intent) {
          return { status: 'not_paid' as const, purchaseId: null };
        }

        const releaseId = parsePositiveMetadataId(session.metadata?.releaseId);
        if (!releaseId || session.metadata?.type !== 'release_purchase') {
          return { status: 'not_release_purchase' as const, purchaseId: null };
        }

        const metadataBuyerId = parsePositiveMetadataId(session.metadata?.buyerUserId);
        if (metadataBuyerId && (!ctx.user || metadataBuyerId !== ctx.user.id)) {
          return { status: 'not_found' as const, purchaseId: null };
        }
        // A real guest checkout remains a guest purchase even when its private
        // success link is opened while an unrelated account is logged in.

        // Double-check idempotency
        const doubleCheck = await db.getPurchaseBySessionId(session.id);
        if (doubleCheck) {
          return { status: 'already_exists' as const, purchaseId: doubleCheck.id };
        }

        const release = await db.getReleaseById(releaseId);
        if (!release || release.status !== 'published') {
          return { status: 'release_not_found' as const, purchaseId: null };
        }

        if (session.amount_total === null) {
          return { status: 'invalid_payment' as const, purchaseId: null };
        }
        const amountPaid = session.amount_total;
        const expectedCurrency = (release.currency || 'usd').toLowerCase();
        if (!Number.isSafeInteger(amountPaid) || amountPaid < release.priceInCents || amountPaid < 50 || amountPaid > 10_000_000 ||
          (session.currency && session.currency.toLowerCase() !== expectedCurrency) ||
          (!release.allowPayWhatYouWant && amountPaid !== release.priceInCents)) {
          return { status: 'invalid_payment' as const, purchaseId: null };
        }
        const metadataArtistId = parsePositiveMetadataId(session.metadata?.artistId);
        if (metadataArtistId !== release.artistId) {
          return { status: 'invalid_payment' as const, purchaseId: null };
        }
        const platformFeeCents = Math.max(1, Math.round(amountPaid * 0.01));

        // Receipt and sales counters are one transaction across both fallback
        // and webhook paths; current login never replaces checkout identity.
        const { purchase, created } = await commitReleasePurchase({
          releaseId,
          buyerEmail: session.customer_details?.email || session.metadata?.buyerEmail || 'unknown',
          buyerName: session.customer_details?.name || session.metadata?.buyerName || null,
          buyerUserId: metadataBuyerId,
          stripeCheckoutSessionId: session.id,
          stripePaymentIntentId: typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent.id,
          amountPaidCents: amountPaid,
          platformFeeCents,
          artistNetCents: amountPaid - platformFeeCents,
        });
        if (!created) return { status: 'already_exists' as const, purchaseId: purchase.id };
        await captureCheckoutFanEmailBestEffort(session, {
          buyerUserId: metadataBuyerId,
          purchaseId: `release:${session.id}`,
          resolveCreatorUserId: async () => (await db.getArtistProfileById(release.artistId))?.userId ?? null,
        });

        console.log('[Release VerifyPurchase] Fallback purchase created');

        // Send purchase confirmation email
        try {
          const buyerEmail = session.customer_details?.email || session.metadata?.buyerEmail;
          let artistProfile: Awaited<ReturnType<typeof db.getArtistProfileById>> = null;
          try { artistProfile = await db.getArtistProfileById(release.artistId); } catch {}
          if (buyerEmail) {
            const baseUrl = trustedCheckoutOrigin(process.env.BASE_URL, undefined);
            const unsubscribeUrl = `${baseUrl}/unsubscribe?email=${encodeURIComponent(buyerEmail)}&type=purchase`;
            const safeTitle = escapeFanEmailHtml(release.title);
            const artistName = artistProfile?.artistName || 'the creator';
            const safeArtistName = escapeFanEmailHtml(artistName);
            const safeUnsubscribeUrl = safeFanEmailHref(unsubscribeUrl);
            const safeBaseUrl = safeFanEmailHref(baseUrl);
            const deliveryUrl = safeFanEmailHref(`${baseUrl}/purchase-success?session_id=${encodeURIComponent(session.id)}`);
            await email.sendEmail({
              to: buyerEmail,
              subject: sanitizeFanEmailSubject(`Purchase Confirmed — "${release.title}" by ${artistName}`),
              html: `<div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden;">
                <div style="background: linear-gradient(135deg, #6D28D9 0%, #00D9FF 100%); padding: 30px 20px; text-align: center; border-radius: 8px 8px 0 0;">
                  ${getEmailLogoImage({ size: 88, marginBottom: 12 })}
                  <h1 style="color: white; margin: 0; font-size: 24px;">Purchase Confirmed!</h1>
                </div>
                <div style="padding: 30px 24px;">
                  <p style="font-size: 16px; color: #374151; margin: 0 0 20px 0;">You purchased <strong>"${safeTitle}"</strong> by <strong>${safeArtistName}</strong> for <strong>$${(amountPaid / 100).toFixed(2)}</strong>.</p>
                  <div style="background: #f5f3ff; padding: 20px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #6D28D9;">
                    <p style="color: #374151; margin: 0 0 8px 0; font-size: 14px;"><strong>How to download your track:</strong></p>
                    <ol style="color: #374151; margin: 0; padding-left: 20px; font-size: 14px;">
                      <li style="margin-bottom: 4px;">Click the button below to go to My Purchases</li>
                      <li style="margin-bottom: 4px;">Find your release and click the Download button</li>
                      <li>You have up to 5 downloads available</li>
                    </ol>
                  </div>
                  <div style="text-align: center; margin: 30px 0;">
                    <a href="${deliveryUrl}" style="display: inline-block; background: linear-gradient(135deg, #6D28D9 0%, #7c3aed 100%); color: white; padding: 14px 32px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 16px;">Download Your Track</a>
                  </div>
                  <p style="font-size: 14px; color: #6b7280; margin: 20px 0 0 0;">You can also re-download anytime from <a href="${baseUrl}/my-purchases" style="color: #6D28D9; text-decoration: none;">My Purchases</a>.</p>
                </div>
                <div style="background: #f9fafb; padding: 20px; border-radius: 0 0 8px 8px; border-top: 1px solid #e5e7eb;">
                  <p style="font-size: 14px; color: #6b7280; text-align: center; margin: 0 0 10px 0;">Thank you for supporting independent artists on Ologywood!</p>
                  <p style="color: #6b7280; font-size: 12px; margin: 0; text-align: center;">
                    <a href="${safeUnsubscribeUrl}" style="color: #6D28D9; text-decoration: none;">Unsubscribe</a> | 
                    <a href="${safeBaseUrl}/privacy" style="color: #6D28D9; text-decoration: none;">Privacy Policy</a>
                  </p>
                </div>
              </div>`,
            });
            console.log('[Release VerifyPurchase] Confirmation email sent');
          }
        } catch (emailErr) {
          console.error('[Release VerifyPurchase] Email error', { kind: emailErr instanceof Error ? emailErr.name : 'UnknownError' });
        }

        return { status: 'created' as const, purchaseId: purchase.id };
      } catch (err: any) {
        console.error('[Release VerifyPurchase] Verification failed', { kind: err instanceof Error ? err.name : 'UnknownError' });
        return { status: 'error' as const, purchaseId: null };
      }
    }),

  purchaseBySession: publicProcedure
    .input(z.object({ sessionId: z.string().trim().min(1).max(255).regex(/^cs_(?:test|live)_[A-Za-z0-9]+$/, "Invalid Stripe checkout session ID") }).strict())
    .query(async ({ ctx, input }) => {
      const purchase = await db.getPurchaseBySessionIdWithRelease(input.sessionId);
      if (!purchase) return null;
      // Verify ownership
      const isGuestPurchase = purchase.buyerUserId === null;
      const isOwner = isGuestPurchase || Boolean(ctx.user && (
        purchase.buyerUserId === ctx.user.id || purchase.buyerEmail?.toLowerCase() === ctx.user.email?.toLowerCase()
      ));
      if (!isOwner) {
        return null;
      }
      let coverArtUrl: string | null = null;
      if (purchase.release?.coverArtKey) {
        try {
          const { url } = await storageGet(purchase.release.coverArtKey);
          coverArtUrl = url;
        } catch {}
      }
      return {
        id: purchase.id,
        releaseId: purchase.releaseId,
        amountPaidCents: purchase.amountPaidCents,
        downloadCount: purchase.downloadCount,
        maxDownloads: purchase.maxDownloads,
        purchasedAt: purchase.purchasedAt,
        isGuestPurchase,
        release: purchase.release ? {
          title: purchase.release.title,
          artistId: purchase.release.artistId,
          genre: purchase.release.genre,
          fileFormat: purchase.release.fileFormat,
          durationSeconds: purchase.release.durationSeconds,
          coverArtUrl,
        } : null,
      };
    }),

  /**
   * Get user's music library for the player — all visible purchased tracks with streaming URLs.
   */
  myLibrary: protectedProcedure.query(async ({ ctx }) => {
    const purchases = await db.getUserPurchases(ctx.user.id, ctx.user.email || undefined);
    // Purchase history is transactional; the player is one item per playable release.
    const visible = selectUniquePlayablePurchases(purchases);
    const results = await Promise.all(
      visible.map(async (p) => {
        let coverArtUrl: string | null = null;
        let artistName: string | null = null;
        if (p.release?.coverArtKey) {
          try {
            const { url } = await storageGet(p.release.coverArtKey);
            coverArtUrl = url;
          } catch {}
        }
        if (p.release?.artistId) {
          try {
            const profile = await db.getArtistProfileById(p.release.artistId);
            artistName = profile?.artistName || null;
          } catch {}
        }
        return {
          purchaseId: p.id,
          releaseId: p.releaseId,
          title: p.release?.title || 'Unknown Track',
          artistName: artistName || 'Unknown Artist',
          artistId: p.release?.artistId || null,
          genre: p.release?.genre || null,
          durationSeconds: p.release?.durationSeconds || 0,
          fileFormat: p.release?.fileFormat || 'mp3',
          coverArtUrl,
          purchasedAt: p.purchasedAt,
          amountPaidCents: p.amountPaidCents,
        };
      })
    );
    return results;
  }),

  /**
   * Get a streaming URL for a purchased track (presigned S3 URL).
   */
  getStreamUrl: protectedProcedure
    .input(z.object({ purchaseId: z.number().int().safe().positive() }).strict())
    .query(async ({ ctx, input }) => {
      const purchase = await db.getPurchaseById(input.purchaseId);
      if (!purchase) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Purchase not found' });
      }
      const isOwner = purchase.buyerUserId === ctx.user.id ||
        (ctx.user.email && purchase.buyerEmail?.toLowerCase() === ctx.user.email.toLowerCase());
      if (!isOwner) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Not your purchase' });
      }
      const release = await db.getReleaseDeliveryById(purchase.releaseId);
      if (!release || !release.audioFileKey) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Audio file not available' });
      }
      const { url } = await storageGet(release.audioFileKey);
      return { streamUrl: url, title: release.title, fileFormat: release.fileFormat };
    }),

  /**
   * Hide a purchase from the music library (soft delete).
   */
  hideFromLibrary: protectedProcedure
    .input(z.object({ purchaseId: z.number().int().safe().positive() }).strict())
    .mutation(async ({ ctx, input }) => {
      const purchase = await db.getPurchaseById(input.purchaseId);
      if (!purchase) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Purchase not found' });
      }
      const isOwner = purchase.buyerUserId === ctx.user.id ||
        (ctx.user.email && purchase.buyerEmail?.toLowerCase() === ctx.user.email.toLowerCase());
      if (!isOwner) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Not your purchase' });
      }
      await db.hidePurchaseFromLibrary(input.purchaseId);
      return { success: true };
    }),

  /**
   * Restore a hidden purchase back to the music library.
   */
  restoreToLibrary: protectedProcedure
    .input(z.object({ purchaseId: z.number().int().safe().positive() }).strict())
    .mutation(async ({ ctx, input }) => {
      const purchase = await db.getPurchaseById(input.purchaseId);
      if (!purchase) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Purchase not found' });
      }
      const isOwner = purchase.buyerUserId === ctx.user.id ||
        (ctx.user.email && purchase.buyerEmail?.toLowerCase() === ctx.user.email.toLowerCase());
      if (!isOwner) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Not your purchase' });
      }
      await db.restorePurchaseToLibrary(input.purchaseId);
      return { success: true };
    }),

  /**
   * Get sales analytics for the artist's releases.
   * Returns per-release stats and overall summary.
   */
  salesAnalytics: artistProcedure.query(async ({ ctx }) => {
    const profile = await db.getArtistProfileByUserId(ctx.user.id);
    if (!profile) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Artist profile not found" });
    }
    const analytics = await db.getReleaseSalesAnalytics(profile.id);

    // Resolve cover art URLs
    const releasesWithUrls = await Promise.all(
      analytics.releases.map(async (r) => {
        let coverArtUrl: string | null = null;
        if (r.coverArtKey) {
          try {
            const { url } = await storageGet(r.coverArtKey);
            coverArtUrl = url;
          } catch {}
        }
        return { ...r, coverArtUrl };
      })
    );

    return {
      summary: analytics.summary,
      releases: releasesWithUrls,
    };
  }),
});
