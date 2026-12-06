import type { RequestHandler } from 'express';

/**
 * Social previews now use the same public metadata + HTML pipeline in vite.ts
 * as visitors and search engines. Never intercept Googlebot/Bingbot with a
 * reduced document. Keeping the registered middleware export avoids changing
 * startup order, while deleting duplicated pricing/slug/publication policies.
 * This also removes schema-ensure side effects from crawler GETs.
 */
export function ogTagMiddleware(): RequestHandler {
  return (_req, _res, next) => next();
}
