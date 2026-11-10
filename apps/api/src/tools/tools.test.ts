// Each audit tool against a local fixture website with known problems.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { sampleHtml, startFixtureSite } from '../test/fixture-server.ts';
import { checkCaching, detectCdn } from './caching.ts';
import { checkIndexing } from './indexing.ts';
import { analyzePage } from './page.ts';
import { runPagespeed } from './pagespeed.ts';
import { checkRobotsSitemap, isBlocked, parseRobots } from './robots.ts';
import { checkStructuredData } from './structured-data.ts';
import { checkTracking } from './tracking.ts';
import { createToolContext, type ToolContext, ToolInputError } from './types.ts';

const ids = (r: { findings: { id: string }[] }) => r.findings.map((f) => f.id);
const GTM = (id: string) => `<script>(function(w,d,s,l,i){var j=d.createElement(s);j.src='https://www.googletagmanager.com/gtm.js?id='+i;})(window,document,'script','dataLayer','${id}');</script>`;

describe('audit tools', () => {
  let site: Awaited<ReturnType<typeof startFixtureSite>>;
  let ctx: ToolContext;
  let psiResponse: unknown = {};

  before(async () => {
    site = await startFixtureSite({
      '/': {
        body: sampleHtml({
          head: '<script src="/a.js"></script><script src="/b.js"></script><script src="/c.js"></script><link rel="stylesheet" href="/style.css">',
          body: '<img src="/hero.jpg"><img src="/logo.png" width="10" height="10" alt="logo"><script src="/app.3f2a9c1b7e.js" defer></script>' +
            `<p>${'Our clinic offers checkups, cleaning, fillings and braces. '.repeat(12)}</p>`, // a realistic, >1 KB page
        }),
      },
      '/old': { status: 301, headers: { location: '/older' } },
      '/older': { status: 301, headers: { location: '/' } },
      '/noindex': { body: sampleHtml({ head: '<meta name="robots" content="noindex, nofollow">' }) },
      '/canon-elsewhere': { body: sampleHtml().replace('<link rel="canonical" href="/">', '<link rel="canonical" href="https://other.example/page">') },
      '/bare': { body: '<html><head></head><body><p>No title, no h1</p></body></html>' },
      '/robots.txt': { body: 'User-agent: *\nDisallow: /private/\nAllow: /private/ok\n\nSitemap: /sitemap.xml\n', headers: { 'content-type': 'text/plain' } },
      '/sitemap.xml': { body: '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>http://127.0.0.1/a</loc></url><url><loc>http://127.0.0.1/b</loc></url></urlset>', headers: { 'content-type': 'application/xml' } },
      '/schema-bad': { body: sampleHtml({ head: '<script type="application/ld+json">{ "@type": "Dentist", "name": "Sunrise", }</script>' }) },
      '/schema-partial': { body: sampleHtml({ head: '<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Dentist","name":"Sunrise","address":"Mohali"}]}</script>' }) },
      '/schema-none-local': { body: sampleHtml({ body: '<a href="tel:+911234567890">Call us</a>' }) },
      '/tracking-bad': { body: sampleHtml({ body: `${GTM('GTM-ABC123')}${GTM('GTM-ABC123')}<script>ga('create','UA-123456-1')</script>` }) },
      '/tracking-good': { body: sampleHtml({ head: GTM('GTM-XYZ789') }).replace('<body>', '<body><noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-XYZ789"></iframe></noscript>') },
      '/style.css': { body: 'body{}', headers: { 'content-type': 'text/css' } },
      '/a.js': { body: '1', headers: { 'content-type': 'text/javascript' } },
      '/app.3f2a9c1b7e.js': { body: '1', headers: { 'content-type': 'text/javascript', 'cache-control': 'public, max-age=31536000', 'content-encoding': 'identity' } },
    });
    ctx = createToolContext(new URL(site.url('/')), {
      allowLoopback: true, timeoutMs: 5_000, pagespeed: async () => psiResponse,
    });
  });
  after(() => site.close());

  test('analyze_page: blocking scripts, unsized images, missing alt, internal links', async () => {
    const r = await analyzePage.run({ url: '/' }, ctx);
    assert.ok(ids(r).includes('page.render_blocking_scripts'));
    assert.ok(ids(r).includes('page.unsized_images'));
    assert.ok(ids(r).includes('page.images_missing_alt'));
    assert.deepEqual((r.data.internalLinks as string[]).sort(), ['/about', '/contact']);
    assert.match(r.summary, /HTTP 200/);
  });

  test('analyze_page: redirect chains are reported', async () => {
    const r = await analyzePage.run({ url: '/old' }, ctx);
    assert.ok(ids(r).some((id) => id.startsWith('page.redirect_chain')));
  });

  test('tools refuse to leave the audited site (prompt-injection guard)', async () => {
    await assert.rejects(analyzePage.run({ url: 'https://evil.example/steal' }, ctx), ToolInputError);
  });

  test('check_indexing: noindex, canonical elsewhere, missing title/description/h1, healthy page passes', async () => {
    assert.ok(ids(await checkIndexing.run({ url: '/noindex' }, ctx)).includes('seo.noindex@/noindex'));
    assert.ok(ids(await checkIndexing.run({ url: '/canon-elsewhere' }, ctx)).includes('seo.canonical_points_elsewhere@/canon-elsewhere'));
    const bare = ids(await checkIndexing.run({ url: '/bare' }, ctx));
    for (const code of ['seo.title_missing', 'seo.description_missing', 'seo.h1_missing', 'seo.canonical_missing']) assert.ok(bare.includes(`${code}@/bare`), code);
    assert.ok(ids(await checkIndexing.run({ url: '/' }, ctx)).includes('seo.indexable'));
  });

  test('robots parser: groups, longest-match precedence, Allow wins ties', () => {
    const { groups, sitemaps } = parseRobots('User-agent: a\nUser-agent: *\nDisallow: /x/\nAllow: /x/y\nSitemap: https://s/sm.xml');
    assert.deepEqual(groups[0]!.agents, ['a', '*']);
    assert.deepEqual(sitemaps, ['https://s/sm.xml']);
    assert.equal(isBlocked(groups[0], '/x/z'), true);
    assert.equal(isBlocked(groups[0], '/x/y/1'), false);
    assert.equal(isBlocked(groups[0], '/other'), false);
    assert.equal(isBlocked(parseRobots('User-agent: *\nDisallow: /*.pdf$').groups[0], '/a/file.pdf'), true);
  });

  test('check_robots_and_sitemap: declared sitemap found and counted', async () => {
    const r = await checkRobotsSitemap.run({}, ctx);
    assert.equal(r.data.sitemapUrlCount, 2);
    assert.equal(r.data.blocksAll, false);
    assert.ok(ids(r).includes('seo.robots_ok'));
  });

  test('check_structured_data: invalid JSON-LD, missing required props in @graph, local business without schema', async () => {
    assert.ok(ids(await checkStructuredData.run({ url: '/schema-bad' }, ctx)).includes('schema.invalid_jsonld@/schema-bad'));
    const partial = await checkStructuredData.run({ url: '/schema-partial' }, ctx);
    assert.ok(ids(partial).includes('schema.missing_props.Dentist@/schema-partial'));
    assert.match(partial.findings[0]!.evidence, /telephone/);
    const local = await checkStructuredData.run({ url: '/schema-none-local' }, ctx);
    assert.equal(local.findings.find((f) => f.id.startsWith('schema.none'))?.severity, 'high');
  });

  test('check_caching_and_cdn: uncompressed HTML, short asset TTLs, hashed-not-immutable, no CDN', async () => {
    const r = await checkCaching.run({ url: '/' }, ctx);
    for (const id of ['caching.html_not_compressed', 'caching.short_asset_ttl', 'caching.hashed_not_immutable', 'caching.no_cdn']) {
      assert.ok(ids(r).includes(id), id);
    }
    assert.equal(detectCdn({ 'cf-ray': 'abc' }), 'Cloudflare');
    assert.equal(detectCdn({ 'x-amz-cf-id': 'x' }), 'Amazon CloudFront');
    assert.equal(detectCdn({ 'x-served-by': 'cache-bom4734-BOM' }), 'Fastly', 'found live on python.org');
    assert.equal(detectCdn({ via: '1.1 varnish' }), 'an edge cache (Varnish/CDN)');
    assert.equal(detectCdn({ server: 'nginx' }), null);
  });

  test('run_pagespeed: scores, Core Web Vitals and top opportunities become findings', async () => {
    psiResponse = {
      lighthouseResult: {
        categories: { performance: { score: 0.42 }, seo: { score: 0.9 } },
        audits: {
          'largest-contentful-paint': { numericValue: 5200 },
          'cumulative-layout-shift': { numericValue: 0.18 },
          'total-blocking-time': { numericValue: 150 },
          'render-blocking-resources': { title: 'Eliminate render-blocking resources', details: { type: 'opportunity', overallSavingsMs: 1200 } },
          'tiny-win': { title: 'Tiny', details: { type: 'opportunity', overallSavingsMs: 50 } },
        },
      },
      loadingExperience: { metrics: { INTERACTION_TO_NEXT_PAINT: { percentile: 350, category: 'AVERAGE' } } },
    };
    const r = await runPagespeed.run({ strategy: 'mobile' }, ctx);
    const byId = Object.fromEntries(r.findings.map((f) => [f.id, f.severity]));
    assert.equal(byId['performance.psi_score'], 'critical');
    assert.equal(byId['performance.lcp'], 'high');
    assert.equal(byId['performance.cls'], 'medium');
    assert.equal(byId['performance.field_inp'], 'medium');
    assert.ok(byId['performance.opportunity.render-blocking-resources']);
    assert.ok(!byId['performance.opportunity.tiny-win'], 'opportunities under 300 ms are ignored');
    assert.equal(byId['performance.tbt'], undefined);
  });

  test('run_pagespeed: API failure degrades gracefully instead of failing the audit', async () => {
    const failing = { ...ctx, pagespeed: async () => { throw new Error('quota'); } };
    const r = await runPagespeed.run({}, failing);
    assert.equal(r.findings.length, 0);
    assert.match(r.summary, /unavailable/);
  });

  test('check_tracking: duplicate GTM, GTM outside <head>, legacy UA; correct setup passes', async () => {
    const bad = ids(await checkTracking.run({ url: '/tracking-bad' }, ctx));
    for (const code of ['tracking.gtm_duplicate', 'tracking.gtm_not_in_head', 'tracking.legacy_ua']) assert.ok(bad.includes(`${code}@/tracking-bad`), code);
    const good = await checkTracking.run({ url: '/tracking-good' }, ctx);
    assert.deepEqual(ids(good), ['tracking.ok@/tracking-good']);
  });
});
