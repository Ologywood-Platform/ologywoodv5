import { createHash } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import { RateLimiter } from '../utils/rateLimiter';

export const authCompletionIpLimiter = new RateLimiter({ maxRequests: 12, windowMs: 15 * 60_000, namespace: 'auth-completion-ip' });
export const authVerificationIpLimiter = new RateLimiter({ maxRequests: 20, windowMs: 15 * 60_000, namespace: 'auth-verification-ip' });
export const authCredentialAccountLimiter = new RateLimiter({ maxRequests: 6, windowMs: 15 * 60_000, namespace: 'auth-credential-account' });
export const authVerificationAccountLimiter = new RateLimiter({ maxRequests: 8, windowMs: 15 * 60_000, namespace: 'auth-verification-account' });
export const authTokenAttemptLimiter = new RateLimiter({ maxRequests: 6, windowMs: 15 * 60_000, namespace: 'auth-token-attempt' });

export async function requireAuthLimit(limiter: RateLimiter, key: string): Promise<void> {
  if (!(await limiter.checkAsync(key)).allowed) throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'Too many authentication attempts. Please try again later.' });
}
export async function limitAuthCompletion(ip: string, token?: string, accountId?: number): Promise<void> {
  await requireAuthLimit(authCompletionIpLimiter, `ip:${ip}`);
  if (token) await requireAuthLimit(authTokenAttemptLimiter, createHash('sha256').update(token).digest('hex'));
  if (accountId) await requireAuthLimit(authCredentialAccountLimiter, `account:${accountId}`);
}
export async function limitAuthVerification(ip: string, token: string): Promise<void> {
  await requireAuthLimit(authVerificationIpLimiter, `ip:${ip}`);
  await requireAuthLimit(authTokenAttemptLimiter, `verify:${createHash('sha256').update(token).digest('hex')}`);
}
