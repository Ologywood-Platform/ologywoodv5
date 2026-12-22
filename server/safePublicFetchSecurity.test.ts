import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const dns = vi.hoisted(() => ({ resolve4: vi.fn(), resolve6: vi.fn() }));
vi.mock('node:dns/promises', () => dns);
import { isPublicInternetAddress, safePublicFetch, validatePublicHttpUrl } from './services/safePublicFetch';
import { publicFetchTransportFixture } from './testSupport/publicFetchFixture';

let wire: ReturnType<typeof publicFetchTransportFixture>;
const source = 'https://calendar.example.test/events.ics?token=fixture';
const limits = { maxBytes: 100, timeoutMs: 1000 };
beforeEach(() => {
  vi.clearAllMocks();
  dns.resolve4.mockResolvedValue(['93.184.216.34']);
  dns.resolve6.mockResolvedValue(['2606:4700:4700::1111']);
  wire = publicFetchTransportFixture();
  wire.fixtures.set(source, { chunks: [Buffer.from('hello'), Buffer.from(' world')] });
});
afterEach(() => vi.restoreAllMocks());

describe('public address classification', () => {
  it.each([
    '0.0.0.0', '0.1.2.3', '10.1.2.3', '100.64.1.1', '100.127.255.255', '127.0.0.1',
    '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.9', '192.0.2.1',
    '192.88.99.1', '192.168.0.1', '198.18.0.1', '198.19.255.255', '198.51.100.1',
    '203.0.113.1', '224.0.0.1', '239.255.255.255', '240.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:8.8.8.8',
    '64:ff9b::a00:1', '64:ff9b:1::1', '100::1', 'fc00::1', 'fd12::1', 'fe80::1',
    'ff02::1', '2001::1', '2001:2::1', '2001:10::1', '2001:20::1', '2001:db8::1',
    '2002:7f00:1::', '3fff::1', '3fff:fff::1', 'fe80::1%eth0', 'not-an-address',
  ])('rejects private, special or reserved address %s', address => expect(isPublicInternetAddress(address)).toBe(false));
  it.each(['1.1.1.1', '8.8.8.8', '93.184.216.34', '100.128.0.1', '172.15.255.255', '172.32.0.1', '2606:4700:4700::1111', '2001:4860:4860::8888'])('accepts global unicast %s', address => expect(isPublicInternetAddress(address)).toBe(true));
});

