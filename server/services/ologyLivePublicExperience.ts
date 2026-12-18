import type { ologyLiveExperiences } from '../../drizzle/schema';
import { isPublicFreeBroadcast, parsePublicBroadcastUrl } from '../../shared/ologyLiveBroadcast';

/** SQL timestamps are UTC; never publish invalid dates or truthy replay strings. */
export function canonicalBroadcastEndedAt(value: unknown): string | null {
  if (value == null) return null;
  let date: Date;
  if (value instanceof Date) date = value;
  else if (typeof value === 'string') {
    const utc = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(value)
      ? value.replace(' ', 'T') + 'Z' : value;
    date = new Date(utc);
  } else return null;
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function publicLiveExperience(experience: typeof ologyLiveExperiences.$inferSelect) {
  const broadcastEndedAt = canonicalBroadcastEndedAt(experience.broadcastEndedAt);
  const sourceBroadcast = parsePublicBroadcastUrl(experience.platform, experience.platformLink);
  const broadcastReplayEnabled = (experience.broadcastReplayEnabled === true
    || (experience.broadcastReplayEnabled as unknown) === 1) && sourceBroadcast?.replaySupported === true;
  // A present but malformed end timestamp still fails closed for public playback.
  const ended = experience.broadcastEndedAt != null;
  const broadcast = (!ended || broadcastReplayEnabled) && isPublicFreeBroadcast(experience)
    ? sourceBroadcast
    : null;
  // talentId is required by the existing profile's talent-specific filtering.
  // Raw access links and recurring scheduling data are never public payload fields.
  return {
    id: experience.id,
    talentId: experience.talentId,
    title: experience.title,
    description: experience.description,
    duration: experience.duration,
    price: experience.price,
    capacityType: experience.capacityType,
    maxAttendees: experience.maxAttendees,
    platform: experience.platform,
    linkSentAfterBooking: experience.linkSentAfterBooking,
    category: experience.category,
    tags: experience.tags,
    coverImageUrl: experience.coverImageUrl,
    isActive: experience.isActive,
    totalBookings: experience.totalBookings,
    averageRating: experience.averageRating,
    createdAt: experience.createdAt,
    updatedAt: experience.updatedAt,
    broadcastEndedAt,
    broadcastReplayEnabled,
    publicBroadcastUrl: broadcast?.watchUrl ?? null,
  };
}
