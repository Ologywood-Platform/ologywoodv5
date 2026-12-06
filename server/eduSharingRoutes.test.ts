import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { readFileSync } from 'node:fs';
const { getDb } = vi.hoisted(() => ({ getDb: vi.fn(async () => { throw new Error('EDU sharing must not read the database'); }) }));
vi.mock('./db', () => ({ getDb }));
import ogPageRoutes from './routes/ogPage';
import { seoRepository, seoRequest } from './testSupport/seoPipeline';
import { EDU_SHARE_TITLE, EDU_SHARE_URL, EDU_SHARE_IMAGE } from '../shared/eduShare';
import { SEO_HOME_TITLE } from '../shared/seo';

describe('EDU social sharing public HTTP routes', () => {
  it.each(['facebookexternalhit/1.1', 'Facebot', 'LinkedInBot/1.0', 'Twitterbot/1.0', 'WhatsApp/2.0', 'Slackbot-LinkExpanding', 'iMessageLinkPreview'])('returns EDU metadata for %s without storage or Host trust', async ua => {
    const result = await seoRequest('/edu?campaign=school', seoRepository(), ua);
    expect(result.status).toBe(200); expect(result.text).toContain(EDU_SHARE_TITLE);
    expect(result.text).toContain(`property="og:url" content="${EDU_SHARE_URL}"`);
    expect(result.text).toContain(`property="og:image" content="${EDU_SHARE_IMAGE}"`);
    expect(result.text).not.toContain('attacker.invalid'); expect(getDb).not.toHaveBeenCalled();
  });
  it('covers trailing slash and HEAD without leaking a response body', async () => {
    expect((await seoRequest('/edu/', seoRepository(), 'LinkedInBot')).text).toContain(EDU_SHARE_TITLE);
    const head = await seoRequest('/edu', seoRepository(), 'LinkedInBot', 'HEAD');
    expect(head.status).toBe(200); expect(head.text || '').toBe(''); expect(head.headers['content-type']).toContain('text/html');
  });
  it.each(['/edu/apply?path=school', '/edu/verify', '/admin/edu'])('does not treat %s as the public EDU landing page', async path => {
    const repo = seoRepository();
    const response = await seoRequest(path, repo);
    expect(response.text).not.toContain(`property="og:url" content="${EDU_SHARE_URL}"`);
    if (path !== '/edu/apply?path=school') expect(response.headers['x-robots-tag']).toContain('noindex');
    for (const method of Object.values(repo)) expect(method).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
  });
  it('does not intercept mutation methods and gives normal browsers the same public metadata', async () => {
    expect((await seoRequest('/edu', seoRepository(), 'Facebookexternalhit', 'POST')).text).toBe('normal app route');
    const human = await seoRequest('/edu', seoRepository(), 'Mozilla/5.0');
    const bot = await seoRequest('/edu', seoRepository(), 'Facebookexternalhit');
    expect(human.text).toBe(bot.text);
  });
  it('exposes a DB-independent API share fallback and redirects human readers to EDU, never home', async () => {
    const app = express(); app.use('/api/og-page', ogPageRoutes);
    const result = await request(app).get('/api/og-page/edu');
    expect(result.status).toBe(200); expect(result.text).toContain(EDU_SHARE_TITLE);
    expect(result.text).toContain(`window.location.replace("${EDU_SHARE_URL}")`);
    expect(result.text).toContain(`href="${EDU_SHARE_URL}"`); expect(result.headers['cache-control']).toContain('no-store');
    expect(getDb).not.toHaveBeenCalled();
  });
  it('uses the common SSR composition in development and production without replacing homepage metadata', async () => {
    const source = readFileSync('server/_core/vite.ts', 'utf8');
    expect(source.match(/await sendPublicSeoPage\(/g)).toHaveLength(2);
    expect(readFileSync('package.json', 'utf8')).not.toContain('tsx scripts/buildEduShareShell.ts');
    expect(readFileSync('client/src/pages/Edu.tsx', 'utf8')).toContain('canonical: EDU_SHARE_URL');
    expect((await seoRequest('/', seoRepository())).text).toContain(SEO_HOME_TITLE.replace('&', '&amp;'));
  });
});
