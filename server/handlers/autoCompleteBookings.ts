import { Request, Response } from 'express';
import { getDb, getArtistProfileById, getVenueProfileById, getUserById } from '../db';
import { bookings } from '../../drizzle/schema';
import { eq, and, lte } from 'drizzle-orm';
import { sendSettlementReminderEmail } from '../email';
import { requireVerifiedCronTask } from '../services/cronAuth';
import { isManagedBookingPayment } from '../services/bookingWorkflowPaymentService';
import { isClientBookingSource } from '../services/bookingPartyPolicy';

/**
 * Heartbeat handler: POST /api/scheduled/auto-complete-bookings
 * 
 * Runs daily at 6:00 AM UTC via manus-heartbeat (project-level cron §4a).
 * 
 * Finds confirmed bookings where the event date has passed (yesterday or earlier)
 * and automatically marks them as "completed". Also triggers settlement reminder
 * emails for bookings with door-split or guarantee-vs-percentage payment terms.
 * 
 * Auth: Platform gateway restricts /api/scheduled/* to cron callers only.
 * We verify the signed Heartbeat cron session and match any supplied task UID header.
 */
export async function autoCompleteBookingsHandler(req: Request, res: Response) {
  try {
    if (!await requireVerifiedCronTask(req, res)) return;

    const db = await getDb();
    if (!db) return res.status(500).json({ error: 'database-unavailable' });

    const now = new Date();
    // Find all confirmed bookings where eventDate is before today
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    yesterday.setHours(23, 59, 59, 999);

    // Get confirmed bookings with past event dates
    const pastBookings = await db
      .select()
      .from(bookings)
      .where(
        and(
          eq(bookings.status, 'confirmed'),
          lte(bookings.eventDate, yesterday)
        )
      );

    if (pastBookings.length === 0) {
      return res.json({
        ok: true,
        message: 'No bookings to auto-complete',
        completed: 0,
        timestamp: now.toISOString(),
      });
    }

    let completedCount = 0;
    let settlementEmailsSent = 0;

    for (const booking of pastBookings) {
      // New managed bookings require the artist's explicit elapsed-show completion action.
      if (await isManagedBookingPayment(booking.id)) continue;
      // Legacy behavior remains, but a concurrent cancellation may not be overwritten.
      await db
        .update(bookings)
        .set({
          status: 'completed',
          updatedAt: now,
        })
        .where(and(eq(bookings.id, booking.id), eq(bookings.status, 'confirmed')));

      completedCount++;

      // Send settlement reminder for door-split or guarantee-vs-percentage bookings
      const paymentTermsType = booking.paymentTermsType;
      if (paymentTermsType === 'door_split' || paymentTermsType === 'guarantee_vs_percentage') {
        try {
          // Client sources store an account ID; all other sources store a venue profile ID.
          const clientSource = isClientBookingSource(booking.bookingSource);
          const venueProfile = clientSource ? null : await getVenueProfileById(booking.venueId);
          const bookerUserId = clientSource ? booking.venueId : venueProfile?.userId;
          const venueUser = bookerUserId != null ? await getUserById(bookerUserId) : null;
          const artistProfile = await getArtistProfileById(booking.artistId);
          const artistName = artistProfile?.artistName || 'Artist';

          if (venueUser?.email) {
            await sendSettlementReminderEmail({
              venueEmail: venueUser.email,
              venueName: venueProfile?.organizationName || venueUser.name || 'Venue',
              artistName,
              eventDate: booking.eventDate ? new Date(booking.eventDate).toISOString() : new Date().toISOString(),
              bookingId: booking.id,
              paymentTermsType,
              doorSplitArtistPercent: booking.doorSplitArtistPercent ?? undefined,
              guaranteeAmount: booking.guaranteeAmount ?? undefined,
            });
            settlementEmailsSent++;
          }
        } catch (emailErr) {
          // Don't fail the whole job if one email fails
          console.error('[AutoComplete] Failed to send settlement email', {
            bookingId: booking.id,
            errorType: emailErr instanceof Error ? emailErr.name : 'UnknownError',
          });
        }
      }
    }

    console.log(`[AutoComplete] Completed ${completedCount} bookings, sent ${settlementEmailsSent} settlement emails`);

    return res.json({
      ok: true,
      message: `Auto-completed ${completedCount} bookings`,
      completed: completedCount,
      settlementEmailsSent,
      timestamp: now.toISOString(),
    });
  } catch (error: unknown) {
    console.error('[AutoComplete] Error', {
      errorType: error instanceof Error ? error.name : 'UnknownError',
    });
    return res.status(500).json({
      error: 'Unable to complete scheduled booking processing',
      timestamp: new Date().toISOString(),
    });
  }
}
