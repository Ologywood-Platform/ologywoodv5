import { createHash } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { reserveSecurityBudget } from './securityOperationBudget';

const mailbox = z.string().trim().toLowerCase().email().max(320);
const unavailable = () => new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Email request protection is temporarily unavailable. Please try again later.' });
function accountSubject(id: number): string {
  if (!Number.isSafeInteger(id) || id <= 0) throw unavailable();
  return `account:${id}`;
}
function mailboxSubject(email: string): string {
  const parsed = mailbox.safeParse(email);
  if (!parsed.success) throw unavailable();
  return `mailbox:${createHash('sha256').update(parsed.data).digest('hex')}`;
}

/** A charge is admission, not successful delivery. Never refund failed/uncertain sends.
 * Policies are shared across these two endpoints and every RPC in a batch.
 * Multiple reservations deliberately fail conservatively: an earlier allowance may
 * remain consumed when a later scope denies. No local fallback or runtime DDL.
 */
async function reserveAccountEmailBudget(subjectId: string): Promise<void> {
  await reserveSecurityBudget({ operation: 'email-request:account:15m', subjectId, limit: 5, windowSeconds: 900 });
  await reserveSecurityBudget({ operation: 'email-request:account:day', subjectId, limit: 20, windowSeconds: 86_400 });
  await reserveSecurityBudget({ operation: 'email-request:account:30d', subjectId, limit: 50, windowSeconds: 2_592_000 });
}

/** All recipient identifiers must come from the resolved persisted venue owner. */
export async function reservePerformanceRequestEmailBudget(input: {
  actorUserId: number;
  recipientUserId: number;
  recipientEmail?: string | null;
}): Promise<void> {
  const actor = accountSubject(input.actorUserId);
  const recipient = accountSubject(input.recipientUserId);
  const recipientMailbox = input.recipientEmail ? mailboxSubject(input.recipientEmail) : null;
  await reserveAccountEmailBudget(actor);
  // Owner ID prevents rotating an account email from bypassing its cooldown.
  await reserveSecurityBudget({ operation: 'performance-request:recipient:5m', subjectId: recipient, limit: 1, windowSeconds: 300 });
  await reserveSecurityBudget({ operation: 'performance-request:recipient:day', subjectId: recipient, limit: 20, windowSeconds: 86_400 });
  if (recipientMailbox) {
    // The mailbox scope also bounds multiple venue accounts sharing a destination.
    await reserveSecurityBudget({ operation: 'email-request:recipient:5m', subjectId: recipientMailbox, limit: 1, windowSeconds: 300 });
    await reserveSecurityBudget({ operation: 'email-request:recipient:day', subjectId: recipientMailbox, limit: 20, windowSeconds: 86_400 });
  }
}

/** Call only after the route's owned-profile and already-verified checks. */
export async function reserveVenueVerificationEmailBudget(input: {
  actorUserId: number;
  recipientEmail: string;
}): Promise<void> {
  const actor = accountSubject(input.actorUserId);
  const recipient = mailboxSubject(input.recipientEmail);
  await reserveAccountEmailBudget(actor);
  await reserveSecurityBudget({ operation: 'venue-verification:account:5m', subjectId: actor, limit: 1, windowSeconds: 300 });
  await reserveSecurityBudget({ operation: 'venue-verification:account:day', subjectId: actor, limit: 5, windowSeconds: 86_400 });
  await reserveSecurityBudget({ operation: 'venue-verification:account:30d', subjectId: actor, limit: 10, windowSeconds: 2_592_000 });
  await reserveSecurityBudget({ operation: 'email-request:recipient:5m', subjectId: recipient, limit: 1, windowSeconds: 300 });
  await reserveSecurityBudget({ operation: 'email-request:recipient:day', subjectId: recipient, limit: 20, windowSeconds: 86_400 });
}
