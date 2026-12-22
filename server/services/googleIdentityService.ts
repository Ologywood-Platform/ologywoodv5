import { TRPCError } from '@trpc/server';
import { withAuthAccountLock } from './authLifecycleService';
import { revokeAllFanEmailConsentsForUser } from './fanEmailConsentService';

/** Provider proof is acquired before entering this short account transaction. */
export async function authenticateGoogleIdentity(input: {
  userId: number;
  providerId: string;
  verifiedEmail: string;
  linking: boolean;
  avatarUrl: string | null;
}) {
  return withAuthAccountLock(input.userId, async (connection, current) => {
    const account = current as typeof current & { oauthProvider?: string | null; oauthProviderId?: string | null; avatarUrl?: string | null };
    const sameEmail = typeof current.email === 'string' && current.email.trim().toLowerCase() === input.verifiedEmail;
    const knownSubject = account.oauthProvider === 'google' && account.oauthProviderId === input.providerId;
    if (input.linking ? !sameEmail : !knownSubject) {
      throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Account identity changed. Please sign in again.' });
    }
    // Google's verification applies only to the mailbox actually asserted by it.
    // A subject-only login must not verify a different locally edited address.
    const verifyCurrentEmail = sameEmail;
    if (verifyCurrentEmail && !current.emailVerified) await revokeAllFanEmailConsentsForUser(current.id, connection);
    await connection.execute(
      `UPDATE users SET oauthProvider='google', oauthProviderId=?, avatarUrl=?, lastSignedIn=CURRENT_TIMESTAMP(3)
       ${verifyCurrentEmail ? ', emailVerified=TRUE, emailVerificationToken=NULL, emailVerificationSentAt=NULL' : ''}
       WHERE id=?`,
      [input.providerId, input.avatarUrl || account.avatarUrl || null, current.id],
    );
    return { ...account, oauthProvider: 'google', oauthProviderId: input.providerId,
      ...(verifyCurrentEmail ? { emailVerified: true } : {}) };
  });
}
