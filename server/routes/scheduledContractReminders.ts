import { Request, Response } from 'express';
import { getDb, getArtistProfileById, getVenueProfileById, getUserById } from '../db';
import { venueContracts, bookings } from '../../drizzle/schema';
import { eq, and, lte, gt, inArray } from 'drizzle-orm';
import { sendEmail } from '../email';
import { escapeFanEmailHtml, sanitizeFanEmailSubject } from '../services/fanEmailFormatting';
import { requireVerifiedCronTask } from '../services/cronAuth';
import { isClientBookingSource } from '../services/bookingPartyPolicy';

/**
 * Heartbeat handler: POST /api/scheduled/contract-expiry-reminders
 * 
 * Runs daily at 9:00 AM UTC via manus-heartbeat (project-level cron §4a).
 * 
 * 1. Finds contracts expiring within 24 hours → sends reminder emails to artists
 * 2. Auto-expires contracts past their deadline → updates status to 'declined'
 * 
 * Auth: Platform gateway restricts /api/scheduled/* to cron callers only.
 * We verify the signed Heartbeat cron session and match any supplied task UID header.
 */
export async function contractExpiryRemindersHandler(req: Request, res: Response) {
  try {
    if (!await requireVerifiedCronTask(req, res)) return;

    const now = new Date();
    const in24Hours = new Date(now.getTime() + 24 * 60 * 60 * 1000);

    const db = await getDb();
    if (!db) return res.status(500).json({ error: 'database-unavailable' });

    // === PART 1: Send reminders for contracts expiring within 24 hours ===
    const expiringContracts = await db.select()
      .from(venueContracts)
      .where(
        and(
          inArray(venueContracts.status, ['sent', 'viewed', 'signed_by_venue']),
          lte(venueContracts.expiresAt, in24Hours),
          gt(venueContracts.expiresAt, now)
        )
      );

    let reminders = 0;

    for (const contract of expiringContracts) {
      try {
        // Look up the booking to find the artist
        const [booking] = await db.select()
          .from(bookings)
          .where(eq(bookings.id, contract.bookingId))
          .limit(1);

        if (!booking) continue;

        // The booking identifies an artist profile, never a same-number account.
        const artistProfile = await getArtistProfileById(booking.artistId);
        const artist = artistProfile ? await getUserById(artistProfile.userId) : null;

        if (!artist?.email) continue;

        const hoursLeft = Math.round((new Date(contract.expiresAt!).getTime() - now.getTime()) / (1000 * 60 * 60));
        const safeArtistName = escapeFanEmailHtml(artist.name || 'there');
        const safeContractTitle = escapeFanEmailHtml(contract.title);

        await sendEmail({
          to: artist.email,
          subject: sanitizeFanEmailSubject(`⏰ Contract "${contract.title}" expires in ${hoursLeft} hours`),
          html: `
            <h2>Contract Signature Reminder</h2>
            <p>Hi ${safeArtistName},</p>
            <p>The venue contract "<strong>${safeContractTitle}</strong>" is expiring in approximately <strong>${hoursLeft} hours</strong>.</p>
            <p>Please log in to Ologywood to review and sign the contract before the deadline.</p>
            <p><a href="https://www.ologywood.com/booking/${contract.bookingId}" style="display:inline-block;padding:12px 24px;background:#6B21A8;color:#fff;text-decoration:none;border-radius:6px;">Review Contract</a></p>
            <p>If you have questions about the contract terms, please message the venue directly through the platform.</p>
            <hr />
            <p style="font-size:12px;color:#666;">You're receiving this because you have a pending contract on Ologywood. <a href="https://www.ologywood.com/settings">Manage email preferences</a></p>
          `,
        });
        reminders++;
      } catch (emailErr) {
        console.error('[Scheduled] Failed to send contract reminder', {
          contractId: contract.id,
          errorType: emailErr instanceof Error ? emailErr.name : 'UnknownError',
        });
      }
    }

    // === PART 2: Auto-expire contracts past their deadline ===
    const expiredContracts = await db.select()
      .from(venueContracts)
      .where(
        and(
          inArray(venueContracts.status, ['sent', 'viewed', 'signed_by_venue']),
          lte(venueContracts.expiresAt, now)
        )
      );

    let expired = 0;

    for (const contract of expiredContracts) {
      try {
        await db.update(venueContracts)
          .set({ status: 'declined', updatedAt: now })
          .where(eq(venueContracts.id, contract.id));
        expired++;

        // Notify the venue that the contract expired
        const [booking] = await db.select()
          .from(bookings)
          .where(eq(bookings.id, contract.bookingId))
          .limit(1);

        if (booking) {
          const clientSource = isClientBookingSource(booking.bookingSource);
          const venueProfile = clientSource ? null : await getVenueProfileById(booking.venueId);
          const bookerUserId = clientSource ? booking.venueId : venueProfile?.userId;
          const venue = bookerUserId != null ? await getUserById(bookerUserId) : null;

          if (venue?.email) {
            const safeVenueName = escapeFanEmailHtml(venue.name || 'there');
            const safeContractTitle = escapeFanEmailHtml(contract.title);
            await sendEmail({
              to: venue.email,
              subject: sanitizeFanEmailSubject(`Contract "${contract.title}" has expired`),
              html: `
                <h2>Contract Expired</h2>
                <p>Hi ${safeVenueName},</p>
                <p>Your venue contract "<strong>${safeContractTitle}</strong>" has expired without being signed by the artist.</p>
                <p>You can create a new contract with an extended deadline from the booking detail page.</p>
                <p><a href="https://www.ologywood.com/booking/${contract.bookingId}" style="display:inline-block;padding:12px 24px;background:#6B21A8;color:#fff;text-decoration:none;border-radius:6px;">View Booking</a></p>
                <hr />
                <p style="font-size:12px;color:#666;">You're receiving this because you have contracts on Ologywood. <a href="https://www.ologywood.com/settings">Manage email preferences</a></p>
              `,
            });
          }
        }
      } catch (expireErr) {
        console.error('[Scheduled] Failed to expire contract', {
          contractId: contract.id,
          errorType: expireErr instanceof Error ? expireErr.name : 'UnknownError',
        });
      }
    }

    console.log(`[Scheduled] Contract expiry check: ${reminders} reminders sent, ${expired} contracts expired`);

    res.json({
      ok: true,
      reminders_sent: reminders,
      contracts_expired: expired,
      checked_at: now.toISOString(),
    });
  } catch (error: unknown) {
    console.error('[Scheduled] Contract expiry check failed', {
      errorType: error instanceof Error ? error.name : 'UnknownError',
    });
    res.status(500).json({
      error: 'Unable to complete scheduled contract reminder processing',
    });
  }
}
