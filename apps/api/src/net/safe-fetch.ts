import { type LookupAddress, lookup as dnsLookup } from 'node:dns';
import { isIP } from 'node:net';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import { Agent, request } from 'undici';

// Fetching user-supplied URLs from a server is the classic SSRF risk: "audit http://169.254.169.254/"
// would read the cloud metadata service (credentials!), and "audit http://10.0.0.5:6379" would probe
// the internal network. Defences here:
//   1. Only http(s), standard ports, no credentials in the URL, no IP-literal private hosts.
//   2. DNS is checked AT CONNECTION TIME (custom `lookup` inside the HTTP client), so the IP we
//      connect to is the IP we checked. Checking first and fetching later is vulnerable to DNS
//      rebinding (the name resolves publicly for the check, then to 127.0.0.1 for the fetch).
//   3. Redirects are followed manually and every hop is re-checked.
//   4. Timeouts and a response size cap, so a hostile site can't hang or exhaust the worker.

export class BlockedUrlError extends Error {}

export const USER_AGENT = 'SiteDoctor/1.0 (+https://github.com/manak-gupta/sitedoctor)';

export interface FetchOptions {
  allowLoopback?: boolean;   // tests only: lets the local fixture site through (never other private ranges)
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  method?: 'GET' | 'HEAD';
  headers?: Record<string, string>;
}

export interface FetchResult {
  requestedUrl: string;
  url: string;                               // final URL after redirects
  status: number;
  headers: Record<string, string>;           // lower-cased names
  body: string;                              // decoded text (empty for HEAD / binary)
  encodedBytes: number;                      // bytes on the wire (compressed)
  decodedBytes: number;
  truncated: boolean;
  redirects: { url: string; status: number }[];
  ttfbMs: number;                            // time to first byte of the final response
  totalMs: number;
}

// ---------- address classification ----------

const isLoopback = (ip: string) => /^127\./.test(ip) || ip === '::1' || /^::ffff:127\./i.test(ip);

export function isPrivateIp(ip: string): boolean {
  if (isIP(ip) === 4) return isPrivateV4(ip);
  const v6 = ip.toLowerCase();
  if (v6 === '::' || v6 === '::1') return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v6);
  if (mapped) return isPrivateV4(mapped[1]!);
  // fc00::/7 unique-local, fe80::/10 link-local, ff00::/8 multicast
  return /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || /^ff/.test(v6);
}

function isPrivateV4(ip: string): boolean {
  const [a, b, c] = ip.split('.').map(Number) as [number, number, number, number];
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 169 && b === 254) ||                  // link-local, incl. cloud metadata 169.254.169.254
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||        // carrier-grade NAT
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||     // benchmarking
    a >= 224                                     // multicast + reserved
  );
}

const blocked = (ip: string, allowLoopback: boolean) => isPrivateIp(ip) && !(allowLoopback && isLoopback(ip));

// ---------- URL validation ----------

