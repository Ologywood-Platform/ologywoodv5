import { describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { fixture, price, NOW, END, START, scope, invoice, line } from './billingTestFixtures.test-support';
import { previewPlanChange, confirmPlanChange, planChangeStatus } from './services/billingPlanChange';
import { catalogIdentity, resolveApprovedPrice, safeInvoiceUrl } from './services/billingCatalog';
import { synchronizeSubscription } from './services/subscriptionLifecycleService';
import { paymentEvidence } from './services/billingPaymentEvidence';
import { getEffectiveSubscriptionTier } from '../shared/subscriptionEntitlements';
const target = { plan: 'enterprise' as const, interval: 'month' as const, timing: 'auto' as const };
async function quoted(f: ReturnType<typeof fixture>) { const q = await previewPlanChange(7,target,f.deps); return { quoteId: q.quoteId, fingerprint: q.fingerprint, idempotencyKey: randomUUID() }; }

describe('canonical quantity-one billing', () => {
  it.each(['starter','professional','enterprise'] as const)('validates both approved %s prices', async plan => {
    const f = fixture(); for (const interval of ['month','year'] as const) {
      expect(catalogIdentity(price(plan,interval))).toEqual({ plan,interval });
      expect((await resolveApprovedPrice(f.deps.stripe,plan,interval,scope)).id).toBe(price(plan,interval).id);
    }
    expect(f.api.products.create).not.toHaveBeenCalled(); expect(f.api.prices.create).not.toHaveBeenCalled();
  });
  it.each(['active','currency','unit_amount','recurring','lookup_key'] as const)('rejects altered price %s with no amount or metadata fallback', field => {
    const p = price(); Object.assign(p,{ [field]: { active: false, currency: 'eur', unit_amount: 7900, recurring: { interval: 'year', interval_count: 1 }, lookup_key: 'wrong_key' }[field] });
    expect(() => catalogIdentity(p)).toThrow();
  });
  it('missing or ambiguous prices cannot create catalog objects', async () => {
    const f = fixture(); f.api.prices.list.mockResolvedValue({ data: [], has_more: false });
    await expect(quoted(f)).rejects.toThrow(/price/); expect(f.api.products.create).not.toHaveBeenCalled(); expect(f.api.prices.create).not.toHaveBeenCalled();
  });
  it.each([0,3,undefined])('rejects bundle quantity %s', async quantity => {
    const f = fixture(); f.sub.items.data[0].quantity = quantity;
    await expect(quoted(f)).rejects.toThrow(/quantity one/); expect(f.api.subscriptions.update).not.toHaveBeenCalled();
  });
  it('unknown multiple item billing fails closed', async () => {
    const f = fixture(); f.sub.items.data.push({ ...f.sub.items.data[0], id: 'si_second' }); await expect(quoted(f)).rejects.toThrow(/Multiple/);
  });
});

describe('five-minute fixed-date quotes', () => {
  it('quotes actual net due, tax, discounts, balances, dates and quantity 1', async () => {
    const f = fixture(); Object.assign(f.preview,{ amount_due: 2675,total: 2700,total_taxes: [{ amount: 200 }],total_discount_amounts: [{ amount: 75 }],starting_balance: -25 });
    const q = await previewPlanChange(7,target,f.deps);
    expect(q.amounts).toMatchObject({ amountDue: 2675,proration: 2500,tax: 200,discount: 75,startingBalance: -25 });
    expect(q.expiresAt).toBe(NOW+300000); expect(q.renewalAt).toBe(END*1000);
    expect(f.api.invoices.createPreview).toHaveBeenCalledWith({ subscription: 'sub_current',subscription_details: { items: [{ id: 'si_bundle',price: price('enterprise').id,quantity: 1 }],proration_behavior: 'always_invoice',proration_date: NOW/1000 } });
    expect(f.api.subscriptions.update).not.toHaveBeenCalled(); expect(f.api.checkout.sessions.create).not.toHaveBeenCalled();
  });
  it('requires fresh confirmation when payable amount changes', async () => {
    const f = fixture(); const q = await quoted(f); f.preview.amount_due++;
    await expect(confirmPlanChange(7,q,f.deps)).rejects.toMatchObject({ code: 'CONFLICT' }); expect(f.api.subscriptions.update).not.toHaveBeenCalled();
  });
  it.each([300000,400000])('expires stale quote after %s ms', async ms => {
    const f = fixture(); const q = await quoted(f); f.setNow(NOW+ms); await expect(confirmPlanChange(7,q,f.deps)).rejects.toMatchObject({ code: 'CONFLICT' });
  });
  it('re-previews using original timestamp even later', async () => {
    const f = fixture(); const q = await quoted(f); f.setNow(NOW+60000); await confirmPlanChange(7,q,f.deps);
    expect(f.api.invoices.createPreview.mock.calls.map(c => c[0].subscription_details.proration_date)).toEqual([NOW/1000,NOW/1000]);
    expect(f.api.subscriptions.update.mock.calls[0][1]).toMatchObject({ items: [{ id:'si_bundle',price:price('enterprise').id,quantity:1 }], payment_behavior:'pending_if_incomplete',proration_behavior:'always_invoice',proration_date:NOW/1000 });
  });
  it('rejects a renewal or pending item mixed into immediate preview', async () => {
    const f = fixture(); f.preview.lines.data.push(line(7900,price('enterprise'),false)); await expect(quoted(f)).rejects.toThrow(/additional charges/);
  });
  it('paginates preview lines before approving totals', async () => {
    const f = fixture(); f.preview.lines.has_more = true; f.api.invoices.listLineItems.mockResolvedValue({ data: [line(1,price('enterprise'),true)],has_more:false });
    const q = await previewPlanChange(7,target,f.deps); expect(q.amounts.proration).toBe(2501); expect(f.api.invoices.listLineItems).toHaveBeenCalled();
  });
});

describe('authenticated owner and safe financial restrictions', () => {
  it('cannot confirm another owner quote', async () => { const f = fixture(); const q = await quoted(f); await expect(confirmPlanChange(8,q,f.deps)).rejects.toMatchObject({ code:'FORBIDDEN' }); });
  it('keeps an existing flexible subscription behind separate billing review without migration or new Checkout', async () => {
    const f = fixture();
    f.sub.billing_mode = { type: 'flexible', flexible: { proration_discounts: 'included' }, updated_at: NOW / 1000 };
    await expect(quoted(f)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(f.api.invoices.createPreview).not.toHaveBeenCalled();
    expect(f.api.subscriptions.update).not.toHaveBeenCalled();
    expect(f.api.checkout.sessions.create).not.toHaveBeenCalled();
    expect(f.sub.billing_mode.type).toBe('flexible');
  });
  it.each(['live','wrong-account'])('cannot confirm across %s scope', async variant => {
    const f = fixture(); const q = await quoted(f); f.deps.scope = variant === 'live' ? { ...scope,mode:'live' } : { ...scope,accountId:'acct_wrong' };
    await expect(confirmPlanChange(7,q,f.deps)).rejects.toThrow(/environment/);
  });
  it.each(['past_due','incomplete','trialing','canceled'] as const)('blocks unsupported %s state', async status => {
    const f = fixture(); f.sub.status = status; await expect(quoted(f)).rejects.toThrow(); expect(f.api.checkout.sessions.create).not.toHaveBeenCalled();
  });
  it.each(['platform_owner','complimentary_grant'])('never forces paid billing for %s', async accessSource => {
    const f = fixture(); f.deps.access = async () => ({ tier:'enterprise',status:'active',isComplimentary:true,accessSource }); await expect(quoted(f)).rejects.toThrow(/Complimentary/);
  });
  it('blocks EDU transitions without removing the discount', async () => { const f = fixture(); f.deps.hasEdu = async () => true; await expect(quoted(f)).rejects.toThrow(/discount/); expect(f.api.subscriptions.update).not.toHaveBeenCalled(); });
  it('blocks open invoices before proration credit is quoted', async () => { const f = fixture(); f.api.invoices.list.mockResolvedValue({ data:[invoice()],has_more:false }); await expect(quoted(f)).rejects.toThrow(/outstanding/); expect(f.api.invoices.createPreview).not.toHaveBeenCalled(); });
  it('requires owned verified card', async () => { const f = fixture(); f.api.paymentMethods.retrieve.mockResolvedValue({ id:'pm_card',type:'sepa_debit',customer:'cus_owner',livemode:false }); await expect(quoted(f)).rejects.toThrow(); });
  it('rejects immediate interval switch with no provider mutation', async () => { const f = fixture(); await expect(previewPlanChange(7,{...target,interval:'year',timing:'immediate'},f.deps)).rejects.toThrow(/Immediate/); expect(f.api.subscriptions.update).not.toHaveBeenCalled(); });
});

describe('payment required, no early Enterprise, replay recovery', () => {
  it('applies once, then reuses same operation without duplicate mutation', async () => {
    const f = fixture(); const q = await quoted(f); const first = await confirmPlanChange(7,q,f.deps); const replay = await confirmPlanChange(7,q,f.deps);
    expect(first.state).toBe('applied'); expect(replay.operationId).toBe(first.operationId); expect(f.api.subscriptions.update).toHaveBeenCalledTimes(1);
    expect(f.row().tier).toBe('enterprise'); expect(f.api.checkout.sessions.create).not.toHaveBeenCalled();
  });
  it.each(['declined','sca','processing'])('preserves Professional on %s pending update', async reason => {
    const f = fixture(); const q = await quoted(f);
    f.api.subscriptions.update.mockImplementation(async () => { f.sub.pending_update = { expires_at: END } as any; f.paid.status = 'open'; f.paid.amount_remaining = 2500; f.paid.hosted_invoice_url = reason === 'sca' ? 'https://invoice.stripe.com/i/action' : null; return f.sub; });
    const result = await confirmPlanChange(7,q,f.deps); expect(result.state).toBe(reason === 'sca' ? 'requires_action' : 'awaiting_payment');
    expect(f.row().tier).toBe('professional'); expect(getEffectiveSubscriptionTier(f.row(),new Date(NOW))).toBe('professional');
    const repeat = await confirmPlanChange(7,q,f.deps); expect(repeat.operationId).toBe(result.operationId); expect(f.api.subscriptions.update).toHaveBeenCalledTimes(1);
  });
  it('provider failure is not success and same key replays exact request', async () => {
    const f = fixture(); const q = await quoted(f); const apply = f.api.subscriptions.update.getMockImplementation()!;
    f.api.subscriptions.update.mockRejectedValueOnce(new Error('network timeout'));
    expect((await confirmPlanChange(7,q,f.deps)).state).toBe('reconciliation_required');
    f.api.subscriptions.update.mockImplementation(apply); expect((await confirmPlanChange(7,q,f.deps)).state).toBe('applied');
    expect(f.api.subscriptions.update.mock.calls[0]).toEqual(f.api.subscriptions.update.mock.calls[1]);
  });
  it('recovers provider success and database projection failure without charging again', async () => {
    const f = fixture(); const q = await quoted(f); const sync = f.deps.synchronize!; let failed = false;
    f.deps.synchronize = async (u,s) => { if (f.sub.items.data[0].price.id === price('enterprise').id && !failed) { failed = true; throw new Error('DB unavailable'); } await sync(u,s); };
    expect((await confirmPlanChange(7,q,f.deps)).state).toBe('reconciliation_required'); expect((await confirmPlanChange(7,q,f.deps)).state).toBe('applied'); expect(f.api.subscriptions.update).toHaveBeenCalledTimes(1);
  });
  it('blocks different key while outcome is uncertain', async () => { const f = fixture(); const q = await quoted(f); f.api.subscriptions.update.mockRejectedValueOnce(new Error('timeout')); await confirmPlanChange(7,q,f.deps); await expect(confirmPlanChange(7,{...q,idempotencyKey:randomUUID()},f.deps)).rejects.toMatchObject({code:'CONFLICT'}); });
  it('never leaks non-approved invoice URL', () => {
    expect(safeInvoiceUrl('https://invoice.stripe.com/i/abc')).toBeTruthy();
    for (const url of ['https://evil.test','http://invoice.stripe.com/i','https://invoice.stripe.com.evil.test/i','https://x@y@invoice.stripe.com/i']) expect(safeInvoiceUrl(url)).toBeNull();
  });
});

describe('verified projector evidence', () => {
  it('new active subscription without settled invoice does not qualify', async () => { const f = fixture(); f.paid.status = 'open'; f.paid.amount_remaining = 2900; await f.deps.synchronize!(7,'sub_current'); expect(getEffectiveSubscriptionTier(f.row(),new Date(NOW))).toBe('free'); });
  it('verified unexpired trial qualifies independently of payment without fabricating a trial', async () => { const f = fixture(); f.sub.status = 'trialing'; f.sub.trial_end = END; f.paid.status = 'open'; await f.deps.synchronize!(7,'sub_current'); expect(getEffectiveSubscriptionTier(f.row(),new Date(NOW))).toBe('professional'); expect(f.row().trialEndsAt).toEqual(new Date(END*1000)); });
  it('zero-due settled invoice is still paid evidence', async () => { const f = fixture(); f.paid.amount_due=0; f.paid.total=0; f.paid.lines.data[0].amount=0; await f.deps.synchronize!(7,'sub_current'); expect(f.row().status).toBe('active'); });
  it('no implicit past-due grace even with paid evidence', async () => { const f=fixture(); await f.deps.synchronize!(7,'sub_current'); f.sub.status='past_due'; await f.deps.synchronize!(7,'sub_current'); expect(getEffectiveSubscriptionTier(f.row(),new Date(NOW))).toBe('free'); });
  it('legitimate renewal does not change authorization generation', async () => {
    const f = fixture(); f.sub.items.data[0].price=price('enterprise'); f.paid.lines.data=[line(7900,price('enterprise'))]; await f.deps.synchronize!(7,'sub_current'); const rev=f.projection()!.authorizationRevision;
    f.sub.items.data[0].current_period_start=END; f.sub.items.data[0].current_period_end=END+(END-START); f.paid.lines.data[0].period={start:END,end:END+(END-START)}; await f.deps.synchronize!(7,'sub_current'); expect(f.projection()!.authorizationRevision).toBe(rev);
  });
  it('effective loss increments generation once and upgrade does not restore it', async () => {
    const f = fixture(); f.sub.items.data[0].price=price('enterprise'); f.paid.lines.data=[line(7900,price('enterprise'))]; await f.deps.synchronize!(7,'sub_current'); const rev=f.projection()!.authorizationRevision;
    f.sub.status='past_due'; await f.deps.synchronize!(7,'sub_current'); expect(f.projection()!.authorizationRevision).toBe(rev+1); await f.deps.synchronize!(7,'sub_current'); expect(f.projection()!.authorizationRevision).toBe(rev+1);
  });
  it('old subscription identity cannot overwrite current subscription', async () => { const f=fixture(); f.setRow({...f.row(),stripeSubscriptionId:'sub_new'}); const result=await synchronizeSubscription({stripeClient:f.deps.stripe,subscriptionId:'sub_current',userId:7,expectedScope:scope,repository:f.repository}); expect(result.synced).toBe(false); expect(f.row().stripeSubscriptionId).toBe('sub_new'); });
  it('settlement for another customer cannot grant access', async () => { const f=fixture(); f.paid.customer='cus_wrong'; await expect(f.deps.synchronize!(7,'sub_current')).rejects.toThrow(/identity/); });
});

describe('independent grant continuity', () => {
  it('does not change generation on an uninterrupted grant extension', async () => {
    const {grantLossGeneration}=await import('./services/billingAuthorizationGeneration');
    expect(grantLossGeneration([{id:1,action:'grant',tier:'enterprise',createdAt:'2026-01-01',expiresAt:'2026-06-01'},{id:2,action:'grant',tier:'enterprise',createdAt:'2026-05-01',expiresAt:'2027-06-01'}])).toBe(0);
  });
  it.each(['expired','revoked','downgraded'])('requires explicit review after grant is %s', async kind => {
    const {grantLossGeneration}=await import('./services/billingAuthorizationGeneration');
    const events=[{id:1,action:'grant',tier:'enterprise',createdAt:'2026-01-01',expiresAt:kind==='expired'?'2026-03-01':null},{id:2,action:kind==='revoked'?'revoke':'grant',tier:kind==='downgraded'?'professional':'enterprise',createdAt:'2026-05-01',expiresAt:null}];
    expect(grantLossGeneration(events)).toBe(1);
  });
});
