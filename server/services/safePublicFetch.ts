import http, { type ClientRequest, type IncomingMessage } from 'node:http';
import https from 'node:https';
import { resolve4, resolve6 } from 'node:dns/promises';
import { isIP } from 'node:net';

export type PublicFetchErrorCode = 'INVALID_URL' | 'PRIVATE_DESTINATION' | 'DNS_FAILURE' | 'TIMEOUT' | 'TOO_LARGE' | 'REDIRECT' | 'HTTP_STATUS' | 'CONTENT_TYPE' | 'NETWORK_ERROR';

/** Deliberately excludes remote URLs/bodies: calendar URLs can contain private tokens. */
export class PublicFetchError extends Error {
  constructor(public readonly code: PublicFetchErrorCode) {
    super(`Public resource request rejected (${code}).`);
    this.name = 'PublicFetchError';
  }
}

function ipv4Number(address: string): number {
  return address.split('.').reduce((value, octet) => value * 256 + Number(octet), 0);
}

const deniedV4: Array<[string, number]> = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];

function ipv6Words(address: string): number[] {
  const [left, right] = address.toLowerCase().split('::');
  const prefix = left ? left.split(':').map(word => parseInt(word, 16)) : [];
  if (right === undefined) return prefix;
  const suffix = right ? right.split(':').map(word => parseInt(word, 16)) : [];
  return [...prefix, ...Array(8 - prefix.length - suffix.length).fill(0), ...suffix];
}

/** Conservative globally-routable policy; transition/mapped IPv6 is never accepted. */
export function isPublicInternetAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const value = ipv4Number(address);
    return !deniedV4.some(([base, bits]) => Math.floor(value / 2 ** (32 - bits)) === Math.floor(ipv4Number(base) / 2 ** (32 - bits)));
  }
  if (family !== 6 || address.includes('.') || address.includes('%')) return false;
  const words = ipv6Words(address);
  // Only global unicast 2000::/3, excluding IETF special-purpose/transition,
  // documentation and 6to4 allocations. This rejects all mapped/NAT64/ULA scopes.
  if ((words[0] & 0xe000) !== 0x2000) return false;
  if (words[0] === 0x2001 && (words[1] < 0x0200 || words[1] === 0x0db8)) return false;
  if (words[0] === 0x2002) return false;
  if (words[0] === 0x3fff && words[1] < 0x1000) return false;
  return true;
}

