import * as cheerio from 'cheerio';
import { type Finding, type Tool, fid, pathOf } from './types.ts';

// check_tracking: analytics and tag-manager setup (a common source of broken or doubled data).
export const checkTracking: Tool<{ url: string }> = {
  name: 'check_tracking',
  description: 'Check analytics and tag setup on a page: Google Tag Manager container placement (script in <head>, noscript after <body>), duplicate containers, GA4 vs legacy Universal Analytics IDs, double-counting (GA loaded directly and via GTM) and other marketing pixels.',
  parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
  async run({ url }, ctx) {
    const res = await ctx.fetchPage(url);
    const page = res.url;
    const html = res.body;
    const $ = cheerio.load(html);
    const f: Finding[] = [];
    const add = (code: string, severity: Finding['severity'], title: string, evidence: string) =>
      f.push({ id: fid(code, page), category: 'tracking', severity, title, evidence, page: pathOf(page) });

    // GTM loader scripts: either an inline snippet referencing gtm.js or a direct src.
    const gtmLoads = $('script').toArray().flatMap((el) => {
      const text = `${$(el).attr('src') ?? ''} ${$(el).html() ?? ''}`;
      if (!/googletagmanager\.com\/gtm\.js/.test(text)) return [];
      const id = /GTM-[A-Z0-9]{4,10}/.exec(text)?.[0] ?? 'unknown';
      return [{ id, inHead: $(el).closest('head').length > 0 }];
    });
    const gtmIds = [...new Set(gtmLoads.map((g) => g.id))];
    const noscriptIds = $('noscript').toArray().flatMap((el) => /GTM-[A-Z0-9]{4,10}/.exec($(el).html() ?? '')?.[0] ?? []);

    for (const id of gtmIds) {
      const loads = gtmLoads.filter((g) => g.id === id);
      if (loads.length > 1) add('tracking.gtm_duplicate', 'high', `GTM container ${id} loads twice`, `${loads.length} copies of the container snippet: every tag (and pageview) fires twice.`);
      if (!loads.some((g) => g.inHead)) add('tracking.gtm_not_in_head', 'medium', `GTM container ${id} is not in <head>`, 'Google recommends placing the script as high in <head> as possible, so tags fire before users leave.');
      if (!noscriptIds.includes(id)) add('tracking.gtm_noscript_missing', 'low', `GTM ${id} has no <noscript> fallback`, 'The noscript iframe right after <body> tracks visitors with JavaScript disabled.');
    }

    const ga4 = [...new Set(html.match(/\bG-[A-Z0-9]{6,12}\b/g) ?? [])];
    const ua = [...new Set(html.match(/\bUA-\d{4,10}-\d{1,4}\b/g) ?? [])];
    const directGtag = /googletagmanager\.com\/gtag\/js/.test(html);
    if (ua.length) add('tracking.legacy_ua', 'medium', 'Legacy Universal Analytics tag', `${ua.join(', ')}: Universal Analytics stopped processing data in 2023 and should be removed.`);
    if (directGtag && gtmIds.length && ga4.length) add('tracking.ga_possible_double', 'medium', 'GA4 loaded directly and GTM is present', `gtag.js with ${ga4.join(', ')} plus container ${gtmIds.join(', ')}: if GTM also sends GA4, pageviews are counted twice.`);
    if (ga4.length > 1) add('tracking.multiple_ga4', 'low', 'Several GA4 measurement IDs', `${ga4.join(', ')}: check that each is intentional.`);

    const pixels = [
      ['Meta Pixel', /connect\.facebook\.net|fbq\(/],
      ['LinkedIn Insight', /snap\.licdn\.com/],
      ['Hotjar', /static\.hotjar\.com/],
      ['Microsoft Clarity', /clarity\.ms/],
      ['Google Ads', /\bAW-\d{6,12}\b/],
    ].filter(([, re]) => (re as RegExp).test(html)).map(([name]) => name as string);

    if (!gtmIds.length && !ga4.length && !ua.length) add('tracking.none', 'low', 'No analytics detected', 'Without analytics you can’t measure which pages bring patients or customers.');
    if (!f.some((x) => x.severity !== 'pass')) add('tracking.ok', 'pass', 'Tag setup looks correct', `GTM: ${gtmIds.join(', ') || 'none'}; GA4: ${ga4.join(', ') || 'none'}.`);

    return {
      summary: `GTM ${gtmIds.join(', ') || 'none'}, GA4 ${ga4.join(', ') || 'none'}${ua.length ? `, legacy UA ${ua.join(', ')}` : ''}${pixels.length ? `, pixels: ${pixels.join(', ')}` : ''}`,
      data: { gtmContainers: gtmIds, gtmInHead: gtmLoads.map((g) => g.inHead), noscriptContainers: noscriptIds, ga4, universalAnalytics: ua, directGtag, otherTags: pixels },
      findings: f,
    };
  },
};
