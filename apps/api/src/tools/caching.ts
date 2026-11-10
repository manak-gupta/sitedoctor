import * as cheerio from 'cheerio';
import { type Finding, type Tool } from './types.ts';

// Header fingerprints of common CDNs / edge platforms.
const CDNS: [string, (h: Record<string, string>) => boolean][] = [
  ['Cloudflare', (h) => !!h['cf-ray'] || /cloudflare/i.test(h.server ?? '')],
  ['Amazon CloudFront', (h) => !!h['x-amz-cf-id'] || /cloudfront/i.test(h.via ?? '')],
  // Fastly names its edge nodes "cache-<pop>" in X-Served-By (e.g. "cache-bom4734-BOM").
  ['Fastly', (h) => /fastly|^cache-[a-z0-9]+-[a-z]{3}/i.test(h['x-served-by'] ?? '') || !!h['x-fastly-request-id']],
  ['Akamai', (h) => !!h['x-akamai-transformed'] || /akamai/i.test(h.server ?? '')],
  ['Vercel', (h) => !!h['x-vercel-id']],
  ['Netlify', (h) => !!h['x-nf-request-id'] || /netlify/i.test(h.server ?? '')],
  ['Bunny CDN', (h) => /bunnycdn/i.test(h.server ?? '')],
  ['Google Cloud CDN', (h) => /google/i.test(h.via ?? '') && !!h.age],
  // Last resort: a caching layer is clearly present even if we can't name the vendor.
  ['an edge cache (Varnish/CDN)', (h) => /varnish/i.test(h.via ?? '') || /\b(HIT|MISS)\b/.test(h['x-cache'] ?? '')],
];

// A content hash in the file name ("app.3f2a9c1b.js", "index-BwuxnGoD.css") means the file never
// changes under that name, so it can be cached forever.
const HASHED = /[.-](?=[a-z0-9]*\d)[a-z0-9_-]{8,}\.(js|css|mjs|woff2?|png|jpe?g|webp|avif|svg)(\?|$)/i;

export const detectCdn =(h: Record<string, string>) => CDNS.find(([, test]) => test(h))?.[0] ?? null;

const maxAgeOf = (cc: string | undefined) => {
  if (!cc) return null;
  if (/no-store|no-cache/i.test(cc)) return 0;
  const m = /(?:s-maxage|max-age)=(\d+)/i.exec(cc);
  return m ? Number(m[1]) : null;
};

export const checkCaching: Tool<{ url: string }> = {
  name: 'check_caching_and_cdn',
  description: 'Check caching and delivery for a page and a sample of its static assets (CSS, JS, images): Cache-Control lifetimes, ETag/Last-Modified, text compression (gzip/brotli), immutable hashed assets and which CDN (if any) serves the site.',
  parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
  async run({ url }, ctx) {
    const page = await ctx.fetchPage(url);
    const f: Finding[] = [];
    const add = (id: string, severity: Finding['severity'], title: string, evidence: string) =>
      f.push({ id, category: 'caching', severity, title, evidence });

    if (page.decodedBytes > 1024 && !page.headers['content-encoding']) {
      add('caching.html_not_compressed', 'high', 'HTML is not compressed', `${Math.round(page.decodedBytes / 1024)} KB sent uncompressed; gzip/brotli usually cuts text by 70–80%.`);
    }

    // Sample static assets referenced by the page. Fingerprinted files (app.3f2a9c1b.js) come
    // first: they're the build output whose caching matters most, and they usually appear
    // after vendor scripts, so a naive "first two" sample would miss them.
    const $ = cheerio.load(page.body);
    const hashedFirst = (list: string[]) => [...list].sort((a, b) => Number(HASHED.test(b)) - Number(HASHED.test(a)));
    const refs = [
      ...hashedFirst($('link[rel="stylesheet"][href]').map((_, el) => $(el).attr('href')).get()).slice(0, 2),
      ...hashedFirst($('script[src]').map((_, el) => $(el).attr('src')).get()).slice(0, 2),
      ...$('img[src]').map((_, el) => $(el).attr('src')).get().filter((s) => !s.startsWith('data:')).slice(0, 2),
    ].map((r) => new URL(r, page.url).toString());

    const assets = [];
    for (const ref of refs) {
      try {
        const res = await ctx.fetchAsset(ref);
        const cc = res.headers['cache-control'];
        assets.push({
          url: ref, status: res.status, cacheControl: cc ?? null, ttlDays: maxAgeOf(cc) == null ? null : Math.round((maxAgeOf(cc)! / 86_400) * 10) / 10,
          encoding: res.headers['content-encoding'] ?? null, type: res.headers['content-type'] ?? null,
          validator: !!(res.headers.etag || res.headers['last-modified']), cdn: detectCdn(res.headers),
        });
      } catch {
        // unreachable or blocked asset: skip it, the page analysis still stands
      }
    }

    const shortTtl = assets.filter((a) => a.status === 200 && (a.ttlDays === null || a.ttlDays < 7));
    if (shortTtl.length) {
      add('caching.short_asset_ttl', 'medium', 'Static assets have short or no cache lifetimes', shortTtl.slice(0, 4)
        .map((a) => `${new URL(a.url).pathname}: ${a.cacheControl ?? 'no Cache-Control'}`).join('; ') + '. Returning visitors re-download them.');
    }
    const uncompressed = assets.filter((a) => /css|javascript/i.test(a.type ?? '') && !a.encoding);
    if (uncompressed.length) add('caching.assets_not_compressed', 'medium', 'CSS/JS are not compressed', uncompressed.map((a) => new URL(a.url).pathname).join(', '));
    const hashedNotImmutable = assets.filter((a) => HASHED.test(a.url) && !/immutable/i.test(a.cacheControl ?? ''));
    if (hashedNotImmutable.length) add('caching.hashed_not_immutable', 'low', 'Fingerprinted assets are not marked immutable', `${hashedNotImmutable.length} hashed files could use "Cache-Control: public, max-age=31536000, immutable".`);

    const cdn = detectCdn(page.headers) ?? assets.find((a) => a.cdn)?.cdn ?? null;
    if (!cdn) add('caching.no_cdn', 'low', 'No CDN detected', 'Serving from a single origin is slower for distant visitors; a CDN like Cloudflare (free plan) caches assets near users.');
    const h3 = /h3/.test(page.headers['alt-svc'] ?? '');
    if (!f.some((x) => x.severity !== 'pass')) add('caching.ok', 'pass', 'Caching and compression look good', `${cdn ? `Served via ${cdn}` : 'No CDN'}, assets cached long-term and compressed.`);

    return {
      summary: `HTML ${page.headers['content-encoding'] ?? 'uncompressed'}, ${assets.length} assets checked, CDN: ${cdn ?? 'none'}${h3 ? ', HTTP/3' : ''}`,
      data: { htmlEncoding: page.headers['content-encoding'] ?? null, htmlCacheControl: page.headers['cache-control'] ?? null, cdn, http3: h3, assets },
      findings: f,
    };
  },
};
