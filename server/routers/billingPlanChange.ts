import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import { protectedProcedure, router } from '../_core/trpc';
import { confirmPlanChange, previewPlanChange, planChangeStatus, type BillingDependencies } from '../services/billingPlanChange';
import { durableBillingStore, billingRows } from '../services/billingStore';
import { getDefaultStripeApiKey, getStripeClientForWebhookMode } from '../services/stripeWebhookMode';
import * as db from '../db';

export async function billingDependencies(): Promise<BillingDependencies> {
  // Explicit production release gate; development remains fully functional.
  if (process.env.NODE_ENV === 'production' && process.env.ENTERPRISE_BILLING_ENABLED !== 'true') throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Self-service plan changes are awaiting billing validation. Your current billing is unchanged.' });
  const key = getDefaultStripeApiKey();
  const mode = key.startsWith('sk_live_') ? 'live' : 'test';
  const stripe = getStripeClientForWebhookMode(mode, { timeout: 15_000, maxNetworkRetries: 1 });
  const account = await stripe.accounts.retrieve();
  return { stripe, scope: { mode, accountId: account.id }, store: durableBillingStore,
    billing: db.getBillingSubscriptionByUserId, access: db.getSubscriptionByUserId,
    async hasEdu(userId) {
      const rows = await billingRows<{ id: number }>('SELECT id FROM edu_verifications WHERE userId=? AND (stripeSubscriptionId IS NOT NULL OR stripeCouponId IS NOT NULL OR (status=\'approved\' AND graceUntil>CURRENT_TIMESTAMP)) LIMIT 1',[userId]);
      return rows.length > 0;
    },
  };
}
async function safe<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); } catch (error) {
    if (error instanceof TRPCError) throw error;
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: `Billing could not be verified (${randomUUID()}). No new checkout was created. Refresh the change status before retrying.` });
  }
}
export const billingPlanChangeRouter = router({
  preview: protectedProcedure.input(z.object({ plan: z.enum(['starter','professional','enterprise']), interval: z.enum(['month','year']), timing: z.enum(['auto','renewal','immediate']).default('auto') }).strict())
    .mutation(({ ctx, input }) => safe(async () => previewPlanChange(ctx.user.id, input, await billingDependencies()))),
  confirm: protectedProcedure.input(z.object({ quoteId: z.string().uuid(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/), idempotencyKey: z.string().uuid() }).strict())
    .mutation(({ ctx, input }) => safe(async () => confirmPlanChange(ctx.user.id, input, await billingDependencies()))),
  status: protectedProcedure.query(({ ctx }) => safe(async () => planChangeStatus(ctx.user.id, await billingDependencies()))),
});
