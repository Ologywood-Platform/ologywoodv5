import type Stripe from 'stripe';
import { PLAN_SLUG_MAP, SUBSCRIPTION_PRODUCTS, type BillingInterval } from '../../shared/products';

export type PaidPlan = 'starter' | 'professional' | 'enterprise';
export type BillingScope = { mode: 'live' | 'test'; accountId: string };
export const planRank = { starter: 1, professional: 2, enterprise: 3 } as const;
export const refId = (value: string | { id: string } | null | undefined) => typeof value === 'string' ? value : value?.id ?? null;
export function catalogIdentity(price: Stripe.Price): { plan: PaidPlan; interval: BillingInterval } {
  for (const plan of Object.keys(planRank) as PaidPlan[]) {
    const product = SUBSCRIPTION_PRODUCTS[PLAN_SLUG_MAP[plan]];
    for (const interval of ['month', 'year'] as const) {
      if (price.lookup_key !== (interval === 'year' ? product.yearlyLookupKey : product.lookupKey)) continue;
      if (!price.active || price.currency !== 'usd' || price.type !== 'recurring'
        || price.unit_amount !== (interval === 'year' ? product.priceYearly : product.priceMonthly)
        || price.recurring?.interval !== interval || price.recurring.interval_count !== 1
        || price.recurring.usage_type !== 'licensed') throw new Error('Unsupported canonical price configuration');
      return { plan, interval };
    }
  }
  throw new Error('Cannot resolve a supported platform subscription plan');
}
export async function validatePrice(client: Pick<Stripe, 'products'>, price: Stripe.Price, scope?: BillingScope) {
  const identity = catalogIdentity(price);
  if (scope && price.livemode !== (scope.mode === 'live')) throw new Error('Billing mode mismatch');
  const product = typeof price.product === 'object' ? price.product : await client.products.retrieve(price.product);
  if (product.deleted || !product.active || (scope && product.livemode !== (scope.mode === 'live'))) throw new Error('Approved product is unavailable');
  return identity;
}
/** Never creates a product/price or infers identity from a dollar amount or metadata. */
export async function resolveApprovedPrice(client: Pick<Stripe, 'prices' | 'products'>, plan: PaidPlan, interval: BillingInterval, scope?: BillingScope): Promise<Stripe.Price> {
  const product = SUBSCRIPTION_PRODUCTS[PLAN_SLUG_MAP[plan]];
  if (!product) throw new Error('Unsupported plan');
  const result = await client.prices.list({ lookup_keys: [interval === 'year' ? product.yearlyLookupKey : product.lookupKey], active: true, limit: 2, expand: ['data.product'] });
  if (result.has_more || result.data.length !== 1) throw new Error('Approved price is unavailable; billing review required');
  const price = result.data[0];
  const identity = await validatePrice(client, price, scope);
  if (identity.plan !== plan || identity.interval !== interval) throw new Error('Approved price identity mismatch');
  return price;
}
export function singleBundle(subscription: Stripe.Subscription) {
  if (subscription.items.has_more || subscription.items.data.length !== 1) throw new Error('Multiple subscription items require billing review');
  const item = subscription.items.data[0];
  if (item.quantity !== 1) throw new Error('The workspace bundle must have quantity one');
  if (!Number.isSafeInteger(item.current_period_start) || !Number.isSafeInteger(item.current_period_end)
    || item.current_period_end <= item.current_period_start) throw new Error('Provider billing dates unavailable');
  catalogIdentity(item.price);
  return item;
}
export function assertSubscriptionOwner(subscription: Stripe.Subscription, userId: number, customerId: string, scope: BillingScope) {
  if (subscription.metadata.userId !== String(userId) || subscription.metadata.type === 'fan_club_subscription'
    || refId(subscription.customer) !== customerId || subscription.livemode !== (scope.mode === 'live')) throw new Error('Billing owner or mode mismatch');
}
export function safeInvoiceUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try { const url = new URL(value); return url.protocol === 'https:' && url.hostname === 'invoice.stripe.com' && !url.username && !url.password ? url.href : null; } catch { return null; }
}
