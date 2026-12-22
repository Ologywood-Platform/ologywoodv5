import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({
  getBookingById: vi.fn(), getArtistProfileByUserId: vi.fn(), getVenueProfileByUserId: vi.fn(),
  getArtistProfileById: vi.fn(), getVenueProfileById: vi.fn(), getUserById: vi.fn(),
  getDisputeByBookingId: vi.fn(), createDispute: vi.fn(), email: vi.fn(),
}));
vi.mock('./db', () => new Proxy(f, { get(target, name) {
  if (name === 'then') return undefined;
  if (name in target) return target[name as keyof typeof target];
  return () => { throw new Error(`Unexpected fixture persistence: ${String(name)}`); };
} }));
vi.mock('./email', () => ({ sendDisputeFiled: f.email, sendDisputeStatusUpdate: f.email }));
// This test never exercises evidence upload or changes its separately-owned implementation.
import { disputeRouter } from './routers/dispute';
const record = (bookingSource: string | null = 'client_booking') => ({ id: 100, artistId: 9, venueId: 42, bookingSource });
const input = { bookingId: 100, type: 'payment_issue' as const, description: 'A fictional payment problem for regression testing.' };
const caller = (id = 500, role = 'venue') => disputeRouter.createCaller({ user: { id, role, emailVerified: true }, req: { headers: {} }, res: {} } as any);
beforeEach(() => {
  vi.resetAllMocks();
  f.getBookingById.mockResolvedValue(record());
  f.getArtistProfileByUserId.mockImplementation(async id => id === 600 ? { id: 9, userId: id } : null);
  f.getVenueProfileByUserId.mockImplementation(async id => id === 500 ? { id: 42, userId: id } : null);
  f.getArtistProfileById.mockResolvedValue({ id: 9, userId: 600 });
  f.getVenueProfileById.mockResolvedValue({ id: 42, userId: 500 });
  f.getUserById.mockResolvedValue(null); // No actual email delivery is attempted.
  f.getDisputeByBookingId.mockResolvedValue(null);
  f.createDispute.mockResolvedValue({ id: 88 });
});
afterEach(() => vi.restoreAllMocks());
describe('actual dispute booking-party compatibility authorization', () => {
  it.each(['client', 'client_booking'])('denies colliding venue before dispute reads or writes for %s', async source => {
    f.getBookingById.mockResolvedValue(record(source));
    await expect(caller().create(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller().checkBookingDispute({ bookingId: 100 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.getDisputeByBookingId).not.toHaveBeenCalled();
    expect(f.createDispute).not.toHaveBeenCalled();
    expect(f.email).not.toHaveBeenCalled();
  });
  it.each(['client', 'client_booking'])('preserves actual client account dispute create/read for %s without venue lookup', async source => {
    f.getBookingById.mockResolvedValue(record(source));
    await expect(caller(42, 'user').create(input)).resolves.toEqual({ success: true, disputeId: 88 });
    expect(f.createDispute).toHaveBeenCalledWith(expect.objectContaining({ reporterId: 42, respondentId: 600 }));
    await expect(caller(42, 'user').checkBookingDispute({ bookingId: 100 })).resolves.toMatchObject({ hasDispute: false });
    expect(f.getVenueProfileByUserId).not.toHaveBeenCalled();
    expect(f.getVenueProfileById).not.toHaveBeenCalled();
  });
  it.each(['client', 'client_booking'])('resolves artist dispute respondent to real client, never colliding venue, for %s', async source => {
    f.getBookingById.mockResolvedValue(record(source));
    await caller(600, 'artist').create(input);
    expect(f.createDispute).toHaveBeenCalledWith(expect.objectContaining({ reporterId: 600, respondentId: 42 }));
    expect(f.getVenueProfileById).not.toHaveBeenCalled();
  });
  it.each(['venue', 'artist_request', null])('preserves venue and artist disputes for genuine profile source %s', async source => {
    f.getBookingById.mockResolvedValue(record(source));
    await caller().create(input);
    expect(f.createDispute).toHaveBeenLastCalledWith(expect.objectContaining({ reporterId: 500, respondentId: 600 }));
    await caller(600, 'artist').create(input);
    expect(f.createDispute).toHaveBeenLastCalledWith(expect.objectContaining({ reporterId: 600, respondentId: 500 }));
    await expect(caller(42, 'user').checkBookingDispute({ bookingId: 100 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('retains explicit admin read access but no admin dispute filing bypass', async () => {
    await expect(caller(999, 'admin').checkBookingDispute({ bookingId: 100 })).resolves.toMatchObject({ hasDispute: false });
    await expect(caller(999, 'admin').create(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('rejects anonymous users before booking reads', async () => {
    const anonymous = disputeRouter.createCaller({ user: null, req: { headers: {} }, res: {} } as any);
    await expect(anonymous.checkBookingDispute({ bookingId: 100 })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(f.getBookingById).not.toHaveBeenCalled();
  });
});
