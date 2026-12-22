import { TRPCError } from '@trpc/server';
import type { InsertBooking } from '../../drizzle/schema';

type Executor = { execute(query: string, values?: any[]): Promise<any> };

/**
 * Call ONLY inside the creator's existing transaction, after sorted participant
 * user locks and ownership revalidation. No nested transaction or pre-read gate.
 * Identity: artist profile + venue profile + UTC event calendar date + source.
 * Text, proposed fee, time and rider changes do not create another pending request.
 * Only pending artist_request rows block. Cancellation/completion/confirmation
 * releases this gate; normal schedule/authorization checks still apply separately.
 */
export async function assertNoPendingPerformanceRequest(connection: Executor, data: InsertBooking): Promise<void> {
  if (data.bookingSource !== 'artist_request' || (data.status ?? 'pending') !== 'pending') return;
  const date = data.eventDate instanceof Date ? data.eventDate : new Date(data.eventDate);
  if (!Number.isFinite(date.getTime())) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid event date' });
  const start = new Date(`${date.toISOString().slice(0, 10)}T00:00:00.000Z`);
  const end = new Date(start.getTime() + 86_400_000);
  const [rows] = await connection.execute(
    `SELECT id FROM bookings WHERE artistId=? AND venueId=? AND bookingSource='artist_request'
     AND status='pending' AND eventDate>=? AND eventDate<? LIMIT 1 FOR UPDATE`,
    [data.artistId, data.venueId, start, end],
  );
  if (rows.length) throw new TRPCError({ code: 'CONFLICT', message: 'A pending performance request already exists for this venue and date. Open the existing request instead.' });
}
