import type { ArtistProfile } from '../drizzle/schema';

type BookingDefaultKey = 'feeRangeMin' | 'feeRangeMax' | 'touringPartySize';
export type PublicArtistProfile = Omit<ArtistProfile, BookingDefaultKey>;

/** Booking defaults stay private even when a public route is called by the owner. */
export function toPublicArtistProfile<T extends Partial<ArtistProfile>>(profile: T): Omit<T, BookingDefaultKey> {
  const { feeRangeMin, feeRangeMax, touringPartySize, ...publicProfile } = profile;
  return publicProfile;
}
