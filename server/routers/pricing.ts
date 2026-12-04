import { router, publicProcedure, protectedProcedure } from "../_core/trpc";
import { z } from "zod";
import {
  getUserSubscription,
  hasFeatureAccess,
  canCreateBooking,
  getCurrentMonthBookingCount,
  getTierInfo,
  getAllTiers,
  PRICING_TIERS,
} from "../services/pricingTierService";
import { getStripePriceLookupKey, STRIPE_PRICING } from "../config/stripePricing";

const PRICING_FEATURES = [
  "basicProfile", "messaging", "teamMessaging", "bookingCalendar", "paymentProcessing", "emailSupport",
  "mobileResponsive", "advancedProfile", "prioritySupport", "analytics", "riderBuilder",
  "contractTemplates", "paymentHistory", "bulkMessaging", "featuredProfile", "customBranding",
  "whiteLabel", "whiteLabelAdvanced", "sponsorShowcase", "sponsorAnalytics", "mediaKit",
] as const;
const pricingFeature = z.enum(PRICING_FEATURES);

export const pricingRouter = router({
  /**
   * Get current user's subscription tier and usage
   */
    getCurrentTier: protectedProcedure.query(async ({ ctx }) => {
      const subscription = await getUserSubscription(ctx.user.id);
      const bookingCount = await getCurrentMonthBookingCount(ctx.user.id);
      const tierKey = subscription.tier in PRICING_TIERS ? subscription.tier as keyof typeof PRICING_TIERS : 'free';
      const tier = PRICING_TIERS[tierKey];

    return {
      isComplimentary: subscription.isComplimentary === true,
      accessSource: subscription.accessSource ?? 'subscription',
      subscriptionPrice: subscription.isComplimentary ? 0 : tier.price,
      complimentaryExpiresAt: subscription.complimentaryExpiresAt ?? null,
      tier: tierKey,
      tierName: tier.name,
      status: subscription.status,
      trialEndsAt: subscription.trialEndsAt,
      bookingUsage: {
        current: bookingCount,
        limit: tier.bookingsPerMonth === Infinity ? null : tier.bookingsPerMonth,
        remaining:
          tier.bookingsPerMonth === Infinity
            ? null
            : Math.max(0, tier.bookingsPerMonth - bookingCount),
      },
      features: tier.features,
    };
  }),

  /**
   * Check if user can create a booking
   */
  canCreateBooking: protectedProcedure.query(async ({ ctx }) => {
    return await canCreateBooking(ctx.user.id);
  }),

  /**
   * Get all pricing tiers for pricing page
   */
  getAllTiers: publicProcedure.query(async () => {
    return Object.entries(PRICING_TIERS).map(([key, tier]) => ({
      id: key,
      name: tier.name,
      price: tier.price,
      bookingsPerMonth: tier.bookingsPerMonth,
      features: tier.features,
      stripePriceLookupKey: getStripePriceLookupKey(key as keyof typeof STRIPE_PRICING),
    }));
  }),

  /**
   * Check feature access
   */
  hasFeature: protectedProcedure
    .input(z.object({ feature: pricingFeature }).strict())
    .query(async ({ ctx, input }) => {
      return await hasFeatureAccess(
        ctx.user.id,
        input.feature
      );
    }),

  /**
   * Get tier comparison data
   */
  getTierComparison: publicProcedure.query(async () => {
    const features = [
      "basicProfile",
      "messaging",
      "bookingCalendar",
      "paymentProcessing",
      "advancedProfile",
      "prioritySupport",
      "analytics",
      "riderBuilder",
      "contractTemplates",
      "paymentHistory",
      "bulkMessaging",
      "featuredProfile",
      "customBranding",
    ];

    return {
      features,
      tiers: Object.entries(PRICING_TIERS).map(([key, tier]) => ({
        id: key,
        name: tier.name,
        price: tier.price,
        bookingsPerMonth: tier.bookingsPerMonth,
        stripePriceLookupKey: getStripePriceLookupKey(key as keyof typeof STRIPE_PRICING),
        features: features.reduce(
          (acc, feature) => {
            acc[feature] = tier.features[feature as keyof typeof tier.features] || false;
            return acc;
          },
          {} as Record<string, boolean>
        ),
      })),
    };
  }),

  /**
   * Get current booking usage
   */
  getBookingUsage: protectedProcedure.query(async ({ ctx }) => {
    const subscription = await getUserSubscription(ctx.user.id);
      const tierKey = subscription.tier in PRICING_TIERS ? subscription.tier as keyof typeof PRICING_TIERS : 'free';
      const tier = PRICING_TIERS[tierKey];
    const current = await getCurrentMonthBookingCount(ctx.user.id);

    return {
      current,
      limit: tier.bookingsPerMonth,
      unlimited: tier.bookingsPerMonth === Infinity,
      percentUsed:
        tier.bookingsPerMonth === Infinity
          ? 0
          : Math.round((current / tier.bookingsPerMonth) * 100),
    };
  }),
});
