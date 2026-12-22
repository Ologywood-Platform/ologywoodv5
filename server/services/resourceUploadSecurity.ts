import { TRPCError } from '@trpc/server';
import { reserveSecurityBudgets, acquireSecurityLease, type SecurityBudgetReservation } from './securityOperationBudget';
import { getArtistProfileByUserId, getSubscriptionByUserId } from '../db';
import { getEffectiveSubscriptionTier } from '../../shared/subscriptionEntitlements';

export const UPLOAD_DAY_SECONDS = 86_400;
// Conservative no-refund reservations include failed and unreferenced objects.
// The shared budget API supports a ten-year horizon, not an infinite lifetime.
export const UPLOAD_CUMULATIVE_SECONDS = 315_360_000;
export const PROFILE_IMAGE_MAX_BYTES = 10_000_000;
const MAX_ACTIVE_LOCAL = 8;
const activeOwners = new Set<number>();
const attemptWindows = new Map<number, { startedAt: number; count: number }>();
const ATTEMPT_WINDOW_MS = 60_000;
const MAX_ATTEMPT_OWNERS = 4096;

// Cheap pressure relief only, NOT a cross-instance quota. SQL transactions and
// durable leases remain authoritative. Never evict an unexpired owner's limit.
function admitLocalAttempt(userId: number): void {
  const now = performance.now();
  let entry = attemptWindows.get(userId);
  if (!entry || now - entry.startedAt >= ATTEMPT_WINDOW_MS) {
    for (const [owner, window] of attemptWindows) {
      if (now - window.startedAt >= ATTEMPT_WINDOW_MS) attemptWindows.delete(owner);
    }
    if (attemptWindows.size >= MAX_ATTEMPT_OWNERS) {
      throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'Upload attempts are busy. Please retry in 60 seconds.' });
    }
    entry = { startedAt: now, count: 0 };
    attemptWindows.set(userId, entry);
  }
  if (entry.count >= 60) {
    const retryAfterSeconds = Math.max(1, Math.ceil((entry.startedAt + ATTEMPT_WINDOW_MS - now) / 1000));
    throw Object.assign(new TRPCError({ code: 'TOO_MANY_REQUESTS', message: `Upload attempt limit reached. Please retry in ${retryAfterSeconds} seconds.` }), { retryAfterSeconds });
  }
  entry.count++;
}

export async function requireReleaseUploadOwner(user: { id: number; role?: string }) {
  if (user.role !== 'artist' && user.role !== 'admin') {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Creator access is required.' });
  }
  const profile = await getArtistProfileByUserId(user.id);
  if (!profile || profile.userId !== user.id || /team member/i.test(profile.artistName ?? '')) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'A creator-owned profile is required.' });
  }
  const subscription = await getSubscriptionByUserId(user.id);
  if (getEffectiveSubscriptionTier(subscription) === 'free') {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Upgrade to Starter or higher to upload releases.' });
  }
}

/** Validate canonical base64 and exact decoded size before allocating a buffer. */
export function inspectUploadBase64(value: string, mimeType: string, maximum: number): { encoded: string; bytes: number } {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(value);
  if (value.startsWith('data:') && (!match || match[1] !== mimeType)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'File MIME type does not match its data.' });
  }
  const encoded = match ? match[2] : value;
  if (!encoded || encoded.length > Math.ceil(maximum / 3) * 4 || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'File must be canonical base64 within the size limit.' });
  }
  const bytes = (encoded.length / 4) * 3 - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0);
  // Check unused pad bits without decoding the full upload.
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  if (bytes < 1 || bytes > maximum || (encoded.endsWith('==') && (alphabet.indexOf(encoded[encoded.length - 3]) & 15) !== 0) || (encoded.endsWith('=') && !encoded.endsWith('==') && (alphabet.indexOf(encoded[encoded.length - 2]) & 3) !== 0)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'File must be canonical base64 within the size limit.' });
  }
  return { encoded, bytes };
}

/** Shared per-owner and global bounds across all issue-11 upload purposes. */
export async function reserveUploadResources(userId: number, bytes: number, additional: readonly SecurityBudgetReservation[] = []): Promise<void> {
  if (!Number.isSafeInteger(userId) || userId < 1 || !Number.isSafeInteger(bytes) || bytes < 1) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid upload.' });
  }
  const subjectId = String(userId);
  await reserveSecurityBudgets([
    { operation: 'uploads:global:day', subjectId: 'global', limit: 10_000, windowSeconds: UPLOAD_DAY_SECONDS },
    { operation: 'uploads:owner:day', subjectId, limit: 30, windowSeconds: UPLOAD_DAY_SECONDS },
    { operation: 'uploads:owner:bytes:day', subjectId, units: bytes, limit: 250 * 1024 * 1024, windowSeconds: UPLOAD_DAY_SECONDS },
    { operation: 'uploads:owner:cumulative', subjectId, limit: 500, windowSeconds: UPLOAD_CUMULATIVE_SECONDS },
    { operation: 'uploads:owner:bytes:cumulative', subjectId, units: bytes, limit: 2 * 1024 * 1024 * 1024, windowSeconds: UPLOAD_CUMULATIVE_SECONDS },
    { operation: 'uploads:global:bytes:day', subjectId: 'global', units: bytes, limit: 10 * 1024 * 1024 * 1024, windowSeconds: UPLOAD_DAY_SECONDS },
    ...additional,
  ]);
}

/** No queued decoded bodies. Durable leases complement per-process allocation caps. */
export async function withUploadAdmission<T>(userId: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (!Number.isSafeInteger(userId) || userId < 1) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid upload.' });
  admitLocalAttempt(userId);
  if (activeOwners.size >= MAX_ACTIVE_LOCAL || activeOwners.has(userId)) {
    throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'An upload is already active. Please retry shortly.' });
  }
  // Admission latency consumes the same deadline as processing. Never begin
  // work after an earlier 90-second lease could already have expired.
  const signal = AbortSignal.timeout(60_000);
  activeOwners.add(userId);
  let releaseOwner: (() => Promise<void>) | undefined;
  let releaseGlobal: (() => Promise<void>) | undefined;
  try {
    signal.throwIfAborted();
    releaseOwner = await acquireSecurityLease({ operation: 'uploads:owner:active', subjectId: String(userId), limit: 1, ttlSeconds: 90 });
    signal.throwIfAborted();
    releaseGlobal = await acquireSecurityLease({ operation: 'uploads:global:active', subjectId: 'global', limit: 8, ttlSeconds: 90 });
    signal.throwIfAborted();
    const result = await work(signal);
    signal.throwIfAborted();
    return result;
  } finally {
    await releaseGlobal?.().catch(() => {});
    await releaseOwner?.().catch(() => {});
    activeOwners.delete(userId);
  }
}
