import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ rows: vi.fn(), run: vi.fn() }));
vi.mock('./messaging/store', async original => ({
  ...await original<typeof import('./messaging/store')>(),
  transaction: (work: any) => work({ now: 1, rows: f.rows, run: f.run }),
}));
import { legacyMessagingRouter } from './routers/legacyMessaging';
import { bookingParticipants } from './messaging/threads';
import { syncBookingInbox } from './messaging/inbox';
const caller = () => legacyMessagingRouter.createCaller({ user: { id: 500, role: 'venue', emailVerified: true }, req: { headers: {} }, res: {} } as any);
beforeEach(() => { vi.resetAllMocks(); });
afterEach(() => vi.restoreAllMocks());
describe('booking-only messaging compatibility scope', () => {
  it.each(['client', 'client_booking'])('rejects historical %s in every direct legacy booking adapter before mailbox/history writes', async source => {
    f.rows.mockResolvedValue([{ id: 100, bookingSource: source, artistUserId: 600, venueUserId: 500, eventDetails: 'Private event' }]);
    await expect(caller().getForBooking({ bookingId: 100 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(caller().getUnreadCount({ bookingId: 100 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(caller().send({ bookingId: 100, receiverId: 600, messageText: 'Not authorized' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(caller().sendRider({ bookingId: 100, receiverId: 600, riderTemplateId: 7, riderTemplateName: 'Fixture', riderTemplateData: {} })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(f.run).not.toHaveBeenCalled();
    expect(f.rows.mock.calls.every(([query]) => query.includes('FROM bookings b'))).toBe(true);
  });
  it.each(['venue', 'artist_request', null])('preserves existing profile-party resolution for %s', async source => {
    f.rows.mockResolvedValue([{ id: 100, bookingSource: source, artistUserId: 600, venueUserId: 500 }]);
    await expect(bookingParticipants({ rows: f.rows } as any, 100)).resolves.toMatchObject({ venueUserId: 500 });
  });
  it('excludes both client namespaces in the real legacy aggregate unread-count SQL', async () => {
    f.rows.mockResolvedValue([{ n: 0 }]);
    await expect(caller().getTotalUnreadCount()).resolves.toEqual({ count: 0 });
    expect(f.rows.mock.calls[0][0]).toContain("COALESCE(b.bookingSource,'') NOT IN ('client','client_booking')");
    expect(f.rows.mock.calls[0][1]).toEqual([500, 500, 500]);
  });
  it('excludes both client namespaces in the booking inbox synchronization SQL', async () => {
    f.rows.mockImplementation(async query => query.includes('FROM users') ? [{ id: 500, emailVerified: 1, createdAt: new Date(0) }] : []);
    await expect(syncBookingInbox({ rows: f.rows, run: f.run, now: 1 } as any, 500, { limit: 20 })).resolves.toEqual({ items: [], nextCursor: null });
    const call = f.rows.mock.calls.find(([query]) => query.includes('SELECT DISTINCT b.id'))!;
    expect(call[0]).toContain("COALESCE(b.bookingSource,'') NOT IN ('client','client_booking')");
    expect(call[1]).toEqual([500, 500, 2147483647, 21]);
  });
});
