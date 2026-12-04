import type Stripe from 'stripe';

type SubscriptionData = Stripe.Checkout.SessionCreateParams.SubscriptionData;

/** Version both request identity and metadata: old keys must never receive a
 * different body, and Checkout responses do not expose subscription billing mode. */
export const PLATFORM_SUBSCRIPTION_CHECKOUT_CONTRACT = 'platform-classic-v1';
export const platformSubscriptionCheckoutMetadata = {
  subscriptionCheckoutContract: PLATFORM_SUBSCRIPTION_CHECKOUT_CONTRACT,
} as const;

/** New platform-plan Checkouts only; never migrate existing subscriptions or
 * apply this policy to unrelated commerce Checkouts. */
export function classicSubscriptionCheckoutData(
  data: Omit<SubscriptionData, 'billing_mode'>,
): SubscriptionData {
  return { ...data, billing_mode: { type: 'classic' } };
}

type ProviderReference = string | { id: string; deleted?: boolean | void } | null;
type CheckoutHistorySession = {
  status: string | null;
  metadata: Record<string, string> | null;
  customer?: ProviderReference;
  subscription?: ProviderReference;
  livemode?: boolean;
};

/** Only fresh status:'all' provider reads made under the caller's existing owner
 * lease qualify. Local projections, metadata, expanded Checkout subscriptions and
 * elapsed deadlines are not subscription-history evidence. */
export interface PlatformSubscriptionHistoryEvidence {
  customerId: string;
  livemode: boolean;
  subscriptions: {
    has_more: boolean;
    data: Array<Pick<Stripe.Subscription, 'id' | 'customer' | 'livemode' | 'status' | 'metadata'>>;
  };
}

function referenceId(reference: ProviderReference | undefined): string | null {
  if (typeof reference === 'string') return reference || null;
  return reference && !reference.deleted ? reference.id || null : null;
}

/** Validate the complete provider set before any new checkout/coupon mutation. */
export function assertPlatformSubscriptionHistorySafe(evidence: PlatformSubscriptionHistoryEvidence): void {
  if (!evidence.customerId || typeof evidence.livemode !== 'boolean' || evidence.subscriptions.has_more !== false) {
    throw new Error('Subscription history requires billing review');
  }
  const ids = new Set<string>();
  for (const subscription of evidence.subscriptions.data) {
    if (!subscription.id || ids.has(subscription.id)
      || referenceId(subscription.customer) !== evidence.customerId || subscription.livemode !== evidence.livemode) {
      throw new Error('Subscription history ownership or mode requires billing review');
    }
    ids.add(subscription.id);
    if (subscription.metadata?.type !== 'fan_club_subscription'
      && subscription.status !== 'canceled' && subscription.status !== 'incomplete_expired') {
      throw new Error('Existing subscription must use plan-change review');
    }
  }
}

/** Run under the existing billing-owner lease before new provider mutations.
 * Unmarked open/unknown sessions remain review cases. Completed sessions permit a
 * new request ONLY when fresh, complete, customer/mode-correct provider history
 * proves their exact referenced subscription terminal and no ongoing platform
 * subscription exists. Callers without that evidence (including EDU) fail closed.
 * Explicitly expired sessions cannot complete; elapsed deadlines prove nothing.
 * Unknown accepted requests with no session remain protected by retained owner
 * leases; this helper is not authorization to clear/recover those leases. */
export function assertPlatformCheckoutHistorySafe(
  sessions: CheckoutHistorySession[],
  evidence?: PlatformSubscriptionHistoryEvidence,
): void {
  if (evidence) assertPlatformSubscriptionHistorySafe(evidence);
  for (const session of sessions) {
    if (session.metadata?.type === 'fan_club_subscription') continue;
    if (session.status === 'expired') continue;
    if (session.status === 'complete' && evidence
      && referenceId(session.customer) === evidence.customerId && session.livemode === evidence.livemode) {
      const subscriptionId = referenceId(session.subscription);
      const matched = evidence.subscriptions.data.find(subscription => subscription.id === subscriptionId);
      if (matched && matched.metadata?.type !== 'fan_club_subscription'
        && (matched.status === 'canceled' || matched.status === 'incomplete_expired')) continue;
    }
    if (session.status !== 'open') throw new Error('Completed or uncertain subscription checkout requires billing review and subscription sync');
    if (session.metadata?.subscriptionCheckoutContract !== PLATFORM_SUBSCRIPTION_CHECKOUT_CONTRACT) {
      throw new Error('Legacy subscription checkout billing mode requires review; no replacement was created');
    }
  }
}
