import express, { type Express, type Request, type Response } from 'express';
import fs from 'node:fs';
import { type Server } from 'node:http';
import { nanoid } from 'nanoid';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import viteConfig from '../../vite.config';
import { resolvePublicSeo } from '../services/publicSeo';
import { composePublicSeoHtml, escapeSeoHtml } from '../services/publicSeoHtml';
import type { PublicQuerySeed } from '../../client/src/ssr/publicTypes';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
type RenderPublic = (url: string, seeds: PublicQuerySeed[]) => Promise<{ html: string; state: unknown }>;

export const SPA_SHELL_CACHE_CONTROL = 'private, no-cache, no-store, must-revalidate';
export function getStaticAssetCacheControl(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, '/');
  if (/\/assets\/[^/]+[-.][a-z0-9_-]{6,}\.[^/]+$/i.test(normalized)) return 'public, max-age=31536000, immutable';
  if (/(^|\/)(index\.html|manifest\.json|sw\.js)$/.test(normalized)) return 'no-cache, no-store, must-revalidate';
  return null;
}

/** Static aliases redirect before index/static handling; never trust Host. */
export function publicSeoAlias(req: Request, res: Response, next: () => void) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const url = new URL(req.originalUrl, 'http://localhost');
  const aliases: Record<string, string> = { '/index.html': '/', '/home': '/', '/privacy': '/privacy-policy', '/terms': '/terms-of-service' };
  const to = aliases[url.pathname];
  if (to) return res.redirect(301, to + url.search);
  if (/^\/venues\/[^/]+$/.test(url.pathname)) return res.redirect(301, url.pathname.replace(/^\/venues\//, '/venue/') + url.search);
  return next();
}

/** Exported for bounded fixture-backed HTTP tests. No UA/content distinction. */
export async function sendPublicSeoPage(req: Request, res: Response, template: string, loadRender: () => Promise<RenderPublic>, resolve = resolvePublicSeo) {
  const url = req.originalUrl;
  const result = await resolve(url);
  let html = '';
  let state: unknown;
  if (result.render && result.status === 200) {
    try {
      const render = await loadRender();
      ({ html, state } = await render(url, result.seeds));
      // Error boundaries can swallow render errors without onError. Do not
      // label an error screen/loading-only response as successful public SSR.
      // Existing public pages use div roots; an actual H1 distinguishes their
      // content from the header/footer-only route loader. Resolved stream output
      // may still contain an earlier skeleton segment, so do not reject by its
      // mere presence when substantive content is present too.
      if (!/<h1\b/i.test(html) || /Something went wrong/.test(html)) throw new Error('Public SSR returned a fallback');
    } catch (error) {
      console.error('[SSR] Public render failed, serving working client shell:', error instanceof Error ? error.message : 'UnknownError');
      html = ''; state = undefined;
    }
  }
  if (result.status === 404) {
    html = `<main class="container py-16"><h1>Page not found</h1><p>This page is not available.</p><a href="/browse">Discover talent</a> · <a href="/venues">Browse venues</a> · <a href="/">Home</a></main>`;
    // 404 is deliberately not hydrated; main.tsx replaces it with the normal
    // App NotFound tree while preserving the HTTP/robots response policy.
  }
  res.status(result.status).set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': SPA_SHELL_CACHE_CONTROL });
  if (result.head.noindex) res.set('X-Robots-Tag', 'noindex, nofollow');
  if (result.status === 503) res.set('Retry-After', '60');
  return res.send(composePublicSeoHtml(template, result.head, html, state));
}

export async function setupVite(app: Express, server: Server) {
  const vite = await createViteServer({ ...viteConfig, configFile: false, server: { middlewareMode: true, hmr: { server }, allowedHosts: true }, appType: 'custom' });
  app.use(publicSeoAlias);
  app.use(vite.middlewares);
  app.use('*', async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    try {
      let template = await fs.promises.readFile(path.resolve(import.meta.dirname, '../../client/index.html'), 'utf8');
      template = template.replace('src="/src/main.tsx"', () => `src="/src/main.tsx?v=${nanoid()}"`);
      template = await vite.transformIndexHtml(req.originalUrl, template);
      template = template.replace('</head>', () => '<link rel="stylesheet" href="/src/index.css?direct" data-ssr-dev-css /></head>');
      await sendPublicSeoPage(req, res, template, async () => (await vite.ssrLoadModule('/src/entry-server.tsx')).render);
    } catch (error) { vite.ssrFixStacktrace(error as Error); next(error); }
  });
}

export function serveStatic(app: Express) {
  const distPath = path.join(__dirname, 'public');
  const templatePath = path.join(distPath, 'index.html');
  const entryPath = path.join(__dirname, 'server-ssr', 'entry-server.js');
  app.use(publicSeoAlias);
  // SSR owns root/index HTML. redirect:false prevents /assets <-> /assets/ loops.
  app.use(express.static(distPath, { index: false, redirect: false, maxAge: 0, setHeaders(res, filePath) {
    const control = getStaticAssetCacheControl(filePath);
    if (control) res.setHeader('Cache-Control', control);
  } }));
  app.use('*', async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const pathname = new URL(req.originalUrl, 'http://localhost').pathname;
    if (/\.(?:js|css|json|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|map|xml|txt)$/i.test(pathname)) return res.status(404).set('X-Robots-Tag', 'noindex').send('Not Found');
    try {
      const template = await fs.promises.readFile(templatePath, 'utf8');
      await sendPublicSeoPage(req, res, template, async () => (await import(entryPath)).render);
    } catch (error) {
      console.error('[SSR] HTML template unavailable:', error instanceof Error ? error.name : 'UnknownError');
      return res.status(503).set({ 'Cache-Control': SPA_SHELL_CACHE_CONTROL, 'Retry-After': '60' }).type('html').send(`<!doctype html><html lang="en"><head><title>OlogyWood — temporarily unavailable</title></head><body><h1>Temporarily unavailable</h1><p>${escapeSeoHtml('Please try again shortly.')}</p></body></html>`);
    }
  });
}
