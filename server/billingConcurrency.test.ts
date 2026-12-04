import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { ResultSetHeader } from 'mysql2/promise';
import { fixture, price } from './billingTestFixtures.test-support';
import { confirmPlanChange, previewPlanChange } from './services/billingPlanChange';
import { createDurableBillingStore, withBillingOwnerMutation, type OperationRecord } from './services/billingStore';
import { assertLegacySubscriptionMutationAllowed, persistSubscriptionPatch } from './services/subscriptionLifecycleService';
import { createSqlEduBillingRepository } from './services/eduBillingService';

function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
/** Two independent store instances share ONLY this fake SQL state. No process
 * mutex and no shared AsyncLocalStorage. This tests the actual SQL protocol,
 * not managed-engine scheduling or real provider concurrency. */
function stores(operations = new Map<string, OperationRecord>()) {
  const locks = new Map<number, { token: string | null; expiresAt: number }>();
  const run = vi.fn(async (query: string, values: unknown[] = []) => {
    let changed = 0;
    if (query.startsWith('INSERT IGNORE INTO billing_owner_locks')) {
      if (!locks.has(Number(values[0]))) locks.set(Number(values[0]), { token: null, expiresAt: 0 });
      changed = 1;
    } else if (query.includes('SET token=?,expiresAt=?')) {
      expect(query).toContain('token IS NULL');
      const row = locks.get(Number(values[2]))!;
      if (row.token === null && row.expiresAt < Number(values[3])) { row.token = String(values[0]); row.expiresAt = Number(values[1]); changed = 1; }
    } else if (query.includes('SET expiresAt=?')) {
      const row = locks.get(Number(values[1]))!;
      if (row?.token === values[2] && row.expiresAt > Number(values[3])) { row.expiresAt = Number(values[0]); changed = 1; }
    } else if (query.includes('SET token=NULL')) {
      const row = locks.get(Number(values[0]))!;
      if (row?.token === values[1]) { row.token = null; row.expiresAt = 0; changed = 1; }
    } else throw new Error('Unexpected test SQL');
    return { affectedRows: changed } as ResultSetHeader;
  });
  const rows = async <T>(query: string, values: unknown[] = []): Promise<T[]> => {
    expect(query).toContain('billing_operations');
    return [...operations.values()].filter(o => o.userId === values[0] && !['applied','expired'].includes(o.state)).slice(0,1) as T[];
  };
  return { a: createDurableBillingStore({ run, rows }), b: createDurableBillingStore({ run, rows }), locks, run };
}
async function quoted(f: ReturnType<typeof fixture>) {
  const q = await previewPlanChange(7, { plan: 'enterprise', interval: 'month', timing: 'auto' }, f.deps);
  return { quoteId: q.quoteId, fingerprint: q.fingerprint, idempotencyKey: randomUUID() };
}
function raced() {
  const f = fixture(), sql = stores(f.ops);
  f.store.withOwnerLease = sql.a.withOwnerLease.bind(sql.a);
  f.store.assertOwnerLease = sql.a.assertOwnerLease!.bind(sql.a);
  return { f, sql };
}