/** Synchronous validation is also suitable for input schemas; DNS is checked at use. */
export function validatePublicHttpUrl(input: string): URL {
  if (typeof input !== 'string' || input.length > 8_000 || /[\u0000-\u0020\u007f\\]/.test(input)) {
    throw new PublicFetchError('INVALID_URL');
  }
  let url: URL;
  try { url = new URL(input); } catch { throw new PublicFetchError('INVALID_URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new PublicFetchError('INVALID_URL');
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const name = hostname.replace(/\.$/, '');
  if (!name || name === 'localhost' || /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/.test(name)) {
    throw new PublicFetchError('PRIVATE_DESTINATION');
  }
  if (isIP(hostname) && !isPublicInternetAddress(hostname)) throw new PublicFetchError('PRIVATE_DESTINATION');
  url.hash = '';
  return url;
}

type Destination = { address: string; family: 4 | 6 };
async function publicDestinations(url: URL): Promise<Destination[]> {
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const literalFamily = isIP(hostname);
  if (literalFamily) return [{ address: hostname, family: literalFamily as 4 | 6 }];
  const resolveFamily = async (family: 4 | 6): Promise<Destination[]> => {
    try {
      const addresses = family === 4 ? await resolve4(hostname) : await resolve6(hostname);
      return addresses.map(address => ({ address, family }));
    } catch (error) {
      // Absence of one address family is normal; all other resolver failures fail closed.
      if (['ENODATA', 'ENOTFOUND'].includes((error as NodeJS.ErrnoException).code || '')) return [];
      throw new PublicFetchError('DNS_FAILURE');
    }
  };
  const [v4, v6] = await Promise.all([resolveFamily(4), resolveFamily(6)]);
  const addresses = [...v4, ...v6];
  if (!addresses.length) throw new PublicFetchError('DNS_FAILURE');
  if (addresses.some(({ address, family }) => isIP(address) !== family || !isPublicInternetAddress(address))) {
    throw new PublicFetchError('PRIVATE_DESTINATION');
  }
  return addresses;
}

export interface PublicFetchOptions {
  maxBytes: number;
  timeoutMs: number;
  accept?: string;
  validateContentType?: (contentType: string) => boolean;
}

/**
 * One GET, no redirects, proxies, cookies, authorization, retries or pooled sockets.
 * Every A/AAAA answer must be public. The chosen answer is pinned via lookup while
 * the original hostname remains the HTTP Host and HTTPS SNI/certificate identity.
 * The absolute deadline includes DNS, connection, headers and the streamed body.
 */
export function safePublicFetch(input: string, options: PublicFetchOptions): Promise<{ body: Buffer; contentType: string; statusCode: number }> {
  const url = validatePublicHttpUrl(input);
  if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes < 1 || options.maxBytes > 20 * 1024 * 1024 ||
      !Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 30_000) {
    throw new PublicFetchError('INVALID_URL');
  }
  return new Promise((resolve, reject) => {
    let finished = false;
    let request: ClientRequest | undefined;
    let response: IncomingMessage | undefined;
    const fail = (error: unknown) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      response?.destroy();
      request?.destroy();
      reject(error instanceof PublicFetchError ? error : new PublicFetchError('NETWORK_ERROR'));
    };
    const timeout = setTimeout(() => fail(new PublicFetchError('TIMEOUT')), options.timeoutMs);
    publicDestinations(url).then(addresses => {
      if (finished) return; // Late DNS completion after timeout must not open a socket.
      const pinned = addresses[0];
      const transport = url.protocol === 'https:' ? https : http;
      request = transport.request(url, {
        method: 'GET', agent: false, family: pinned.family,
        lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family),
        // Fixed, non-ambient headers only. Never forward an incoming request's headers.
        headers: { Accept: options.accept || '*/*', 'Accept-Encoding': 'identity', 'User-Agent': 'OlogywoodPublicFetch/1.0' },
        ...(url.protocol === 'https:' ? { rejectUnauthorized: true } : {}),
      }, incoming => {
        response = incoming;
        // Attach the error listener before any early destroy to avoid unhandled events.
        incoming.on('error', fail);
        if (finished) { incoming.destroy(); return; }
        const statusCode = incoming.statusCode || 0;
        if (statusCode >= 300 && statusCode < 400) return fail(new PublicFetchError('REDIRECT'));
        if (statusCode < 200 || statusCode >= 300) return fail(new PublicFetchError('HTTP_STATUS'));
        const encoding = incoming.headers['content-encoding'];
        if (encoding && encoding.toLowerCase() !== 'identity') return fail(new PublicFetchError('CONTENT_TYPE'));
        const contentType = (incoming.headers['content-type'] || '').toLowerCase();
        if (options.validateContentType && !options.validateContentType(contentType)) return fail(new PublicFetchError('CONTENT_TYPE'));
        const length = incoming.headers['content-length'];
        if (length && (!/^\d+$/.test(length) || Number(length) > options.maxBytes)) return fail(new PublicFetchError('TOO_LARGE'));
        const chunks: Buffer[] = [];
        let bytes = 0;
        incoming.on('data', (chunk: Buffer) => {
          if (finished) return;
          bytes += chunk.length;
          if (bytes > options.maxBytes) return fail(new PublicFetchError('TOO_LARGE'));
          chunks.push(chunk);
        });
        incoming.on('aborted', () => fail(new PublicFetchError('NETWORK_ERROR')));
        incoming.on('close', () => { if (!incoming.complete) fail(new PublicFetchError('NETWORK_ERROR')); });
        incoming.on('end', () => {
          if (finished) return;
          if (!incoming.complete) return fail(new PublicFetchError('NETWORK_ERROR'));
          finished = true;
          clearTimeout(timeout);
          resolve({ body: Buffer.concat(chunks, bytes), contentType, statusCode });
        });
      });
      request.on('error', fail);
      request.end();
    }).catch(fail);
  });
}
