import type Stripe from 'stripe';
import { refId, singleBundle, type BillingScope } from './billingCatalog';
export type PaymentEvidence = { invoiceId: string; priceId: string; itemId: string; start: number; end: number; settledAt: number };
export type BillingProjectionPayload = {
  itemId: string; periodStart: number; periodEnd: number; providerTier: string;
  cancelAtPeriodEnd: boolean; cancelAt: number | null; canceledAt: number | null; endedAt: number | null;
  trialEnd: number | null; pendingUpdate: boolean; scheduleId: string | null;
  latestInvoiceId: string | null; latestInvoiceStatus: string | null; evidence: PaymentEvidence | null;
};
export type BillingProjection = { userId: number; subscriptionId: string; mode: string; accountId: string; providerStatus: string; priceId: string; payload: BillingProjectionPayload; authorizationRevision: number; observedAt: number };
export function invoiceSubscriptionId(invoice: Stripe.Invoice) {
  return refId(invoice.parent?.subscription_details?.subscription ?? (invoice as Stripe.Invoice & { subscription?: string | Stripe.Subscription }).subscription);
}
export async function allInvoiceLines(client: Pick<Stripe, 'invoices'>, invoice: Stripe.Invoice): Promise<Stripe.InvoiceLineItem[]> {
  const lines = [...invoice.lines.data];
  let more = invoice.lines.has_more;
  while (more) {
    if (!lines.length || lines.length >= 500) throw new Error('Invoice needs billing review');
    const page = await client.invoices.listLineItems(invoice.id, { limit: 100, starting_after: lines[lines.length - 1].id });
    if (!page.data.length || page.data[page.data.length-1]?.id === lines[lines.length-1]?.id) throw new Error('Invoice pagination did not advance');
    lines.push(...page.data); more = page.has_more;
  }
  return lines;
}
export async function paymentEvidence(client: Pick<Stripe, 'invoices'>, subscription: Stripe.Subscription, scope?: BillingScope, previous?: BillingProjection | null, now = Date.now()) {
  const item = singleBundle(subscription);
  const invoiceId = refId(subscription.latest_invoice);
  let invoice: Stripe.Invoice | null = null;
  let evidence: PaymentEvidence | null = null;
  const old = previous?.subscriptionId === subscription.id ? previous.payload.evidence : null;
  if (old && old.priceId === item.price.id && old.itemId === item.id && old.start <= item.current_period_start && old.end >= item.current_period_end) evidence = old;
  if (invoiceId) {
    invoice = await client.invoices.retrieve(invoiceId, { expand: ['payments'] });
    if (invoice.id !== invoiceId || invoiceSubscriptionId(invoice) !== subscription.id || refId(invoice.customer) !== refId(subscription.customer)
      || invoice.livemode !== subscription.livemode || (scope && invoice.livemode !== (scope.mode === 'live'))) throw new Error('Invoice identity mismatch');
    if (invoice.status === 'paid' && invoice.amount_remaining === 0 && invoice.currency === 'usd'
      && !invoice.payments?.data.some(payment => payment.status === 'paid' && payment.payment.type === 'payment_record')) {
      const lines = await allInvoiceLines(client, invoice);
      const covering = lines.find(line => line.parent?.subscription_item_details?.subscription_item === item.id
        && line.pricing?.price_details?.price === item.price.id && line.amount >= 0
        && line.quantity === 1 && line.currency === 'usd' && line.livemode === subscription.livemode
        && line.period.start <= item.current_period_start && line.period.end >= item.current_period_end);
      // Upgrade proration covers only the remainder; invoice settlement plus the
      // previous paid same-item interval proves the unused period was already paid.
      const upgrade = lines.find(line => line.parent?.subscription_item_details?.subscription_item === item.id
        && line.parent.subscription_item_details.proration && line.pricing?.price_details?.price === item.price.id
        && line.amount >= 0 && line.quantity === 1 && line.currency === 'usd' && line.livemode === subscription.livemode
        && line.period.end >= item.current_period_end && line.period.start <= now / 1000);
      const priorCoverage = old && old.itemId === item.id && old.start <= item.current_period_start && old.end >= item.current_period_end;
      if (covering || (upgrade && priorCoverage)) evidence = { invoiceId, priceId: item.price.id, itemId: item.id,
        start: item.current_period_start, end: item.current_period_end, settledAt: invoice.status_transitions.paid_at ?? invoice.created };
    }
  }
  return { evidence, invoice };
}
