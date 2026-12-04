import { deferredStripe } from '../services/deferredStripe';
import { getDefaultStripeApiKey } from '../services/stripeWebhookMode';
/**
 * Stripe Connect Router — handles artist Stripe Connect account management.
 * Artists connect their own Stripe accounts to receive payments directly.
 * Platform takes a fee via application_fee_amount on each transaction.
 */

import { router, protectedProcedure } from '../_core/trpc';
import { z } from 'zod';
import Stripe from 'stripe';
import { getDb } from '../db';
import { stripeConnectAccounts } from '../../drizzle/schema';
import { eq } from 'drizzle-orm';
import { TRPCError } from '@trpc/server';
import { trustedCheckoutOrigin } from '../services/trustedOrigin';

const stripe = deferredStripe(() => new Stripe(getDefaultStripeApiKey(), {
  apiVersion: '2025-12-15.clover',
}));

const artistConnectProcedure = protectedProcedure.use(async ({ ctx, next }) => {
  if (ctx.user.role !== 'artist' && ctx.user.role !== 'admin') {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Artist access required' });
  }
  return next({ ctx });
});

function connectCallbackUrls() {
  const origin = trustedCheckoutOrigin(process.env.BASE_URL, undefined);
  return {
    refreshUrl: new URL('/dashboard?stripe=refresh', origin).toString(),
    returnUrl: new URL('/dashboard?stripe=connected', origin).toString(),
  };
}

function scheduledStripeFailure(message = 'Stripe Connect is temporarily unavailable. Please try again later.') {
  return new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message });
}

