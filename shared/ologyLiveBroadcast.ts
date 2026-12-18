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

export interface PublicBroadcastUrl {
  provider: 'youtube' | 'twitch';
  watchUrl: string;
  embedUrl: string;
  replaySupported: boolean;
}

/** The same strict public/free guards, extended only to the supported providers. */
export function isPublicFreeBroadcast(value: PublicBroadcastFields | null | undefined): boolean {
  return isPublicFreeYoutubeBroadcast(value)
    || (value?.platform === 'twitch' && isPublicFreeYoutubeBroadcast({ ...value, platform: 'youtube' }));
}

// These site routes are not channel names, even when they fit the username grammar.
const TWITCH_RESERVED_ROUTES = new Set([
  'about', 'account', 'accounts', 'activate', 'admin', 'affiliate', 'affiliates', 'analytics', 'bits', 'blog',
  'broadcast', 'broadcasts', 'browse', 'channel', 'channels', 'chat', 'checkout',
  'clips', 'collections', 'communities', 'community', 'creator', 'creators',
  'dashboard', 'developer', 'developers', 'directory', 'downloads', 'drops',
  'embed', 'events', 'extensions', 'following', 'friends', 'games', 'help',
  'home', 'inventory', 'jobs', 'legal', 'login', 'logout', 'messages', 'moderator',
  'oauth', 'p', 'partners', 'passport', 'payments', 'player', 'popout', 'prime', 'privacy', 'products',
  'safety', 'search', 'security', 'settings', 'signup', 'store', 'subscribe', 'subscriptions', 'support', 'team',
  'teams', 'terms', 'turbo', 'u', 'user', 'users', 'videos', 'wallet', 'watch',
]);

/** Accept watch URLs only; query parameters never choose a channel or video. */
export function parseTwitchBroadcastUrl(value: unknown): PublicBroadcastUrl | null {
  if (typeof value !== 'string' || value.length > 512 || /[\s\\\u0000-\u001f\u007f]/.test(value)) return null;
  // Check the raw authority/path as well as URL so parser normalization cannot
  // turn credentials, a port, backslashes, or dot segments into accepted input.
  const raw = /^https:\/\/(twitch\.tv|www\.twitch\.tv|m\.twitch\.tv)(\/[^?#]*)(?:[?#].*)?$/i.exec(value);
  if (!raw) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname !== raw[2]) return null;
  const channel = /^\/([A-Za-z0-9_]{1,25})$/.exec(url.pathname)?.[1]?.toLowerCase();
  const video = /^\/videos\/([1-9][0-9]{0,19})$/.exec(url.pathname)?.[1];
  if (!video && (!channel || TWITCH_RESERVED_ROUTES.has(channel))) return null;
  const params = new URLSearchParams();
  params.set(video ? 'video' : 'channel', video ? `v${video}` : channel!);
  params.set('autoplay', 'false');
  return {
    provider: 'twitch',
    watchUrl: `https://www.twitch.tv/${video ? `videos/${video}` : channel}`,
    embedUrl: `https://player.twitch.tv/?${params.toString()}`,
    replaySupported: Boolean(video),
  };
}

export function parsePublicBroadcastUrl(platform: unknown, url: unknown): PublicBroadcastUrl | null {
  if (platform === 'twitch') return parseTwitchBroadcastUrl(url);
  if (platform !== 'youtube_live' && platform !== 'youtube') return null;
  const youtube = parseYoutubeBroadcastUrl(url);
  return youtube ? { provider: 'youtube', ...youtube, replaySupported: true } : null;
}

/** Bind only trusted browser-derived hostnames, never arbitrary URLs or a Host header. */
export function buildTwitchEmbedUrl(value: unknown, parents: readonly string[]): string | null {
  const twitch = parseTwitchBroadcastUrl(value);
  if (!twitch || !Array.isArray(parents) || parents.length === 0 || parents.length > 10) return null;
  const normalized = new Set<string>();
  for (const parent of parents) {
    if (typeof parent !== 'string' || parent.length === 0 || parent.length > 253) return null;
    const hostname = parent.toLowerCase();
    // DNS labels only (localhost is useful in development). No wildcards,
    // URL delimiters, IDN confusables, empty labels, or IPv4 address tricks.
    if (!hostname.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
      || hostname.split('.').some(label => label.startsWith('xn--'))
      || (hostname !== 'localhost' && !hostname.includes('.'))
      || /^[0-9.]+$/.test(hostname)
      || /^\d+$/.test(hostname.split('.').at(-1)!)) return null;
    // WHATWG treats some hexadecimal/octal-looking DNS labels as IP addresses.
    // Require a stable hostname rather than letting URL normalization select one.
    try {
      if (new URL(`https://${hostname}`).hostname !== hostname) return null;
    } catch { return null; }
    normalized.add(hostname);
  }
  const embed = new URL(twitch.embedUrl);
  for (const parent of normalized) embed.searchParams.append('parent', parent);
  return embed.toString();
}

/** Client defense-in-depth: only use the server's explicitly public broadcast field. */
export function getPublicBroadcastView(value: (PublicBroadcastFields & { publicBroadcastUrl?: unknown }) | null | undefined) {
  if (!isPublicFreeBroadcast(value)) return null;
  const broadcast = parsePublicBroadcastUrl(value?.platform, value?.publicBroadcastUrl);
  if (!broadcast) return null;
  const replayEnabled = value?.broadcastReplayEnabled === true || value?.broadcastReplayEnabled === 1;
  return !hasBroadcastEnded(value) || (replayEnabled && broadcast.replaySupported) ? broadcast : null;
}
