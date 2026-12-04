import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';
import { createHash } from 'node:crypto';
import { PLAN_SLUG_MAP, SUBSCRIPTION_PRODUCTS } from '../shared/products';
import { price, subscription } from './billingTestFixtures.test-support';
import { assertPlatformCheckoutHistorySafe, classicSubscriptionCheckoutData, PLATFORM_SUBSCRIPTION_CHECKOUT_CONTRACT, platformSubscriptionCheckoutMetadata, type PlatformSubscriptionHistoryEvidence } from './services/subscriptionCheckoutContract';

const api = vi.hoisted(() => ({
  prices: { list: vi.fn() },
  products: { create: vi.fn(), retrieve: vi.fn() },
  customers: { retrieve: vi.fn() },
  subscriptions: { list: vi.fn(), update: vi.fn() },
  checkout: { sessions: { list: vi.fn(), create: vi.fn() } },
}));
vi.mock('stripe', () => ({ default: vi.fn(function () { return api; }) }));
vi.mock('./services/stripeWebhookMode', () => ({ getDefaultStripeApiKey: () => 'sk_test_checkout_contract_fixture' }));

let createCheckout: typeof import('./stripe').createSubscriptionCheckoutSession;
let findReusable: typeof import('./stripe').findReusableSubscriptionCheckout;
const input = {
  customerId: 'cus_owner', userId: '7', userEmail: 'artist@example.test', userName: 'Artist Fixture',
  successUrl: 'https://app.example.test/subscription/success', cancelUrl: 'https://app.example.test/pricing',
};

beforeAll(async () => {
  // A synthetic value enables the existing constructor branch. The SDK itself
  // is mocked above; no process credentials, dotenv files or sockets are used.
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_checkout_contract_fixture');
  createCheckout = (await import('./stripe')).createSubscriptionCheckoutSession;
  findReusable = (await import('./stripe')).findReusableSubscriptionCheckout;
});
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => {
  vi.clearAllMocks();
  api.prices.list.mockImplementation(async ({ lookup_keys }) => {
    const approved = (['starter', 'professional', 'enterprise'] as const)
      .flatMap(plan => (['month', 'year'] as const).map(interval => price(plan, interval)))
      .filter(p => lookup_keys.includes(p.lookup_key));
    return { data: approved, has_more: false };
  });
  api.customers.retrieve.mockResolvedValue({ id: 'cus_owner', livemode: false, metadata: { userId: '7' } });
  api.subscriptions.list.mockResolvedValue({ data: [], has_more: false });
  api.checkout.sessions.list.mockResolvedValue({ data: [], has_more: false });
  api.checkout.sessions.create.mockResolvedValue({ id: 'cs_fixture', url: 'https://checkout.example.test/new' });
});

const plans = (['starter', 'professional', 'enterprise'] as const)
  .flatMap(plan => (['month', 'year'] as const).map(interval => ({ plan, interval })));

const reuseInput = { ...input, plan: 'professional', interval: 'month' as const, useCredits: false };
function completedCheckout(overrides: Partial<Stripe.Checkout.Session> = {}) {
  return {
    id: 'cs_completed_legacy', mode: 'subscription' as const, status: 'complete' as const,
    customer: input.customerId, livemode: false, subscription: 'sub_current', created: 1, expires_at: 1,
    metadata: { userId: input.userId, plan: 'ARTIST_PROFESSIONAL', interval: 'month' },
    ...overrides,
  };
}
function terminalEvidence(status: 'canceled' | 'incomplete_expired' = 'canceled'): PlatformSubscriptionHistoryEvidence {
  return {
    customerId: input.customerId, livemode: false,
    subscriptions: { data: [{ ...subscription(), status }], has_more: false },
  };
}

