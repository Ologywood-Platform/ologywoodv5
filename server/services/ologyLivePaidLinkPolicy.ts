/**
 * Fan delivery is distinct from owner link management and public broadcasts.
 * The persisted payment state is written by verified checkout fulfillment (or
 * the zero-price reservation path), never inferred from amount or a checkout ID.
 * Pending checkout holds, terminal/unknown states and stale cancellation/refund
 * evidence must not release even a historically stored meeting link.
 *
 * No new time window is imposed: entitled attendees retain existing advance
 * confirmation access, including host-ended public broadcasts. Expired checkout
 * holds remain pending/unpaid or are reconciled to cancelled; neither is eligible.
 */
export type LiveFanLinkState = {
  status?: unknown;
  paymentStatus?: unknown;
  cancelledAt?: unknown;
  refundedAt?: unknown;
  joinLink?: string | null;
};

export function isLiveFanLinkEntitled(booking: LiveFanLinkState): boolean {
  return booking.status === 'confirmed'
    && booking.paymentStatus === 'paid'
    && booking.cancelledAt == null
    && booking.refundedAt == null;
}

export function liveFanJoinLink(booking: LiveFanLinkState): string | null {
  return isLiveFanLinkEntitled(booking) && typeof booking.joinLink === 'string' && booking.joinLink.length > 0
    ? booking.joinLink
    : null;
}

export function projectLiveFanBooking<T extends LiveFanLinkState>(booking: T): T & { joinLink: string | null } {
  return { ...booking, joinLink: liveFanJoinLink(booking) };
}

/** Saved delivery is opt-out only when the persisted flag is explicitly false. */
export function savedLiveJoinLink(experience: {
  linkSentAfterBooking?: unknown;
  platformLink?: string | null;
}): string | null {
  return (experience.linkSentAfterBooking === false || experience.linkSentAfterBooking === 0)
    && typeof experience.platformLink === 'string' && experience.platformLink.length > 0
    ? experience.platformLink
    : null;
}
