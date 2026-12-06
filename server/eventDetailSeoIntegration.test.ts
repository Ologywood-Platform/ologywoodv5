import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { MySqlDialect } from 'drizzle-orm/mysql-core';
import { getQueryKey } from '@trpc/react-query';
import type { DehydratedState } from '@tanstack/react-query';
import superjson from 'superjson';
import ssrConfig from '../vite.config.ssr';
import { trpc } from '../client/src/lib/trpc';
import type { PublicQuerySeed } from '../client/src/ssr/publicTypes';
import { sendPublicSeoPage } from './_core/vite';
import { resolvePublicSeo } from './services/publicSeo';
import { createPublicSeoRepository } from './services/publicSeoData';
import { getDb } from './db';

vi.mock('./db', () => ({ getDb: vi.fn() }));

const projectRoot = path.resolve(import.meta.dirname, '..');
const template = '<!doctype html><html lang="en"><head><!--app-head--></head><body><div id="root"><!--app-html--></div><script type="module" src="/src/main.tsx"></script></body></html>';
const pastEvent = {
  id: 7, artistId: 11, venueId: null, eventTitle: 'Jazz Night', eventType: 'concert',
  eventDate: new Date('2001-07-27T00:00:00Z'), eventTime: '19:00', eventEndTime: '21:00',
  location: 'Fixture Lantern Hall', capacity: 73,
  description: 'An evening of independent live music with thoughtful programming and local performers. '.repeat(3) + 'BODY_ONLY_EVENT_DESCRIPTION_END',
  coverImageUrl: null, ticketLink: null, status: 'available', isPublic: true,
  artistName: 'Fixture Artist', artistPhoto: null, artistProfileId: 11,
  artistGenre: ['Soul'], artistBio: 'Fixture-only artist biography.', artistTalentType: 'artist',
};
const cancelledEvent = { ...pastEvent, id: 8, eventTitle: 'Cancelled Jazz Night', status: 'cancelled' };
const privateEvent = { ...pastEvent, id: 9, eventTitle: 'Private Jazz Night', isPublic: false, description: 'PRIVATE_EVENT_DESCRIPTION_MUST_NOT_LEAK' };
const expectedPublicRow = (row: typeof pastEvent) => ({ ...row, artistGenre: row.artistGenre.join(', ') });

type RenderPublic = (url: string, seeds: PublicQuerySeed[]) => Promise<{ html: string; state: unknown }>;
let render: RenderPublic;
let buildDirectory: string;

// Build current source rather than trusting stale dist output or mocking App.
// Keep config aliases/plugins, but never load local dotenv files or start a server.
// Import the built entry so the renderer follows the complete bundled App graph.
beforeAll(async () => {
  buildDirectory = await mkdtemp(path.join(tmpdir(), 'ologywood-event-ssr-'));
  await symlink(path.join(projectRoot, 'node_modules'), path.join(buildDirectory, 'node_modules'), 'dir');
  await build({
    ...ssrConfig, configFile: false, envDir: false, logLevel: 'error',
    build: { ...ssrConfig.build, outDir: buildDirectory, emptyOutDir: false, copyPublicDir: false },
  });
  render = (await import(/* @vite-ignore */ pathToFileURL(path.join(buildDirectory, 'entry-server.js')).href)).render;
}, 120_000);

afterAll(async () => {
  if (buildDirectory) await rm(buildDirectory, { recursive: true, force: true });
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getDb).mockRejectedValue(new Error('Unexpected non-fixture database read'));
});

// This is an in-memory SELECT adapter, not a connection or appRouter caller.
// Exercise the actual repository's SQL public/id predicates and JS slug lookup.
function fixtureRepository() {
  const selected: Record<string, unknown>[] = [];
  const conditions: ReturnType<MySqlDialect['sqlToQuery']>[] = [];
  const select = vi.fn((columns: Record<string, unknown>) => {
    selected.push(columns);
    let rows: typeof pastEvent[] = [];
    const chain: any = {};
    chain.from = chain.leftJoin = () => chain;
    chain.where = (condition: Parameters<MySqlDialect['sqlToQuery']>[0]) => {
      const query = new MySqlDialect().sqlToQuery(condition);
      conditions.push(query);
      // Assert the SQL filter rather than baking an independent visibility policy
      // into a repository mock. No date/cancellation exclusion is permitted here.
      expect(query.sql).toContain('`events`.`isPublic` = ?');
      expect(query.sql).not.toMatch(/eventDate|status/);
      expect(query.params[0]).toBe(true);
      rows = [pastEvent, cancelledEvent, privateEvent].filter(row => row.isPublic === query.params[0]);
      if (query.sql.includes('`events`.`id` = ?')) rows = rows.filter(row => row.id === query.params[1]);
      return chain;
    };
    chain.then = (resolve: (value: typeof rows) => unknown, reject: (error: unknown) => unknown) => Promise.resolve(rows).then(resolve, reject);
    return chain;
  });
  vi.mocked(getDb).mockResolvedValue({ select } as any);
  return { repository: createPublicSeoRepository(), select, selected, conditions };
}

