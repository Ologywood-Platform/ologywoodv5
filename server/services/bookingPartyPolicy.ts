/**
 * bookings.venueId is an overloaded legacy column. Client sources store a USER
 * id; every other source (including legacy null) stores a VENUE PROFILE id.
 * Never authorize both namespaces for the same booking.
 */
export function isClientBookingSource(source: string | null | undefined): boolean {
  return source === 'client' || source === 'client_booking';
}

export type BookingPartyRecord = {
  artistId: number;
  venueId: number;
  bookingSource?: string | null;
};

export type BookingPartyIdentity = {
  userId: number;
  artistProfileId?: number | null;
  venueProfileId?: number | null;
};

/** Profile ids must come from lookups scoped to the authenticated user. */
export function resolveBookingParties(booking: BookingPartyRecord, identity: BookingPartyIdentity) {
  const clientSource = isClientBookingSource(booking.bookingSource);
  const isArtist = identity.artistProfileId != null && booking.artistId === identity.artistProfileId;
  const isClient = clientSource && booking.venueId === identity.userId;
  const isVenue = !clientSource && identity.venueProfileId != null && booking.venueId === identity.venueProfileId;
  return {
    isArtist,
    isClient,
    isVenue,
    isBooker: isClient || isVenue,
    isParty: isArtist || isClient || isVenue,
  };
}
