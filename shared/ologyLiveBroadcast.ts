export interface PublicBroadcastFields {
  isActive?: unknown;
  capacityType?: unknown;
  price?: unknown;
  platform?: unknown;
  linkSentAfterBooking?: unknown;
  broadcastEndedAt?: unknown;
  broadcastReplayEnabled?: unknown;
}

/** A stored end marker is terminal, independent of visibility or replay preference. */
export function hasBroadcastEnded(value: { broadcastEndedAt?: unknown } | null | undefined): boolean {
  return value?.broadcastEndedAt !== undefined && value?.broadcastEndedAt !== null;
}

/** Public watching is never a substitute for paid or booking-only access. */
export function isPublicFreeYoutubeBroadcast(value: PublicBroadcastFields | null | undefined): boolean {
  if (!value) return false;
  const free = typeof value.price === 'number'
    ? Number.isFinite(value.price) && value.price === 0
    : typeof value.price === 'string' && /^0(?:\.0{1,2})?$/.test(value.price);
  return (value.isActive === true || value.isActive === 1)
    && value.capacityType === 'broadcast'
    && free
    && (value.linkSentAfterBooking === false || value.linkSentAfterBooking === 0)
    && (value.platform === 'youtube_live' || value.platform === 'youtube');
}

/** Build provider URLs from a validated ID, never from arbitrary user HTML/URLs. */
export function parseYoutubeBroadcastUrl(value: unknown): { watchUrl: string; embedUrl: string } | null {
  if (typeof value !== 'string' || value.length > 512) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);
  let id: string | null = null;
  if (host === 'youtu.be' && parts.length === 1) id = parts[0];
  if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com'].includes(host)) {
    if (url.pathname === '/watch' && url.searchParams.getAll('v').length === 1) id = url.searchParams.get('v');
    if (parts.length === 2 && ['live', 'embed', 'shorts'].includes(parts[0])) id = parts[1];
  }
  if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
  return {
    watchUrl: `https://www.youtube.com/watch?v=${id}`,
    embedUrl: `https://www.youtube-nocookie.com/embed/${id}?playsinline=1&autoplay=0`,
  };
}

/** Client defense-in-depth: only use the server's explicitly public broadcast field. */
export function getPublicBroadcastView(value: (PublicBroadcastFields & { publicBroadcastUrl?: unknown }) | null | undefined) {
  const playbackAllowed = !hasBroadcastEnded(value)
    || value?.broadcastReplayEnabled === true || value?.broadcastReplayEnabled === 1;
  return isPublicFreeYoutubeBroadcast(value) && playbackAllowed
    ? parseYoutubeBroadcastUrl(value?.publicBroadcastUrl) : null;
}
