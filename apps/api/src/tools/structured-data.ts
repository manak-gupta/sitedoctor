import * as cheerio from 'cheerio';
import { type Finding, type Tool, fid, pathOf } from './types.ts';

// Properties Google needs for rich results / knowledge panels, per schema.org type.
const REQUIRED: Record<string, string[]> = {
  Organization: ['name', 'url', 'logo'],
  LocalBusiness: ['name', 'address', 'telephone'],
  MedicalClinic: ['name', 'address', 'telephone'],
  Dentist: ['name', 'address', 'telephone'],
  Physician: ['name', 'address', 'telephone'],
  Hospital: ['name', 'address', 'telephone'],
  Restaurant: ['name', 'address', 'telephone'],
  Article: ['headline', 'datePublished', 'author'],
  BlogPosting: ['headline', 'datePublished', 'author'],
  Product: ['name', 'offers'],
  WebSite: ['name', 'url'],
  BreadcrumbList: ['itemListElement'],
  FAQPage: ['mainEntity'],
  Event: ['name', 'startDate', 'location'],
};
const LOCAL_TYPES = ['LocalBusiness', 'MedicalClinic', 'Dentist', 'Physician', 'Hospital', 'Restaurant', 'MedicalBusiness', 'Store'];

type Node = Record<string, unknown>;

// JSON-LD may nest everything under @graph, or put several items in an array.
function flatten(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(flatten);
  if (value && typeof value === 'object') {
    const node = value as Node;
    return [node, ...(Array.isArray(node['@graph']) ? flatten(node['@graph']) : [])];
  }
  return [];
}

const typesOf = (n: Node) => (Array.isArray(n['@type']) ? n['@type'] : [n['@type']]).filter((t): t is string => typeof t === 'string');

export const checkStructuredData: Tool<{ url: string }> = {
  name: 'check_structured_data',
  description: 'Extract and validate structured data (JSON-LD and microdata) on a page: parse errors, schema.org types, and required properties for rich results (Organization, LocalBusiness/MedicalClinic, Article, Product, FAQ, Breadcrumbs...).',
  parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
  async run({ url }, ctx) {
    const res = await ctx.fetchPage(url);
    const page = res.url;
    const $ = cheerio.load(res.body);
    const f: Finding[] = [];
    const add = (code: string, severity: Finding['severity'], title: string, evidence: string) =>
      f.push({ id: fid(code, page), category: 'structured_data', severity, title, evidence, page: pathOf(page) });

    const nodes: Node[] = [];
    let invalid = 0;
    $('script[type="application/ld+json"]').each((_, el) => {
      try {
        nodes.push(...flatten(JSON.parse($(el).text())));
      } catch {
        invalid++;
      }
    });
    if (invalid) add('schema.invalid_jsonld', 'high', 'Invalid JSON-LD', `${invalid} JSON-LD block(s) contain malformed JSON, so search engines ignore them entirely.`);

    const types = [...new Set(nodes.flatMap(typesOf))];
    const microdata = [...new Set($('[itemtype]').map((_, el) => ($(el).attr('itemtype') ?? '').split('/').pop()).get())];

    for (const node of nodes) {
      for (const type of typesOf(node)) {
        const missing = (REQUIRED[type] ?? []).filter((p) => node[p] === undefined || node[p] === '');
        if (missing.length) add(`schema.missing_props.${type}`, 'medium', `${type} schema is missing required properties`, `Missing: ${missing.join(', ')}.`);
      }
    }

    const looksLocal = $('a[href^="tel:"]').length > 0 || /\b(clinic|dentist|hospital|doctor|appointment)\b/i.test($('title').text());
    const hasLocal = [...types, ...microdata].some((t) => LOCAL_TYPES.includes(t));
    if (!types.length && !microdata.length) {
      add('schema.none', looksLocal ? 'high' : 'medium', 'No structured data', looksLocal
        ? 'This looks like a local business (phone link or clinic keywords) but has no schema.org markup, so it can’t get rich results or a complete Google Business panel.'
        : 'No JSON-LD or microdata found; structured data enables rich results in Google.');
    } else if (looksLocal && !hasLocal) {
      add('schema.local_business_missing', 'medium', 'No LocalBusiness / MedicalClinic schema', `Types present: ${types.join(', ') || microdata.join(', ')}. A local business should declare its name, address, phone and opening hours.`);
    }
    if (types.length && !f.some((x) => x.severity !== 'pass')) add('schema.valid', 'pass', 'Structured data is valid', `Types: ${types.join(', ')}.`);

    return {
      summary: types.length || microdata.length ? `JSON-LD types: ${types.join(', ') || 'none'}${microdata.length ? `; microdata: ${microdata.join(', ')}` : ''}` : 'no structured data',
      data: { url: page, jsonLdTypes: types, microdataTypes: microdata, invalidBlocks: invalid, looksLikeLocalBusiness: looksLocal },
      findings: f,
    };
  },
};