export const stripeConnectRouter = router({
  /**
   * Get the current artist's Stripe Connect account status
   */
  getAccountStatus: artistConnectProcedure.query(async ({ ctx }: any) => {
    const userId = ctx.user.id;
    const db = await getDb();
    if (!db) throw scheduledStripeFailure('Stripe Connect status is temporarily unavailable.');

    // Look up the connect account by userId (artistId in the table maps to userId)
    const accounts = await db
      .select()
      .from(stripeConnectAccounts)
      .where(eq(stripeConnectAccounts.artistId, userId))
      .limit(1);

    if (!accounts.length) {
      return {
        connected: false,
        status: null,
        chargesEnabled: false,
        payoutsEnabled: false,
        stripeAccountId: null,
        requiresAction: false,
      };
    }

    const account = accounts[0];

    // Fetch latest status from Stripe
    try {
      const stripeAccount = await stripe.accounts.retrieve(account.stripeAccountId);

      // Update local record if status changed
      const chargesEnabled = stripeAccount.charges_enabled || false;
      const payoutsEnabled = stripeAccount.payouts_enabled || false;
      const newStatus = chargesEnabled && payoutsEnabled ? 'active' : 'pending';

      if (
        account.chargesEnabled !== chargesEnabled ||
        account.payoutsEnabled !== payoutsEnabled ||
        account.status !== newStatus
      ) {
        const dbUpdate = await getDb();
        if (!dbUpdate) throw scheduledStripeFailure('Stripe Connect status is temporarily unavailable.');
        await dbUpdate
          .update(stripeConnectAccounts)
          .set({
            chargesEnabled,
            payoutsEnabled,
            status: newStatus,
            verificationStatus: (stripeAccount as any).requirements?.currently_due?.length
              ? 'incomplete'
              : 'verified',
          })
          .where(eq(stripeConnectAccounts.id, account.id));
      }

      return {
        connected: true,
        status: newStatus,
        chargesEnabled,
        payoutsEnabled,
        stripeAccountId: account.stripeAccountId,
        requiresAction: (stripeAccount as any).requirements?.currently_due?.length > 0,
        currentlyDue: (stripeAccount as any).requirements?.currently_due || [],
      };
    } catch (error: any) {
      console.error('[Stripe Connect] Could not refresh account status');
      return {
        connected: true,
        status: account.status,
        chargesEnabled: account.chargesEnabled,
        payoutsEnabled: account.payoutsEnabled,
        stripeAccountId: account.stripeAccountId,
        requiresAction: false,
      };
    }
  }),

  /**
   * Create a Stripe Connect Express account and return the onboarding URL
   */
  createAccount: artistConnectProcedure.mutation(async ({ ctx }: any) => {
    const userId = ctx.user.id;
    const userEmail = ctx.user.email;
    const userName = ctx.user.name;
    const db = await getDb();
    if (!db) throw scheduledStripeFailure();

    const { refreshUrl, returnUrl } = connectCallbackUrls();

    try {
      // Check if account already exists
      const existing = await db
        .select()
        .from(stripeConnectAccounts)
        .where(eq(stripeConnectAccounts.artistId, userId))
        .limit(1);

      if (existing.length && existing[0].stripeAccountId) {
        // Account exists — generate a new onboarding link to complete setup
        const accountLink = await stripe.accountLinks.create({
          account: existing[0].stripeAccountId,
          refresh_url: refreshUrl,
          return_url: returnUrl,
          type: 'account_onboarding',
        });

        return {
          url: accountLink.url,
          stripeAccountId: existing[0].stripeAccountId,
          isExisting: true,
        };
      }

      // Create a new Express account
      const account = await stripe.accounts.create({
        type: 'express',
        email: userEmail || undefined,
        capabilities: {
          card_payments: { requested: true },
          transfers: { requested: true },
        },
        business_profile: {
          name: userName || undefined,
          product_description: 'Artist receiving payments for music and performances via Ologywood',
        },
        metadata: {
          userId: userId.toString(),
          platform: 'ologywood',
        },
      });

      // Save to database
      await db.insert(stripeConnectAccounts).values({
        artistId: userId,
        stripeAccountId: account.id,
        status: 'pending',
        chargesEnabled: false,
        payoutsEnabled: false,
        bankAccountVerified: false,
        verificationStatus: 'pending',
      });

      // Create onboarding link
      const accountLink = await stripe.accountLinks.create({
        account: account.id,
        refresh_url: refreshUrl,
        return_url: returnUrl,
        type: 'account_onboarding',
      });

      return {
        url: accountLink.url,
        stripeAccountId: account.id,
        isExisting: false,
      };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      console.error('[Stripe Connect] Account setup failed', {
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
      throw scheduledStripeFailure();
    }
  }),

  /**
   * Get a Stripe Express dashboard login link for the artist
   */
  getDashboardLink: artistConnectProcedure.mutation(async ({ ctx }: any) => {
    try {
      const userId = ctx.user.id;
      const db = await getDb();
      if (!db) throw scheduledStripeFailure();

      const accounts = await db
        .select()
        .from(stripeConnectAccounts)
        .where(eq(stripeConnectAccounts.artistId, userId))
        .limit(1);

      if (!accounts.length) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'No Stripe Connect account found. Please connect your account first.',
        });
      }

      const loginLink = await stripe.accounts.createLoginLink(accounts[0].stripeAccountId);

      return { url: loginLink.url };
    } catch (error) {
      if (error instanceof TRPCError && error.code === 'NOT_FOUND'
          && error.message === 'No Stripe Connect account found. Please connect your account first.') {
        throw error;
      }
      // Stripe authentication errors can contain API key fragments. Never return
      // or log the provider message, request headers, or raw error object.
      console.error('[Stripe Connect] Could not prepare the payouts dashboard link');
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Stripe payouts are temporarily unavailable. Please try again later or contact OlogyWood support.',
      });
    }
  }),

  /**
   * Get a fresh onboarding link (for completing incomplete setup)
   */
  getOnboardingLink: artistConnectProcedure.mutation(async ({ ctx }: any) => {
    try {
      const userId = ctx.user.id;
      const db = await getDb();
      if (!db) throw scheduledStripeFailure();

      const accounts = await db
        .select()
        .from(stripeConnectAccounts)
        .where(eq(stripeConnectAccounts.artistId, userId))
        .limit(1);

      if (!accounts.length) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'No Stripe Connect account found. Please create an account first.' });
      }

      const { refreshUrl, returnUrl } = connectCallbackUrls();
      const accountLink = await stripe.accountLinks.create({
        account: accounts[0].stripeAccountId,
        refresh_url: refreshUrl,
        return_url: returnUrl,
        type: 'account_onboarding',
      });

      return { url: accountLink.url };
    } catch (error) {
      if (error instanceof TRPCError && error.code === 'NOT_FOUND') throw error;
      console.error('[Stripe Connect] Onboarding link failed', {
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
      throw scheduledStripeFailure();
    }
  }),

  /**
   * Disconnect Stripe Connect account (soft delete — mark as inactive)
   */
  disconnectAccount: artistConnectProcedure.mutation(async ({ ctx }: any) => {
    try {
      const userId = ctx.user.id;
      const db = await getDb();
      if (!db) throw scheduledStripeFailure();

      await db
        .update(stripeConnectAccounts)
        .set({ status: 'inactive' })
        .where(eq(stripeConnectAccounts.artistId, userId));

      return { success: true };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      console.error('[Stripe Connect] Account disconnect failed', {
        errorType: error instanceof Error ? error.name : 'UnknownError',
      });
      throw scheduledStripeFailure();
    }
  }),
});
