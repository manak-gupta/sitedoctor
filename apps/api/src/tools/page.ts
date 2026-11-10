import * as cheerio from 'cheerio';
import { type Finding, type Tool, fid, pathOf } from './types.ts';

// analyze_page: status, redirects, server response time, page weight and front-end practices
// that drive Core Web Vitals (render-blocking resources, unsized images, third-party scripts).
export const analyzePage: Tool<{ url: string }> = {
  name: 'analyze_page',
  description: 'Fetch one page of the site and analyse status, redirects, server response time (TTFB), HTML weight, render-blocking scripts and styles, images (size attributes, lazy loading, alt text) and third-party scripts. Also returns internal links you can analyse next. Start every audit with this on the given URL.',
  parameters: {
    type: 'object',
    properties: { url: { type: 'string', description: 'Absolute URL or path on the audited site' } },
    required: ['url'],
  },
  async run({ url }, ctx) {
    const res = await ctx.fetchPage(url);
    const page = res.url;
    const f: Finding[] = [];
    const add = (code: string, category: Finding['category'], severity: Finding['severity'], title: string, evidence: string) =>
      f.push({ id: fid(code, page), category, severity, title, evidence, page: pathOf(page) });

    if (res.status >= 400) add('page.http_error', 'seo', 'critical', `Page returns HTTP ${res.status}`, `${page} responded with status ${res.status}.`);
    if (res.redirects.length > 1) {
      add('page.redirect_chain', 'performance', 'medium', 'Redirect chain before the page loads',
        `${res.redirects.length} redirects: ${[...res.redirects.map((r) => `${r.url} (${r.status})`), page].join(' -> ')}. Each hop adds a full round trip.`);
    }
    if (res.ttfbMs > 1800) add('page.slow_ttfb', 'performance', 'high', 'Very slow server response (TTFB)', `Time to first byte was ${res.ttfbMs} ms (good: under 800 ms).`);
    else if (res.ttfbMs > 800) add('page.slow_ttfb', 'performance', 'medium', 'Slow server response (TTFB)', `Time to first byte was ${res.ttfbMs} ms (good: under 800 ms).`);
    if (res.decodedBytes > 500_000) add('page.heavy_html', 'performance', 'medium', 'Very large HTML document', `The HTML is ${Math.round(res.decodedBytes / 1024)} KB.`);

    const $ = cheerio.load(res.body);
    if (!$('meta[name="viewport"]').length) add('page.no_viewport', 'performance', 'high', 'No mobile viewport meta tag', 'Without <meta name="viewport">, mobile browsers render a zoomed-out desktop layout.');
    if (!$('html').attr('lang')) add('page.no_lang', 'seo', 'low', 'Missing language attribute', 'The <html> element has no lang attribute (helps search engines and screen readers).');

    // Render-blocking: classic scripts in <head> without async/defer, and stylesheets.
    const blockingScripts = $('head script[src]').filter((_, el) =>
      $(el).attr('async') === undefined && $(el).attr('defer') === undefined && $(el).attr('type') !== 'module').map((_, el) => $(el).attr('src')).get();
    if (blockingScripts.length > 2) {
      add('page.render_blocking_scripts', 'performance', 'medium', 'Render-blocking scripts in <head>',
        `${blockingScripts.length} scripts load synchronously before the page can render: ${blockingScripts.slice(0, 5).join(', ')}. Add defer or async.`);
    }
    const stylesheets = $('head link[rel="stylesheet"]').length;
    if (stylesheets > 4) add('page.many_stylesheets', 'performance', 'low', 'Many separate stylesheets', `${stylesheets} stylesheets block rendering; consider combining or inlining critical CSS.`);

    const images = $('img').toArray();
    const unsized = images.filter((el) => !$(el).attr('width') || !$(el).attr('height')).length;
    if (unsized > 0) add('page.unsized_images', 'performance', 'medium', 'Images without width/height (layout shift)', `${unsized} of ${images.length} images have no width and height attributes, which causes layout shift (CLS) as they load.`);
    const notLazy = images.slice(3).filter((el) => $(el).attr('loading') !== 'lazy').length;
    if (notLazy > 5) add('page.no_lazy_loading', 'performance', 'low', 'Below-the-fold images are not lazy-loaded', `${notLazy} images after the first three lack loading="lazy".`);
    const noAlt = images.filter((el) => $(el).attr('alt') === undefined).length;
    if (noAlt > 0) add('page.images_missing_alt', 'seo', 'low', 'Images without alt text', `${noAlt} of ${images.length} images have no alt attribute.`);

    const thirdParty = [...new Set($('script[src]').map((_, el) => $(el).attr('src')).get()
      .map((s) => { try { return new URL(s, page).hostname; } catch { return ''; } })
      .filter((h) => h && h.replace(/^www\./, '') !== ctx.site.hostname.replace(/^www\./, '')))];
    if (thirdParty.length > 8) add('page.many_third_parties', 'performance', 'medium', 'Many third-party script origins', `Scripts load from ${thirdParty.length} other domains: ${thirdParty.slice(0, 8).join(', ')}…`);

    const internalLinks = [...new Set($('a[href]').map((_, el) => $(el).attr('href')).get()
      .map((h) => { try { return new URL(h, page); } catch { return null; } })
      .filter((u): u is URL => !!u && u.hostname.replace(/^www\./, '') === ctx.site.hostname.replace(/^www\./, '') && /^https?:$/.test(u.protocol))
      .map((u) => u.pathname))].filter((p) => p !== pathOf(page)).slice(0, 15);

    if (!f.some((x) => x.severity !== 'pass' && x.category === 'performance')) {
      add('page.frontend_ok', 'performance', 'pass', 'Front-end basics look healthy', `TTFB ${res.ttfbMs} ms, ${blockingScripts.length} blocking scripts, all images sized.`);
    }

    return {
      summary: `HTTP ${res.status}, TTFB ${res.ttfbMs} ms, ${Math.round(res.decodedBytes / 1024)} KB HTML, ${images.length} images, ${blockingScripts.length} blocking scripts`,
      data: {
        url: page, status: res.status, redirects: res.redirects, ttfbMs: res.ttfbMs, htmlKb: Math.round(res.decodedBytes / 1024),
        title: $('title').first().text().trim(), h1: $('h1').first().text().trim(), images: images.length,
        blockingScripts, stylesheets, thirdPartyScriptHosts: thirdParty, internalLinks,
      },
      findings: f,
    };
  },
};
