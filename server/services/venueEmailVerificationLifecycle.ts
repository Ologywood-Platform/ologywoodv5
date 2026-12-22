import { TRPCError } from '@trpc/server';

type Executor = { execute(query: string, values?: any[]): Promise<any> };
export type VerifiedVenue = { id: number; userId: number; organizationName: string; email: string | null; emailVerified: boolean | number };
const invalid = () => new TRPCError({ code: 'NOT_FOUND', message: 'Invalid or expired verification token' });

/** Account lock is already held. The existing venue columns are a purpose marker,
 * not a separate capability. Resends replace both markers in the same transaction.
 */
export async function persistVenueVerificationMarker(connection: Executor, userId: number, profileId: number, token: string): Promise<void> {
  const [rows] = await connection.execute('SELECT id FROM venue_profiles WHERE id=? AND userId=? FOR UPDATE', [profileId, userId]);
  if (rows.length !== 1) throw invalid();
  const [updated] = await connection.execute(
    'UPDATE venue_profiles SET emailVerificationToken=?, emailVerificationSentAt=CURRENT_TIMESTAMP(3) WHERE id=? AND userId=?',
    [token, profileId, userId],
  );
  if (updated.affectedRows !== 1) throw new Error('Venue verification persistence failed');
}

/** Called only after canonical current-email/expiry validation succeeds, on the
 * SAME connection before commit. Normal account confirmation may finish a venue
 * issuance too. A venue endpoint cannot redeem a generic account-only issuance.
 * A different public contact mailbox is never verified by account-mailbox proof.
 */
export async function consumeVenueVerificationMarker(connection: Executor, userId: number, email: string, token: string, required: boolean): Promise<VerifiedVenue | null> {
  const [rows] = await connection.execute(
    'SELECT id,userId,organizationName,email,emailVerified FROM venue_profiles WHERE userId=? AND emailVerificationToken=? FOR UPDATE',
    [userId, token],
  );
  if (rows.length !== 1) {
    if (required) throw invalid();
    return null;
  }
  const profile = rows[0] as VerifiedVenue;
  const matches = !profile.email || profile.email.trim().toLowerCase() === email.trim().toLowerCase();
  const [updated] = await connection.execute(
    `UPDATE venue_profiles SET emailVerified=?, emailVerificationToken=NULL, emailVerificationSentAt=NULL
     WHERE id=? AND userId=? AND emailVerificationToken=?`,
    [matches, profile.id, userId, token],
  );
  if (updated.affectedRows !== 1) throw invalid();
  return { ...profile, emailVerified: matches };
}
