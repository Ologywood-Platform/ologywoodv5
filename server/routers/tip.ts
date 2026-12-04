import { deferredStripe } from '../services/deferredStripe';
import { getDefaultStripeApiKey } from '../services/stripeWebhookMode';
/**
 * Tip Router - Stripe-powered tipping for artists
 * 100% of tips go to the artist (no platform fee)
 */
import { z } from 'zod';
import { publicProcedure, router } from '../_core/trpc';
import { TRPCError } from '@trpc/server';
import { getDb } from '../db';
import { stripeConnectAccounts, artistProfiles } from '../../drizzle/schema';
import { eq } from 'drizzle-orm';
import Stripe from 'stripe';
import { paymentIntentWithoutRedirects } from '../services/stripePaymentIntentConfig';

const stripe = deferredStripe(() => new Stripe(getDefaultStripeApiKey(), {
  apiVersion: '2025-12-15.clover',
}));

const artistProfileId = z.number().int().safe().positive();
const tipAmount = z.number().int().min(100).max(50000);

export const tipRouter = router({
  /**
   * Check if an artist can receive tips (has active Stripe Connect)
   */
  canReceiveTips: publicProcedure
    .input(z.object({ artistId: artistProfileId }).strict())
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return { canReceive: false };

      const [artist] = await db
        .select({ userId: artistProfiles.userId, artistName: artistProfiles.artistName })
        .from(artistProfiles)
        .where(eq(artistProfiles.id, input.artistId))
        .limit(1);

      if (!artist) return { canReceive: false };

      const [account] = await db
        .select()
        .from(stripeConnectAccounts)
        .where(eq(stripeConnectAccounts.artistId, artist.userId))
        .limit(1);

      if (!account || account.status !== 'active' || !account.chargesEnabled || !account.payoutsEnabled) {
        return { canReceive: false };
      }

      return { canReceive: true, artistName: artist.artistName };
    }),

  /**
   * Create a Stripe Payment Intent for tipping an artist
   * No platform fee — 100% goes to the artist
   */
  createTipPayment: publicProcedure
    .input(z.object({
      artistId: artistProfileId,
      amount: tipAmount,
      tipperName: z.string().trim().max(255).optional(),
      message: z.string().trim().max(200).optional(),
    }).strict())
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Tip payments are temporarily unavailable.' });

      const [artist] = await db
        .select({ userId: artistProfiles.userId, artistName: artistProfiles.artistName })
        .from(artistProfiles)
        .where(eq(artistProfiles.id, input.artistId))
        .limit(1);

      if (!artist) throw new TRPCError({ code: 'NOT_FOUND', message: 'Artist not found.' });

      const [account] = await db
        .select()
        .from(stripeConnectAccounts)
        .where(eq(stripeConnectAccounts.artistId, artist.userId))
        .limit(1);

      if (!account || account.status !== 'active' || !account.chargesEnabled || !account.payoutsEnabled) {
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'This artist is not currently set up to receive tips.' });
      }

      let paymentIntent: Stripe.PaymentIntent;
      try {
        paymentIntent = await stripe.paymentIntents.create({
          amount: input.amount,
          currency: 'usd',
          ...paymentIntentWithoutRedirects,
          transfer_data: {
            destination: account.stripeAccountId,
          },
          metadata: {
            type: 'tip',
            artistId: input.artistId.toString(),
            artistUserId: artist.userId.toString(),
            artistName: artist.artistName,
            tipperName: input.tipperName || 'Anonymous',
            message: input.message || '',
          },
          description: `Tip for ${artist.artistName}`,
        });
      } catch (error) {
        console.error('[Tip] PaymentIntent creation failed', { kind: error instanceof Error ? error.name : 'UnknownError' });
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Unable to start this tip payment. Please try again.' });
      }

      if (!paymentIntent.client_secret) {
        console.error('[Tip] PaymentIntent returned without client secret');
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Unable to start this tip payment. Please try again.' });
      }

      return {
        clientSecret: paymentIntent.client_secret,
        paymentIntentId: paymentIntent.id,
      };
    }),
});
