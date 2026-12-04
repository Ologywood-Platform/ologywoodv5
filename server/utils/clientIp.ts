import type { Request } from 'express';

/** Use Express's configured proxy boundary, never a caller-supplied header prefix. */
export function getRequestClientIp(req?: Pick<Request, 'ip' | 'socket'>): string {
  return req?.ip || req?.socket?.remoteAddress || 'unknown';
}
