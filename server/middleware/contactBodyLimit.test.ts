import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { contactBodyLimit } from './contactBodyLimit';

function app() {
  const server = express();
  server.use('/api/trpc', contactBodyLimit);
  server.use(express.json({ limit: '50mb' }));
  server.use(express.urlencoded({ limit: '50mb', extended: true }));
  server.use((_req, res) => res.json({ reached: true }));
  return server;
}

describe('contact-specific body parsing', () => {
  it('accepts the maximum message Unicode content with normal JSON overhead', async () => {
    const response = await request(app()).post('/api/trpc/contact.submit').send({ name: 'Creator', email: 'creator@example.test', message: '🎵'.repeat(5000) });
    expect(response.status).toBe(200);
  });
  it.each(['/api/trpc/contact.submit', '/api/trpc/auth.me,contact.submit?batch=1', '/api/trpc/contact%2Esubmit'])('rejects oversized contact JSON before reaching the handler: %s', async path => {
    const response = await request(app()).post(path).send({ message: 'x'.repeat(70000) });
    expect(response.status).toBe(413);
    expect(response.body.error.json.data.code).toBe('PAYLOAD_TOO_LARGE');
    expect(response.text).not.toContain('xxxx');
    expect(response.body.reached).toBeUndefined();
  });
  it('limits the inflated body rather than accepting a small compressed bomb', async () => {
    const body = gzipSync(Buffer.from(JSON.stringify({ message: 'x'.repeat(70000) })));
    const response = await request(app()).post('/api/trpc/contact.submit').set('Content-Type', 'application/json').set('Content-Encoding', 'gzip').send(body);
    expect([400, 413]).toContain(response.status);
    expect(response.body.reached).toBeUndefined();
  });
  it('rejects oversized form input without falling through to the large parser', async () => {
    const response = await request(app()).post('/api/trpc/contact.submit').type('form').send({ message: 'x'.repeat(70000) });
    expect(response.status).toBe(413);
  });
  it('preserves the existing larger allowance for unrelated upload operations', async () => {
    const response = await request(app()).post('/api/trpc/auth.uploadCustomAvatar').send({ fileData: 'x'.repeat(70000) });
    expect(response.status).toBe(200);
  });
  it('returns a safe parse error instead of reflecting invalid JSON', async () => {
    const response = await request(app()).post('/api/trpc/contact.submit').type('json').send('{sensitive-invalid-body');
    expect(response.status).toBe(400);
    expect(response.text).not.toContain('sensitive-invalid-body');
  });
  it('is wired before global JSON and after Stripe raw handling in the actual entrypoint', () => {
    const source = readFileSync(new URL('../_core/index.ts', import.meta.url), 'utf8');
    expect(source.indexOf("app.use('/api/trpc', contactBodyLimit)")).toBeLessThan(source.indexOf('app.use(express.json({ limit: "50mb" }))'));
    expect(source.indexOf("app.post('/api/stripe/webhook'")).toBeLessThan(source.indexOf("app.use('/api/trpc', contactBodyLimit)"));
  });
});
