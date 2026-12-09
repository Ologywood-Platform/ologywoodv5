import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const source = readFileSync(resolve(__dirname, 'routers.ts'), 'utf8');

describe('legacy booking security boundaries', () => {
  it('bounds booking creation fields and uses strict safe profile IDs', () => {
    expect(source).toContain('const bookingDate = z.string().trim().min(10).max(64)');
    expect(source).toContain('const bookingMoney = z.number().finite().min(0).max(100_000_000)');
    expect(source).toContain('artistId: artistProfileId');
    expect(source).toContain('eventDate: bookingDate');
    expect(source).toContain('venueName: bookingName');
    expect(source).toContain('clientEmail: bookingEmail');
    expect(source).toContain('}).strict())');
  });

  it('does not return private bookings to unrelated authenticated users', () => {
    expect(source).toContain("if (bookingRole === 'viewer') {");
    expect(source).toContain("message: 'You do not have access to this booking'");
    expect(source).toContain("const isClientBooking = ['client_booking', 'client'].includes(booking.bookingSource || '')");
    expect(source).toContain('isClientBooking ? booking.venueId === ctx.user.id : Boolean(venueProfile && booking.venueId === venueProfile.id)');
  });

  it('binds booking deposits to a booking party and its exact Stripe intent', () => {
    expect(source).toContain("booking.stripePaymentIntentId !== input.paymentIntentId && booking.stripeDepositPaymentIntentId !== input.paymentIntentId");
    expect(source).toContain("paymentIntent.metadata?.bookingId !== String(input.bookingId)");
    expect(source).toContain("paymentIntentId: z.string().trim().regex(/^pi_[A-Za-z0-9]+$/");
    expect(source).toContain("message: 'Deposit must match the agreed booking deposit'");
    expect(source).toContain("stripe.paymentIntents.retrieve(input.paymentIntentId, { expand: ['latest_charge'] })");
    expect(source).toContain('legacyIntentEvidence(paymentIntent, true)');
    expect(source).toContain("applyScheduledBookingPayment(input.bookingId, 'deposit_paid', paymentIntent.id, 'deposit', evidence");
    expect(source).toContain('actorUserId: ctx.user.id, expectedPaymentIntentId: input.paymentIntentId');
    const writer = readFileSync(resolve(__dirname, 'services/bookingScheduleService.ts'), 'utf8');
    expect(writer).toContain('evidence.amountMinor===required');
    expect(writer).toContain('refunded===0');
  });
});