// Normalizes user input ("example.com" -> "https://example.com/") and rejects unsafe targets.
export function parseAuditUrl(input: string, { allowLoopback = false } = {}): URL {
  const trimmed = input.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    throw new BlockedUrlError('That doesn’t look like a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new BlockedUrlError('Only http and https URLs can be audited');
  if (url.username || url.password) throw new BlockedUrlError('URLs with credentials are not allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host.includes('.') && !allowLoopback) throw new BlockedUrlError('Enter a public website address');
  if (/(^|\.)(localhost|local|internal|intranet|lan|home\.arpa)$/i.test(host) && !(allowLoopback && host === 'localhost')) {
    throw new BlockedUrlError('Private and local addresses can’t be audited');
  }
  if (isIP(host) && blocked(host, allowLoopback)) throw new BlockedUrlError('Private and local addresses can’t be audited');
  if (url.port && !['80', '443'].includes(url.port) && !allowLoopback) throw new BlockedUrlError('Only standard web ports (80, 443) are allowed');
  url.hash = '';
  return url;
}

// ---------- connection-time DNS guard ----------

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

export function guardedLookup(allowLoopback: boolean) {
  return (hostname: string, options: { all?: boolean; family?: number }, callback: LookupCallback) => {
    dnsLookup(hostname, { all: true, family: options.family }, (err, addresses) => {
      if (err) return callback(err, '');
      const list = addresses as LookupAddress[];
      const bad = list.find((a) => blocked(a.address, allowLoopback));
      if (bad) return callback(new BlockedUrlError(`${hostname} resolves to a private address (${bad.address})`) as NodeJS.ErrnoException, '');
      if (options.all) return callback(null, list);
      callback(null, list[0]!.address, list[0]!.family);
    });
  };
}

const agents = new Map<boolean, Agent>();
const agentFor = (allowLoopback: boolean) => {
  if (!agents.has(allowLoopback)) {
    agents.set(allowLoopback, new Agent({ connect: { lookup: guardedLookup(allowLoopback) as never, timeout: 10_000 } }));
  }
  return agents.get(allowLoopback)!;
};

// ---------- fetch ----------

export async function safeFetch(input: string, opts: FetchOptions = {}): Promise<FetchResult> {
  const { allowLoopback = false, timeoutMs = 15_000, maxBytes = 2_000_000, maxRedirects = 5, method = 'GET' } = opts;
  const started = performance.now();
  const redirects: { url: string; status: number }[] = [];
  let current = parseAuditUrl(input, { allowLoopback });

  for (;;) {
    const t0 = performance.now();
    let res: Awaited<ReturnType<typeof request>>;
    try {
      res = await request(current, {
        dispatcher: agentFor(allowLoopback),
        method,
        headers: { 'user-agent': USER_AGENT, accept: '*/*', 'accept-encoding': 'br, gzip, deflate', ...opts.headers },
        headersTimeout: timeoutMs,
        bodyTimeout: timeoutMs,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      // The DNS guard's error arrives wrapped by the HTTP client: surface it as itself.
      const cause = (err as { cause?: unknown }).cause;
      if (err instanceof BlockedUrlError) throw err;
      if (cause instanceof BlockedUrlError) throw cause;
      throw err;
    }
    const ttfbMs = performance.now() - t0;
    const headers = normalizeHeaders(res.headers);

    const location = headers.location;
    if (res.statusCode >= 300 && res.statusCode < 400 && location) {
      await res.body.dump();
      redirects.push({ url: current.toString(), status: res.statusCode });
      if (redirects.length > maxRedirects) throw new Error(`Too many redirects (>${maxRedirects})`);
      current = parseAuditUrl(new URL(location, current).toString(), { allowLoopback }); // re-check every hop
      continue;
    }

    // Read at most maxBytes, then stop: a hostile server can't make us buffer gigabytes.
    const chunks: Buffer[] = [];
    let encodedBytes = 0;
    let truncated = false;
    if (method !== 'HEAD') {
      for await (const chunk of res.body) {
        encodedBytes += chunk.length;
        if (encodedBytes > maxBytes) {
          truncated = true;
          res.body.destroy();
          break;
        }
        chunks.push(chunk as Buffer);
      }
    } else {
      await res.body.dump();
    }
    const raw = Buffer.concat(chunks);
    const decoded = decode(raw, headers['content-encoding'], maxBytes * 10);
    const isText = /text|html|xml|json|javascript|css/i.test(headers['content-type'] ?? 'text/html');

    return {
      requestedUrl: input,
      url: current.toString(),
      status: res.statusCode,
      headers,
      body: isText ? decoded.toString('utf8') : '',
      encodedBytes,
      decodedBytes: decoded.length,
      truncated,
      redirects,
      ttfbMs: Math.round(ttfbMs),
      totalMs: Math.round(performance.now() - started),
    };
  }
}

function normalizeHeaders(h: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) if (v !== undefined) out[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
  return out;
}

function decode(raw: Buffer, encoding: string | undefined, maxOutputLength: number): Buffer {
  try {
    switch ((encoding ?? '').trim().toLowerCase()) {
      case 'br': return brotliDecompressSync(raw, { maxOutputLength });
      case 'gzip': case 'x-gzip': return gunzipSync(raw, { maxOutputLength });
      case 'deflate': return inflateSync(raw, { maxOutputLength });
      default: return raw;
    }
  } catch {
    return Buffer.alloc(0); // truncated or corrupt compressed body
  }
}
