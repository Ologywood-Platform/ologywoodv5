import { describe, expect, it } from 'vitest';
import { PRODUCER_ROLE_VALUES, normalizeProducerRoles, getProducerRoleLabels, isProducerRole, findProducerRolesForQuery, producerRolesMatchQuery } from '../shared/producerRoles';

describe('producer specialties are bounded public metadata', () => {
  it('normalizes multi-specialty JSON and deduplicates in canonical order', () => {
    expect(normalizeProducerRoles('["film_tv_producer","music_producer","music_producer"]')).toEqual(['music_producer', 'film_tv_producer']);
    expect(normalizeProducerRoles([...PRODUCER_ROLE_VALUES])).toEqual([...PRODUCER_ROLE_VALUES]);
  });
  it.each([null, undefined, '', 'garbage', '{}', '"music_producer"', true, 1, {}, ['admin', '<script>', 'producer']])('does not invent producer roles from invalid/legacy input %s', value => {
    expect(normalizeProducerRoles(value)).toEqual([]);
  });
  it('excludes unknown values rather than exposing them as profile labels', () => {
    expect(getProducerRoleLabels(['music_producer', 'admin', 'film_tv_producer'])).toEqual(['Music Producer', 'Film/TV Producer']);
    expect(isProducerRole('music_producer')).toBe(true);
    expect(isProducerRole('admin')).toBe(false);
    expect(isProducerRole('__proto__')).toBe(false);
  });
  it.each([
    ['producer', [...PRODUCER_ROLE_VALUES]],
    ['music producer', ['music_producer']],
    ['film producer', ['film_tv_producer']],
    ['TV producer', ['film_tv_producer']],
    ['video producer', ['video_content_producer']],
    ['music production', ['music_producer']],
    ['', []],
    ['admin', []],
  ])('matches human-readable search %s', (query, roles) => {
    expect(findProducerRolesForQuery(query)).toEqual(roles);
  });
  it('matches a producer with multiple specialties without matching missing legacy roles', () => {
    expect(producerRolesMatchQuery(['music_producer', 'film_tv_producer'], 'film producer')).toBe(true);
    expect(producerRolesMatchQuery(['music_producer'], 'film producer')).toBe(false);
    expect(producerRolesMatchQuery(null, 'producer')).toBe(false);
  });
});
