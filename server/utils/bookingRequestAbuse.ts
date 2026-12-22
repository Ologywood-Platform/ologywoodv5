import { createHash } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import type { Request } from 'express';
import { getRequestClientIp } from './clientIp';
import { RateLimiter } from './rateLimiter';

const windowMs = 15 * 60_000;
// Dedicated buckets apply to each RPC invocation, including batched requests.
// Redis sharing/fallback semantics are inherited from the existing RateLimiter.
export const bookingRequestLimiters = {
  account: new RateLimiter({ maxRequests: 5, windowMs, namespace: 'booking-client-account' }),
  ip: new RateLimiter({ maxRequests: 15, windowMs, namespace: 'booking-client-ip' }),
  recipient: new RateLimiter({ maxRequests: 20, windowMs, namespace: 'booking-client-recipient' }),
};

const accountEmail = z.string().trim().toLowerCase().email().max(320);

/** Only persisted verification of the current account email is accepted, never loginMethod. */
export function bookingConfirmationRecipient(
  user: { email?: string | null; emailVerified?: boolean }, submittedEmail: string,
): string | null {
  const verified = accountEmail.safeParse(user.email);
  if (user.emailVerified !== true || !verified.success) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Verify your account email before submitting a booking request.' });
  }
  // Book-on-behalf contact data remains intact; it is not proof of mailbox ownership.
  return submittedEmail.trim().toLowerCase() === verified.data ? verified.data : null;
}

function opaqueKey(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export async function enforceBookingRequestLimits(input: {
  userId: number;
  artistId: number;
  confirmationEmail: string | null;
  req?: Pick<Request, 'ip' | 'socket'>;
}): Promise<void> {
  const checks: Array<readonly [RateLimiter, string]> = [
    [bookingRequestLimiters.account, `account:${input.userId}`],
    [bookingRequestLimiters.ip, `ip:${opaqueKey(getRequestClientIp(input.req))}`],
    // The target is a stored artist identity, not an attacker-supplied mail address.
    [bookingRequestLimiters.recipient, `artist:${input.artistId}`],
    ...(input.confirmationEmail
      ? [[bookingRequestLimiters.recipient, `confirmation:${opaqueKey(input.confirmationEmail)}`] as const]
      : []),
  ];
  for (const [limiter, key] of checks) {
    const check = await limiter.checkAsync(key);
    if (!check.allowed) {
      throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'Too many booking requests. Please try again later.' });
    }
  }
}
