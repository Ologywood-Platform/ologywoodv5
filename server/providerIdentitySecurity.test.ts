import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
const mocks = vi.hoisted(() => ({ getDb: vi.fn(), mint: vi.fn(), googleIdentity: vi.fn(), persist: vi.fn(), trial: vi.fn(), subscription: vi.fn() }));
vi.mock('./db', () => ({ getDb: mocks.getDb }));
vi.mock('./_core/sdk', () => ({ sdk: { createSessionToken: mocks.mint, verifySession: vi.fn() } }));
vi.mock('./services/googleIdentityService', () => ({ authenticateGoogleIdentity: mocks.googleIdentity }));
vi.mock('./services/freeTrialService', () => ({ FreeTrialService: { assignFreeTrialIfEligible: mocks.trial } }));
vi.mock('./services/pricingTierService', () => ({ getUserSubscription: mocks.subscription }));
vi.mock('./utils/persistAvatar', () => ({ persistAvatarToS3: mocks.persist }));
import google from './routes/googleAuth';
import spotify from './routes/spotifyAuth';
import { createOAuthState } from './services/oauthState';
import { MySqlDialect } from 'drizzle-orm/mysql-core';
const app = express(); app.use('/api/auth', google, spotify);
let queued: any[][]; let writes: any[]; let whereClauses: any[];
function database() {
  return {
    select: () => ({ from: () => ({ where: (expression: any) => { whereClauses.push(expression); return { limit: async () => queued.shift() || [] }; } }) }),
    update: () => ({ set: (values: any) => { writes.push(values); return { where: async () => ({ affectedRows: 1 }) }; } }),
    insert: () => ({ values: async (values: any) => { writes.push(values); return [{ insertId: 19 }]; } }),
  };
}
function provider(user: any) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'fixture' }) })
    .mockResolvedValueOnce({ ok: true, json: async () => user }));
}
async function callback(kind: 'google' | 'spotify') { return request(app).get(`/api/auth/${kind}/callback`).query({ code: 'fixture-code', state: createOAuthState({ returnPath: '/dashboard' }) }); }
beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv('JWT_SECRET', 'fixture-oauth-state-secret'); vi.stubEnv('BASE_URL', 'https://www.ologywood.com');
  queued = []; writes = []; whereClauses = []; mocks.getDb.mockResolvedValue(database()); mocks.mint.mockResolvedValue('fixture-token');
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('provider identity trust', () => {
  it.each([false, undefined, 'true', 1])('rejects non-boolean-true Google verification %s before database or avatar work', async verified_email => {
    provider({ id: 'google-id', email: 'owner@example.test', name: 'Fixture', verified_email });
    const response = await callback('google');
    expect(response.headers.location).toContain('UNVERIFIED_EMAIL');
    expect(mocks.getDb).not.toHaveBeenCalled(); expect(mocks.persist).not.toHaveBeenCalled(); expect(mocks.mint).not.toHaveBeenCalled();
  });
  it('authenticates a known Google subject through the locked service and binds its exact generation', async () => {
    queued = [[{ id: 7 }]];
    mocks.googleIdentity.mockResolvedValue({ id: 7, openId: 'google-id', name: 'Fixture', sessionVersion: 4 });
    provider({ id: 'google-id', email: ' OWNER@example.test ', name: 'Fixture', verified_email: true });
    const response = await callback('google');
    expect(response.status).toBe(200);
    expect(mocks.googleIdentity).toHaveBeenCalledWith(expect.objectContaining({ verifiedEmail: 'owner@example.test', linking: false, userId: 7 }));
    expect(mocks.mint).toHaveBeenCalledWith('google-id', expect.objectContaining({ sessionVersion: 4 }));
    const sql = new MySqlDialect().sqlToQuery(whereClauses[0]).sql;
    expect(sql).toContain('oauthProvider`'); expect(sql).toContain('oauthProviderId`');
  });
  it('binds Google email linking to a locked mailbox proof, not an unchecked update', async () => {
    queued = [[], [{ id: 8 }]];
    mocks.googleIdentity.mockResolvedValue({ id: 8, openId: 'email-id', name: 'Fixture', sessionVersion: 2 });
    provider({ id: 'subject', email: 'verified@example.test', name: 'Fixture', verified_email: true });
    expect((await callback('google')).status).toBe(200);
    expect(mocks.googleIdentity).toHaveBeenCalledWith(expect.objectContaining({ linking: true, verifiedEmail: 'verified@example.test' }));
    expect(writes).toEqual([]);
  });
  it('refuses Spotify email-only linking to an existing local identity', async () => {
    queued = [[], [{ id: 7, email: 'owner@example.test' }]];
    provider({ id: 'spotify-id', email: 'owner@example.test', display_name: 'Fixture' });
    const response = await callback('spotify');
    expect(response.headers.location).toContain('EMAIL_SIGN_IN_REQUIRED'); expect(writes).toEqual([]); expect(mocks.mint).not.toHaveBeenCalled();
  });
  it('preserves known Spotify identity login and its generation without inferring verification', async () => {
    queued = [[{ id: 9, openId: 'spotify-id', name: 'Fixture', sessionVersion: 3, emailVerified: false }]];
    provider({ id: 'spotify-id', email: 'owner@example.test', display_name: 'Fixture' });
    expect((await callback('spotify')).status).toBe(200);
    expect(mocks.mint).toHaveBeenCalledWith('spotify-id', expect.objectContaining({ sessionVersion: 3 }));
    expect(writes[0]).not.toHaveProperty('emailVerified');
    const sql = new MySqlDialect().sqlToQuery(whereClauses[0]).sql;
    expect(sql).toContain('oauthProvider`');
  });
  it('creates new Spotify accounts unverified until normal mailbox proof', async () => {
    queued = [[], [], [{ id: 19, openId: 'spotify_new', name: 'Fixture', sessionVersion: 0 }]];
    provider({ id: 'new', email: 'new@example.test', display_name: 'Fixture' });
    expect((await callback('spotify')).status).toBe(200);
    expect(writes[0]).toMatchObject({ emailVerified: false, role: 'user' });
  });
});