describe('public URL policy and pinned streamed reader', () => {
  it.each([
    'file:///etc/passwd', 'ftp://calendar.example.test/a', 'data:text/plain,fixture',
    'https://alice:password@calendar.example.test/a', 'http://alice@calendar.example.test/a',
    'http://localhost/', 'http://localhost./', 'http://sub.localhost/', 'http://server.local/',
    'http://server.internal/', 'http://router.home.arpa/', 'http://127.1/', 'http://2130706433/',
    'http://0x7f000001/', 'http://[::1]/', 'http://[::ffff:7f00:1]/',
    'https://calendar.example.test/\nheader', 'https://calendar.example.test\\@public.example/a',
  ])('refuses unsafe URL before DNS/network: %s', async url => {
    expect(() => validatePublicHttpUrl(url)).toThrow();
    expect(dns.resolve4).not.toHaveBeenCalled();
    expect(wire.calls).toHaveLength(0);
  });

  it('resolves both families, pins one validated IP, preserves hostname/TLS, and sends no ambient credentials', async () => {
    const result = await safePublicFetch(source, { ...limits, accept: 'text/calendar' });
    expect(result.body.toString()).toBe('hello world');
    expect(dns.resolve4).toHaveBeenCalledWith('calendar.example.test');
    expect(dns.resolve6).toHaveBeenCalledWith('calendar.example.test');
    expect(wire.calls).toHaveLength(1);
    const call = wire.calls[0];
    expect(call.url.hostname).toBe('calendar.example.test');
    expect(call.options).toMatchObject({ agent: false, rejectUnauthorized: true, family: 4, method: 'GET' });
    expect(Object.keys(call.options.headers).sort()).toEqual(['Accept', 'Accept-Encoding', 'User-Agent'].sort());
    const callback = vi.fn();
    // A rebinding answer is not consulted by the connection's pinned lookup.
    dns.resolve4.mockResolvedValue(['127.0.0.1']);
    call.options.lookup('calendar.example.test', {}, callback);
    expect(callback).toHaveBeenCalledWith(null, '93.184.216.34', 4);
    expect(dns.resolve4).toHaveBeenCalledTimes(1);
  });

  it.each([
    { a: ['93.184.216.34', '10.0.0.1'], aaaa: ['2606:4700::1'] },
    { a: ['93.184.216.34'], aaaa: ['::1'] },
    { a: ['93.184.216.34'], aaaa: ['2606:4700::1', 'fc00::1'] },
    { a: ['93.184.216.34'], aaaa: ['::ffff:127.0.0.1'] },
    { a: ['not-an-address'], aaaa: [] },
  ])('rejects if ANY A or AAAA is unsafe: %j', async ({ a, aaaa }) => {
    dns.resolve4.mockResolvedValue(a); dns.resolve6.mockResolvedValue(aaaa);
    await expect(safePublicFetch(source, limits)).rejects.toMatchObject({ code: 'PRIVATE_DESTINATION' });
    expect(wire.calls).toHaveLength(0);
  });

  it('allows AAAA-only public destinations, pins IPv6 and treats ENODATA as absence', async () => {
    dns.resolve4.mockRejectedValue(Object.assign(new Error('empty'), { code: 'ENODATA' }));
    await safePublicFetch(source, limits);
    const callback = vi.fn();
    wire.calls[0].options.lookup('calendar.example.test', {}, callback);
    expect(callback).toHaveBeenCalledWith(null, '2606:4700:4700::1111', 6);
  });

  it.each(['ETIMEOUT', 'ESERVFAIL', 'ECONNREFUSED'])('fails closed when either DNS family fails with %s', async code => {
    dns.resolve6.mockRejectedValue(Object.assign(new Error('failure'), { code }));
    await expect(safePublicFetch(source, limits)).rejects.toMatchObject({ code: 'DNS_FAILURE' });
    expect(wire.calls).toHaveLength(0);
  });

  it('fails closed on no DNS addresses', async () => {
    dns.resolve4.mockResolvedValue([]); dns.resolve6.mockResolvedValue([]);
    await expect(safePublicFetch(source, limits)).rejects.toMatchObject({ code: 'DNS_FAILURE' });
  });

  it('supports validated public IP literals without DNS or implicit second lookups', async () => {
    const url = 'http://8.8.8.8/calendar';
    wire.fixtures.set(url, { chunks: [Buffer.from('ok')] });
    await expect(safePublicFetch(url, limits)).resolves.toMatchObject({ statusCode: 200 });
    expect(dns.resolve4).not.toHaveBeenCalled();
    expect(dns.resolve6).not.toHaveBeenCalled();
    expect(wire.calls[0].options.headers.Authorization).toBeUndefined();
  });

  it.each([301, 302, 303, 307, 308])('rejects redirect %i without following or resolving Location', async status => {
    wire.fixtures.set(source, { status, headers: { location: 'http://127.0.0.1/private' } });
    await expect(safePublicFetch(source, limits)).rejects.toMatchObject({ code: 'REDIRECT' });
    expect(wire.calls).toHaveLength(1);
    expect(dns.resolve4).toHaveBeenCalledTimes(1);
    expect(wire.calls[0].response.destroy).toHaveBeenCalled();
  });

  it.each([undefined, '1'])('cancels a chunked/lying-length oversized stream (length %s)', async length => {
    wire.fixtures.set(source, { headers: length ? { 'content-length': length } : {}, chunks: [Buffer.alloc(60), Buffer.alloc(60), Buffer.alloc(1000)] });
    await expect(safePublicFetch(source, limits)).rejects.toMatchObject({ code: 'TOO_LARGE' });
    expect(wire.calls[0].request.destroy).toHaveBeenCalled();
    expect(wire.calls[0].response.destroy).toHaveBeenCalled();
  });

  it('rejects declared oversized body before retaining chunks', async () => {
    wire.fixtures.set(source, { headers: { 'content-length': '1000000' }, chunks: [Buffer.alloc(2)] });
    await expect(safePublicFetch(source, limits)).rejects.toMatchObject({ code: 'TOO_LARGE' });
  });

  it('bounds a slow response by an absolute deadline and destroys its request', async () => {
    wire.fixtures.set(source, { hang: true });
    await expect(safePublicFetch(source, { ...limits, timeoutMs: 10 })).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(wire.calls[0].request.destroy).toHaveBeenCalled();
  });

  it('keeps the absolute deadline active after headers and partial body bytes', async () => {
    wire.fixtures.set(source, { hangBody: true, chunks: [Buffer.from('partial')] });
    await expect(safePublicFetch(source, { ...limits, timeoutMs: 15 })).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(wire.calls[0].request.destroy).toHaveBeenCalled();
    expect(wire.calls[0].response.destroy).toHaveBeenCalled();
  });

  it('bounds DNS and never connects after a late DNS answer', async () => {
    let finish: (value: string[]) => void = () => {};
    dns.resolve4.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    await expect(safePublicFetch(source, { ...limits, timeoutMs: 10 })).rejects.toMatchObject({ code: 'TIMEOUT' });
    finish(['93.184.216.34']);
    await new Promise(resolve => setTimeout(resolve, 1));
    expect(wire.calls).toHaveLength(0);
  });

  it('rejects aborted partial responses instead of returning truncated success', async () => {
    wire.fixtures.set(source, { aborted: true, chunks: [Buffer.from('partial')] });
    await expect(safePublicFetch(source, limits)).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });

  it('rejects disallowed content type before reading, and refuses compressed bodies', async () => {
    wire.fixtures.set(source, { headers: { 'content-type': 'text/html' } });
    await expect(safePublicFetch(source, { ...limits, validateContentType: type => type.startsWith('image/') })).rejects.toMatchObject({ code: 'CONTENT_TYPE' });
    wire.fixtures.set(source, { headers: { 'content-encoding': 'gzip' } });
    await expect(safePublicFetch(source, limits)).rejects.toMatchObject({ code: 'CONTENT_TYPE' });
  });
});
