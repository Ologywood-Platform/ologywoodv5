import { createHash, randomBytes } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import { getDb, getPool } from '../db';
import { revokeAllFanEmailConsentsForUser } from './fanEmailConsentService';
import { requireAuthLimit, authCredentialAccountLimiter, authVerificationAccountLimiter } from './authLifecycleLimits';

export type AuthAccount = {
  id: number; openId: string | null; name: string | null; email: string | null;
  passwordHash: string | null; loginMethod: string | null; sessionVersion: number;
  emailVerified: boolean | number; emailVerificationToken?: string | null;
  emailVerificationSentAt?: Date | null;
};
type Connection = { execute(query: string, values?: any[]): Promise<any> };
const invalidReset = () => new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid or expired reset link. Please request a new one.' });
const conflict = () => new TRPCError({ code: 'UNAUTHORIZED', message: 'Account credentials changed. Please sign in again.' });
export function accountSessionVersion(user: { sessionVersion?: unknown }): number {
  const version = user.sessionVersion;
  if (!Number.isSafeInteger(version) || (version as number) < 0) throw conflict();
  return version as number;
}

async function pool(): Promise<any> {
  await getDb();
  const value = getPool();
  if (!value) throw new Error('Authentication database unavailable');
  return value;
}
/** All lifecycle writers lock the account before recovery/verification/consent rows. */
export async function withAuthAccountLock<T>(userId: number, work: (connection: Connection, account: AuthAccount) => Promise<T>): Promise<T> {
  if (!Number.isSafeInteger(userId) || userId < 1) throw conflict();
  const connection = await (await pool()).getConnection();
  let started = false;
  try {
    await connection.execute('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await connection.beginTransaction();
    started = true;
    const [rows] = await connection.execute('SELECT * FROM users WHERE id=? FOR UPDATE', [userId]);
    if (rows.length !== 1) throw conflict();
    const result = await work(connection, rows[0] as AuthAccount);
    await connection.commit();
    return result;
  } catch (error) {
    if (started) { try { await connection.rollback(); } catch { /* preserve original failure */ } }
    throw error;
  } finally { connection.release(); }
}
async function invalidateRecovery(connection: Connection, userId: number): Promise<void> {
  await connection.execute('UPDATE password_reset_tokens SET usedAt=CURRENT_TIMESTAMP(3) WHERE userId=? AND usedAt IS NULL', [userId]);
}

/** The caller must have checked the current password against this exact snapshot. */
export async function mutateCredentials(input: {
  kind: 'set' | 'change' | 'link'; account: AuthAccount; authenticatedVersion: number;
  passwordHash: string; email?: string;
}): Promise<AuthAccount> {
  return withAuthAccountLock(input.account.id, async (connection, current) => {
    const version = accountSessionVersion(current);
    if (version !== input.authenticatedVersion || version !== accountSessionVersion(input.account) ||
        current.passwordHash !== input.account.passwordHash || current.email !== input.account.email) throw conflict();
    if (input.kind === 'change') {
      if (!current.passwordHash) throw conflict();
    } else {
      if (current.passwordHash || !current.openId || current.loginMethod === 'email' || current.openId.startsWith('email_')) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'This account cannot use password setup. Sign in or use Change Password.' });
      }
      if (input.kind === 'set' && !current.email) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Link an email address before setting a password.' });
      if (input.kind === 'link' && (current.email || !input.email)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Email and password are already linked.' });
    }
    if (version >= 2147483647) throw conflict();
    // Email changes also invalidate fan-email identity snapshots, in this transaction.
    if (input.kind === 'link') await revokeAllFanEmailConsentsForUser(current.id, connection);
    const email = input.kind === 'link' ? input.email! : current.email;
    const [result] = await connection.execute(
      `UPDATE users SET passwordHash=?, loginMethod='email', sessionVersion=sessionVersion+1,
       email=?, emailVerified=?, emailVerificationToken=NULL, emailVerificationSentAt=NULL, lastSignedIn=CURRENT_TIMESTAMP(3)
       WHERE id=? AND sessionVersion=? AND passwordHash <=> ? AND email <=> ?`,
      [input.passwordHash, email, input.kind === 'link' ? false : current.emailVerified,
        current.id, version, current.passwordHash, current.email]);
    if (result.affectedRows !== 1) throw conflict();
    await invalidateRecovery(connection, current.id);
    return { ...current, email, emailVerified: input.kind === 'link' ? false : current.emailVerified,
      passwordHash: input.passwordHash, loginMethod: 'email', sessionVersion: version + 1 };
  });
}

export async function issuePasswordReset(account: AuthAccount): Promise<string> {
  const token = randomBytes(32).toString('hex');
  return withAuthAccountLock(account.id, async (connection, current) => {
    if (accountSessionVersion(current) !== accountSessionVersion(account) || current.email !== account.email) throw conflict();
    await connection.execute('INSERT INTO password_reset_tokens (userId,token,expiresAt) VALUES (?,?,DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL 1 HOUR))', [current.id, token]);
    return token;
  });
}