function delivery(repository: ReturnType<typeof createPublicSeoRepository>, seedMode: 'normal' | 'none' | 'null' = 'normal') {
  const loadRender = vi.fn(async () => render);
  const app = express();
  app.use('*', (req, res, next) => {
    sendPublicSeoPage(req, res, template, loadRender, async url => {
      const result = await resolvePublicSeo(url, repository);
      if (seedMode === 'none') result.seeds = [];
      if (seedMode === 'null') result.seeds = result.seeds.map(seed => ({ ...seed, data: null }));
      return result;
    }).catch(next);
  });
  return { app, loadRender };
}

// Isolate root from head and hydration JSON, then remove scripts before checking
// visible text: JSON-LD/metadata alone must never satisfy body-detail assertions.
function rootHtml(html: string) {
  const match = html.match(/<div id="root">([\s\S]*)<\/div><script type="module" src="\/src\/main\.tsx"><\/script>/);
  expect(match, 'delivery must retain the root mount and client entry').not.toBeNull();
  return match![1];
}
function visibleRoot(html: string) {
  return rootHtml(html).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
}
function deliveredState(html: string) {
  const matches = [...html.matchAll(/<script id="public-rq-state">window\.__PUBLIC_RQ_STATE__=([\s\S]*?);<\/script>/g)];
  expect(matches).toHaveLength(1);
  return superjson.deserialize<DehydratedState>(JSON.parse(matches[0][1]));
}
function assertPublicPage(html: string, row: typeof pastEvent, numeric: boolean, slug: string) {
  const root = rootHtml(html);
  const headings = [...root.matchAll(/<h1\b([^>]*)>([\s\S]*?)<\/h1>/g)];
  expect(headings).toHaveLength(1);
  expect(headings[0][2]).toBe(row.eventTitle);
  expect(headings[0][1]).toContain('data-slot="card-title"');
  for (const css of ['leading-none', 'font-semibold', 'text-3xl', 'mb-2']) expect(headings[0][1]).toContain(css);
  const visible = visibleRoot(html);
  for (const detail of ['Fixture Lantern Hall', 'July 27, 2001', 'BODY_ONLY_EVENT_DESCRIPTION_END', '73', 'About This Event']) expect(visible).toContain(detail);
  expect(html.slice(0, html.indexOf('</head>'))).not.toContain('July 27, 2001');
  expect(html.match(/name="description" content="([^"]*)"/)![1]).not.toContain('BODY_ONLY_EVENT_DESCRIPTION_END');
  expect(root).not.toMatch(/<!--\$[!?]-->|<div hidden id="S:|Event Not Found|Something went wrong/);
  expect(html.match(/<title>/g)).toHaveLength(1);
  expect(html.match(/rel="canonical"/g)).toHaveLength(1);
  expect(html).toContain(`rel="canonical" href="https://www.ologywood.com/events/${row.id}"`);
  expect(html).toContain('name="robots" content="index, follow"');
  expect(html).not.toContain('noindex');
  const state = deliveredState(html);
  expect(state.queries).toHaveLength(1);
  expect(state.queries[0].queryKey).toEqual(numeric
    ? getQueryKey(trpc.events.getById, { id: row.id }, 'query')
    : getQueryKey(trpc.events.getBySlug, { slug }, 'query'));
  expect(state.queries[0].state.status).toBe('success');
  expect(state.queries[0].state.data).toEqual(expectedPublicRow(row));
}

describe('EventDetail actual App renderer → sendPublicSeoPage (offline fixtures)', () => {
  it.each([
    ['/events/7', true, 'jazz-night', 'Mozilla/5.0'],
    ['/events/jazz-night', false, 'jazz-night', 'Mozilla/5.0'],
    ['/events/7', true, 'jazz-night', 'Googlebot'],
    ['/events/jazz-night', false, 'jazz-night', 'Googlebot'],
  ] as const)('retains past public event H1, body details and exact query seed for %s (%s, %s, %s)', async (url, numeric, slug, ua) => {
    const fixture = fixtureRepository();
    const { app, loadRender } = delivery(fixture.repository);
    // The actual renderer may not perform even a local fetch; Supertest alone
    // uses the permitted localhost HTTP transport for fixture delivery.
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => { throw new Error('Renderer network forbidden'); });
    try {
      const res = await request(app).get(url).set('User-Agent', ua);
      expect(res.status).toBe(200);
      assertPublicPage(res.text, pastEvent, numeric, slug);
      expect(loadRender).toHaveBeenCalledTimes(1);
      expect(fixture.select).toHaveBeenCalledTimes(1);
      expect(res.headers['cache-control']).toContain('private');
      expect(res.headers['x-robots-tag']).toBeUndefined();
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });

  it.each(['/events/8', '/events/cancelled-jazz-night'])('keeps public cancelled detail 200 with EventCancelled for %s', async url => {
    const fixture = fixtureRepository();
    const res = await request(delivery(fixture.repository).app).get(url);
    expect(res.status).toBe(200);
    assertPublicPage(res.text, cancelledEvent, url === '/events/8', 'cancelled-jazz-night');
    const jsonLd = [...res.text.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map(match => JSON.parse(match[1]));
    // JsonLd.tsx injects schema in a client effect; SSR schema belongs to the server head.
    expect(jsonLd).toHaveLength(1);
    const events = jsonLd.flatMap(value => Array.isArray(value) ? value : [value]).filter(value => value['@type'] === 'Event');
    expect(events).toHaveLength(1);
    for (const event of events) expect(event.eventStatus).toBe('https://schema.org/EventCancelled');
  });

  it.each(['/events/9', '/events/private-jazz-night', '/events/999', '/events/missing-jazz-night'])('returns real 404/noindex without a private or missing seed for %s', async url => {
    const fixture = fixtureRepository();
    const { app, loadRender } = delivery(fixture.repository);
    const res = await request(app).get(url);
    expect(res.status).toBe(404);
    expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(res.text).toContain('name="robots" content="noindex, nofollow"');
    expect(visibleRoot(res.text)).toContain('Page not found');
    expect(res.text).not.toMatch(/public-rq-state|Private Jazz Night|PRIVATE_EVENT_DESCRIPTION_MUST_NOT_LEAK|rel="canonical"/);
    expect(loadRender).not.toHaveBeenCalled();
    expect(fixture.select).toHaveBeenCalledTimes(1);
  });

  it.each(['/events/7', '/events/jazz-night'])('keeps a source failure retryable 503, not a cached missing page for %s', async url => {
    vi.mocked(getDb).mockRejectedValue(new Error('Fixture source failure'));
    const { app, loadRender } = delivery(createPublicSeoRepository());
    const res = await request(app).get(url);
    expect(res.status).toBe(503);
    expect(res.headers['retry-after']).toBe('60');
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.headers['x-robots-tag']).toBeUndefined();
    expect(res.text).not.toMatch(/noindex|public-rq-state|Page not found/);
    expect(rootHtml(res.text)).toBe('');
    expect(res.text).toContain('/src/main.tsx');
    expect(loadRender).not.toHaveBeenCalled();
  });

  it.each(['none', 'null'] as const)('still clears actual renderer %s-seed loading/not-found fallback HTML and state', async seedMode => {
    const fixture = fixtureRepository();
    const direct = await render('/events/7', seedMode === 'none' ? [] : [{ procedure: ['events', 'getById'], input: { id: 7 }, data: null }]);
    expect(direct.html).not.toMatch(/<h1\b/);
    expect(direct.html).toContain(seedMode === 'none' ? 'animate-spin' : 'Event Not Found');
    const { app, loadRender } = delivery(fixture.repository, seedMode);
    const res = await request(app).get('/events/7');
    expect(res.status).toBe(200);
    expect(rootHtml(res.text)).toBe('');
    expect(res.text).not.toContain('public-rq-state');
    expect(res.text).toContain('Jazz Night | Ologywood Events');
    expect(res.text).toContain('/src/main.tsx');
    expect(loadRender).toHaveBeenCalledTimes(1);
  });
});
