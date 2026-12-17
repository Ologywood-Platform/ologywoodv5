import type { ArtistProfile } from '../drizzle/schema';
import { normalizeProducerRoles } from './producerRoles';

type BookingDefaultKey = 'feeRangeMin' | 'feeRangeMax' | 'touringPartySize';
export type PublicArtistProfile = Omit<ArtistProfile, BookingDefaultKey>;

/** Booking defaults stay private even when a public route is called by the owner. */
export function toPublicArtistProfile<T extends Partial<ArtistProfile>>(profile: T): Omit<T, BookingDefaultKey> {
  const { feeRangeMin, feeRangeMax, touringPartySize, ...publicProfile } = profile;
  if ('producerRoles' in publicProfile) return { ...publicProfile, producerRoles: normalizeProducerRoles(publicProfile.producerRoles) };
  return publicProfile;
}
