import { vi } from 'vitest';
import type Stripe from 'stripe';
import type { UserSubscription } from '../drizzle/schema';
import { SUBSCRIPTION_PRODUCTS, PLAN_SLUG_MAP } from '../shared/products';
import type { PaidPlan } from './services/billingCatalog';
import type { BillingDependencies } from './services/billingPlanChange';
import type { BillingStore, QuoteRecord, OperationRecord } from './services/billingStore';
import type { BillingProjection } from './services/billingPaymentEvidence';
import { synchronizeSubscription, type SubscriptionRepository } from './services/subscriptionLifecycleService';
export const NOW = Date.parse('2026-12-04T05:00:00Z');
export const START = Math.floor(NOW / 1000) - 1296000;
export const END = Math.floor(NOW / 1000) + 1296000;
export const scope = { mode: 'test' as const, accountId: 'acct_platform' };
export function price(plan: PaidPlan = 'professional', interval: 'month'|'year' = 'month'): Stripe.Price {
  const config = SUBSCRIPTION_PRODUCTS[PLAN_SLUG_MAP[plan]];
  return { id: `price_${plan}_${interval}`, object: 'price', active: true, livemode: false, currency: 'usd', type: 'recurring',
    lookup_key: interval === 'month' ? config.lookupKey : config.yearlyLookupKey, unit_amount: interval === 'month' ? config.priceMonthly : config.priceYearly,
    recurring: { interval, interval_count: 1, usage_type: 'licensed' }, product: { id: `prod_${plan}`, active: true, livemode: false, object: 'product' },
  } as Stripe.Price;
}
export function subscription(): Stripe.Subscription {
  return { id: 'sub_current', object: 'subscription', customer: 'cus_owner', livemode: false, status: 'active', metadata: { userId: '7', plan: 'ARTIST_PROFESSIONAL' },
    latest_invoice: 'in_paid', trial_end: null, canceled_at: null, ended_at: null, pause_collection: null, pending_update: null, schedule: null, cancel_at: null,
    cancel_at_period_end: false, collection_method: 'charge_automatically', discounts: [], automatic_tax: { enabled: false }, default_tax_rates: [],
    payment_settings: { payment_method_types: ['card'] }, default_payment_method: 'pm_card', invoice_settings: { issuer: { type: 'self' } }, billing_mode: { type: 'classic' },
    items: { object: 'list', has_more: false, url: '/mock', data: [{ id: 'si_bundle', quantity: 1, price: price(), current_period_start: START, current_period_end: END, discounts: [], tax_rates: [] }] },
  } as unknown as Stripe.Subscription;
}
export function billing(): UserSubscription {
  return { id: 1, userId: 7, tier: 'professional', status: 'active', stripeCustomerId: 'cus_owner', stripeSubscriptionId: 'sub_current', stripePriceId: price().id,
    trialEndsAt: null, currentPeriodStart: new Date(START*1000), currentPeriodEnd: new Date(END*1000), cancelledAt: null, pausedAt: null, pauseExpiresAt: null, createdAt: new Date(NOW), updatedAt: new Date(NOW),
  };
}
export function line(amount: number, p = price(), prorated = false): Stripe.InvoiceLineItem {
  return { id: `il_${p.id}_${amount}`, amount, currency: 'usd', livemode: false, quantity: 1, parent: { type: 'subscription_item_details', subscription_item_details: { subscription_item: 'si_bundle', subscription: 'sub_current', proration: prorated } },
    pricing: { type: 'price_details', price_details: { price: p.id, product: `prod_${p.id}` } }, period: { start: prorated ? Math.floor(NOW/1000) : START, end: END },
  } as Stripe.InvoiceLineItem;
}
export function invoice(): Stripe.Invoice {
  return { id: 'in_paid', object: 'invoice', customer: 'cus_owner', livemode: false, currency: 'usd', status: 'paid', amount_due: 2900, amount_remaining: 0,
    parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_current' } }, status_transitions: { paid_at: START }, created: START,
    lines: { has_more: false, data: [line(2900)] }, total: 2900, subtotal: 2900, total_taxes: [], total_discount_amounts: [], starting_balance: 0, ending_balance: 0,
  } as unknown as Stripe.Invoice;
}
export function memoryStore() {
  const quotes = new Map<string, QuoteRecord>(); const ops = new Map<string, OperationRecord>(); let locked = false;
  const store: BillingStore = {
    async withOwnerLease(_,work) { if (locked) throw new Error('lease busy'); locked = true; try { return await work(); } finally { locked = false; } },
    async saveQuote(q) { quotes.set(q.id, structuredClone(q)); }, async quote(id) { return structuredClone(quotes.get(id) ?? null); },
    async operationByKey(userId,key) { return structuredClone([...ops.values()].find(o => o.userId === userId && o.idempotencyKey === key) ?? null); },
    async operationByQuote(id) { return structuredClone([...ops.values()].find(o => o.quoteId === id) ?? null); },
    async openOperation(userId) { return structuredClone([...ops.values()].find(o => o.userId === userId && !['applied','expired'].includes(o.state)) ?? null); },
    async saveOperation(o) { ops.set(o.id,structuredClone(o)); },
  };
  return { store, quotes, ops };
}
export function fixture() {
  const memory = memoryStore(); let now = NOW;
  let row = billing(); let projection: BillingProjection | null = null;
  const sub = subscription(); const paid = invoice();
  const preview = { ...invoice(), id: 'upcoming_in', status: 'draft', amount_due: 2500, total: 2500, subtotal: 2500,
    lines: { data: [line(-1450,price(),true),line(3950,price('enterprise'),true)], has_more: false } } as Stripe.Invoice;
  const customer = { id: 'cus_owner', livemode: false, metadata: { userId: '7' }, balance: 0, invoice_settings: { default_payment_method: 'pm_card' }, discount: null };
  const api = {
    accounts: { retrieve: vi.fn(async () => ({ id: scope.accountId })) },
    subscriptions: { retrieve: vi.fn(async () => structuredClone(sub)), list: vi.fn(async () => ({ data: [structuredClone(sub)], has_more: false })), update: vi.fn(async (_id,params) => {
      sub.items.data[0].price = price('enterprise'); paid.lines.data = [line(3950,price('enterprise'),true)]; paid.id = 'in_upgrade'; sub.latest_invoice = paid.id;
      return structuredClone(sub);
    }) },
    customers: { retrieve: vi.fn(async () => structuredClone(customer)) },
    prices: { list: vi.fn(async params => ({ data: [price((['starter','professional','enterprise'] as PaidPlan[]).find(p => params.lookup_keys[0].includes(p))!,params.lookup_keys[0].endsWith('yearly')?'year':'month')], has_more: false })), create: vi.fn() },
    products: { retrieve: vi.fn(async () => ({ id: 'prod_mock', active: true, livemode: false })), create: vi.fn() },
    paymentMethods: { retrieve: vi.fn(async () => ({ id: 'pm_card', type: 'card', customer: 'cus_owner', livemode: false })) },
    invoices: { retrieve: vi.fn(async () => structuredClone(paid)), createPreview: vi.fn(async () => structuredClone(preview)), list: vi.fn(async () => ({ data: [], has_more: false })), listLineItems: vi.fn() },
    subscriptionSchedules: { create: vi.fn(), update: vi.fn(), retrieve: vi.fn() }, checkout: { sessions: { create: vi.fn() } },
  };
  const stripe = api as unknown as Stripe;
  const repository: SubscriptionRepository = { async withUserLock(userId,work) {
    return work({ async getCurrent() { return row; }, async getProjection() { return projection; }, async save(data) { row = { ...row, ...data }; }, async saveProjection(p) { projection = p; } });
  } };
  const deps: BillingDependencies = { stripe, scope, store: memory.store, billing: async id => id === 7 ? structuredClone(row) : null, access: async () => structuredClone(row), hasEdu: async () => false, now: () => now,
    async synchronize(userId,subscriptionId) { await synchronizeSubscription({ stripeClient: stripe, subscriptionId, userId, expectedScope: scope, repository, now: new Date(now) }); },
  };
  return { ...memory, api, deps, sub, paid, preview, customer, row: () => row, setRow: (r: UserSubscription) => { row = r; }, projection: () => projection, setProjection: (p: BillingProjection | null) => { projection = p; }, setNow: (n: number) => { now = n; }, repository };
}
