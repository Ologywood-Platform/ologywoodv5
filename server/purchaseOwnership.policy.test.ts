import { describe, expect, it } from 'vitest';
import { hasGuestPurchaseSession, ownsPurchase, verifiedPurchaseEmail } from './services/purchaseOwnership';

const user = { id: 7, email: 'Reader@Example.test', emailVerified: true };
const guest = { buyerUserId: null, buyerEmail: ' reader@example.test ', stripeCheckoutSessionId: 'cs_test_privatefixture' };

describe('purchase ownership policy', () => {
  it.each([false, undefined, null, 'true', 'false', '1', 2])('does not treat %s as verified email evidence', emailVerified => {
    expect(verifiedPurchaseEmail({ ...user, emailVerified })).toBeNull();
    expect(ownsPurchase(guest, { ...user, emailVerified })).toBe(false);
  });
  it.each([true, 1])('accepts persisted boolean verification %s for unbound receipts only', emailVerified => {
    expect(ownsPurchase(guest, { ...user, emailVerified })).toBe(true);
    expect(ownsPurchase({ ...guest, buyerUserId: 8 }, { ...user, emailVerified })).toBe(false);
  });
  it.each([false, true, undefined])('preserves buyer ID despite mailbox changes and verification %s', emailVerified => {
    expect(ownsPurchase({ ...guest, buyerUserId: 7, buyerEmail: 'old@example.test' }, { ...user, email: null, emailVerified })).toBe(true);
  });
  it('accepts canonical SQL string IDs without treating malformed IDs as guests', () => {
    expect(ownsPurchase({ ...guest, buyerUserId: '7' }, user)).toBe(true);
    for (const buyerUserId of [undefined, '', '7junk', '07', 0, NaN]) {
      expect(ownsPurchase({ ...guest, buyerUserId } as any, user)).toBe(false);
    }
  });
  it('requires a nonempty matching mailbox and valid principal', () => {
    expect(ownsPurchase(guest, null)).toBe(false);
    expect(ownsPurchase(guest, { ...user, email: 'other@example.test' })).toBe(false);
    expect(ownsPurchase({ ...guest, buyerEmail: '' }, { ...user, email: '' })).toBe(false);
    expect(ownsPurchase(guest, { ...user, id: 0 })).toBe(false);
  });
  it('preserves only the exact capability on genuinely unbound receipts', () => {
    expect(hasGuestPurchaseSession(guest, guest.stripeCheckoutSessionId)).toBe(true);
    for (const token of [null, undefined, '', [], 'cs_test_wrongfixture', 'cs_test_privatefixture\n']) {
      expect(hasGuestPurchaseSession(guest, token)).toBe(false);
    }
    expect(hasGuestPurchaseSession({ ...guest, buyerUserId: 8 }, guest.stripeCheckoutSessionId)).toBe(false);
    expect(hasGuestPurchaseSession({ buyerUserId: null }, undefined)).toBe(false);
  });
});
