import type { ologyLiveExperiences } from '../../drizzle/schema';
import { isPublicFreeYoutubeBroadcast, parseYoutubeBroadcastUrl } from '../../shared/ologyLiveBroadcast';

export function publicLiveExperience(experience: typeof ologyLiveExperiences.$inferSelect) {
  const broadcast = isPublicFreeYoutubeBroadcast(experience)
    ? parseYoutubeBroadcastUrl(experience.platformLink)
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
    publicBroadcastUrl: broadcast?.watchUrl ?? null,
  };
}
