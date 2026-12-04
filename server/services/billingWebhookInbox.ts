import type Stripe from 'stripe';
import { randomUUID } from 'node:crypto';
import { billingRows, billingRun } from './billingStore';
import { invoiceSubscriptionId } from './billingPaymentEvidence';
import { refId, type BillingScope } from './billingCatalog';
import { synchronizeSubscription } from './subscriptionLifecycleService';

const subscriptionEvents = new Set(['customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted',
  'customer.subscription.pending_update_applied', 'customer.subscription.pending_update_expired', 'customer.subscription.trial_will_end']);
const invoiceEvents = new Set(['invoice.paid', 'invoice.payment_failed', 'invoice.payment_action_required', 'invoice.finalization_failed']);
const scheduleEvents = new Set(['subscription_schedule.created', 'subscription_schedule.updated', 'subscription_schedule.released', 'subscription_schedule.completed', 'subscription_schedule.canceled', 'subscription_schedule.aborted']);
export interface BillingInbox {
  accept(key: string, event: Stripe.Event, scope: BillingScope, subscriptionId: string): Promise<void>;
  claim(key: string, token: string): Promise<'done' | 'claimed' | 'busy'>;
  finish(key: string, token: string, success: boolean): Promise<void>;
}
export const durableBillingInbox: BillingInbox = {
  async accept(key,event,scope,subscriptionId) {
    await billingRun("INSERT IGNORE INTO billing_event_inbox (scopeKey,eventId,mode,accountId,eventType,subscriptionId,state,receivedAt) VALUES (?,?,?,?,?,?,'received',?)", [key,event.id,scope.mode,scope.accountId,event.type,subscriptionId,Date.now()]);
  },
  async claim(key,token) {
    const now = Date.now();
    const result = await billingRun("UPDATE billing_event_inbox SET token=?,leaseUntil=?,attempts=attempts+1,state='processing' WHERE scopeKey=? AND state<>'completed' AND leaseUntil<?", [token,now+180_000,key,now]);
    if (result.affectedRows === 1) return 'claimed';
    const [row] = await billingRows<{ state: string }>('SELECT state FROM billing_event_inbox WHERE scopeKey=?',[key]);
    return row?.state === 'completed' ? 'done' : 'busy';
  },
  async finish(key,token,success) {
    const now = Date.now();
    const result = await billingRun('UPDATE billing_event_inbox SET state=?,leaseUntil=0,retryAt=?,completedAt=? WHERE scopeKey=? AND token=?', [success?'completed':'failed',success?0:now+30_000,success?now:null,key,token]);
    if (result.affectedRows !== 1) throw new Error('Billing event lease lost');
  },
};
/** Only platform subscription lifecycle is intercepted. Commerce remains on the
 * original dispatch. Signature/raw-body verification happens before this call. */
export async function processPlatformBillingEvent(event: Stripe.Event, client: Stripe, scope: BillingScope, inbox: BillingInbox = durableBillingInbox,
  project: typeof synchronizeSubscription = synchronizeSubscription): Promise<boolean> {
  let subscriptionId: string | null = null;
  let checkout: Stripe.Checkout.Session | null = null;
  if (subscriptionEvents.has(event.type)) {
    const s = event.data.object as Stripe.Subscription;
    if (s.metadata?.type === 'fan_club_subscription' || !s.metadata?.userId) return false;
    subscriptionId = s.id;
  } else if (invoiceEvents.has(event.type)) subscriptionId = invoiceSubscriptionId(event.data.object as Stripe.Invoice);
  else if (scheduleEvents.has(event.type)) {
    const schedule = event.data.object as Stripe.SubscriptionSchedule;
    subscriptionId = refId(schedule.subscription) ?? refId(schedule.released_subscription);
  } else if (['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(event.type)) {
    checkout = event.data.object as Stripe.Checkout.Session;
    if (checkout.mode !== 'subscription' || checkout.metadata?.type === 'fan_club_subscription' || !checkout.metadata?.userId) return false;
    subscriptionId = refId(checkout.subscription);
  } else return false;
  if (!subscriptionId) return false;
  // Connected-account events may be legitimate commerce, but must never project
  // platform Enterprise. Reject, don't silently retry in another account.
  if (event.account || event.livemode !== (scope.mode === 'live')) throw new Error('Platform billing event scope mismatch');
  const subscription = await client.subscriptions.retrieve(subscriptionId);
  if (subscription.metadata.type === 'fan_club_subscription' || !subscription.metadata.userId) return false;
  if (subscription.livemode !== event.livemode) throw new Error('Billing event mode mismatch');
  if (checkout && (refId(checkout.customer) !== refId(subscription.customer) || checkout.metadata?.userId !== subscription.metadata.userId || checkout.livemode !== subscription.livemode)) throw new Error('Checkout billing identity mismatch');
  if (!scope.accountId) scope = { ...scope, accountId: (await client.accounts.retrieve()).id };
  const key = `${scope.accountId}:${scope.mode}:${event.id}`;
  // Durable acceptance precedes all entitlement writes. No payloads, customer
  // email, payment URLs or secrets are stored in the inbox.
  await inbox.accept(key,event,scope,subscriptionId);
  const token = randomUUID(); const claim = await inbox.claim(key,token);
  if (claim === 'done') return true;
  if (claim === 'busy') throw new Error('Billing event is processing; retry required');
  try {
    const result = await project({ stripeClient: client, subscriptionId, userId: Number(subscription.metadata.userId), expectedCustomerId: refId(subscription.customer)!, expectedScope: scope,
      allowReplacement: !!checkout });
    if (result.synced && checkout?.metadata?.eduVerificationId) {
      const { recordEduSubscriptionActivation, defaultEduBillingDependencies } = await import('./eduBillingService');
      const deps = await defaultEduBillingDependencies(scope.mode);
      await recordEduSubscriptionActivation({ userId: Number(subscription.metadata.userId), checkoutSessionId: checkout.id, subscriptionId }, deps);
    }
    await inbox.finish(key,token,true);
    return true;
  } catch (error) {
    await inbox.finish(key,token,false);
    throw error;
  }
}
