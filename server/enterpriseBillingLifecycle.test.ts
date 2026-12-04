import { describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type Stripe from 'stripe';
import { fixture, price, scope, NOW, START, END, line } from './billingTestFixtures.test-support';
import { previewPlanChange, confirmPlanChange, planChangeStatus } from './services/billingPlanChange';
import { processPlatformBillingEvent, type BillingInbox } from './services/billingWebhookInbox';
import { getEffectiveSubscriptionTier } from '../shared/subscriptionEntitlements';

function scheduleFixture(f: ReturnType<typeof fixture>) {
  const schedule = { id:'sub_sched_one',subscription:'sub_current',livemode:false,metadata:{},phases:[{
    start_date:START,end_date:END,items:[{price:price().id,quantity:1,discounts:[],tax_rates:[]}],discounts:[],add_invoice_items:[],trial_end:null,
    collection_method:'charge_automatically',currency:'usd',metadata:{userId:'7'},default_payment_method:'pm_card',default_tax_rates:[],description:'Existing phase',
    invoice_settings:{account_tax_ids:['txi_1'],days_until_due:null,issuer:{type:'self'}},billing_cycle_anchor:'automatic',automatic_tax:{enabled:false},
  }] };
  f.api.subscriptionSchedules.create.mockImplementation(async () => { f.sub.schedule=schedule.id; return structuredClone(schedule); });
  f.api.subscriptionSchedules.update.mockImplementation(async (_id,params) => { Object.assign(schedule,{metadata:params.metadata,phases:params.phases}); return structuredClone(schedule); });
  f.api.subscriptionSchedules.retrieve.mockImplementation(async () => structuredClone(schedule));
  return schedule;
}
function inboxFixture() {
  const states = new Map<string,string>();
  const inbox: BillingInbox = { accept: vi.fn(async key => { if (!states.has(key)) states.set(key,'received'); }),
    claim: vi.fn(async key => { const state=states.get(key); if(state==='completed') return 'done'; if(state==='processing') return 'busy'; states.set(key,'processing'); return 'claimed'; }),
    finish: vi.fn(async (key,_token,success) => {states.set(key,success?'completed':'failed');}),
  };
  return {inbox,states};
}
function event(type: string, object: unknown, id='evt_one'): Stripe.Event { return {id,type,livemode:false,data:{object}} as Stripe.Event; }

describe('renewal schedules retain one subscription and current phase',()=>{
  it('defers interval switch at exact boundary with no proration',async()=>{
    const f=fixture(); scheduleFixture(f);
    const q=await previewPlanChange(7,{plan:'enterprise',interval:'year',timing:'auto'},f.deps);
    expect(q.timing).toBe('renewal'); expect(q.amounts.amountDue).toBe(0); expect(q.effectiveAt).toBe(END*1000);
    const result=await confirmPlanChange(7,{quoteId:q.quoteId,fingerprint:q.fingerprint,idempotencyKey:randomUUID()},f.deps);
    expect(result.state).toBe('scheduled'); expect(f.api.subscriptions.update).not.toHaveBeenCalled();
    expect(f.api.subscriptionSchedules.create).toHaveBeenCalledWith({from_subscription:'sub_current'},expect.anything());
    const update=f.api.subscriptionSchedules.update.mock.calls[0][1];
    expect(update).toMatchObject({end_behavior:'release',proration_behavior:'none',phases:[
      {start_date:START,end_date:END,items:[{price:price().id,quantity:1}],proration_behavior:'none',default_payment_method:'pm_card',invoice_settings:{account_tax_ids:['txi_1'],issuer:{type:'self'}},metadata:{userId:'7'}},
      {start_date:END,items:[{price:price('enterprise','year').id,quantity:1}],duration:{interval:'year',interval_count:1},proration_behavior:'none'},
    ]});
    expect(f.row().tier).toBe('professional'); expect(f.api.checkout.sessions.create).not.toHaveBeenCalled();
  });
  it('recovers schedule created before phase-update failure using exactly same keys',async()=>{
    const f=fixture(); scheduleFixture(f); const apply=f.api.subscriptionSchedules.update.getMockImplementation()!;
    const q=await previewPlanChange(7,{plan:'starter',interval:'month',timing:'auto'},f.deps); const input={quoteId:q.quoteId,fingerprint:q.fingerprint,idempotencyKey:randomUUID()};
    f.api.subscriptionSchedules.update.mockRejectedValueOnce(new Error('network timeout'));
    expect((await confirmPlanChange(7,input,f.deps)).state).toBe('reconciliation_required');
    f.api.subscriptionSchedules.update.mockImplementation(apply);
    expect((await confirmPlanChange(7,input,f.deps)).state).toBe('scheduled');
    expect(f.api.subscriptionSchedules.create.mock.calls[0]).toEqual(f.api.subscriptionSchedules.create.mock.calls[1]);
    expect(f.api.subscriptionSchedules.update.mock.calls[0]).toEqual(f.api.subscriptionSchedules.update.mock.calls[1]);
  });
  it('blocks unsupported automatic-tax phase configuration without mutation',async()=>{const f=fixture();f.sub.automatic_tax.enabled=true; await expect(previewPlanChange(7,{plan:'starter',interval:'month',timing:'auto'},f.deps)).rejects.toThrow(/tax/);expect(f.api.subscriptionSchedules.create).not.toHaveBeenCalled();});
  it('cancellation does not remove existing paid access before effective boundary',async()=>{const f=fixture();f.sub.cancel_at_period_end=true;f.sub.canceled_at=NOW/1000;await f.deps.synchronize!(7,'sub_current');expect(getEffectiveSubscriptionTier(f.row(),new Date(NOW))).toBe('professional');});
});

describe('durable platform webhook inbox',()=>{
  it('deduplicates delivery and projects only fresh provider state',async()=>{
    const f=fixture(); const {inbox}=inboxFixture(); const project=vi.fn(async()=>({synced:true} as any));
    const e=event('customer.subscription.updated',{...f.sub,status:'past_due'});
    await processPlatformBillingEvent(e,f.deps.stripe,scope,inbox,project);await processPlatformBillingEvent(e,f.deps.stripe,scope,inbox,project);
    expect(project).toHaveBeenCalledTimes(1);expect(project).toHaveBeenCalledWith(expect.objectContaining({subscriptionId:'sub_current',expectedScope:scope}));
  });
  it('does not acknowledge persistence failure as accepted',async()=>{const f=fixture();const {inbox}=inboxFixture();inbox.accept=vi.fn(async()=>{throw new Error('DB unavailable');});const project=vi.fn();await expect(processPlatformBillingEvent(event('customer.subscription.updated',f.sub),f.deps.stripe,scope,inbox,project)).rejects.toThrow(/DB/);expect(project).not.toHaveBeenCalled();});
  it('persists failed processing and permits a provider redelivery retry',async()=>{const f=fixture();const {inbox,states}=inboxFixture();const project=vi.fn().mockRejectedValueOnce(new Error('provider unavailable')).mockResolvedValue({synced:true});const e=event('customer.subscription.updated',f.sub);await expect(processPlatformBillingEvent(e,f.deps.stripe,scope,inbox,project)).rejects.toThrow();expect([...states.values()]).toEqual(['failed']);await processPlatformBillingEvent(e,f.deps.stripe,scope,inbox,project);expect([...states.values()]).toEqual(['completed']);});
  it.each(['invoice.paid','invoice.payment_failed','invoice.payment_action_required','invoice.finalization_failed'])('reconciles %s without trusting snapshot payment status',async type=>{const f=fixture();const {inbox}=inboxFixture();const project=vi.fn(async()=>({synced:true} as any));await processPlatformBillingEvent(event(type,f.paid),f.deps.stripe,scope,inbox,project);expect(project).toHaveBeenCalledTimes(1);});
  it.each(['customer.subscription.pending_update_applied','customer.subscription.pending_update_expired','customer.subscription.trial_will_end'])('reconciles %s without granting from event',async type=>{const f=fixture();const {inbox}=inboxFixture();const project=vi.fn(async()=>({synced:true} as any));await processPlatformBillingEvent(event(type,f.sub),f.deps.stripe,scope,inbox,project);expect(project).toHaveBeenCalledTimes(1);});
  it.each(['subscription_schedule.created','subscription_schedule.updated','subscription_schedule.released','subscription_schedule.completed','subscription_schedule.canceled','subscription_schedule.aborted'])('reconciles %s underlying subscription',async type=>{const f=fixture();const {inbox}=inboxFixture();const project=vi.fn(async()=>({synced:true} as any));await processPlatformBillingEvent(event(type,{subscription:'sub_current'}),f.deps.stripe,scope,inbox,project);expect(project).toHaveBeenCalledTimes(1);});
  it('out of order failure event cannot regress freshly recovered provider state',async()=>{const f=fixture();const {inbox}=inboxFixture();const project=vi.fn(async()=>{await f.deps.synchronize!(7,'sub_current');return {synced:true} as any;});await processPlatformBillingEvent(event('invoice.payment_failed',{...f.paid,status:'open'}),f.deps.stripe,scope,inbox,project);expect(f.row().status).toBe('active');});
  it('does not derive access from Checkout payment_status or browser success',async()=>{const f=fixture();f.paid.status='open';f.paid.amount_remaining=2900;const {inbox}=inboxFixture();await processPlatformBillingEvent(event('checkout.session.completed',{id:'cs_one',mode:'subscription',metadata:{userId:'7'},subscription:'sub_current',customer:'cus_owner',livemode:false,payment_status:'paid'}),f.deps.stripe,scope,inbox,async()=>{await f.deps.synchronize!(7,'sub_current');return {synced:true} as any;});expect(getEffectiveSubscriptionTier(f.row(),new Date(NOW))).toBe('free');});
  it('rejects wrong mode and connected platform billing account',async()=>{const f=fixture();const {inbox}=inboxFixture();const project=vi.fn();for(const e of [{...event('customer.subscription.updated',f.sub),livemode:true},{...event('customer.subscription.updated',f.sub),account:'acct_connect'}])await expect(processPlatformBillingEvent(e,f.deps.stripe,scope,inbox,project)).rejects.toThrow(/scope/);expect(project).not.toHaveBeenCalled();});
  it('leaves unrelated commerce and Fan Club on original dispatch',async()=>{const f=fixture();const {inbox}=inboxFixture();const project=vi.fn();expect(await processPlatformBillingEvent(event('payment_intent.succeeded',{id:'pi_1'}),f.deps.stripe,scope,inbox,project)).toBe(false);expect(await processPlatformBillingEvent(event('customer.subscription.updated',{...f.sub,metadata:{type:'fan_club_subscription'}}),f.deps.stripe,scope,inbox,project)).toBe(false);expect(project).not.toHaveBeenCalled();});
});
