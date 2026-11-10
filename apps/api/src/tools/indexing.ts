import * as cheerio from 'cheerio';
import { type Finding, type Tool, fid, pathOf } from './types.ts';

const norm = (u: string) => {
  const x = new URL(u);
  x.hash = '';
  return x.toString().replace(/\/$/, '');
};

// check_indexing: can search engines index this page, and what will they show?
export const checkIndexing: Tool<{ url: string }> = {
  name: 'check_indexing',
  description: 'Check indexing signals on one page: meta robots and X-Robots-Tag (noindex/nofollow), canonical URL, title and meta description, H1 headings, Open Graph tags and hreflang.',
  parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
  async run({ url }, ctx) {
    const res = await ctx.fetchPage(url);
    const page = res.url;
    const $ = cheerio.load(res.body);
    const f: Finding[] = [];
    const add = (code: string, severity: Finding['severity'], title: string, evidence: string) =>
      f.push({ id: fid(code, page), category: 'seo', severity, title, evidence, page: pathOf(page) });

    const metaRobots = $('meta[name="robots" i], meta[name="googlebot" i]').map((_, el) => $(el).attr('content') ?? '').get().join(', ').toLowerCase();
    const headerRobots = (res.headers['x-robots-tag'] ?? '').toLowerCase();
    const robots = `${metaRobots} ${headerRobots}`;
    if (robots.includes('noindex')) {
      add('seo.noindex', 'critical', 'Page is blocked from search results (noindex)',
        `Found noindex in ${metaRobots.includes('noindex') ? '<meta name="robots">' : 'the X-Robots-Tag header'}: "${(metaRobots || headerRobots).trim()}".`);
    }
    if (robots.includes('nofollow')) add('seo.nofollow', 'medium', 'Links on this page are not followed (nofollow)', `Robots directive: "${robots.trim()}".`);

    const canonicals = $('link[rel="canonical"]').map((_, el) => $(el).attr('href') ?? '').get();
    if (!canonicals.length) add('seo.canonical_missing', 'medium', 'No canonical URL', 'Without rel="canonical", duplicate URLs (tracking parameters, www vs non-www) can split ranking signals.');
    else if (canonicals.length > 1) add('seo.canonical_multiple', 'high', 'Multiple canonical tags', `Found ${canonicals.length}: ${canonicals.join(', ')}. Search engines may ignore all of them.`);
    else {
      const resolved = new URL(canonicals[0]!, page).toString();
      if (norm(resolved) !== norm(page)) add('seo.canonical_points_elsewhere', 'medium', 'Canonical points to a different URL', `This page (${page}) declares ${resolved} as canonical, so it may not be indexed itself.`);
      if (!/^https?:\/\//i.test(canonicals[0]!)) add('seo.canonical_relative', 'low', 'Canonical URL is relative', `rel="canonical" href="${canonicals[0]}"; an absolute URL is more robust.`);
    }

    const title = $('title').first().text().trim();
    if (!title) add('seo.title_missing', 'high', 'Missing page title', 'The <title> is the clickable headline in search results.');
    else if (title.length < 15 || title.length > 65) add('seo.title_length', 'low', 'Title length outside the ideal range', `"${title}" is ${title.length} characters (aim for about 30–60).`);

    const description = $('meta[name="description" i]').attr('content')?.trim() ?? '';
    if (!description) add('seo.description_missing', 'medium', 'Missing meta description', 'Search engines will pick a random text snippet instead.');
    else if (description.length < 50 || description.length > 165) add('seo.description_length', 'low', 'Meta description length outside the ideal range', `${description.length} characters (aim for about 70–160).`);

    const h1s = $('h1').map((_, el) => $(el).text().trim()).get();
    if (!h1s.length) add('seo.h1_missing', 'medium', 'No H1 heading', 'Each page should have one main heading describing its content.');
    else if (h1s.length > 1) add('seo.h1_multiple', 'low', 'Multiple H1 headings', `${h1s.length} H1s: ${h1s.slice(0, 3).map((h) => `"${h}"`).join(', ')}.`);

    const og = { title: $('meta[property="og:title"]').attr('content'), image: $('meta[property="og:image"]').attr('content') };
    if (!og.title || !og.image) add('seo.open_graph_incomplete', 'low', 'Incomplete social sharing tags (Open Graph)', `Missing ${[!og.title && 'og:title', !og.image && 'og:image'].filter(Boolean).join(' and ')}: links shared on WhatsApp/LinkedIn show no preview.`);

    const hreflangs = $('link[rel="alternate"][hreflang]').map((_, el) => $(el).attr('hreflang') ?? '').get();
    const badLang = hreflangs.filter((l) => !/^(x-default|[a-z]{2,3}(-[A-Za-z]{2,4})?)$/.test(l));
    if (badLang.length) add('seo.hreflang_invalid', 'low', 'Invalid hreflang values', `Unrecognised codes: ${badLang.join(', ')}.`);

    if (!f.some((x) => ['critical', 'high'].includes(x.severity))) {
      add('seo.indexable', 'pass', 'Page is indexable with a title', 'No noindex directive; a title is present.');
    }

    return {
      summary: `${robots.includes('noindex') ? 'NOINDEX' : 'indexable'}, canonical ${canonicals.length ? 'present' : 'missing'}, title ${title.length} chars, ${h1s.length} H1`,
      data: { url: page, title, description, h1s, canonicals, robots: robots.trim() || null, openGraph: og, hreflangs },
      findings: f,
    };
  },
};