describe('new regular platform subscription Checkout contract', () => {
  it.each(plans)('requests classic for new $plan/$interval with unchanged price, quantity, ownership and trial policy', async ({ plan, interval }) => {
    expect(await createCheckout({ ...input, plan, interval })).toBe('https://checkout.example.test/new');
    const [params, options] = api.checkout.sessions.create.mock.calls[0] as [Stripe.Checkout.SessionCreateParams, Stripe.RequestOptions];
    const config = SUBSCRIPTION_PRODUCTS[PLAN_SLUG_MAP[plan]];
    expect(params).toMatchObject({
      mode: 'subscription', customer: input.customerId, client_reference_id: input.userId,
      payment_method_types: ['card'], line_items: [{ price: price(plan, interval).id, quantity: 1 }],
      subscription_data: { billing_mode: { type: 'classic' }, metadata: { userId: '7', plan: config.key, interval } },
      metadata: { userId: '7', plan: config.key, interval, referralCreditsRequested: 'false' },
      success_url: input.successUrl, cancel_url: input.cancelUrl, allow_promotion_codes: true,
    });
    expect(params).not.toHaveProperty('billing_mode');
    expect(params.subscription_data?.billing_mode).toEqual({ type: 'classic' });
    expect(params.subscription_data?.trial_period_days).toBe(interval === 'month' && config.trialDays > 0 ? config.trialDays : undefined);
    expect(params.discounts).toBeUndefined();
    const fingerprint = createHash('sha256').update(JSON.stringify({
      customer: input.customerId, userId: input.userId, productKey: config.key, interval,
      coupon: null, success: input.successUrl, cancel: input.cancelUrl, previousId: 'initial',
    })).digest('hex');
    expect(options).toEqual({ idempotencyKey: `ologywood-subscription:${PLATFORM_SUBSCRIPTION_CHECKOUT_CONTRACT}:${fingerprint}` });
    expect(options.idempotencyKey).not.toBe(`ologywood-subscription:${fingerprint}`);
    expect(params.metadata).toMatchObject(platformSubscriptionCheckoutMetadata);
    expect(params.subscription_data?.metadata).toMatchObject(platformSubscriptionCheckoutMetadata);
    expect(api.subscriptions.update).not.toHaveBeenCalled();
    expect(api.products.create).not.toHaveBeenCalled();
  });

  it('keeps default Professional monthly trial and referral-coupon exclusion while selecting classic', async () => {
    await createCheckout(input);
    const plain = api.checkout.sessions.create.mock.calls[0][0];
    expect(plain.subscription_data).toMatchObject({ trial_period_days: 14, billing_mode: { type: 'classic' } });
    await createCheckout({ ...input, couponId: 'coupon_referral_fixture', useCredits: true });
    const referral = api.checkout.sessions.create.mock.calls[1][0];
    expect(referral.discounts).toEqual([{ coupon: 'coupon_referral_fixture' }]);
    expect(referral.allow_promotion_codes).toBeUndefined();
    expect(referral.subscription_data.trial_period_days).toBeUndefined();
    expect(referral.subscription_data.billing_mode).toEqual({ type: 'classic' });
    expect(referral.metadata.referralCreditsRequested).toBe('true');
  });

  it('does not reset a trial after any previous platform subscription, even a canceled flexible one', async () => {
    api.subscriptions.list.mockResolvedValue({ data: [{ ...subscription(), status: 'canceled', billing_mode: { type: 'flexible' } }], has_more: false });
    await createCheckout(input);
    expect(api.checkout.sessions.create.mock.calls[0][0].subscription_data).toEqual({
      metadata: { userId: '7', plan: 'ARTIST_PROFESSIONAL', interval: 'month', ...platformSubscriptionCheckoutMetadata }, billing_mode: { type: 'classic' },
    });
    expect(api.subscriptions.update).not.toHaveBeenCalled();
  });

  it.each([
    { status: 'canceled' as const, marked: false },
    { status: 'canceled' as const, marked: true },
    { status: 'incomplete_expired' as const, marked: false },
    { status: 'incomplete_expired' as const, marked: true },
  ])('allows completed history with exact fresh $status evidence (marked=$marked), creating versioned classic without another trial', async ({ status, marked }) => {
    const previous = completedCheckout(marked ? { metadata: { ...completedCheckout().metadata, ...platformSubscriptionCheckoutMetadata } } : {});
    api.checkout.sessions.list.mockResolvedValue({ data: [previous], has_more: false });
    api.subscriptions.list.mockResolvedValue({
      data: [{ ...subscription(), status, billing_mode: { type: 'flexible' } }], has_more: false,
    });
    expect(await findReusable(reuseInput)).toBeNull();
    expect(api.checkout.sessions.create).not.toHaveBeenCalled();
    expect(await createCheckout(input)).toBe('https://checkout.example.test/new');
    // Reuse and create must each read full provider history, not share cached or
    // local evidence. Flexible terminal history is never migrated or re-trialed.
    expect(api.customers.retrieve).toHaveBeenCalledTimes(2);
    expect(api.subscriptions.list.mock.calls).toEqual([
      [{ customer: input.customerId, status: 'all', limit: 100 }],
      [{ customer: input.customerId, status: 'all', limit: 100 }],
    ]);
    const [params, options] = api.checkout.sessions.create.mock.calls[0];
    expect(params.subscription_data).toEqual({
      billing_mode: { type: 'classic' },
      metadata: { userId: '7', plan: 'ARTIST_PROFESSIONAL', interval: 'month', ...platformSubscriptionCheckoutMetadata },
    });
    const fingerprint = createHash('sha256').update(JSON.stringify({
      customer: input.customerId, userId: input.userId, productKey: 'ARTIST_PROFESSIONAL', interval: 'month',
      coupon: null, success: input.successUrl, cancel: input.cancelUrl, previousId: previous.id,
    })).digest('hex');
    expect(options).toEqual({ idempotencyKey: `ologywood-subscription:${PLATFORM_SUBSCRIPTION_CHECKOUT_CONTRACT}:${fingerprint}` });
    expect(api.subscriptions.update).not.toHaveBeenCalled();
    expect(api.products.create).not.toHaveBeenCalled();
  });

  it('accepts expanded provider references only by identity, still using fresh subscription status', async () => {
    api.checkout.sessions.list.mockResolvedValue({ data: [completedCheckout({
      customer: { id: input.customerId } as Stripe.Customer,
      subscription: { ...subscription(), status: 'active' },
    })], has_more: false });
    api.subscriptions.list.mockResolvedValue(terminalEvidence().subscriptions);
    expect(await findReusable(reuseInput)).toBeNull();
    await createCheckout(input);
    expect(api.checkout.sessions.create).toHaveBeenCalledTimes(1);
    expect(api.checkout.sessions.create.mock.calls[0][0].subscription_data.trial_period_days).toBeUndefined();
  });

  it.each([
    'active', 'past_due', 'incomplete', 'trialing', 'unpaid', 'paused', 'unknown',
    'truncated', 'missing completeness', 'cross-customer subscription', 'wrong-mode subscription',
    'missing matched subscription', 'missing subscription reference', 'cross-customer checkout',
    'wrong-mode checkout', 'missing checkout mode', 'missing checkout customer',
    'competing ongoing subscription', 'duplicate subscription identity', 'fan-club match',
    'wrong customer owner', 'wrong customer identity', 'wrong customer mode',
  ])('blocks completed history in reuse AND creation with %s, without mutation', async scenario => {
    const previous = completedCheckout();
    const evidence = terminalEvidence();
    if (['active', 'past_due', 'incomplete', 'trialing', 'unpaid', 'paused', 'unknown'].includes(scenario)) {
      evidence.subscriptions.data[0].status = scenario as Stripe.Subscription.Status;
    }
    if (scenario === 'truncated') evidence.subscriptions.has_more = true;
    if (scenario === 'missing completeness') delete (evidence.subscriptions as Partial<typeof evidence.subscriptions>).has_more;
    if (scenario === 'cross-customer subscription') evidence.subscriptions.data[0].customer = 'cus_someone_else';
    if (scenario === 'wrong-mode subscription') evidence.subscriptions.data[0].livemode = true;
    if (scenario === 'missing matched subscription') previous.subscription = 'sub_missing';
    if (scenario === 'missing subscription reference') previous.subscription = null;
    if (scenario === 'cross-customer checkout') previous.customer = 'cus_someone_else';
    if (scenario === 'wrong-mode checkout') previous.livemode = true;
    if (scenario === 'missing checkout mode') delete (previous as Partial<typeof previous>).livemode;
    if (scenario === 'missing checkout customer') previous.customer = null;
    if (scenario === 'competing ongoing subscription') evidence.subscriptions.data.push({ ...subscription(), id: 'sub_competing', status: 'past_due' });
    if (scenario === 'duplicate subscription identity') evidence.subscriptions.data.push({ ...evidence.subscriptions.data[0] });
    if (scenario === 'fan-club match') evidence.subscriptions.data[0].metadata = { type: 'fan_club_subscription' };
    if (scenario === 'wrong customer owner') api.customers.retrieve.mockResolvedValue({ id: input.customerId, livemode: false, metadata: { userId: '8' } });
    if (scenario === 'wrong customer identity') api.customers.retrieve.mockResolvedValue({ id: 'cus_someone_else', livemode: false, metadata: { userId: input.userId } });
    if (scenario === 'wrong customer mode') api.customers.retrieve.mockResolvedValue({ id: input.customerId, livemode: true, metadata: { userId: input.userId } });
    api.checkout.sessions.list.mockResolvedValue({ data: [previous], has_more: false });
    api.subscriptions.list.mockResolvedValue(evidence.subscriptions);
    await expect(findReusable(reuseInput)).rejects.toThrow(/review|sync/);
    await expect(createCheckout(input)).rejects.toThrow(/review|sync/);
    expect(api.checkout.sessions.create).not.toHaveBeenCalled();
    expect(api.subscriptions.update).not.toHaveBeenCalled();
    expect(api.products.create).not.toHaveBeenCalled();
  });

  it('never treats expanded terminal status or terminal-looking metadata as fresh provider proof', async () => {
    api.checkout.sessions.list.mockResolvedValue({ data: [completedCheckout({
      subscription: { ...subscription(), status: 'canceled' },
      metadata: { ...completedCheckout().metadata, subscriptionStatus: 'canceled' },
    })], has_more: false });
    // A fresh empty list cannot prove the exact referenced subscription terminal.
    await expect(findReusable(reuseInput)).rejects.toThrow(/sync/);
    await expect(createCheckout(input)).rejects.toThrow(/sync/);
    expect(api.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it('rechecks provider history after a successful reuse preflight before creating', async () => {
    api.checkout.sessions.list.mockResolvedValue({ data: [completedCheckout()], has_more: false });
    api.subscriptions.list.mockResolvedValueOnce(terminalEvidence().subscriptions)
      .mockResolvedValueOnce({ data: [subscription()], has_more: false });
    expect(await findReusable(reuseInput)).toBeNull();
    await expect(createCheckout(input)).rejects.toThrow(/plan-change review/);
    expect(api.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it.each(['classic', 'flexible'] as const)('keeps ongoing %s subscriptions behind separate plan-change review, with no creation or migration', async type => {
    api.subscriptions.list.mockResolvedValue({ data: [{ ...subscription(), billing_mode: { type } }], has_more: false });
    await expect(createCheckout(input)).rejects.toThrow('Existing subscription must use plan-change review');
    expect(api.checkout.sessions.create).not.toHaveBeenCalled();
    expect(api.subscriptions.update).not.toHaveBeenCalled();
  });

  it('does not apply platform billing mode to existing Fan Club subscriptions or let them suppress a first platform trial', async () => {
    api.subscriptions.list.mockResolvedValue({ data: [{ ...subscription(), metadata: { type: 'fan_club_subscription' }, billing_mode: { type: 'flexible' } }], has_more: false });
    await createCheckout(input);
    expect(api.checkout.sessions.create.mock.calls[0][0].subscription_data).toMatchObject({ trial_period_days: 14, billing_mode: { type: 'classic' } });
    expect(api.subscriptions.update).not.toHaveBeenCalled();
  });

  it('reuses only a matching open Checkout bearing the new creation-contract marker, without writes', async () => {
    api.checkout.sessions.list.mockResolvedValue({ data: [{
      id: 'cs_existing', mode: 'subscription', status: 'open', created: 1,
      expires_at: Math.floor(Date.now() / 1000) + 3600, url: 'https://checkout.example.test/existing',
      metadata: { userId: '7', plan: 'ARTIST_PROFESSIONAL', interval: 'month', ...platformSubscriptionCheckoutMetadata },
    }], has_more: false });
    expect(await createCheckout(input)).toBe('https://checkout.example.test/existing');
    expect(api.checkout.sessions.create).not.toHaveBeenCalled();
    expect(api.subscriptions.update).not.toHaveBeenCalled();
  });

  it.each(['open', 'complete', null])('blocks legacy %s session in BOTH reuse and create paths without replacement or old-key replay', async status => {
    api.checkout.sessions.list.mockResolvedValue({ data: [{
      id: 'cs_legacy', mode: 'subscription', status, created: 1, expires_at: 9999999999,
      url: 'https://checkout.example.test/legacy', metadata: { userId: '7', plan: 'ARTIST_PROFESSIONAL', interval: 'month' },
    }], has_more: false });
    await expect(findReusable({ ...input, plan: 'professional', interval: 'month', useCredits: false })).rejects.toThrow(/review/);
    await expect(createCheckout(input)).rejects.toThrow(/review/);
    expect(api.checkout.sessions.create).not.toHaveBeenCalled();
    expect(api.subscriptions.update).not.toHaveBeenCalled();
  });

  it('does not replace a completed new-contract Checkout merely because its local subscription has not appeared', async () => {
    api.checkout.sessions.list.mockResolvedValue({ data: [{ mode: 'subscription', status: 'complete', metadata: { userId: '7', ...platformSubscriptionCheckoutMetadata } }], has_more: false });
    await expect(createCheckout(input)).rejects.toThrow(/sync/);
    expect(api.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it('allows a distinct new versioned request only after provider-confirmed legacy session expiration', async () => {
    api.checkout.sessions.list.mockResolvedValue({ data: [{
      id: 'cs_expired_legacy', mode: 'subscription', status: 'expired', created: 1,
      metadata: { userId: '7', plan: 'ARTIST_PROFESSIONAL', interval: 'month' },
    }], has_more: false });
    await createCheckout(input);
    expect(api.checkout.sessions.create.mock.calls[0][1].idempotencyKey).toMatch(/^ologywood-subscription:platform-classic-v1:/);
    expect(api.checkout.sessions.create.mock.calls[0][0].subscription_data.billing_mode).toEqual({ type: 'classic' });
  });

  it('cannot infer an old session is expired from its deadline alone, or rotate a mismatched new open request', async () => {
    api.checkout.sessions.list.mockResolvedValue({ data: [{
      mode: 'subscription', status: 'open', expires_at: 1, metadata: { userId: '7', ...platformSubscriptionCheckoutMetadata },
    }], has_more: false });
    await expect(createCheckout(input)).rejects.toThrow(/review/);
    expect(api.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it('fails closed on truncated Checkout history in both caller-facing paths', async () => {
    api.checkout.sessions.list.mockResolvedValue({ data: [], has_more: true });
    await expect(findReusable({ ...input, plan: 'professional', interval: 'month', useCredits: false })).rejects.toThrow(/history/);
    await expect(createCheckout(input)).rejects.toThrow(/history/);
    expect(api.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it('retains the exact create body and idempotency key across an uncertain-provider retry', async () => {
    api.checkout.sessions.create.mockRejectedValueOnce(new Error('fixture timeout after acceptance'));
    await expect(createCheckout(input)).rejects.toThrow('fixture timeout');
    await createCheckout(input);
    expect(api.checkout.sessions.create.mock.calls[1]).toEqual(api.checkout.sessions.create.mock.calls[0]);
  });

  it.each(['unavailable price', 'wrong owner', 'incomplete history'])('fails closed on %s without creating a Checkout or changing subscriptions', async scenario => {
    if (scenario === 'unavailable price') api.prices.list.mockResolvedValue({ data: [], has_more: false });
    if (scenario === 'wrong owner') api.customers.retrieve.mockResolvedValue({ id: 'cus_owner', metadata: { userId: '8' } });
    if (scenario === 'incomplete history') api.subscriptions.list.mockResolvedValue({ data: [], has_more: true });
    await expect(createCheckout(input)).rejects.toThrow();
    expect(api.checkout.sessions.create).not.toHaveBeenCalled();
    expect(api.subscriptions.update).not.toHaveBeenCalled();
  });
});

describe('checkout history helper explicit evidence boundary (including EDU callers)', () => {
  it.each([false, true])('keeps completed history conservative without explicit evidence (marked=%s)', marked => {
    const previous = completedCheckout(marked ? { metadata: { ...platformSubscriptionCheckoutMetadata } } : {});
    expect(() => assertPlatformCheckoutHistorySafe([previous])).toThrow(/sync/);
    // EDU adapters have their own normalized IDs; those alone must not opt in.
    expect(() => assertPlatformCheckoutHistorySafe([{
      status: 'complete', metadata: { ...platformSubscriptionCheckoutMetadata },
      customerId: input.customerId, subscriptionId: 'sub_current', livemode: false,
    } as Parameters<typeof assertPlatformCheckoutHistorySafe>[0][number]])).toThrow(/sync/);
  });

  it.each(['canceled', 'incomplete_expired'] as const)('allows a completed session only with explicit complete matching %s provider evidence', status => {
    expect(() => assertPlatformCheckoutHistorySafe([completedCheckout()], terminalEvidence(status))).not.toThrow();
  });

  it.each(['open', null, 'unknown'])('does not let terminal evidence bypass legacy %s session review', status => {
    const previous = { ...completedCheckout(), status, expires_at: 1 };
    expect(() => assertPlatformCheckoutHistorySafe([previous], terminalEvidence())).toThrow(/review/);
  });

  it('requires matching terminal evidence for every completed session, not merely one', () => {
    expect(() => assertPlatformCheckoutHistorySafe([
      completedCheckout(), completedCheckout({ id: 'cs_other', subscription: 'sub_unmatched' }),
    ], terminalEvidence())).toThrow(/sync/);
  });
});

describe('typed Stripe 20.1.2 Checkout billing-mode helper', () => {
  it('preserves subscription options without mutating input or sharing a mutable billing-mode object', () => {
    const source = { metadata: { userId: '7' }, trial_period_days: 14 };
    const first = classicSubscriptionCheckoutData(source);
    first.billing_mode!.type = 'flexible';
    expect(source).toEqual({ metadata: { userId: '7' }, trial_period_days: 14 });
    expect(classicSubscriptionCheckoutData(source)).toEqual({ ...source, billing_mode: { type: 'classic' } });
  });

  it('serializes the official nested classic field using the real SDK without network transport', async () => {
    const { default: RealStripe } = await vi.importActual<typeof import('stripe')>('stripe');
    const request = vi.fn(async () => ({
      getStatusCode: () => 200, getHeaders: () => ({ 'request-id': 'req_checkout_fixture' }),
      getRawResponse: () => ({}),
      toJSON: async () => ({ id: 'cs_fixture', object: 'checkout.session', url: 'https://checkout.example.test/sdk' }),
    }));
    const client = new RealStripe('sk_test_checkout_serialization_fixture', {
      apiVersion: '2025-12-15.clover', maxNetworkRetries: 0,
      httpClient: { getClientName: () => 'network-denied-fixture', makeRequest: request } as unknown as Stripe.HttpClient,
    });
    await client.checkout.sessions.create({
      mode: 'subscription', customer: 'cus_owner', line_items: [{ price: 'price_fixture', quantity: 1 }],
      success_url: input.successUrl, subscription_data: classicSubscriptionCheckoutData({ metadata: { userId: '7' } }),
    });
    const args = request.mock.calls[0] as unknown as [string, number, string, string, Record<string, string>, string];
    expect(args[0]).toBe('api.stripe.com');
    expect(args[2]).toBe('/v1/checkout/sessions');
    expect(args[3]).toBe('POST');
    expect(args[4]['Stripe-Version']).toBe('2025-12-15.clover');
    const body = new URLSearchParams(args[5]);
    expect(body.get('subscription_data[billing_mode][type]')).toBe('classic');
    expect(body.get('subscription_data[metadata][userId]')).toBe('7');
    expect(body.has('billing_mode[type]')).toBe(false);
  });
});
