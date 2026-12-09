import { deferredStripe } from './deferredStripe';
import { getDefaultStripeApiKey } from './stripeWebhookMode';
import Stripe from 'stripe';
import { getDb } from '../db';
import type { ScheduleConnection } from './scheduleService';
import { legacyReceipts, legacyMoneyFromReceipts, recordLegacyRefundResult } from './legacyBookingPayment';

const stripe = deferredStripe(() => new Stripe(getDefaultStripeApiKey(), {
  apiVersion: '2025-12-15.clover',
}));
interface CancellationResult {
  success: boolean; refundAmount?: number; refundId?: string; message: string; refundReviewRequired?: boolean;
}
/** Retains the existing artist/full-refund and venue/deposit-retention policy. */
export async function cancelBooking(
  bookingId: number, cancelledBy: 'artist' | 'venue', reason?: string,
  transaction?: { booking: Record<string, any>; connection: ScheduleConnection },
): Promise<CancellationResult> {
  // All entry points use the central owner/booking lock. The schedule service supplies its locked transaction.
  if (!transaction) {
    const { getBookingResourceUserIds, assertBookingResourceIdentityOnConnection } = await import('./bookingScheduleService');
    const { withScheduleLock } = await import('./scheduleService');
    const { ensureBookingWorkflowSchema } = await import('./bookingWorkflowSchemaService');
    const { getPool } = await import('../db');
    await getDb(); const pool = getPool();
    if (!pool) throw new Error('Database not available');
    await ensureBookingWorkflowSchema(pool);
    const [rows] = await pool.execute<any[]>('SELECT * FROM bookings WHERE id=? LIMIT 1', [bookingId]);
    if (!rows[0]) throw new Error('Booking not found');
    const initial = rows[0], owners = await getBookingResourceUserIds(initial.artistId, initial.venueId, initial.bookingSource);
    return withScheduleLock(owners, async connection => {
      const [locked] = await connection.execute<any[]>('SELECT * FROM bookings WHERE id=? FOR UPDATE', [bookingId]);
      if (!locked[0]) throw new Error('Booking not found');
      await assertBookingResourceIdentityOnConnection(connection, initial, locked[0], owners);
      return cancelBooking(bookingId, cancelledBy, reason, { booking: locked[0], connection });
    });
  }
  const { getBookingWorkflowOnConnection } = await import('./bookingWorkflowService');
  if (await getBookingWorkflowOnConnection(transaction.connection, bookingId)) throw new Error('Managed cancellation requires the booking schedule service');
  const booking = transaction.booking;
  if (booking.status === 'cancelled') throw new Error('Booking is already cancelled');
  if (booking.status === 'completed') throw new Error('Completed bookings cannot be cancelled');
  const paid = ['deposit_paid', 'fully_paid'].includes(booking.paymentStatus);
  const receipts = await legacyReceipts(transaction.connection, bookingId);
  const before = legacyMoneyFromReceipts(booking, receipts);
  const ids = new Set<string>();
  let missingIdentity = false;
  const add = (id: unknown) => {
    if (typeof id === 'string' && /^pi_[A-Za-z0-9]+$/.test(id)) ids.add(id);
    else missingIdentity = true;
  };
  if (paid && cancelledBy === 'artist') {
    if (booking.paymentStatus === 'deposit_paid') add(booking.stripeDepositPaymentIntentId || booking.stripePaymentIntentId);
    else if (booking.stripeDepositPaymentIntentId || booking.stripeFinalPaymentIntentId) {
      if (before.depositPaidMinor > 0 || booking.depositPaidAt) add(booking.stripeDepositPaymentIntentId);
      add(booking.stripeFinalPaymentIntentId);
    } else add(booking.stripePaymentIntentId);
  } else if (paid && cancelledBy === 'venue' && booking.paymentStatus === 'fully_paid') {
    // The retained deposit is never refunded. A missing final identity needs review, not an invented half-total refund.
    add(booking.stripeFinalPaymentIntentId);
  }
  let refundAmountMinor = 0, refundId: string | undefined, failed = missingIdentity;
  for (const paymentIntentId of ids) {
    try {
      const refund = await stripe.refunds.create({ payment_intent: paymentIntentId, reason: 'requested_by_customer',
        metadata: { bookingId: String(bookingId), cancelledBy, reason: reason || `${cancelledBy} cancelled booking` } },
        { idempotencyKey: `legacy-booking-cancel-${bookingId}-${cancelledBy}-${paymentIntentId}` });
      const result = await recordLegacyRefundResult(transaction.connection, booking, paymentIntentId, refund);
      if (result.verified) { refundAmountMinor += result.amountMinor; refundId = refund.id; }
      if (!result.recorded) failed = true;
    } catch (error) {
      failed = true; console.error('[Cancellation] Refund failed:', error instanceof Error ? error.message : 'Unknown error');
    }
  }
  const after = legacyMoneyFromReceipts(booking, await legacyReceipts(transaction.connection, bookingId));
  const fullyRefunded = paid && cancelledBy === 'artist' && ids.size > 0 && !failed && !before.missingPaidEvidence && after.paidMinor === 0;
  const refundReviewRequired = paid && (failed || (cancelledBy === 'artist' && !fullyRefunded));
  let message = `Booking cancelled by ${cancelledBy}.`;
  if (booking.paymentStatus === 'unpaid' && !before.refundSeen && before.paidMinor === 0) message += ' No payment was made.';
  if (paid && cancelledBy === 'venue') message += ' Deposit is non-refundable and retained by the artist.';
  if (refundAmountMinor > 0) message += ` Verified refund of $${(refundAmountMinor / 100).toFixed(2)} issued.`;
  if (refundReviewRequired) message += ' Paid funds remain recorded; refund review is required for missing, pending or failed refund evidence.';
  const updates: Record<string, unknown> = { status: 'cancelled', paymentStatus: fullyRefunded ? 'refunded' : booking.paymentStatus,
    cancelledAt: new Date(), cancelledBy, cancellationReason: reason || `Cancelled by ${cancelledBy}` };
  if (refundId) updates.stripeRefundId = refundId;
  const columns = Object.keys(updates);
  await transaction.connection.execute(`UPDATE bookings SET ${columns.map(key => '`'+key+'`=?').join(',')} WHERE id=?`, [...columns.map(key => updates[key]), bookingId]);
  return { success: true, refundAmount: refundAmountMinor > 0 ? refundAmountMinor / 100 : undefined, refundId, message, refundReviewRequired };
}
