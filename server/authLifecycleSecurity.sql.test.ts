import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import mysql from 'mysql2/promise';
import { drizzle } from 'drizzle-orm/mysql2';
import bcrypt from 'bcrypt';
import { SignJWT } from 'jose';
import { COOKIE_NAME } from '@shared/const';

const boundary = vi.hoisted(() => ({ pool: null as any, orm: null as any, fault: '', pauseLogin: null as any }));
// Only the DB boundary and email transports are replaced. Lifecycle services,
// SQL transactions, router, bcrypt, cookies, session SDK and limiters are real.
vi.mock('./db', () => ({
  getDb: async () => boundary.orm,
  getPool: () => ({
    execute: (...args: any[]) => boundary.pool.execute(...args),
    getConnection: async () => {
      const connection = await boundary.pool.getConnection();
      return {
        execute: async (query: string, values?: any[]) => {
          const result = await connection.execute(query, values);
          if (boundary.fault && query.startsWith(boundary.fault)) { boundary.fault = ''; throw new Error('injected post-write DB failure'); }
          return result;
        },
        beginTransaction: () => connection.beginTransaction(), commit: () => connection.commit(),
        rollback: () => connection.rollback(), release: () => connection.release(),
      };
    },
  }),
  getUserByOpenId: async (openId: string) => {
    const [rows] = await boundary.pool.execute('SELECT * FROM users WHERE openId=?', [openId]);
    return rows[0];
  },
  upsertUser: async (input: any) => boundary.pool.execute('UPDATE users SET lastSignedIn=CURRENT_TIMESTAMP WHERE openId=?', [input.openId]),
  // Subscription storage is unrelated to auth; fixture data is supplied at DB boundary.
  getSubscriptionByUserId: async (userId: number) => ({ id: userId, userId, tier: 'free', status: 'active' }),
  upsertSubscription: async () => {},
}));
vi.mock('./email', () => ({ sendEmail: vi.fn(async () => true) }));
vi.mock('@sendgrid/mail', () => ({ default: { setApiKey: vi.fn(), send: vi.fn(async () => [{}]) } }));

