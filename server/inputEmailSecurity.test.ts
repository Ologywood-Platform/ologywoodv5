import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Fixture configuration only. The controlled runner strips all inherited credentials.
vi.mock('./_core/env', () => ({ ENV: {
  sendgridApiKey: 'fixture-key-not-a-credential', sendgridFromEmail: 'sender@example.invalid',
  baseUrl: 'https://booking.example.invalid',
} }));

import { sendEmail, sendClientBookingConfirmationEmail, sendClientBookingNotificationToArtist } from './email';
import { emailTransportTimeoutMs } from './utils/emailInputSafety';

let provider: ReturnType<typeof vi.fn>;
let logs: Array<ReturnType<typeof vi.spyOn>>;

beforeEach(() => {
  provider = vi.fn().mockResolvedValue({ ok: true, status: 202 });
  vi.stubGlobal('fetch', provider);
  logs = [vi.spyOn(console, 'log').mockImplementation(() => {}), vi.spyOn(console, 'error').mockImplementation(() => {})];
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
function sent() { return JSON.parse(provider.mock.calls[0][1].body); }
function logText() { return logs.flatMap(log => log.mock.calls).map(call => JSON.stringify(call)).join('\n'); }

const markup = '<a href="https://deceptive.invalid">A&B\'s</a>';
const escaped = '&lt;a href=&quot;https://deceptive.invalid&quot;&gt;A&amp;B&#39;s&lt;/a&gt;';
const details = {
  clientEmail: 'booker@example.invalid', clientName: `Client ${markup}`,
  artistName: `Artist ${markup}`, artistId: 41, bookingId: 912,
  eventType: `other ${markup}`, eventDate: `Date ${markup}`, eventTime: `Time ${markup}`,
  venueName: `Venue ${markup}`, venueAddress: `Address ${markup}`, totalFee: 1234,
  eventDetails: `Details ${markup}`,
};

describe('actual mail transport safety', () => {
  it('neutralizes interior controls before provider dispatch and never logs raw envelope/content', async () => {
    const secretSubject = 'PrivateName\r\nBcc: hidden\u0000\u0009\u007f\u0085\u2028\u2029done';
    expect(await sendEmail({ to: 'private-recipient@example.invalid', subject: secretSubject, html: '<p>private body</p>' })).toBe(true);
    expect(sent().subject).toBe('PrivateName Bcc: hidden done');
    expect(sent().subject).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/);
    expect(provider.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(logText()).not.toMatch(/PrivateName|private-recipient|hidden|private body|fixture-key/);
    expect(logText()).toContain('accepted');
  });

  it('bounds timeout options including nonfinite and disabling values', () => {
    for (const value of [undefined, NaN, Infinity, 0, -1]) expect(emailTransportTimeoutMs(value)).toBe(10_000);
    expect(emailTransportTimeoutMs(8_000)).toBe(8_000);
    expect(emailTransportTimeoutMs(90_000)).toBe(30_000);
    expect(emailTransportTimeoutMs(0.1)).toBe(1);
  });

  it('aborts a stalled provider and preserves the boolean failure API', async () => {
    provider.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('private-recipient secret provider error')), { once: true });
    }));
    expect(await sendEmail({ to: 'private-recipient@example.invalid', subject: 'PrivateName', html: '' }, { timeoutMs: 15 })).toBe(false);
    expect(provider.mock.calls[0][1].signal.aborted).toBe(true);
    expect(logText()).toContain('timed out');
    expect(logText()).not.toMatch(/private-recipient|PrivateName|secret provider/);
  });

  it('does not read/log rejected provider bodies or leak exception details', async () => {
    const text = vi.fn().mockResolvedValue('secret echoed recipient and provider credentials');
    provider.mockResolvedValue({ ok: false, status: 429, text });
    expect(await sendEmail({ to: 'private-recipient@example.invalid', subject: 'PrivateName', html: '' })).toBe(false);
    expect(text).not.toHaveBeenCalled();
    expect(logText()).toContain('429');
    expect(logText()).not.toMatch(/secret|private-recipient|PrivateName/);
    provider.mockRejectedValue(new Error('secret token private-recipient@example.invalid'));
    expect(await sendEmail({ to: 'private-recipient@example.invalid', subject: 'PrivateName', html: '' })).toBe(false);
    expect(logText()).not.toMatch(/secret|private-recipient|PrivateName/);
  });

  it('preserves approved one-click unsubscribe headers', async () => {
    const url = 'https://booking.example.invalid/api/email/unsubscribe?fanToken=fixture';
    expect(await sendEmail({ to: 'a@example.invalid', subject: 'OK', html: '' }, { timeoutMs: 8000, unsubscribeUrl: url, oneClickUnsubscribe: true })).toBe(true);
    expect(sent().headers).toEqual({ 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
  });
});

describe('actual booking mail HTML renderers', () => {
  it.each(['client', 'artist'] as const)('escapes every untrusted display field in %s mail while keeping layout and links', async variant => {
    const result = variant === 'client'
      ? await sendClientBookingConfirmationEmail(details)
      : await sendClientBookingNotificationToArtist({ ...details, artistEmail: 'artist@example.invalid' });
    expect(result).toBe(true);
    const html = sent().content[0].value as string;
    const fields = ['Client', 'Artist', 'Date', 'Time', 'Venue', 'Address', 'Details'];
    for (const field of fields) expect(html).toContain(`${field} ${escaped}`);
    expect(html).toContain('Other &lt;A Href=&quot;Https://Deceptive.Invalid&quot;&gt;A&amp;B&#39;S&lt;/A&gt;');
    expect(html).not.toContain(markup);
    expect(html).not.toContain('href="https://deceptive.invalid"');
    expect(html).toContain('#912');
    expect(html).toContain('$1,234');
    expect(html).toContain('<table');
    expect(html).toContain(variant === 'client' ? 'https://booking.example.invalid/my-bookings' : 'https://booking.example.invalid/dashboard');
    expect(html).toContain('https://booking.example.invalid/unsubscribe?email=');
    expect(html).toContain('&amp;type=booking');
  });

  it('escapes the artist notice client email and optional field branches', async () => {
    await sendClientBookingNotificationToArtist({ ...details, artistEmail: 'artist@example.invalid', clientEmail: markup, eventTime: undefined, venueAddress: undefined, eventDetails: undefined, totalFee: undefined });
    const html = sent().content[0].value as string;
    expect(html).toContain(escaped);
    expect(html).not.toContain(markup);
    expect(html).not.toContain('Offered Fee');
    expect(html).not.toContain('Details &lt;');
  });
});
