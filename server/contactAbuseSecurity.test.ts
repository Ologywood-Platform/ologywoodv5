import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mail = vi.hoisted(() => vi.fn());
vi.mock('./email', () => ({ sendEmail: mail }));

import { contactRouter } from './routers/contact';
import { contactFormLimiter } from './utils/rateLimiter';

const input = { name: 'Fixture Booker', email: 'contact@example.invalid', subject: 'Booking Support' as const, message: 'A legitimate message for booking support.' };
function caller(ip = '192.0.2.1', forwarded = '198.51.100.1', socket = '203.0.113.1') {
  return contactRouter.createCaller({ user: null, req: { ip, headers: { 'x-forwarded-for': forwarded }, socket: { remoteAddress: socket } }, res: {} } as any);
}
let counter = 0;
beforeEach(() => {
  counter++;
  vi.clearAllMocks();
  mail.mockResolvedValue(true);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // Advance a full window, preserving actual production limiter behavior.
  vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000 + counter * 1_000_000);
});
afterEach(() => vi.restoreAllMocks());

describe('actual contact.submit procedure', () => {
  it('uses the trusted Express IP, not rotating spoofed forwarded prefixes', async () => {
    for (let i = 0; i < 3; i++) await caller('192.0.2.1', `198.51.100.${i}`).submit({ ...input, email: `contact${i}@example.invalid` });
    await expect(caller('192.0.2.1', '198.51.100.99').submit({ ...input, email: 'another@example.invalid' })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(mail).toHaveBeenCalledTimes(6);
    // Denied request did not consume a spoofed header bucket.
    expect(contactFormLimiter.check('ip:198.51.100.99').remaining).toBe(2);
  });

  it('falls back to the socket boundary and independently limits normalized email', async () => {
    for (let i = 0; i < 3; i++) await caller(`192.0.2.${i}`).submit({ ...input, email: '  CONTACT@example.invalid  ' });
    await expect(caller('192.0.2.99').submit(input)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(mail).toHaveBeenCalledTimes(6);
    for (let i = 0; i < 3; i++) await caller('', `198.51.100.${i}`, '203.0.113.9').submit({ ...input, email: `socket${i}@example.invalid` });
    await expect(caller('', '198.51.100.99', '203.0.113.9').submit({ ...input, email: 'socket99@example.invalid' })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
  });

  it('silently accepts a filled bounded honeypot without sending, logging its state or consuming normal quotas', async () => {
    expect(await caller().submit({ ...input, website: 'https://bot.example.invalid' })).toEqual({ success: true });
    expect(mail).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain('Honeypot');
    for (let i = 0; i < 3; i++) await caller().submit({ ...input, email: `human${i}@example.invalid` });
    expect(mail).toHaveBeenCalledTimes(6);
  });

  it('returns truthful failure and never sends a received confirmation when team delivery fails', async () => {
    mail.mockResolvedValue(false);
    await expect(caller().submit(input)).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    expect(mail).toHaveBeenCalledTimes(1);
    expect(mail.mock.calls[0][0].to).toBe('support@ologywood.com');
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toMatch(/Fixture Booker|contact@example|legitimate message/);
  });

  it('keeps confirmation best-effort when the team message was accepted and escapes displayed values', async () => {
    mail.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await caller().submit({ ...input, name: '<a href="bad">Me&You</a>', message: '<b>Message</b> & "quoted" text' })).toEqual({ success: true });
    expect(mail).toHaveBeenCalledTimes(2);
    const team = mail.mock.calls[0][0];
    expect(team.html).toContain('&lt;a href=&quot;bad&quot;&gt;Me&amp;You&lt;/a&gt;');
    expect(team.html).toContain('&lt;b&gt;Message&lt;/b&gt; &amp; &quot;quoted&quot; text');
    expect(team.html).not.toContain('<a href="bad">');
    expect(mail.mock.calls[1][0].to).toBe(input.email);
  });

  it('rejects oversized inputs before any mail', async () => {
    await expect(caller().submit({ ...input, message: 'x'.repeat(5001) })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(mail).not.toHaveBeenCalled();
  });
});
