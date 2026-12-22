import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MySqlDialect } from 'drizzle-orm/mysql-core';
import { readFileSync } from 'node:fs';

const f = vi.hoisted(() => ({
  getDb: vi.fn(), getPool: vi.fn(), billing: vi.fn(), user: vi.fn(), grantRead: vi.fn(), profile: vi.fn(),
  legacyCreate: vi.fn(), legacyUpdate: vi.fn(), legacyGet: vi.fn(), legacyList: vi.fn(), legacyDelete: vi.fn(),
  rows: [] as any[], writes: [] as any[], subscription: null as any, grant: null as any,
}));
// Actual appRouter, protected/artist middleware, rider services, validation, and
// owner/grant/effective-tier policy execute. Only persistence transport is faked.
vi.mock('./db', () => new Proxy({
  getDb: f.getDb, getPool: f.getPool, getBillingSubscriptionByUserId: f.billing,
  getUserById: f.user, getArtistProfileByUserId: f.profile,
  createRiderTemplate: f.legacyCreate, updateRiderTemplate: f.legacyUpdate,
  getRiderTemplateById: f.legacyGet, getRiderTemplatesByArtistId: f.legacyList,
  deleteRiderTemplate: f.legacyDelete,
}, { get(target, key) {
  if (key === 'then') return undefined;
  if (key in target) return target[key as keyof typeof target];
  return () => { throw new Error(`Unexpected persistence call: ${String(key)}`); };
} }));

import { appRouter } from './routers';
import * as service from './services/riderTemplateService';
import { requireSavedRiderWriteAccess, SAVED_RIDER_UPGRADE_MESSAGE } from './services/savedRiderEntitlementService';
import { buildFrozenAgreementPackage } from './services/bookingAgreementService';

