import * as cheerio from 'cheerio';
import { type Finding, type Tool, pathOf } from './types.ts';

interface Group {
  agents: string[];
  allow: string[];
  disallow: string[];
}

// Minimal robots.txt parser (the parts that matter for an audit): groups by user-agent,
// Allow/Disallow rules, and Sitemap lines.
export function parseRobots(text: string) {
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === 'sitemap') sitemaps.push(value);
    else if (key === 'user-agent') {
      if (!current || !lastWasAgent) groups.push((current = { agents: [], allow: [], disallow: [] }));
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    } else if (current && key === 'disallow') {
      if (value) current.disallow.push(value);
    } else if (current && key === 'allow') current.allow.push(value);
    lastWasAgent = false;
  }
  return { groups, sitemaps };
}

// Google's rule: the most specific (longest) matching rule wins; Allow wins ties.
export function isBlocked(group: Group | undefined, path: string): boolean {
  if (!group) return false;
  const matches = (rule: string) => {
    const pattern = '^' + rule.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$');
    return new RegExp(pattern).test(path);
  };
  const longest = (rules: string[]) => Math.max(-1, ...rules.filter(matches).map((r) => r.length));
  return longest(group.disallow) > longest(group.allow);
}

export const checkRobotsSitemap: Tool<{ url?: string }> = {
  name: 'check_robots_and_sitemap',
  description: 'Fetch and analyse robots.txt (rules for all crawlers, whether the audited page is blocked, declared sitemaps) and the XML sitemap (valid format, number of URLs). Returns sample sitemap URLs you may analyse.',
  parameters: { type: 'object', properties: { url: { type: 'string', description: 'Any URL on the site (defaults to the audited URL)' } } },
  async run({ url }, ctx) {
    const site = new URL(url ?? ctx.site.toString(), ctx.site);
    const f: Finding[] = [];
    const add = (id: string, severity: Finding['severity'], title: string, evidence: string) =>
      f.push({ id, category: 'seo', severity, title, evidence });

    const robotsRes = await ctx.fetchPage(new URL('/robots.txt', site).toString());
    let sitemaps: string[] = [];
    let blocksAll = false;
    let pageBlocked = false;
    if (robotsRes.status === 404) add('seo.robots_missing', 'low', 'No robots.txt', 'Crawlers will assume everything is allowed; a robots.txt is still the standard place to declare your sitemap.');
    else if (robotsRes.status >= 500) add('seo.robots_error', 'high', 'robots.txt returns a server error', `HTTP ${robotsRes.status}. Google treats an unreachable robots.txt as "don't crawl" until it recovers.`);
    else if (robotsRes.status === 200) {
      const parsed = parseRobots(robotsRes.body);
      sitemaps = parsed.sitemaps;
      const star = parsed.groups.find((g) => g.agents.includes('*'));
      const google = parsed.groups.find((g) => g.agents.includes('googlebot')) ?? star;
      blocksAll = isBlocked(google, '/');
      pageBlocked = isBlocked(google, pathOf(ctx.site.toString()));
      if (blocksAll) add('seo.robots_blocks_all', 'critical', 'robots.txt blocks the whole site', 'A "Disallow: /" rule applies to Googlebot, so nothing will be crawled.');
      else if (pageBlocked) add('seo.robots_blocks_page', 'critical', 'robots.txt blocks the audited page', `${pathOf(ctx.site.toString())} matches a Disallow rule.`);
    }

    // Sitemap: declared ones first, then the conventional location.
    const candidates = sitemaps.length ? sitemaps : [new URL('/sitemap.xml', site).toString()];
    let urlCount = 0;
    let sampleUrls: string[] = [];
    let sitemapOk = false;
    for (const sm of candidates.slice(0, 2)) {
      let res;
      try {
        res = await ctx.fetchPage(sm);
      } catch {
        continue; // e.g. a sitemap declared on another domain
      }
      if (res.status !== 200) continue;
      const $ = cheerio.load(res.body, { xml: true });
      const isIndex = $('sitemapindex').length > 0;
      if (!$('urlset').length && !isIndex) {
        add('seo.sitemap_invalid', 'medium', 'Sitemap is not valid XML', `${sm} has no <urlset> or <sitemapindex> element.`);
        continue;
      }
      sitemapOk = true;
      const locs = $('loc').map((_, el) => $(el).text().trim()).get();
      urlCount += locs.length;
      sampleUrls = sampleUrls.concat(isIndex ? [] : locs).slice(0, 8);
      if (ctx.site.protocol === 'https:' && locs.some((l) => l.startsWith('http://'))) {
        add('seo.sitemap_http_urls', 'low', 'Sitemap lists http:// URLs on an https site', 'Every listed URL then redirects; list the final https URLs.');
      }
      if (isIndex) add('seo.sitemap_index', 'pass', 'Sitemap index found', `${sm} references ${locs.length} sitemaps.`);
    }
    if (!sitemapOk) add('seo.sitemap_missing', 'medium', 'No XML sitemap found', `Checked ${candidates.slice(0, 2).join(', ')}. A sitemap helps search engines discover every page.`);
    else if (!sitemaps.length) add('seo.sitemap_not_declared', 'low', 'Sitemap not declared in robots.txt', 'Add a "Sitemap:" line so all crawlers find it.');
    if (!blocksAll && !pageBlocked && robotsRes.status === 200) add('seo.robots_ok', 'pass', 'robots.txt allows crawling', 'No Disallow rule blocks the site or the audited page.');

    return {
      summary: `robots.txt ${robotsRes.status === 200 ? (blocksAll ? 'BLOCKS ALL' : 'ok') : `HTTP ${robotsRes.status}`}, sitemap ${sitemapOk ? `${urlCount} URLs` : 'missing'}`,
      data: { robotsStatus: robotsRes.status, declaredSitemaps: sitemaps, blocksAll, auditedPageBlocked: pageBlocked, sitemapUrlCount: urlCount, sampleUrls },
      findings: f,
    };
  },
};