export async function completePasswordReset(token: string, passwordHash: string): Promise<AuthAccount> {
  // Non-locking routing lookup only. Re-read and validate under account -> token locks.
  const [lookup] = await (await pool()).execute('SELECT id,userId FROM password_reset_tokens WHERE token=? LIMIT 1', [token]);
  if (!lookup.length) throw invalidReset();
  await requireAuthLimit(authCredentialAccountLimiter, `account:${lookup[0].userId}`);
  return withAuthAccountLock(lookup[0].userId, async (connection, current) => {
    const [tokens] = await connection.execute('SELECT id FROM password_reset_tokens WHERE id=? AND userId=? AND token=? FOR UPDATE', [lookup[0].id, current.id, token]);
    if (!tokens.length) throw invalidReset();
    const [consumed] = await connection.execute(
      'UPDATE password_reset_tokens SET usedAt=CURRENT_TIMESTAMP(3) WHERE id=? AND userId=? AND token=? AND usedAt IS NULL AND expiresAt>CURRENT_TIMESTAMP(3)',
      [tokens[0].id, current.id, token]);
    if (consumed.affectedRows !== 1) throw invalidReset();
    const version = accountSessionVersion(current);
    if (version >= 2147483647) throw conflict();
    const [updated] = await connection.execute(
      `UPDATE users SET passwordHash=?, loginMethod='email', sessionVersion=sessionVersion+1,
       emailVerificationToken=NULL, emailVerificationSentAt=NULL, lastSignedIn=CURRENT_TIMESTAMP(3)
       WHERE id=? AND sessionVersion=?`, [passwordHash, current.id, version]);
    if (updated.affectedRows !== 1) throw conflict();
    await invalidateRecovery(connection, current.id);
    return { ...current, passwordHash, loginMethod: 'email', sessionVersion: version + 1 };
  });
}

const emailBinding = (email: string) => createHash('sha256').update(email.trim().toLowerCase(), 'utf8').digest('hex');
/** Random capability plus a binding to the intended current address. Legacy unbound links must be resent. */
export async function issueEmailVerification(email: string, userId: number, onIssued?: (connection: Connection, token: string) => Promise<void>, purpose: 'account' | 'venue' = 'account'): Promise<string> {
  const normalized = email.trim().toLowerCase();
  const token = `${purpose === 'venue' ? 'venue.' : ''}${randomBytes(32).toString('hex')}.${emailBinding(normalized)}`;
  return withAuthAccountLock(userId, async (connection, current) => {
    if (!current.email || current.email.trim().toLowerCase() !== normalized || current.emailVerified) throw new Error('Email verification unavailable');
    const [updated] = await connection.execute(
      'UPDATE users SET emailVerificationToken=?, emailVerificationSentAt=CURRENT_TIMESTAMP(3) WHERE id=? AND email=? AND emailVerified=FALSE',
      [token, current.id, current.email]);
    if (updated.affectedRows !== 1) throw new Error('Email verification persistence failed');
    if (onIssued) await onIssued(connection, token);
    return token;
  });
}
export async function consumeEmailVerification(token: string, onConsumed?: (connection: Connection, userId: number, email: string) => Promise<void>): Promise<{ valid: boolean; email?: string; userId?: number }> {
  if (!/^(?:venue\.)?[a-f0-9]{64}\.[a-f0-9]{64}$/.test(token)) return { valid: false };
  const venuePurpose = token.startsWith('venue.');
  const [rows] = await (await pool()).execute('SELECT id FROM users WHERE emailVerificationToken=? LIMIT 1', [token]);
  if (!rows.length) return { valid: false };
  await requireAuthLimit(authVerificationAccountLimiter, `account:${rows[0].id}`);
  return withAuthAccountLock(rows[0].id, async (connection, current) => {
    if (!current.email || current.emailVerified || current.emailVerificationToken !== token ||
        token.split('.').at(-1) !== emailBinding(current.email) || !current.emailVerificationSentAt) return { valid: false };
    const [updated] = await connection.execute(
      `UPDATE users SET emailVerified=TRUE, emailVerificationToken=NULL, emailVerificationSentAt=NULL
       WHERE id=? AND email=? AND emailVerificationToken=? AND emailVerified=FALSE
       AND emailVerificationSentAt IS NOT NULL AND emailVerificationSentAt<=CURRENT_TIMESTAMP(3)
       AND DATE_ADD(emailVerificationSentAt, INTERVAL 24 HOUR)>CURRENT_TIMESTAMP(3)`,
      [current.id, current.email, token]);
    if (updated.affectedRows !== 1) return { valid: false };
    await revokeAllFanEmailConsentsForUser(current.id, connection);
    if (venuePurpose) {
      const { consumeVenueVerificationMarker } = await import('./venueEmailVerificationLifecycle');
      await consumeVenueVerificationMarker(connection, current.id, current.email, token, true);
    }
    if (onConsumed) await onConsumed(connection, current.id, current.email);
    return { valid: true, email: current.email, userId: current.id };
  });
}