describe('one durable billing owner protocol across instances', () => {
  it('reuses same-owner nested Checkout -> EDU without reacquiring/releasing its outer token', async () => {
    const { a, locks, run } = stores();
    await withBillingOwnerMutation(7, async () => {
      const token = locks.get(7)!.token;
      await withBillingOwnerMutation(7, async () => expect(locks.get(7)!.token).toBe(token), a);
      expect(locks.get(7)!.token).toBe(token);
      await expect(a.withOwnerLease(8, async () => undefined)).rejects.toThrow(/nest/);
    }, a);
    expect(run.mock.calls.filter(([q]) => q.includes('SET token=?,expiresAt=?'))).toHaveLength(1);
    expect(locks.get(7)!.token).toBeNull();
  });
  it('different owners do not block each other, but two independent instances cannot own the same account', async () => {
    const { a, b } = stores(); const entered = deferred(), finish = deferred();
    const first = a.withOwnerLease(7, async () => { entered.resolve(); await finish.promise; });
    await entered.promise;
    await expect(b.withOwnerLease(7, async () => undefined)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(b.withOwnerLease(8, async () => 'independent')).resolves.toBe('independent');
    finish.resolve(); await first;
    await expect(b.withOwnerLease(7, async () => 'released')).resolves.toBe('released');
  });
  it('cannot steal an expired in-flight/crashed token; stale owner cannot refresh', async () => {
    const { a, b, locks } = stores(); const entered = deferred(), finish = deferred();
    const first = a.withOwnerLease(7, async () => { entered.resolve(); await finish.promise; await expect(a.assertOwnerLease!(7)).rejects.toThrow(/expired/); });
    await entered.promise; locks.get(7)!.expiresAt = 1;
    await expect(b.withOwnerLease(7, async () => undefined)).rejects.toMatchObject({ code: 'CONFLICT' });
    finish.resolve(); await first;
    locks.set(7, { token: 'crashed-owner', expiresAt: 1 });
    await expect(b.withOwnerLease(7, async () => undefined)).rejects.toMatchObject({ code: 'CONFLICT' });
  });
  it('unknown legacy provider failure retains the token instead of allowing a conflicting charge retry', async () => {
    const { a, b, locks } = stores();
    await expect(withBillingOwnerMutation(7, async () => { throw new Error('accepted then timed out'); }, a)).rejects.toThrow(/timed out/);
    expect(locks.get(7)!.token).not.toBeNull(); locks.get(7)!.expiresAt = 1;
    await expect(b.withOwnerLease(7, async () => undefined)).rejects.toMatchObject({ code: 'CONFLICT' });
  });
  it.each(['prepared','processing','requires_action','awaiting_payment','scheduled','reconciliation_required'] as const)('blocks all legacy effects for durable %s operation', async state => {
    const ops = new Map([['op', { id:'op', userId:7, state } as OperationRecord]]); const { b } = stores(ops); const mutation = vi.fn();
    await expect(withBillingOwnerMutation(7, mutation, b)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(mutation).not.toHaveBeenCalled();
  });
});

describe('plan confirmation versus legacy mutation', () => {
  it.each(['cancel','pause','resume','reactivate'])('rejects concurrent %s from another instance during confirm and replays without extra charges', async action => {
    const { f, sql } = raced(); const q = await quoted(f), entered = deferred(), finish = deferred();
    const original = f.api.subscriptions.update.getMockImplementation()!;
    f.api.subscriptions.update.mockImplementation(async (...args) => { entered.resolve(); await finish.promise; return original(...args); });
    const confirming = confirmPlanChange(7, q, f.deps); await entered.promise;
    const mutation = vi.fn(async () => { throw new Error(`Unexpected ${action}`); });
    await expect(withBillingOwnerMutation(7, mutation, sql.b)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(mutation).not.toHaveBeenCalled(); finish.resolve();
    expect((await confirming).state).toBe('applied');
    expect((await confirmPlanChange(7,q,f.deps)).state).toBe('applied');
    expect(f.api.subscriptions.update).toHaveBeenCalledTimes(1);
    expect(f.api.subscriptions.update.mock.calls[0][1].items).toEqual([{ id:'si_bundle', price:price('enterprise').id, quantity:1 }]);
    expect(f.ops.size).toBe(1); expect(f.sub.items.data).toHaveLength(1);
    expect(f.api.checkout.sessions.create).not.toHaveBeenCalled();
    expect(f.api.subscriptionSchedules.create).not.toHaveBeenCalled();
  });
  it.each(['cancel','pause','resume','reactivate'])('rejects confirm while legacy %s holds owner; changed state invalidates old consent', async action => {
    const { f, sql } = raced(); const q = await quoted(f), entered = deferred(), finish = deferred();
    const legacy = withBillingOwnerMutation(7, async () => {
      entered.resolve(); await finish.promise;
      if (action === 'cancel') f.sub.cancel_at_period_end = true;
      else if (action === 'pause') f.sub.pause_collection = { behavior: 'void', resumes_at: null };
      else f.sub.metadata.legacyRevision = action; // material concurrent account change
    }, sql.b);
    await entered.promise;
    await expect(confirmPlanChange(7,q,f.deps)).rejects.toMatchObject({ code:'CONFLICT' });
    finish.resolve(); await legacy;
    await expect(confirmPlanChange(7,q,f.deps)).rejects.toThrow();
    expect(f.row().tier).toBe('professional'); expect(f.api.subscriptions.update).not.toHaveBeenCalled();
    expect(f.ops.size).toBe(0); expect(f.api.checkout.sessions.create).not.toHaveBeenCalled();
  });
  it('declined upgrade preserves prior paid tier and prevents cancel/pause/resume from voiding its pending invoice', async () => {
    const { f, sql } = raced(); const q = await quoted(f);
    f.api.subscriptions.update.mockImplementation(async () => { f.sub.pending_update = { expires_at: 9999999999 } as any; f.paid.status='open'; f.paid.amount_remaining=2500; return f.sub; });
    expect((await confirmPlanChange(7,q,f.deps)).state).toBe('awaiting_payment');
    for (const action of ['cancel','pause','resume']) {
      const mutation=vi.fn(); await expect(withBillingOwnerMutation(7,mutation,sql.b)).rejects.toMatchObject({code:'CONFLICT'}); expect(mutation,action).not.toHaveBeenCalled();
    }
    expect(f.row().tier).toBe('professional'); expect(f.row().status).toBe('active');
    expect(f.sub.items.data[0].quantity).toBe(1); expect(f.api.subscriptions.update).toHaveBeenCalledTimes(1);
    expect(f.api.checkout.sessions.create).not.toHaveBeenCalled();
  });
  it('projector can reconcile while owner is held without acquiring a nested lease', async () => {
    const { f, sql } = raced();
    await sql.a.withOwnerLease(7, async () => { await f.deps.synchronize!(7,'sub_current'); expect(f.row().tier).toBe('professional'); });
    expect(sql.run.mock.calls.filter(([q]) => q.includes('SET token=?,expiresAt=?'))).toHaveLength(1);
  });
  it.each(['pending_update','schedule'] as const)('fresh provider %s blocks legacy writes even if the durable operation is missing', async field => {
    const f=fixture(); (f.sub as any)[field]=field==='schedule'?'sub_sched':{expires_at:9999999999};
    await expect(assertLegacySubscriptionMutationAllowed(7,'sub_current','cus_owner',f.deps.stripe)).rejects.toMatchObject({code:'CONFLICT'});
    expect(f.api.subscriptions.update).not.toHaveBeenCalled();
  });
  it('legacy local tier patches cannot overwrite tracked Stripe evidence or fabricate paid Enterprise', async () => {
    const f=fixture(); await f.deps.synchronize!(7,'sub_current');
    await expect(persistSubscriptionPatch({userId:7,tier:'enterprise',status:'active'},f.repository)).rejects.toThrow(/paid-evidence/);
    expect(f.row().tier).toBe('professional'); expect(f.projection()!.payload.evidence!.priceId).toBe(price().id);
  });
});

describe('EDU shares owner protocol before any SQL row lock', () => {
  it('new EDU evidence after preview invalidates consent without dropping the prior paid tier or discount', async () => {
    const { f } = raced(); const q = await quoted(f);
    f.deps.hasEdu = async () => true;
    await expect(confirmPlanChange(7,q,f.deps)).rejects.toMatchObject({code:'PRECONDITION_FAILED'});
    expect(f.api.subscriptions.update).not.toHaveBeenCalled(); expect(f.api.checkout.sessions.create).not.toHaveBeenCalled();
    expect(f.row().tier).toBe('professional'); expect(f.ops.size).toBe(0);
  });
  it('rejects EDU repository work for an unresolved plan without opening a SQL transaction', async () => {
    const ops=new Map([['op',{userId:7,state:'requires_action'} as OperationRecord]]), sql=stores(ops);
    const pool={execute:vi.fn(async()=>[{}]),getConnection:vi.fn()};
    const repository=await createSqlEduBillingRepository(pool,sql.b);
    const effect=vi.fn();
    await expect(repository.withUserLock(7,effect)).rejects.toMatchObject({code:'CONFLICT'});
    expect(pool.getConnection).not.toHaveBeenCalled(); expect(effect).not.toHaveBeenCalled();
  });
  it('subscription routing wraps reads before provider/account mutations, with no broad router ownership changes', () => {
    const source=readFileSync(new URL('./routers.ts',import.meta.url),'utf8');
    for(const action of ['cancel','pause','resume','reactivate']){
      const part=source.slice(source.indexOf(`    ${action}: `)); const end=part.indexOf('\n    }),'); const route=part.slice(0,end);
      expect(route.indexOf('withBillingOwnerMutation(ctx.user.id')).toBeLessThan(route.indexOf('db.getBillingSubscriptionByUserId'));
      expect(route).toContain('assertLegacySubscriptionMutationAllowed'); expect(route).toContain('synchronizeSubscription');
    }
    const checkout=source.slice(source.indexOf('    createCheckoutSession: '),source.indexOf('    // Get subscription status from Stripe'));
    expect(checkout.indexOf('withBillingOwnerMutation(ctx.user.id')).toBeLessThan(checkout.indexOf('subscriptionRepository.withUserLock'));
  });
});
