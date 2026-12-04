import type Stripe from 'stripe';
import { createHash, randomUUID } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import type { UserSubscription } from '../../drizzle/schema';
import type { SubscriptionEntitlementInput } from '../../shared/subscriptionEntitlements';
import { assertSubscriptionOwner, catalogIdentity, planRank, refId, resolveApprovedPrice, safeInvoiceUrl, singleBundle, validatePrice, type BillingScope, type PaidPlan } from './billingCatalog';
import { allInvoiceLines, invoiceSubscriptionId } from './billingPaymentEvidence';
import { decode, scopeMatches, type BillingStore, type OperationRecord, type QuoteRecord } from './billingStore';
import { synchronizeSubscription } from './subscriptionLifecycleService';

export type PlanChangeInput = { plan: PaidPlan; interval: 'month' | 'year'; timing: 'auto' | 'renewal' | 'immediate' };
export type QuoteAmounts = { currency: 'usd'; amountDue: number; total: number; subtotal: number; tax: number; discount: number; startingBalance: number; endingBalance: number | null; proration: number; lines: { amount: number; proration: boolean; start: number; end: number; label: string }[] };
export type QuotedChange = {
  input: PlanChangeInput; scope: BillingScope; subscriptionId: string; customerId: string; itemId: string; currentPriceId: string; targetPriceId: string;
  kind: 'immediate' | 'renewal'; prorationDate: number; effectiveAt: number; renewalAt: number; recurringAmount: number; amounts: QuoteAmounts;
  stateHash: string;
  schedulePlan?: { scheduleId: string; params: Stripe.SubscriptionScheduleUpdateParams };
};
export type PublicQuote = { quoteId: string; fingerprint: string; expiresAt: number; plan: PaidPlan; interval: 'month' | 'year'; timing: 'immediate' | 'renewal'; effectiveAt: number; renewalAt: number; recurringAmount: number; amounts: QuoteAmounts };
export type ChangeStatus = { operationId: string; state: OperationRecord['state']; paymentUrl: string | null; message: string };
export interface BillingDependencies {
  stripe: Stripe; scope: BillingScope; store: BillingStore;
  billing(userId: number): Promise<UserSubscription | null>;
  access(userId: number): Promise<SubscriptionEntitlementInput | null>;
  hasEdu(userId: number): Promise<boolean>;
  now?: () => number;
  synchronize?: (userId: number, subscriptionId: string) => Promise<void>;
}
const clock = (d: BillingDependencies) => d.now?.() ?? Date.now();
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).filter(([,v]) => v !== undefined).sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => `${JSON.stringify(k)}:${stable(v)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
export const billingHash = (value: unknown) => createHash('sha256').update(stable(value)).digest('hex');
function block(message = 'This subscription needs billing review; no new subscription was created.'): never { throw new TRPCError({ code: 'PRECONDITION_FAILED', message }); }
function changed(): never { throw new TRPCError({ code: 'CONFLICT', message: 'Your plan or quote changed. Review a new quote.' }); }
function owned(record: QuoteRecord | OperationRecord, userId: number, scope: BillingScope) {
  if (record.userId !== userId) throw new TRPCError({ code: 'FORBIDDEN', message: 'Only the billing owner can change this plan' });
  if (!scopeMatches(record, scope)) block('Billing environment changed. Contact billing support.');
}
function emptyAmounts(): QuoteAmounts { return { currency: 'usd', amountDue: 0, total: 0, subtotal: 0, tax: 0, discount: 0, startingBalance: 0, endingBalance: null, proration: 0, lines: [] }; }
export async function normalizedPreview(client: Stripe, invoice: Stripe.Invoice, itemId: string): Promise<QuoteAmounts> {
  const lines = await allInvoiceLines(client, invoice);
  // Launch supports same-interval upgrades only: renewal/pending-invoice items
  // must not be misrepresented as the incremental amount charged now.
  if (invoice.currency !== 'usd' || !lines.length || lines.some(line => !line.parent?.subscription_item_details?.proration
    || line.parent.subscription_item_details.subscription_item !== itemId || line.currency !== 'usd')) block('This invoice contains additional charges that require billing review.');
  const amounts: QuoteAmounts = { currency: 'usd', amountDue: invoice.amount_due, total: invoice.total, subtotal: invoice.subtotal,
    tax: (invoice.total_taxes ?? []).reduce((sum, t) => sum + t.amount, 0),
    discount: (invoice.total_discount_amounts ?? []).reduce((sum, t) => sum + t.amount, 0),
    startingBalance: invoice.starting_balance, endingBalance: invoice.ending_balance,
    proration: lines.reduce((sum, line) => sum + line.amount, 0),
    lines: lines.map(line => ({ amount: line.amount, proration: true, start: line.period.start * 1000, end: line.period.end * 1000, label: line.amount < 0 ? 'Unused plan credit' : 'Remaining plan charge' })),
  };
  if ([amounts.amountDue, amounts.total, amounts.subtotal, amounts.tax, amounts.discount, amounts.startingBalance, amounts.proration].some(x => !Number.isSafeInteger(x)) || amounts.amountDue < 0) block();
  return amounts;
}
async function prepare(userId: number, input: PlanChangeInput, d: BillingDependencies, fixedDate?: number): Promise<QuotedChange> {
  const access = await d.access(userId);
  if (access?.isComplimentary && ['platform_owner', 'complimentary_grant'].includes(access.accessSource ?? '')) block('Complimentary access does not require paid checkout or a paid plan change.');
  const billing = await d.billing(userId);
  if (!billing?.stripeSubscriptionId || !billing.stripeCustomerId) block('No existing billing subscription. Choose a new plan through checkout.');
  const subscription = await d.stripe.subscriptions.retrieve(billing.stripeSubscriptionId);
  assertSubscriptionOwner(subscription, userId, billing.stripeCustomerId, d.scope);
  const item = singleBundle(subscription);
  const current = await validatePrice(d.stripe, item.price, d.scope);
  const customer = await d.stripe.customers.retrieve(billing.stripeCustomerId);
  if (customer.deleted || customer.livemode !== (d.scope.mode === 'live') || (customer.metadata.userId && customer.metadata.userId !== String(userId))) block();
  const subscriptions = await d.stripe.subscriptions.list({ customer: customer.id, status: 'all', limit: 100 });
  if (subscriptions.has_more || subscriptions.data.some(s => s.id !== subscription.id && s.metadata.type !== 'fan_club_subscription' && !['canceled', 'incomplete_expired'].includes(s.status))) block('Multiple ongoing subscriptions require billing review.');
  if (subscription.status !== 'active' || subscription.billing_mode.type !== 'classic' || subscription.pending_update || subscription.schedule || subscription.cancel_at_period_end || subscription.cancel_at
    || subscription.pause_collection || subscription.collection_method !== 'charge_automatically'
    || subscription.payment_settings?.payment_method_types?.some(t => t !== 'card')
    || subscription.discounts.length || item.discounts.length || subscription.metadata.eduVerificationId || await d.hasEdu(userId)) block('Resolve any trial, pending change, cancellation, or special discount with billing support before changing this plan.');
  const methodId = refId(subscription.default_payment_method) ?? refId(customer.invoice_settings.default_payment_method);
  if (!methodId) block('A verified card payment method is required for self-service plan changes.');
  const method = await d.stripe.paymentMethods.retrieve(methodId);
  if (method.type !== 'card' || refId(method.customer) !== customer.id || method.livemode !== subscription.livemode) block();
  if (customer.discount) block('A customer discount requires billing review before changing plans.');
  const openInvoices = await d.stripe.invoices.list({ customer: customer.id, status: 'open', limit: 1 });
  const badDebt = await d.stripe.invoices.list({ customer: customer.id, status: 'uncollectible', limit: 1 });
  if (openInvoices.data.length || badDebt.data.length) block('Resolve the outstanding invoice before changing plans.');
  const latestId = refId(subscription.latest_invoice);
  if (!latestId) block('A verified paid invoice is required before changing plans.');
  const invoice = await d.stripe.invoices.retrieve(latestId);
  if (invoice.status !== 'paid' || invoice.amount_remaining !== 0 || invoiceSubscriptionId(invoice) !== subscription.id || refId(invoice.customer) !== customer.id || invoice.livemode !== subscription.livemode) block('Resolve the outstanding invoice before changing plans.');
  // Seed/refresh payment evidence through the one projector before a prorated
  // upgrade can replace latest_invoice with its remainder-only invoice.
  if (d.synchronize) await d.synchronize(userId, subscription.id);
  else await synchronizeSubscription({ stripeClient: d.stripe, subscriptionId: subscription.id, userId, expectedScope: d.scope });
  const qualifying = await d.billing(userId);
  if (qualifying?.status !== 'active' || qualifying.tier !== current.plan || qualifying.stripePriceId !== item.price.id) block('The current paid service period could not be verified. Contact billing support.');
  const target = await resolveApprovedPrice(d.stripe, input.plan, input.interval, d.scope);
  if (target.id === item.price.id) block('You are already on this plan and billing interval.');
  const sameInterval = input.interval === current.interval;
  const upgrading = planRank[input.plan] > planRank[current.plan];
  const kind = input.timing === 'renewal' || !upgrading || !sameInterval ? 'renewal' : 'immediate';
  if (input.timing === 'immediate' && kind !== 'immediate') block('Immediate interval changes and downgrades require billing review. Choose renewal instead.');
  const date = fixedDate ?? Math.floor(clock(d) / 1000);
  if (date < item.current_period_start || date >= item.current_period_end || clock(d) >= item.current_period_end * 1000) changed();
  let amounts = emptyAmounts();
  if (kind === 'immediate') {
    const preview = await d.stripe.invoices.createPreview({ subscription: subscription.id, subscription_details: {
      items: [{ id: item.id, price: target.id, quantity: 1 }], proration_behavior: 'always_invoice', proration_date: date,
    } });
    if (preview.livemode !== subscription.livemode || refId(preview.customer) !== customer.id) block();
    amounts = await normalizedPreview(d.stripe, preview, item.id);
  } else assertSimpleSchedule(subscription);
  return { input, scope: d.scope, subscriptionId: subscription.id, customerId: customer.id, itemId: item.id, currentPriceId: item.price.id,
    targetPriceId: target.id, kind, prorationDate: date, effectiveAt: (kind === 'immediate' ? date : item.current_period_end) * 1000,
    renewalAt: item.current_period_end * 1000, recurringAmount: target.unit_amount!, amounts,
    stateHash: billingHash({ subscription, customer: { balance: customer.balance, tax: customer.tax, address: customer.address, shipping: customer.shipping, tax_exempt: customer.tax_exempt, invoice_settings: customer.invoice_settings, discount: customer.discount }, invoice: { id: invoice.id, status: invoice.status, amount_remaining: invoice.amount_remaining }, target }),
  };
}
function assertSimpleSchedule(s: Stripe.Subscription) {
  // Reject special configurations rather than drop them while copying phases.
  const item = singleBundle(s);
  if (s.automatic_tax.enabled || s.default_tax_rates?.length || item.tax_rates?.length || s.application_fee_percent || s.transfer_data
    || s.on_behalf_of || s.billing_thresholds || item.billing_thresholds || s.pending_invoice_item_interval
    || s.invoice_settings.issuer?.type === 'account' || s.billing_mode.type !== 'classic') block('This tax, Connect, threshold, or flexible billing configuration requires a reviewed schedule.');
}
export async function previewPlanChange(userId: number, input: PlanChangeInput, d: BillingDependencies): Promise<PublicQuote> {
  return d.store.withOwnerLease(userId, async () => {
    if (await d.store.openOperation(userId)) block('A billing change is still processing. Check its status instead of starting another checkout.');
    const payload = await prepare(userId, input, d);
    const createdAt = clock(d); const expiresAt = Math.min(createdAt + 300_000, payload.renewalAt);
    const q: QuoteRecord = { id: randomUUID(), userId, fingerprint: billingHash({ userId, payload, expiresAt }), mode: d.scope.mode, accountId: d.scope.accountId, payload, expiresAt, createdAt };
    await d.store.saveQuote(q);
    return { quoteId: q.id, fingerprint: q.fingerprint, expiresAt, plan: input.plan, interval: input.interval, timing: payload.kind,
      effectiveAt: payload.effectiveAt, renewalAt: payload.renewalAt, recurringAmount: payload.recurringAmount, amounts: payload.amounts };
  });
}
function operationView(o: OperationRecord, url: string | null = null): ChangeStatus {
  const message = o.state === 'applied' ? 'Your paid plan change is verified.' : o.state === 'scheduled' ? 'Your change is scheduled for renewal; current access is unchanged.'
    : o.state === 'requires_action' ? 'Complete payment authentication to finish your upgrade.' : o.state === 'awaiting_payment' ? 'Payment is required; your new plan is not active.'
    : o.state === 'expired' ? 'This pending change expired. Review billing before requesting another change.' : 'We’re confirming your billing change. Please don’t start another checkout.';
  return { operationId: o.id, state: o.state, paymentUrl: url, message };
}
async function reconcile(o: OperationRecord, d: BillingDependencies): Promise<ChangeStatus> {
  const q = decode<QuotedChange>(o.payload);
  const billing = await d.billing(o.userId);
  if (billing?.stripeSubscriptionId !== q.subscriptionId || billing.stripeCustomerId !== q.customerId) block();
  const subscription = await d.stripe.subscriptions.retrieve(q.subscriptionId);
  assertSubscriptionOwner(subscription, o.userId, q.customerId, d.scope);
  const item = singleBundle(subscription); let url: string | null = null;
  if (q.kind === 'renewal' && subscription.schedule) {
    const schedule = await d.stripe.subscriptionSchedules.retrieve(refId(subscription.schedule)!);
    if (schedule.metadata?.billingOperationId === o.id && schedule.livemode === subscription.livemode
      && schedule.phases.some(p => p.start_date * 1000 === q.effectiveAt && refId(p.items[0]?.price) === q.targetPriceId && p.items[0]?.quantity === 1)) o.state = 'scheduled';
    else o.state = 'reconciliation_required';
  } else if (subscription.pending_update) {
    const id = refId(subscription.latest_invoice); const invoice = id ? await d.stripe.invoices.retrieve(id) : null;
    if (invoice && invoiceSubscriptionId(invoice) === subscription.id && refId(invoice.customer) === q.customerId && invoice.livemode === subscription.livemode) {
      url = safeInvoiceUrl(invoice.hosted_invoice_url);
      o.state = url ? 'requires_action' : 'awaiting_payment';
    } else o.state = 'processing';
  } else if (item.price.id === q.targetPriceId) {
    if (d.synchronize) await d.synchronize(o.userId, subscription.id);
    else await synchronizeSubscription({ stripeClient: d.stripe, subscriptionId: subscription.id, userId: o.userId, expectedScope: d.scope });
    const verified = await d.billing(o.userId);
    o.state = verified?.tier === q.input.plan && verified.status === 'active' && verified.stripePriceId === q.targetPriceId ? 'applied' : 'reconciliation_required';
  } else if (['awaiting_payment','requires_action'].includes(o.state)) {
    if (d.synchronize) await d.synchronize(o.userId, subscription.id);
    else await synchronizeSubscription({ stripeClient: d.stripe, subscriptionId: subscription.id, userId: o.userId, expectedScope: d.scope });
    o.state = 'expired';
  }
  else if (o.state !== 'prepared') o.state = 'reconciliation_required';
  o.updatedAt = clock(d); await d.store.saveOperation(o);
  return operationView(o, url);
}
export async function confirmPlanChange(userId: number, input: { quoteId: string; fingerprint: string; idempotencyKey: string }, d: BillingDependencies): Promise<ChangeStatus> {
  return d.store.withOwnerLease(userId, async () => {
    const existing = await d.store.operationByKey(userId, input.idempotencyKey);
    if (existing) {
      owned(existing, userId, d.scope);
      const quote = await d.store.quote(input.quoteId);
      if (existing.quoteId !== input.quoteId || !quote || quote.fingerprint !== input.fingerprint) changed();
      if (existing.state === 'expired') return operationView(existing);
      if (['prepared','processing','reconciliation_required'].includes(existing.state)) return execute(existing, d);
      return reconcile(existing, d);
    }
    const quote = await d.store.quote(input.quoteId);
    if (!quote) changed(); owned(quote, userId, d.scope);
    if (quote.fingerprint !== input.fingerprint || clock(d) >= quote.expiresAt) changed();
    if (await d.store.operationByQuote(quote.id) || await d.store.openOperation(userId)) changed();
    const payload = decode<QuotedChange>(quote.payload);
    const fresh = await prepare(userId, payload.input, d, payload.prorationDate);
    if (clock(d) >= quote.expiresAt || billingHash(fresh) !== billingHash(payload)) changed();
    const op: OperationRecord = { id: randomUUID(), quoteId: quote.id, userId, idempotencyKey: input.idempotencyKey, state: 'prepared',
      mode: d.scope.mode, accountId: d.scope.accountId, payload, createdAt: clock(d), updatedAt: clock(d) };
    // Durable intent commits BEFORE any provider mutation. Never rollback this
    // record with the projection, and never substitute a new provider key.
    await d.store.saveOperation(op, true);
    return execute(op, d);
  });
}
async function execute(o: OperationRecord, d: BillingDependencies): Promise<ChangeStatus> {
  owned(o, o.userId, d.scope); const q = decode<QuotedChange>(o.payload);
  if (clock(d) - o.createdAt >= 23 * 60 * 60 * 1000) return reconcile({ ...o, state: 'reconciliation_required' }, d);
  // Recovery first: provider success + DB failure must not start a second change.
  const s = await d.stripe.subscriptions.retrieve(q.subscriptionId);
  assertSubscriptionOwner(s, o.userId, q.customerId, d.scope);
  if (singleBundle(s).price.id === q.targetPriceId || s.pending_update) return reconcile(o, d);
  const quote = await d.store.quote(o.quoteId);
  if (!quote || clock(d) >= quote.expiresAt) {
    o.state = 'reconciliation_required'; o.updatedAt = clock(d); await d.store.saveOperation(o);
    return operationView(o);
  }
  if (!s.schedule && o.state !== 'prepared') {
    const fresh = await prepare(o.userId, q.input, d, q.prorationDate);
    const { schedulePlan: _ignored, ...original } = q;
    if (billingHash(fresh) !== billingHash(original)) changed();
  }

  if (s.schedule && q.kind === 'immediate') block();
  const billing = await d.billing(o.userId);
  if (billing?.stripeSubscriptionId !== q.subscriptionId || billing.stripeCustomerId !== q.customerId || singleBundle(s).id !== q.itemId
    || singleBundle(s).current_period_end * 1000 !== q.renewalAt || clock(d) >= q.renewalAt) block();
  if (singleBundle(s).price.id !== q.currentPriceId || s.status !== 'active' || s.cancel_at_period_end || s.cancel_at) block();
  if (s.pause_collection || s.discounts.length || singleBundle(s).discounts.length || s.metadata.eduVerificationId
    || s.billing_mode.type !== 'classic' || s.collection_method !== 'charge_automatically' || await d.hasEdu(o.userId)) block('A pause or special discount requires billing review before this plan change.');
  o.state = 'processing'; o.updatedAt = clock(d); await d.store.saveOperation(o);
  try {
    if (q.kind === 'immediate') {
      await d.store.assertOwnerLease?.(o.userId);
      await d.stripe.subscriptions.update(q.subscriptionId, { items: [{ id: q.itemId, price: q.targetPriceId, quantity: 1 }],
        payment_behavior: 'pending_if_incomplete', proration_behavior: 'always_invoice', proration_date: q.prorationDate,
      }, { idempotencyKey: `ologywood-billing:${o.id}:update` });
    } else await scheduleRenewal(o, q, s, d);
    return await reconcile(o, d);
  } catch {
    // Provider failures and persistence failures are both ambiguous. The same
    // quote/key can resume; do not expose provider internals or URLs in logs.
    o.state = 'reconciliation_required'; o.updatedAt = clock(d);
    await d.store.saveOperation(o);
    return operationView(o);
  }
}
async function scheduleRenewal(o: OperationRecord, q: QuotedChange, s: Stripe.Subscription, d: BillingDependencies) {
  assertSimpleSchedule(s);
  // Replaying the same create key recovers a created-but-not-yet-configured
  // schedule. Do not create another schedule or release it automatically.
  await d.store.assertOwnerLease?.(o.userId);
  const schedule = await d.stripe.subscriptionSchedules.create({ from_subscription: s.id }, { idempotencyKey: `ologywood-billing:${o.id}:schedule` });
  if (q.schedulePlan) {
    if (q.schedulePlan.scheduleId !== schedule.id) block();
    await d.store.assertOwnerLease?.(o.userId);
    await d.stripe.subscriptionSchedules.update(schedule.id, q.schedulePlan.params, { idempotencyKey: `ologywood-billing:${o.id}:phases` });
    return;
  }
  if (schedule.livemode !== s.livemode || refId(schedule.subscription) !== s.id || schedule.phases.length !== 1) block();
  const p = schedule.phases[0];
  if (p.end_date * 1000 !== q.effectiveAt || p.items.length !== 1 || refId(p.items[0].price) !== q.currentPriceId
    || p.items[0].quantity !== 1 || p.discounts.length || p.add_invoice_items.length || p.trial_end
    || p.automatic_tax?.enabled || p.application_fee_percent || p.billing_thresholds || p.transfer_data || p.on_behalf_of
    || p.items[0].discounts.length || p.items[0].tax_rates?.length || p.items[0].billing_thresholds) block();
  const current: Stripe.SubscriptionScheduleUpdateParams.Phase = {
    start_date: p.start_date, end_date: p.end_date, items: [{ price: q.currentPriceId, quantity: 1 }], currency: p.currency,
    collection_method: p.collection_method ?? 'charge_automatically', default_payment_method: refId(p.default_payment_method) ?? undefined,
    default_tax_rates: p.default_tax_rates?.map(t => t.id), metadata: p.metadata ?? undefined,
    billing_cycle_anchor: p.billing_cycle_anchor ?? undefined,
    invoice_settings: p.invoice_settings ? {
      account_tax_ids: p.invoice_settings.account_tax_ids?.map(t => refId(t)!),
      days_until_due: p.invoice_settings.days_until_due ?? undefined,
      issuer: p.invoice_settings.issuer ? { type: p.invoice_settings.issuer.type, ...(p.invoice_settings.issuer.account ? { account: refId(p.invoice_settings.issuer.account)! } : {}) } : undefined,
    } : undefined,
    description: p.description ?? undefined, proration_behavior: 'none',
  };
  const params: Stripe.SubscriptionScheduleUpdateParams = { end_behavior: 'release', proration_behavior: 'none', metadata: { billingOperationId: o.id },
    phases: [current, { ...current, start_date: p.end_date, end_date: undefined, duration: { interval: q.input.interval, interval_count: 1 }, items: [{ price: q.targetPriceId, quantity: 1 }], proration_behavior: 'none' }],
  };
  // Commit the exact provider request BEFORE it can mutate the future phase.
  q.schedulePlan = { scheduleId: schedule.id, params }; o.payload = q;
  await d.store.saveOperation(o);
  await d.store.assertOwnerLease?.(o.userId);
  await d.stripe.subscriptionSchedules.update(schedule.id, params, { idempotencyKey: `ologywood-billing:${o.id}:phases` });
}
export async function planChangeStatus(userId: number, d: BillingDependencies): Promise<ChangeStatus | null> {
  return d.store.withOwnerLease(userId, async () => {
    const op = await d.store.openOperation(userId);
    if (!op) return null; owned(op, userId, d.scope); return reconcile(op, d);
  });
}
