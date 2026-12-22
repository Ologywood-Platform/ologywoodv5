/** Paid delivery ownership. Mailbox access never overrides an immutable buyer ID. */
export type PurchasePrincipal = {
  id: number;
  email?: string | null;
  emailVerified?: unknown;
};

type PurchaseIdentity = {
  buyerUserId: number | string | null;
  buyerEmail?: string | null;
  stripeCheckoutSessionId?: string | null;
};

function normalizedEmail(email: unknown): string | null {
  return typeof email === 'string' && email.trim() ? email.trim().toLowerCase() : null;
}

/** Only persisted verification evidence, never a provider name or a truthy string. */
export function verifiedPurchaseEmail(user: Pick<PurchasePrincipal, 'email' | 'emailVerified'> | null | undefined): string | null {
  if (user?.emailVerified !== true && user?.emailVerified !== 1) return null;
  return normalizedEmail(user.email);
}

export function ownsPurchase(purchase: PurchaseIdentity, user: PurchasePrincipal | null | undefined): boolean {
  if (!user || !Number.isSafeInteger(user.id) || user.id <= 0) return false;
  // Undefined/malformed identities fail closed; only SQL NULL means a guest.
  if (purchase.buyerUserId !== null) {
    const buyerId = typeof purchase.buyerUserId === 'string' && /^[1-9]\d*$/.test(purchase.buyerUserId)
      ? Number(purchase.buyerUserId) : purchase.buyerUserId;
    return typeof buyerId === 'number' && Number.isSafeInteger(buyerId) && buyerId === user.id;
  }
  const email = verifiedPurchaseEmail(user);
  return email !== null && email === normalizedEmail(purchase.buyerEmail);
}

/** Private checkout success-link access is scoped to one genuinely unbound receipt. */
export function hasGuestPurchaseSession(purchase: PurchaseIdentity, sessionId: unknown): boolean {
  return purchase.buyerUserId === null
    && typeof sessionId === 'string'
    && /^cs_(?:test|live)_[A-Za-z0-9]+$/.test(sessionId)
    && sessionId === purchase.stripeCheckoutSessionId;
}
