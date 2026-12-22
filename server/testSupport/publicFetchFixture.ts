import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import { vi } from 'vitest';

export type ResourceFixture = {
  status?: number;
  headers?: Record<string, string>;
  chunks?: Buffer[];
  hang?: boolean;
  hangBody?: boolean;
  delayMs?: number;
  aborted?: boolean;
};

/** No fixture makes a connection. Local Supertest listeners are passed through. */
export function publicFetchTransportFixture() {
  const fixtures = new Map<string, ResourceFixture>();
  const calls: Array<{ url: URL; options: any; request: any; response?: any }> = [];
  const install = (transport: typeof http | typeof https) => {
    const original = transport.request;
    vi.spyOn(transport, 'request').mockImplementation(((url: any, options: any, callback: any) => {
      if (!(url instanceof URL)) return (original as any)(url, options, callback);
      if (['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('Fixture refuses a private-target request');
      const resource = fixtures.get(url.href);
      if (!resource) throw new Error('Unexpected public fetch fixture URL');
      const req = new EventEmitter() as any;
      req.destroy = vi.fn();
      const call = { url, options, request: req, response: undefined as any };
      calls.push(call);
      req.end = vi.fn(() => {
        if (resource.hang) return;
        setTimeout(() => {
          if (req.destroy.mock.calls.length) return;
          const res = new EventEmitter() as any;
          res.headers = resource.headers || {};
          res.statusCode = resource.status ?? 200;
          res.complete = false;
          res.destroy = vi.fn();
          call.response = res;
          callback(res);
          for (const chunk of resource.chunks || []) {
            if (res.destroy.mock.calls.length) break;
            res.emit('data', chunk);
          }
          if (res.destroy.mock.calls.length) return;
          if (resource.hangBody) return;
          if (resource.aborted) { res.emit('aborted'); return; }
          res.complete = true;
          res.emit('end');
        }, resource.delayMs || 0);
      });
      return req;
    }) as any);
  };
  install(http);
  install(https);
  return { fixtures, calls };
}