const enabled = process.env.AUTH_SQL_TEST_OPT_IN === '1';
const testUrl = process.env.AUTH_SQL_TEST_URL || '';
const suite = enabled ? describe : describe.skip;
let authRouter: typeof import('./routers/auth').authRouter;
let sdk: typeof import('./_core/sdk').sdk;
let service: typeof import('./services/authLifecycleService');
let identity: typeof import('./services/userEmailIdentityService');
let limits: typeof import('./services/authLifecycleLimits');
let sharedLimits: typeof import('./utils/rateLimiter');
let confirmation: typeof import('./services/emailConfirmationService').emailConfirmationService;
let oldHash: string;
let ipCounter = 0;
const passwords = { old: 'OldPassword12', next: 'NewPassword34', other: 'OtherPassword56' };
async function query(sql: string, values: any[] = []): Promise<any> { return (await boundary.pool.execute(sql, values))[0]; }
async function account(id = 1) { return (await query('SELECT * FROM users WHERE id=?', [id]))[0]; }
async function seed(overrides: Record<string, any> = {}) {
  const values = { id: 1, openId: 'email_test', name: 'Test User', email: 'test@example.test', passwordHash: oldHash, loginMethod: 'email', emailVerified: false, ...overrides };
  const keys = Object.keys(values);
  await query(`INSERT INTO users (${keys.map(key => `\`${key}\``).join(',')}) VALUES (${keys.map(() => '?').join(',')})`, Object.values(values));
  return account(values.id);
}
async function resetToken(token = 'reset-1', id = 1) {
  await query('INSERT INTO password_reset_tokens (userId,token,expiresAt) VALUES (?,?,DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL 1 HOUR))', [id, token]);
  return token;
}
function request(token?: string) {
  return { headers: { cookie: token ? `${COOKIE_NAME}=${token}` : '', host: 'localhost' }, socket: { remoteAddress: `127.0.0.${++ipCounter}` }, protocol: 'http', secure: false, get: () => 'localhost' } as any;
}
function caller(user: any = null, token?: string) {
  const res = { cookie: vi.fn(), clearCookie: vi.fn() } as any;
  return { api: authRouter.createCaller({ req: request(token), res, user }), res };
}
async function session(user: any) { return sdk.createSessionToken(user.openId, { name: user.name, sessionVersion: user.sessionVersion }); }
async function authenticate(token: string) { return sdk.authenticateRequest(request(token)); }
function emittedCookie(res: any) { return res.cookie.mock.calls.at(-1)?.[1] as string; }

suite('authentication lifecycle — disposable MariaDB, actual router/services', () => {
  beforeAll(async () => {
    if (process.env.DATABASE_URL) throw new Error('Refusing inherited DATABASE_URL');
    const url = new URL(testUrl);
    if (url.hostname !== '127.0.0.1' || !/^ologywood_auth_test_[a-z0-9_]+$/.test(url.pathname.slice(1)) || url.username !== 'auth_test') throw new Error('Not a guarded disposable auth DB');
    boundary.pool = mysql.createPool({ host: url.hostname, port: Number(url.port), user: url.username, password: url.password, database: url.pathname.slice(1), connectionLimit: 10, timezone: 'Z' });
    const orm = drizzle(boundary.pool);
    boundary.orm = new Proxy(orm, { get(target, key) {
      if (key === 'update') return (table: any) => {
        const builder = target.update(table);
        return { set: (values: any) => ({ where: async (condition: any) => {
          if (boundary.pauseLogin && Object.keys(values).length === 1 && values.lastSignedIn) {
            const pause = boundary.pauseLogin; boundary.pauseLogin = null; pause.reached(); await pause.release;
          }
          return builder.set(values).where(condition);
        } }) };
      };
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } });
    await query(`CREATE TABLE users (
      id INT AUTO_INCREMENT PRIMARY KEY, openId VARCHAR(64) UNIQUE, name TEXT, email VARCHAR(320) UNIQUE,
      loginMethod VARCHAR(64), role ENUM('user','admin','artist','venue','fan','blogger') NOT NULL DEFAULT 'user',
      emailVerified BOOLEAN NOT NULL DEFAULT FALSE, emailVerificationToken VARCHAR(255), emailVerificationSentAt TIMESTAMP(3) NULL,
      passwordHash VARCHAR(255), oauthProvider VARCHAR(32), oauthProviderId VARCHAR(255), avatarUrl VARCHAR(512), customAvatarUrl VARCHAR(512),
      createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      lastSignedIn TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB`);
    // Execute the reviewed migration against ONLY this empty disposable schema.
    const migration = readFileSync('drizzle/manual/20261222_auth_session_version.sql', 'utf8').split('\n').filter(line => !line.startsWith('--')).join('\n').trim();
    await query(migration);
    await query(`CREATE TABLE password_reset_tokens (id INT AUTO_INCREMENT PRIMARY KEY, userId INT NOT NULL, token VARCHAR(255) NOT NULL UNIQUE,
      expiresAt TIMESTAMP(3) NOT NULL, usedAt TIMESTAMP(3) NULL, createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, INDEX(userId)) ENGINE=InnoDB`);
    await query(`CREATE TABLE fan_email_consents (id INT AUTO_INCREMENT PRIMARY KEY, followerUserId INT, creatorUserId INT,
      optIn BOOLEAN DEFAULT TRUE, revision INT DEFAULT 0, revokedAt TIMESTAMP NULL, consentVersion VARCHAR(64)) ENGINE=InnoDB`);
    await query('CREATE TABLE email_preferences (id INT PRIMARY KEY, fanUpdates BOOLEAN DEFAULT TRUE)');
    service = await import('./services/authLifecycleService');
    identity = await import('./services/userEmailIdentityService');
    limits = await import('./services/authLifecycleLimits');
    sharedLimits = await import('./utils/rateLimiter');
    ({ sdk } = await import('./_core/sdk'));
    ({ authRouter } = await import('./routers/auth'));
    ({ emailConfirmationService: confirmation } = await import('./services/emailConfirmationService'));
    oldHash = await bcrypt.hash(passwords.old, 4);
  }, 30_000);
  beforeEach(async () => {
    boundary.fault = ''; boundary.pauseLogin = null;
    vi.restoreAllMocks();
    await query('DELETE FROM password_reset_tokens'); await query('DELETE FROM fan_email_consents'); await query('DELETE FROM users');
    for (const module of [limits, sharedLimits]) for (const limiter of Object.values(module)) if (limiter instanceof sharedLimits.RateLimiter) limiter.destroy();
  });
  afterAll(async () => { await boundary.pool?.end(); });

  it('public signup cannot mutate a null-email owner/OAuth account; response and cookie stay private', async () => {
    const owner = await seed({ id: 7, openId: 'owner-fixture', email: null, passwordHash: null, loginMethod: 'oauth', role: 'admin' });
    const c = caller(); const result = await c.api.signup({ name: 'Test User', email: 'new@example.test', password: passwords.next });
    expect(result.user.id).not.toBe(owner.id); expect(result.user.role).toBe('user');
    expect(await account(7)).toEqual(owner);
    expect(result.user).not.toHaveProperty('passwordHash'); expect(result.user).not.toHaveProperty('sessionVersion'); expect(result.user).not.toHaveProperty('emailVerificationToken');
    const loggedIn = await authenticate(emittedCookie(c.res)); expect(loggedIn.id).toBe(result.user.id);
    expect(c.res.cookie.mock.calls[0][2]).toMatchObject({ httpOnly: true });
  });
  it('normal email login works and issues the version actually password-authenticated', async () => {
    await seed(); const c = caller(); const result = await c.api.login({ email: 'test@example.test', password: passwords.old });
    expect(result.success).toBe(true); expect((await sdk.verifySession(emittedCookie(c.res)))?.sessionVersion).toBe(0);
    expect((await authenticate(emittedCookie(c.res))).id).toBe(1);
  });
  it('missing, OAuth-only and wrong-password login responses are identical', async () => {
    await seed({ passwordHash: null, loginMethod: 'google', oauthProvider: 'google' });
    const run = async (email: string) => { try { await caller().api.login({ email, password: passwords.old }); } catch (error: any) { return { code: error.code, message: error.message }; } };
    const oauth = await run('test@example.test'); const missing = await run('missing@example.test');
    await query('UPDATE users SET passwordHash=? WHERE id=1', [oldHash]);
    const bad = await caller().api.login({ email: 'test@example.test', password: 'WrongPassword99' }).catch((error: any) => ({ code: error.code, message: error.message }));
    expect(oauth).toEqual(missing); expect(bad).toEqual(missing);
  });
  it('normal reset auto-login revokes old sessions, verification and sibling links', async () => {
    const user = await seed(); const old = await session(user); const legacy = await sdk.signSession({ openId: user.openId, appId: 'auth-test-app', name: '' });
    const verification = await confirmation.generateConfirmationToken(user.email, user.id);
    await resetToken(); await resetToken('sibling');
    const c = caller(); await c.api.resetPassword({ token: 'reset-1', newPassword: passwords.next });
    expect((await account()).sessionVersion).toBe(1); expect(await bcrypt.compare(passwords.next, (await account()).passwordHash)).toBe(true);
    expect((await query('SELECT usedAt FROM password_reset_tokens')).every((row: any) => row.usedAt)).toBe(true);
    await expect(authenticate(old)).rejects.toThrow(); await expect(authenticate(legacy)).rejects.toThrow();
    expect((await authenticate(emittedCookie(c.res))).sessionVersion).toBe(1);
    expect(await confirmation.verifyConfirmationToken(verification)).toEqual({ valid: false });
    await expect(c.api.resetPassword({ token: 'reset-1', newPassword: passwords.other })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
  it('concurrent same-token and sibling-token resets yield one winner', async () => {
    await seed(); await resetToken(); await resetToken('sibling');
    const results = await Promise.allSettled([service.completePasswordReset('reset-1', 'hash-a'), service.completePasswordReset('reset-1', 'hash-b'), service.completePasswordReset('sibling', 'hash-c')]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1); expect((await account()).sessionVersion).toBe(1);
  });
  it('reset denies exact expiry, expired, used and nonexistent links', async () => {
    await seed(); await resetToken();
    await query('UPDATE password_reset_tokens SET expiresAt=CURRENT_TIMESTAMP(3)');
    await expect(service.completePasswordReset('reset-1', 'new')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await query('UPDATE password_reset_tokens SET expiresAt=DATE_SUB(CURRENT_TIMESTAMP, INTERVAL 1 SECOND)');
    await expect(service.completePasswordReset('reset-1', 'new')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await query('UPDATE password_reset_tokens SET expiresAt=DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 1 HOUR), usedAt=CURRENT_TIMESTAMP');
    await expect(service.completePasswordReset('reset-1', 'new')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(service.completePasswordReset('missing', 'new')).rejects.toMatchObject({ code: 'BAD_REQUEST' }); expect((await account()).sessionVersion).toBe(0);
  });
  for (const [label, sql] of [['token consume', 'UPDATE password_reset_tokens SET usedAt=CURRENT_TIMESTAMP(3) WHERE id='], ['credential write', 'UPDATE users SET passwordHash='], ['sibling invalidation', 'UPDATE password_reset_tokens SET usedAt=CURRENT_TIMESTAMP(3) WHERE userId=']]) {
    it(`reset rolls back token, password, generation and siblings after ${label} failure`, async () => {
      await seed(); await resetToken(); await resetToken('sibling'); boundary.fault = sql;
      await expect(service.completePasswordReset('reset-1', 'new')).rejects.toThrow('injected');
      expect(await account()).toMatchObject({ passwordHash: oldHash, sessionVersion: 0 });
      expect((await query('SELECT usedAt FROM password_reset_tokens')).every((row: any) => row.usedAt === null)).toBe(true);
    });
  }
  it('stale credential snapshot cannot mint the post-reset current generation', async () => {
    const old = await seed(); await resetToken(); const updated = await service.completePasswordReset('reset-1', 'new');
    const stale = await sdk.createSessionToken(old.openId, { sessionVersion: old.sessionVersion });
    expect((await sdk.verifySession(stale))?.sessionVersion).toBe(0); await expect(authenticate(stale)).rejects.toThrow();
    await expect(sdk.createSessionToken(old.openId)).rejects.toThrow('Authenticated session version required');
    expect((await authenticate(await session(updated))).sessionVersion).toBe(1);
  });
  it('actual login paused after password comparison cannot mint a post-reset cookie', async () => {
    await seed(); await resetToken();
    let reached!: () => void; let release!: () => void;
    const atWrite = new Promise<void>(resolve => { reached = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    boundary.pauseLogin = { reached, release: gate };
    const c = caller(); const login = c.api.login({ email: 'test@example.test', password: passwords.old });
    await atWrite;
    await service.completePasswordReset('reset-1', 'newer-password-hash');
    release(); await login;
    expect((await sdk.verifySession(emittedCookie(c.res)))?.sessionVersion).toBe(0);
    await expect(authenticate(emittedCookie(c.res))).rejects.toThrow();
  });
  for (const kind of ['set', 'change', 'link'] as const) {
    it(`${kind} password transaction rolls back credential, session and recovery writes on failure`, async () => {
      const user = await seed(kind === 'change' ? {} : { openId: 'oauth_123', loginMethod: 'oauth', passwordHash: null, ...(kind === 'link' ? { email: null } : {}) });
      await resetToken();
      boundary.fault = 'UPDATE password_reset_tokens SET usedAt=CURRENT_TIMESTAMP(3) WHERE userId=';
      await expect(service.mutateCredentials({ kind, account: user, authenticatedVersion: 0, passwordHash: 'new', email: 'link@example.test' })).rejects.toThrow('injected');
      expect(await account()).toEqual(user); expect((await query('SELECT usedAt FROM password_reset_tokens'))[0].usedAt).toBeNull();
    });
  }
  it('resend token replaces the previous capability and actual verify route consumes exactly once', async () => {
    const user = await seed(); const old = await confirmation.generateConfirmationToken(user.email, user.id);
    const token = await confirmation.generateConfirmationToken(user.email, user.id);
    expect(await confirmation.verifyConfirmationToken(old)).toEqual({ valid: false });
    expect(await caller().api.verifyEmail({ token })).toMatchObject({ success: true, email: user.email });
    await expect(caller().api.verifyEmail({ token })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
  it('reset issuance rejects an account snapshot from before a credential change', async () => {
    const user = await seed(); await query('UPDATE users SET sessionVersion=1');
    await expect(service.issuePasswordReset(user)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(await query('SELECT * FROM password_reset_tokens')).toHaveLength(0);
  });
  it('legacy claim only works at version zero; appId mismatch and malformed versions are rejected', async () => {
    const user = await seed();
    const legacy = await sdk.signSession({ openId: user.openId, appId: 'auth-test-app', name: '' });
    expect((await authenticate(legacy)).id).toBe(1); await query('UPDATE users SET sessionVersion=1'); await expect(authenticate(legacy)).rejects.toThrow();
    const wrongApp = await sdk.signSession({ openId: user.openId, appId: 'other-app', name: '', sessionVersion: 1 }); expect(await sdk.verifySession(wrongApp)).toBeNull();
    for (const version of [-1, '1', 1.5, null]) {
      const token = await new SignJWT({ openId: user.openId, appId: 'auth-test-app', sessionVersion: version }).setProtectedHeader({ alg: 'HS256' }).setExpirationTime('1h').sign(new TextEncoder().encode('auth-test-signing-secret-not-production'));
      expect(await sdk.verifySession(token)).toBeNull();
    }
  });
  it('password change requires current password and atomically revokes sessions and links', async () => {
    const user = await seed(); const old = await session(user); await resetToken(); await confirmation.generateConfirmationToken(user.email, user.id);
    const c = caller(user, old);
    await expect(c.api.changePassword({ currentPassword: 'wrong', newPassword: passwords.next })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await c.api.changePassword({ currentPassword: passwords.old, newPassword: passwords.next });
    expect((await account()).emailVerificationToken).toBeNull(); await expect(authenticate(old)).rejects.toThrow();
    expect((await authenticate(emittedCookie(c.res))).sessionVersion).toBe(1);
    expect((await query('SELECT usedAt FROM password_reset_tokens'))[0].usedAt).not.toBeNull();
  });
  it('concurrent credential changes CAS the authenticated version/password', async () => {
    const user = await seed();
    const results = await Promise.allSettled(['one', 'two'].map(passwordHash => service.mutateCredentials({ kind: 'change', account: user, authenticatedVersion: 0, passwordHash })));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1); expect((await account()).sessionVersion).toBe(1);
  });
  it('setPassword works only for a fresh OAuth session with email and no password', async () => {
    const user = await seed({ openId: 'google_123', passwordHash: null, loginMethod: 'google', oauthProvider: 'google' });
    const old = await session(user); await resetToken();
    const c = caller(user, old); await c.api.setPassword({ password: passwords.next });
    expect((await account()).sessionVersion).toBe(1); await expect(authenticate(old)).rejects.toThrow();
    expect((await authenticate(emittedCookie(c.res))).id).toBe(1);
    await expect(caller(await account(), emittedCookie(c.res)).api.setPassword({ password: passwords.other })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
  it('link requires OAuth without email AND password; links unverified, revokes sessions and tokens', async () => {
    const user = await seed({ openId: 'oauth_123', email: null, passwordHash: null, loginMethod: 'oauth' });
    await resetToken(); const old = await session(user); const c = caller(user, old);
    await c.api.linkEmailPassword({ email: 'linked@example.test', password: passwords.next });
    expect(await account()).toMatchObject({ email: 'linked@example.test', emailVerified: 0, sessionVersion: 1 });
    expect((await account()).emailVerificationToken).toMatch(/^[a-f0-9]{64}\.[a-f0-9]{64}$/);
    await expect(authenticate(old)).rejects.toThrow(); expect((await authenticate(emittedCookie(c.res))).id).toBe(1);
    await expect(caller(await account(), emittedCookie(c.res)).api.linkEmailPassword({ email: 'replace@example.test', password: passwords.other })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
  it('stale/legacy enrollment sessions and invalid account states fail without mutation', async () => {
    const user = await seed({ openId: 'oauth_123', email: null, passwordHash: null, loginMethod: 'oauth' });
    const stale = await new SignJWT({ openId: user.openId, appId: 'auth-test-app', sessionVersion: 0 }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt(Math.floor(Date.now()/1000)-601).setExpirationTime('1h').sign(new TextEncoder().encode('auth-test-signing-secret-not-production'));
    await expect(caller(user, stale).api.linkEmailPassword({ email: 'linked@example.test', password: passwords.next })).rejects.toThrow();
    const legacy = await sdk.signSession({ openId: user.openId, appId: 'auth-test-app', name: '' });
    await expect(caller(user, legacy).api.linkEmailPassword({ email: 'linked@example.test', password: passwords.next })).rejects.toThrow();
    await expect(service.mutateCredentials({ kind: 'set', account: user, authenticatedVersion: 0, passwordHash: 'new' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await query("UPDATE users SET email='already@example.test'");
    await expect(service.mutateCredentials({ kind: 'link', account: await account(), authenticatedVersion: 0, passwordHash: 'new', email: 'other@example.test' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect((await account()).sessionVersion).toBe(0);
  });
  it('verification has one concurrent winner and marks verified in the same transaction', async () => {
    const user = await seed(); const token = await confirmation.generateConfirmationToken(user.email, 1);
    const results = await Promise.all([confirmation.verifyConfirmationToken(token), confirmation.verifyConfirmationToken(token)]);
    expect(results.filter(result => result.valid)).toHaveLength(1); expect(await account()).toMatchObject({ emailVerified: 1, emailVerificationToken: null, emailVerificationSentAt: null });
  });
  it('verification requires sent metadata, denies exact expiry/future issuance, and binds current email', async () => {
    const user = await seed(); const token = await confirmation.generateConfirmationToken(user.email, 1);
    await query('UPDATE users SET emailVerificationSentAt=NULL'); expect(await confirmation.verifyConfirmationToken(token)).toEqual({ valid: false });
    await query('UPDATE users SET emailVerificationSentAt=DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 24 HOUR)'); expect(await confirmation.verifyConfirmationToken(token)).toEqual({ valid: false });
    await query('UPDATE users SET emailVerificationSentAt=DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL 1 HOUR)'); expect(await confirmation.verifyConfirmationToken(token)).toEqual({ valid: false });
    await query("UPDATE users SET email='changed@example.test',emailVerificationSentAt=CURRENT_TIMESTAMP(3)"); expect(await confirmation.verifyConfirmationToken(token)).toEqual({ valid: false });
    expect((await account()).emailVerified).toBe(0);
  });
  it('email identity A->B->A clears issuance and revokes recovery and sessions', async () => {
    const user = await seed(); const token = await confirmation.generateConfirmationToken(user.email, 1); await resetToken(); const old = await session(user);
    await identity.updateUserEmailIdentity(1, { email: 'changed@example.test' }); await identity.updateUserEmailIdentity(1, { email: user.email });
    expect(await account()).toMatchObject({ emailVerificationToken: null, emailVerificationSentAt: null, emailVerified: 0, sessionVersion: 2 });
    expect(await confirmation.verifyConfirmationToken(token)).toEqual({ valid: false }); await expect(authenticate(old)).rejects.toThrow();
    expect((await query('SELECT usedAt FROM password_reset_tokens'))[0].usedAt).not.toBeNull();
  });
  it('verification issuance persistence failure rejects; consume failure rolls back verification and token', async () => {
    const user = await seed(); boundary.fault = 'UPDATE users SET emailVerificationToken=';
    await expect(confirmation.generateConfirmationToken(user.email, 1)).rejects.toThrow('injected'); expect((await account()).emailVerificationToken).toBeNull();
    const token = await confirmation.generateConfirmationToken(user.email, 1); boundary.fault = 'UPDATE users SET emailVerified=TRUE';
    await expect(confirmation.verifyConfirmationToken(token)).rejects.toThrow('injected'); expect(await account()).toMatchObject({ emailVerified: 0, emailVerificationToken: token });
    boundary.fault = 'UPDATE fan_email_consents';
    await expect(confirmation.verifyConfirmationToken(token)).rejects.toThrow('injected'); expect(await account()).toMatchObject({ emailVerified: 0, emailVerificationToken: token });
  });
  it('resend does not disclose missing, verified, unverified or transport-error state', async () => {
    await seed(); const unverified = await caller().api.resendConfirmationEmail({ email: 'test@example.test' });
    const missing = await caller().api.resendConfirmationEmail({ email: 'missing@example.test' });
    await query('UPDATE users SET emailVerified=TRUE'); const verified = await caller().api.resendConfirmationEmail({ email: 'test@example.test' });
    expect(unverified).toEqual(missing); expect(verified).toEqual(missing);
    await query('UPDATE users SET emailVerified=FALSE');
    const { default: mail } = await import('@sendgrid/mail');
    vi.mocked(mail.send).mockRejectedValueOnce(new Error('fixture transport failure'));
    const failed = await caller().api.resendConfirmationEmail({ email: 'test@example.test' }); expect(failed).toEqual(missing);
  });
  it('dedicated account/IP/token limits apply to actual completion/verification routes', async () => {
    await seed(); const c = caller();
    for (let i = 0; i < 6; i++) await expect(c.api.resetPassword({ token: 'missing', newPassword: passwords.next })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(c.api.resetPassword({ token: 'missing', newPassword: passwords.next })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    for (let i = 0; i < 6; i++) await expect(c.api.verifyEmail({ token: 'invalid' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(c.api.verifyEmail({ token: 'invalid' })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
  }, 15_000);
  it('Google linking verifies only the locked matching mailbox and preserves its exact generation', async () => {
    await seed({ sessionVersion: 3 });
    const { authenticateGoogleIdentity } = await import('./services/googleIdentityService');
    const proof = await authenticateGoogleIdentity({ userId: 1, providerId: 'google-subject', verifiedEmail: 'test@example.test', linking: true, avatarUrl: null });
    expect(proof).toMatchObject({ emailVerified: true, sessionVersion: 3, oauthProvider: 'google' });
    expect(await account()).toMatchObject({ emailVerified: 1, oauthProviderId: 'google-subject', sessionVersion: 3 });
  });
  it('Google cannot link after the selected local email changes', async () => {
    await seed({ email: 'changed@example.test' });
    const { authenticateGoogleIdentity } = await import('./services/googleIdentityService');
    await expect(authenticateGoogleIdentity({ userId: 1, providerId: 'subject', verifiedEmail: 'old@example.test', linking: true, avatarUrl: null })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(await account()).toMatchObject({ email: 'changed@example.test', emailVerified: 0, oauthProviderId: null });
  });
  it('Google subject login does not verify a different current local email', async () => {
    await seed({ oauthProvider: 'google', oauthProviderId: 'subject', sessionVersion: 2 });
    const { authenticateGoogleIdentity } = await import('./services/googleIdentityService');
    const proof = await authenticateGoogleIdentity({ userId: 1, providerId: 'subject', verifiedEmail: 'different@example.test', linking: false, avatarUrl: null });
    expect(proof).toMatchObject({ emailVerified: 0, sessionVersion: 2 });
    expect((await account()).emailVerified).toBe(0);
    await expect(authenticateGoogleIdentity({ userId: 1, providerId: 'other-subject', verifiedEmail: 'test@example.test', linking: false, avatarUrl: null })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
  it('Google verification and fan-consent revocation roll back together on failure', async () => {
    await seed();
    const { authenticateGoogleIdentity } = await import('./services/googleIdentityService');
    boundary.fault = "UPDATE users SET oauthProvider='google'";
    await expect(authenticateGoogleIdentity({ userId: 1, providerId: 'subject', verifiedEmail: 'test@example.test', linking: true, avatarUrl: null })).rejects.toThrow('injected');
    expect(await account()).toMatchObject({ emailVerified: 0, oauthProviderId: null, sessionVersion: 0 });
  });
  it('fresh Manus authorization code can issue current version after revocation, without upgrading old cookies', async () => {
    const user = await seed({ openId: 'manus_123', loginMethod: 'oauth', passwordHash: null, sessionVersion: 2 });
    const transport = vi.spyOn((sdk as any).client, 'post').mockImplementation(async (path: any) => ({ data:
      path.includes('ExchangeToken') ? { accessToken: 'fixture-access-token' } :
      { openId: user.openId, projectId: 'auth-test-app', name: user.name, email: user.email, platform: 'oauth' }
    }));
    const token = await sdk.createSessionFromOAuthCode('one-use-code', 'https://localhost/api/oauth/callback');
    expect((await authenticate(token)).sessionVersion).toBe(2);
    expect(transport).toHaveBeenCalledWith(expect.stringContaining('ExchangeToken'), expect.objectContaining({ code: 'one-use-code', clientId: 'auth-test-app' }));
    const legacy = await sdk.signSession({ openId: user.openId, appId: 'auth-test-app', name: '' });
    transport.mockClear(); await expect(authenticate(legacy)).rejects.toThrow(); expect(transport).not.toHaveBeenCalled();
  });
  it('fresh Manus code creates only a new ordinary account and refuses conflicting identity', async () => {
    const existing = await seed({ email: 'existing@example.test' });
    const transport = vi.spyOn((sdk as any).client, 'post').mockImplementation(async (path: any) => ({ data:
      path.includes('ExchangeToken') ? { accessToken: 'fixture-access-token' } :
      { openId: 'manus_new', projectId: 'auth-test-app', name: 'New User', email: 'existing@example.test', platform: 'oauth' }
    }));
    await expect(sdk.createSessionFromOAuthCode('code', 'https://localhost/api/oauth/callback')).rejects.toThrow();
    expect(await account()).toEqual(existing);
    transport.mockImplementation(async (path: any) => ({ data: path.includes('ExchangeToken') ? { accessToken: 'fixture-access-token' } :
      { openId: 'manus_new', projectId: 'auth-test-app', name: 'New User', email: 'new@example.test', platform: 'oauth' } }));
    const token = await sdk.createSessionFromOAuthCode('code', 'https://localhost/api/oauth/callback');
    expect(await authenticate(token)).toMatchObject({ role: 'user', openId: 'manus_new', emailVerified: 0, sessionVersion: 0 });
  });
  it('verified cron sessions remain separate; revoked humans cannot fall back to platform auth', async () => {
    const user = await seed(); const human = await session(user); await query('UPDATE users SET sessionVersion=1');
    const platform = vi.spyOn((sdk as any).client, 'post').mockResolvedValue({ data: { openId: 'cron_test', projectId: 'auth-test-app', taskUid: 'task_123456' } });
    await expect(authenticate(human)).rejects.toThrow(); expect(platform).not.toHaveBeenCalled();
    const cron = await sdk.signSession({ openId: 'cron_test', appId: 'auth-test-app', name: '' });
    expect(await authenticate(cron)).toMatchObject({ id: -1, isCron: true, taskUid: 'task_123456' });
    platform.mockResolvedValue({ data: { openId: 'email_test', projectId: 'auth-test-app', taskUid: 'task_123456' } }); await expect(authenticate(cron)).rejects.toThrow();
  });
});