const actor = 101;
const formData = { artist_name: 'Fixture Artist', event_name: 'Fixture Event', event_date: '2027-05-12', event_time: '18:00', venue_name: 'Fixture Venue', set_duration: 60, performance_fee: 100 };
const data = { baseTemplate: 'simple_booking', formData };
const dialect = new MySqlDialect();
function selected(condition: any) {
  const { sql, params } = dialect.sqlToQuery(condition);
  if (sql.includes('`id` = ?')) return f.rows.filter(row => row.id === params[0]);
  if (sql.includes('`isDefault` = ?')) return f.rows.filter(row => row.artistId === params[0] && row.isDefault === params[1]);
  if (sql.includes('`artistId` = ?')) return f.rows.filter(row => row.artistId === params[0]);
  throw new Error(`Unexpected rider predicate: ${sql}`);
}
function fixtureDb() {
  return {
    select: () => ({ from: () => ({ where: (condition: any) => {
      const rows = selected(condition).map(row => ({ ...row }));
      return Object.assign(Promise.resolve(rows), { limit: async (n: number) => rows.slice(0, n) });
    } }) }),
    insert: () => ({ values: async (row: any) => {
      f.writes.push({ kind: 'insert', row });
      const saved = { ...row, id: 800 + f.rows.length, createdAt: new Date(), updatedAt: new Date() };
      f.rows.push(saved);
      return [{ insertId: saved.id }];
    } }),
    update: () => ({ set: (patch: any) => ({ where: async (condition: any) => {
      const rows = selected(condition);
      f.writes.push({ kind: 'update', ids: rows.map(row => row.id), patch });
      rows.forEach(row => Object.assign(row, patch));
    } }) }),
    delete: () => ({ where: async (condition: any) => {
      const rows = selected(condition); f.writes.push({ kind: 'delete', ids: rows.map(row => row.id) });
      f.rows = f.rows.filter(row => !rows.includes(row));
    } }),
  };
}
function caller(role = 'artist', id = actor) {
  return appRouter.createCaller({ user: { id, role, name: 'Fixture', email: 'fixture@example.invalid', emailVerified: true }, req: { headers: {} }, res: {} } as any);
}
const writePaths: Array<[string, (c: ReturnType<typeof caller>) => Promise<any>]> = [
  ['rider.createTemplate', c => c.rider.createTemplate({ templateName: 'New', templateType: 'simple_booking', templateData: data })],
  ['rider.createFromDefault', c => c.rider.createFromDefault({ templateType: 'simple_booking' })],
  ['rider.duplicateTemplate', c => c.rider.duplicateTemplate({ templateId: 501 })],
  ['rider.updateTemplate data', c => c.rider.updateTemplate({ templateId: 501, templateData: data })],
  ['rider.updateTemplate name', c => c.rider.updateTemplate({ templateId: 501, templateName: 'Renamed' })],
  ['rider.setDefault', c => c.rider.setDefault({ templateId: 501 })],
  ['riderTemplate.create', c => c.riderTemplate.create({ templateName: 'Compatibility', templateData: data })],
  ['riderTemplate.update data', c => c.riderTemplate.update({ templateId: 501, templateData: data })],
  ['riderTemplate.update name', c => c.riderTemplate.update({ templateId: 501, templateName: 'Compatibility rename' })],
];
const now = new Date('2026-12-22T15:00:00Z');
const past = new Date('2026-12-21T15:00:00Z');
const future = new Date('2026-12-23T15:00:00Z');
const grant = (patch: any = {}) => ({ userId: actor, tier: 'starter', status: 'active', expiresAt: future, ...patch });
const denied: Array<[string, any, any]> = [
  ['missing subscription', null, null],
  ['free', { tier: 'free', status: 'active' }, null],
  ['cancelled paid tier', { tier: 'professional', status: 'cancelled' }, null],
  ['paused paid tier', { tier: 'enterprise', status: 'paused' }, null],
  ['past due paid tier', { tier: 'starter', status: 'past_due' }, null],
  ['expired trial', { tier: 'starter', status: 'trialing', trialEndsAt: past }, null],
  ['trial at expiration', { tier: 'starter', status: 'trialing', trialEndsAt: now }, null],
  ['malformed trial', { tier: 'starter', status: 'trialing', trialEndsAt: 'invalid' }, null],
  ['missing billing status', { tier: 'professional' }, null],
  ['unknown paid tier', { tier: 'invented', status: 'active' }, null],
  ['expired grant', null, grant({ expiresAt: past })],
  ['revoked grant', null, grant({ status: 'revoked' })],
  ['invalid grant expiration', null, grant({ expiresAt: 'invalid' })],
  ['paused Stripe billing not replaced by grant', { tier: 'enterprise', status: 'paused', stripeSubscriptionId: 'sub_fixture' }, grant()],
];
const allowed: Array<[string, any, any]> = [
  ['Starter', { tier: 'starter', status: 'active' }, null],
  ['Professional', { tier: 'professional', status: 'active' }, null],
  ['Enterprise', { tier: 'enterprise', status: 'active' }, null],
  ['valid trial', { tier: 'starter', status: 'trialing', trialEndsAt: future }, null],
  ['active complimentary grant', null, grant()],
  ['non-expiring complimentary grant', null, grant({ expiresAt: null })],
  ['paid billing despite obsolete revoked grant', { tier: 'starter', status: 'active' }, grant({ status: 'revoked' })],
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  f.subscription = null; f.grant = null; f.writes = [];
  f.rows = [
    { id: 501, artistId: actor, templateName: 'Historical rider', templateType: 'simple_booking', templateData: data, isDefault: true, createdAt: past, updatedAt: past },
    { id: 502, artistId: 202, templateName: 'Foreign rider', templateType: 'simple_booking', templateData: data, isDefault: true, createdAt: past, updatedAt: past },
  ];
  f.getDb.mockResolvedValue(fixtureDb());
  f.billing.mockImplementation(async () => f.subscription);
  f.user.mockImplementation(async (id: number) => ({ id, openId: `fixture-${id}`, email: 'fixture@example.invalid', emailVerified: true, role: 'artist' }));
  f.profile.mockImplementation(async (id: number) => ({ id: 900, userId: id, talentType: 'musician' }));
  f.grantRead.mockImplementation(async (sql: string, params: any[]) => {
    expect(sql).toBe('SELECT * FROM complimentary_access_grants WHERE userId=? LIMIT 1');
    expect(params).toEqual([actor]);
    return [f.grant ? [f.grant] : [], []];
  });
  f.getPool.mockReturnValue({ execute: f.grantRead });
  f.legacyCreate.mockImplementation(async (row: any) => { f.writes.push({ kind: 'legacy-insert', row }); return { id: 700, ...row }; });
  f.legacyUpdate.mockImplementation(async (id: number, patch: any) => { f.writes.push({ kind: 'legacy-update', id, patch }); });
  f.legacyGet.mockImplementation(async (id: number) => f.rows.find(row => row.id === id));
  f.legacyList.mockImplementation(async (id: number) => f.rows.filter(row => row.artistId === id));
  f.legacyDelete.mockImplementation(async (id: number) => { f.writes.push({ kind: 'legacy-delete', id }); });
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe.each(writePaths)('actual %s entitlement boundary', (_name, run) => {
  it.each(denied)('rejects %s without rider mutation', async (_state, subscription, currentGrant) => {
    f.subscription = subscription; f.grant = currentGrant;
    await expect(run(caller())).rejects.toMatchObject({ code: 'FORBIDDEN', message: SAVED_RIDER_UPGRADE_MESSAGE });
    expect(f.writes).toEqual([]);
    expect(f.rows[0].templateName).toBe('Historical rider');
    expect(f.rows[0].isDefault).toBe(true);
    expect(f.billing).toHaveBeenCalledWith(actor);
    expect(f.user).toHaveBeenCalledWith(actor);
  });
  it.each(allowed)('permits %s using actual stored-access policy', async (_state, subscription, currentGrant) => {
    f.subscription = subscription; f.grant = currentGrant;
    await expect(run(caller())).resolves.toBeDefined();
    expect(f.writes.length).toBeGreaterThan(0);
    expect(f.rows.find(row => row.id === 502)?.templateName).toBe('Foreign rider');
  });
  it('permits the enrolled verified owner without a billing subscription', async () => {
    f.user.mockResolvedValue({ id: 7, openId: 'fixture-owner', email: 'garychisolm30@gmail.com', emailVerified: true });
    // The fixture caller ID must agree with the persisted immutable owner ID.
    f.rows[0].artistId = 7;
    await expect(run(caller('artist', 7))).resolves.toBeDefined();
    expect(f.grantRead).not.toHaveBeenCalled();
    expect(f.writes.length).toBeGreaterThan(0);
  });
  it('does not treat self-selected admin role as a paid entitlement', async () => {
    await expect(run(caller('admin'))).rejects.toMatchObject({ code: 'FORBIDDEN', message: SAVED_RIDER_UPGRADE_MESSAGE });
    expect(f.writes).toEqual([]);
  });
  it('fails closed when grant preparation is missing, without runtime DDL', async () => {
    f.subscription = { tier: 'starter', status: 'active' };
    f.grantRead.mockRejectedValue(new Error('fixture missing table'));
    await expect(run(caller())).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR', message: 'Rider access could not be checked. Please retry.' });
    expect(f.writes).toEqual([]);
    expect(f.grantRead).toHaveBeenCalledOnce();
  });
  it('requires authentication before persistence admission', async () => {
    const anonymous = appRouter.createCaller({ user: null, req: { headers: {} }, res: {} } as any);
    await expect(run(anonymous)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(f.getDb).not.toHaveBeenCalled(); expect(f.writes).toEqual([]);
  });
});

describe('service entry points cannot bypass current saved-template entitlement', () => {
  it.each([
    ['create', () => service.createRiderTemplate(actor, 'Direct create', data)],
    ['from default', () => service.createFromDefaultTemplate(actor, 'simple_booking')],
    ['duplicate', () => service.duplicateRiderTemplate(501, actor)],
    ['update', () => service.updateRiderTemplate(501, actor, 'Rename', data)],
    ['select default', () => service.setDefaultRiderTemplate(501, actor)],
  ])('guards direct %s before any mutation', async (_name, run) => {
    await expect(run()).rejects.toMatchObject({ code: 'FORBIDDEN', message: SAVED_RIDER_UPGRADE_MESSAGE });
    expect(f.writes).toEqual([]);
  });
  it('rechecks entitlement after downgrade rather than caching a paid tier', async () => {
    f.subscription = { tier: 'starter', status: 'active' };
    await caller().rider.updateTemplate({ templateId: 501, templateName: 'Paid edit' });
    const effects = f.writes.length;
    f.subscription = { tier: 'starter', status: 'cancelled' };
    await expect(caller().rider.updateTemplate({ templateId: 501, templateName: 'Forbidden edit' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.writes).toHaveLength(effects);
    expect(f.rows[0].templateName).toBe('Paid edit');
  });
  it('rejects missing user and unavailable connection rather than accepting a stale paid row', async () => {
    f.subscription = { tier: 'starter', status: 'active' }; f.user.mockResolvedValue(null);
    await expect(requireSavedRiderWriteAccess(actor)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    f.getDb.mockResolvedValue(null);
    await expect(requireSavedRiderWriteAccess(actor)).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    expect(f.writes).toEqual([]);
  });
  it('does not confuse a registered matching owner email with immutable verified owner access', async () => {
    f.user.mockResolvedValue({ id: actor, email: 'garychisolm30@gmail.com', emailVerified: true });
    await expect(requireSavedRiderWriteAccess(actor)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    f.user.mockResolvedValue({ id: 7, email: 'garychisolm30@gmail.com', emailVerified: false });
    f.grantRead.mockImplementation(async (sql: string, params: any[]) => {
      expect(sql).toBe('SELECT * FROM complimentary_access_grants WHERE userId=? LIMIT 1');
      expect(params).toEqual([7]);
      return [[], []];
    });
    await expect(requireSavedRiderWriteAccess(7)).rejects.toMatchObject({ code: 'FORBIDDEN', message: SAVED_RIDER_UPGRADE_MESSAGE });
    expect(f.writes).toEqual([]);
  });
  it.each([0, -1, NaN, 1.5])('rejects invalid service actor %s before persistence', async id => {
    await expect(requireSavedRiderWriteAccess(id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.getDb).not.toHaveBeenCalled();
  });
});

describe('historical reads, ownership, cleanup and free managed agreements remain distinct', () => {
  it('retains downgraded owner list, get, preview, export, statistics and default reads without billing lookup', async () => {
    const c = caller();
    expect(await c.rider.getMyTemplates()).toHaveLength(1);
    expect(await c.rider.getTemplate({ templateId: 501 })).toMatchObject({ artistId: actor });
    expect(await c.rider.generatePreview({ templateId: 501 })).toContain('Fixture Artist');
    expect(JSON.parse(await c.rider.exportAsJSON({ templateId: 501 })).templateName).toBe('Historical rider');
    expect(await c.rider.getStats()).toMatchObject({ totalTemplates: 1 });
    expect(await c.rider.getDefault()).toMatchObject({ id: 501 });
    expect(await c.riderTemplate.list()).toHaveLength(1);
    expect(await c.riderTemplate.get({ id: 501 })).toMatchObject({ artistId: actor });
    expect(f.billing).not.toHaveBeenCalled(); expect(f.grantRead).not.toHaveBeenCalled(); expect(f.writes).toEqual([]);
  });
  it('allows owned historical deletion and clearing default after downgrade', async () => {
    const c = caller();
    expect(await c.rider.clearDefault()).toEqual({ success: true });
    expect(f.rows[0].isDefault).toBe(false); expect(f.rows[1].isDefault).toBe(true);
    expect(await c.rider.deleteTemplate({ templateId: 501 })).toBe(true);
    // Separate compatibility cleanup uses its existing owned-row check.
    f.legacyGet.mockResolvedValue({ id: 501, artistId: actor });
    expect(await c.riderTemplate.delete({ id: 501 })).toEqual({ success: true });
    expect(f.billing).not.toHaveBeenCalled();
  });
  it('retains cross-owner denial for reads and writes, without clearing an existing default first', async () => {
    f.subscription = { tier: 'starter', status: 'active' };
    const c = caller();
    await expect(c.rider.getTemplate({ templateId: 502 })).rejects.toThrow();
    await expect(c.rider.generatePreview({ templateId: 502 })).rejects.toThrow();
    await expect(c.rider.exportAsJSON({ templateId: 502 })).rejects.toThrow();
    await expect(c.rider.updateTemplate({ templateId: 502, templateName: 'No' })).rejects.toThrow();
    await expect(c.rider.duplicateTemplate({ templateId: 502 })).rejects.toThrow();
    await expect(c.rider.setDefault({ templateId: 502 })).rejects.toThrow();
    await expect(c.rider.deleteTemplate({ templateId: 502 })).rejects.toThrow();
    await expect(c.riderTemplate.get({ id: 502 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(c.riderTemplate.update({ templateId: 502, templateName: 'No' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(c.riderTemplate.delete({ id: 502 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(f.writes).toEqual([]); expect(f.rows[0].isDefault).toBe(true);
  });
  it('preserves the athlete-only default creation constraint independently of paid access', async () => {
    f.subscription = { tier: 'starter', status: 'active' };
    await expect(caller().rider.createFromDefault({ templateType: 'athlete_appearance' })).rejects.toThrow('owned Athlete profile');
    expect(f.writes).toEqual([]);
  });
  it('builds the actual free managed-booking agreement without a saved template or entitlement lookup', () => {
    const agreement = buildFrozenAgreementPackage({
      booking: { id: 9, artistId: 2, venueId: 3, eventDate: '2027-05-12', totalFee: '0.00', paymentTermsType: 'flat_guarantee', bookingSource: 'venue' },
      artist: { id: 2, userId: actor, artistName: 'Fixture Artist', name: 'Fixture Artist' },
      booker: { id: 3, userId: 202, organizationName: 'Fixture Venue', name: 'Fixture Booker' },
      riderTemplate: null, documents: [], venueContracts: [],
    });
    expect(agreement.packageData.policy.signatures).toBe('required');
    expect(agreement.packageData.financial.totalMinor).toBe(0);
    expect(agreement.packageData.approvalBlockers).toEqual([]);
    expect(f.billing).not.toHaveBeenCalled(); expect(f.writes).toEqual([]);
  });
  it('existing RiderBuilder create/update error handlers display the consistent server upgrade message', () => {
    const ui = readFileSync('client/src/pages/RiderBuilder.tsx', 'utf8');
    expect(ui).toContain('onError: (err: any) => toast.error(err.message || "Failed to save")');
    expect(ui).toContain('onError: (err: any) => toast.error(err.message || "Failed to update")');
  });
});
