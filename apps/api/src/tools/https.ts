import { connect, type PeerCertificate } from 'node:tls';
import * as cheerio from 'cheerio';
import { guardedLookup } from '../net/safe-fetch.ts';
import { type Finding, type Tool } from './types.ts';

export interface TlsInfo {
  protocol: string | null;
  alpn: string | null;          // "h2" when HTTP/2 is negotiated
  validTo: string;
  daysLeft: number;
  issuer: string;
  authorized: boolean;
  authError: string | null;
}

// Opens a TLS connection directly to inspect the certificate and negotiated protocols.
// Uses the same connection-time DNS guard as safeFetch: no SSRF bypass through this path.
export function inspectTls(host: string, port: number, allowLoopback: boolean, timeoutMs = 10_000): Promise<TlsInfo> {
  return new Promise((resolve, reject) => {
    const socket = connect({
      host, port, servername: host, ALPNProtocols: ['h2', 'http/1.1'],
      rejectUnauthorized: false,                          // we want to REPORT bad certificates, not just fail
      lookup: guardedLookup(allowLoopback) as never,
      timeout: timeoutMs,
    }, () => {
      const cert = socket.getPeerCertificate() as PeerCertificate;
      const validTo = new Date(cert.valid_to);
      resolve({
        protocol: socket.getProtocol(),
        alpn: socket.alpnProtocol || null,
        validTo: validTo.toISOString(),
        daysLeft: Math.floor((validTo.getTime() - Date.now()) / 86_400_000),
        issuer: [cert.issuer?.O, cert.issuer?.CN].filter(Boolean).join(' / '),
        authorized: socket.authorized,
        authError: socket.authorizationError ? String(socket.authorizationError) : null,
      });
      socket.end();
    });
    socket.on('timeout', () => socket.destroy(new Error('TLS handshake timed out')));
    socket.on('error', reject);
  });
}

export const checkHttps: Tool<{ url?: string }> = {
  name: 'check_https_security',
  description: 'Check HTTPS and transport security: HTTP-to-HTTPS redirect, TLS certificate validity and expiry, TLS version, HTTP/2 support, HSTS header and mixed (http://) content on the page.',
  parameters: { type: 'object', properties: { url: { type: 'string', description: 'Defaults to the audited URL' } } },
  async run({ url }, ctx) {
    const target = new URL(url ?? ctx.site.toString(), ctx.site);
    const f: Finding[] = [];
    const add = (id: string, category: Finding['category'], severity: Finding['severity'], title: string, evidence: string) =>
      f.push({ id, category, severity, title, evidence });

    if (target.protocol === 'http:' && (target.port === '' || target.port === '80')) {
      add('security.no_https', 'security', 'critical', 'Site is served over plain HTTP', 'Browsers mark it "Not secure", and form data travels unencrypted.');
    }

    // Does http:// redirect to https://?
    const httpUrl = new URL(target);
    httpUrl.protocol = 'http:';
    let httpRedirect: string | null = null;
    if (target.protocol === 'https:') {
      try {
        const res = await ctx.fetchPage(httpUrl.toString(), { method: 'HEAD' });
        const first = res.redirects[0];
        httpRedirect = first ? `${first.status} -> ${res.url}` : `no redirect (HTTP ${res.status})`;
        if (!res.url.startsWith('https://')) add('security.http_not_redirected', 'security', 'high', 'HTTP does not redirect to HTTPS', `${httpUrl} serves the page without redirecting to https.`);
        else if (first && first.status !== 301 && first.status !== 308) add('security.http_redirect_temporary', 'seo', 'low', 'HTTP→HTTPS redirect is temporary', `It uses ${first.status}; a permanent 301/308 passes ranking signals reliably.`);
      } catch {
        httpRedirect = 'port 80 not reachable';
      }
    }

    // Certificate and protocol.
    let tls: TlsInfo | null = null;
    if (target.protocol === 'https:') {
      try {
        tls = await inspectTls(target.hostname, Number(target.port || 443), ctx.allowLoopback);
        if (tls.daysLeft < 0) add('security.cert_expired', 'security', 'critical', 'TLS certificate has expired', `Expired on ${tls.validTo.slice(0, 10)}; browsers show a full-page warning.`);
        else if (tls.daysLeft < 14) add('security.cert_expiring', 'security', 'high', 'TLS certificate expires very soon', `${tls.daysLeft} days left (expires ${tls.validTo.slice(0, 10)}).`);
        else if (tls.daysLeft < 30) add('security.cert_expiring', 'security', 'medium', 'TLS certificate expires soon', `${tls.daysLeft} days left; check that auto-renewal works.`);
        if (!tls.authorized) add('security.cert_untrusted', 'security', 'critical', 'TLS certificate is not trusted', `Validation error: ${tls.authError}.`);
        if (tls.protocol && /TLSv1(\.0|\.1)?$/.test(tls.protocol)) add('security.old_tls', 'security', 'high', 'Outdated TLS version', `Negotiated ${tls.protocol}; use TLS 1.2 or 1.3.`);
        if (tls.alpn !== 'h2') add('performance.no_http2', 'performance', 'low', 'HTTP/2 not enabled', 'HTTP/2 loads many small files in parallel over one connection.');
      } catch (err) {
        add('security.tls_error', 'security', 'high', 'TLS handshake failed', (err as Error).message);
      }
    }

    // HSTS and mixed content (on the page itself).
    const page = await ctx.fetchPage(target.toString());
    const hsts = page.headers['strict-transport-security'];
    if (target.protocol === 'https:') {
      if (!hsts) add('security.no_hsts', 'security', 'medium', 'No HSTS header', 'Strict-Transport-Security tells browsers to always use HTTPS, preventing downgrade attacks.');
      else {
        const maxAge = Number(/max-age=(\d+)/i.exec(hsts)?.[1] ?? 0);
        if (maxAge < 15_552_000) add('security.hsts_short', 'security', 'low', 'HSTS max-age is short', `max-age=${maxAge} s; at least 6 months (15552000) is recommended.`);
      }
      const $ = cheerio.load(page.body);
      const mixed = $('script[src^="http:"], img[src^="http:"], link[href^="http:"][rel="stylesheet"], iframe[src^="http:"]')
        .map((_, el) => $(el).attr('src') ?? $(el).attr('href')).get();
      if (mixed.length) add('security.mixed_content', 'security', 'high', 'Mixed content (http:// resources on an https page)', `${mixed.length} insecure resources, e.g. ${mixed.slice(0, 3).join(', ')}. Browsers block or warn about them.`);
    }
    if (target.protocol === 'https:' && !f.some((x) => x.category === 'security')) {
      add('security.https_ok', 'security', 'pass', 'HTTPS is configured well', `Valid certificate (${tls?.daysLeft} days left), ${tls?.protocol}, HSTS present.`);
    }

    return {
      summary: target.protocol === 'https:' ? `TLS ${tls?.protocol ?? 'n/a'}, cert ${tls ? `${tls.daysLeft} days left` : 'unavailable'}, ${tls?.alpn === 'h2' ? 'HTTP/2' : 'no HTTP/2'}, HSTS ${hsts ? 'on' : 'off'}` : 'plain HTTP site',
      data: { url: target.toString(), httpRedirect, tls, hsts: hsts ?? null },
      findings: f,
    };
  },
};
