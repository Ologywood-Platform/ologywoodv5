import express from 'express';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import { vi } from 'vitest';
import { resolvePublicSeo } from '../services/publicSeo';
import type { PublicSeoRepository } from '../services/publicSeoData';
import { composePublicSeoHtml } from '../services/publicSeoHtml';
import { sendPublicSeoPage } from '../_core/vite';

export const seoTemplate = readFileSync(new URL('../../client/index.html', import.meta.url), 'utf8');
export function seoRepository(overrides: Partial<PublicSeoRepository> & Record<string, unknown> = {}): PublicSeoRepository {
  return {
    artists: vi.fn().mockResolvedValue([]), venues: vi.fn().mockResolvedValue([]),
    artist: vi.fn().mockResolvedValue(null), venue: vi.fn().mockResolvedValue(null),
    blog: vi.fn().mockResolvedValue(null), blogs: vi.fn().mockResolvedValue({ posts: [], total: 0 }),
    merch: vi.fn().mockResolvedValue(null), music: vi.fn().mockResolvedValue(null),
    event: vi.fn().mockResolvedValue(null), video: vi.fn().mockResolvedValue(null), live: vi.fn().mockResolvedValue(null),
    sandbox: vi.fn().mockResolvedValue(null), ...overrides,
  } as PublicSeoRepository;
}
export async function seoHtml(url: string, repository = seoRepository()) {
  const result = await resolvePublicSeo(url, repository);
  return { ...result, html: composePublicSeoHtml(seoTemplate, result.head) };
}
export function seoApp(repository = seoRepository()) {
  const app = express();
  app.use('*', (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    return sendPublicSeoPage(req, res, seoTemplate,
      async () => async () => ({ html: '<main><h1>Fixture public content</h1></main>', state: { queries: [] } }),
      url => resolvePublicSeo(url, repository));
  });
  app.use((_req, res) => res.status(200).send('normal app route'));
  return app;
}
export function seoRequest(url: string, repository = seoRepository(), ua = 'facebookexternalhit/1.1', method = 'GET') {
  const client = request(seoApp(repository));
  const pending = method === 'HEAD' ? client.head(url) : method === 'POST' ? client.post(url) : client.get(url);
  return pending.set('User-Agent', ua).set('Host', 'attacker.invalid').set('X-Forwarded-Host', 'preview.manus.space');
}
export function htmlMeta(html: string, name: string): string | undefined {
  return [...html.matchAll(/<meta\s+(?:name|property)="([^"]+)"\s+content="([^"]*)"/g)].find(match => match[1] === name)?.[2];
}
