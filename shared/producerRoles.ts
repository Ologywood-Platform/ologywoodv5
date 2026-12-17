export const PRODUCER_ROLE_VALUES = [
  'music_producer',
  'film_tv_producer',
  'video_content_producer',
] as const;

export type ProducerRole = (typeof PRODUCER_ROLE_VALUES)[number];

export const PRODUCER_ROLE_OPTIONS: ReadonlyArray<{
  value: ProducerRole;
  label: string;
  description: string;
}> = [
  { value: 'music_producer', label: 'Music Producer', description: 'Music recording and production' },
  { value: 'film_tv_producer', label: 'Film/TV Producer', description: 'Film and television production' },
  { value: 'video_content_producer', label: 'Video/Content Producer', description: 'Video and digital content production' },
];

/** Public metadata only; these specialties never grant account permissions. */
export function isProducerRole(value: unknown): value is ProducerRole {
  return typeof value === 'string' && PRODUCER_ROLE_VALUES.some(role => role === value);
}

/** Legacy nulls, malformed stored values and unknown entries are never public roles. */
export function normalizeProducerRoles(value: unknown): ProducerRole[] {
  let parsed = value;
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed); } catch { return []; }
  }
  if (!Array.isArray(parsed)) return [];
  return PRODUCER_ROLE_VALUES.filter(role => (parsed as unknown[]).includes(role));
}

export function getProducerRoleLabel(role: ProducerRole): string {
  return PRODUCER_ROLE_OPTIONS.find(option => option.value === role)!.label;
}

export function getProducerRoleLabels(value: unknown): string[] {
  return normalizeProducerRoles(value).map(getProducerRoleLabel);
}

/** Match readable specialty words, not arbitrary raw stored JSON or account roles. */
export function findProducerRolesForQuery(query: string): ProducerRole[] {
  const words = query.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return PRODUCER_ROLE_OPTIONS.filter(option => {
    const text = `${option.label} ${option.description}`.toLowerCase();
    return words.every(word => text.includes(word));
  }).map(option => option.value);
}

export function producerRolesMatchQuery(value: unknown, query: string): boolean {
  const matches = findProducerRolesForQuery(query);
  return normalizeProducerRoles(value).some(role => matches.includes(role));
}
