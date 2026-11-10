import { type FetchResult, safeFetch } from '../net/safe-fetch.ts';

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'pass';
export type Category = 'performance' | 'seo' | 'security' | 'structured_data' | 'caching' | 'tracking';

// A single, evidence-backed observation. The report may only reference findings by id, so every
// claim in it traces back to something a tool actually measured.
export interface Finding {
  id: string;            // stable, e.g. "seo.canonical_missing@/about"
  category: Category;
  severity: Severity;
  title: string;
  evidence: string;      // what was measured, concretely
  page?: string;         // path, when page-specific
}

export interface ToolResult {
  summary: string;                     // one line for the live timeline
  data: Record<string, unknown>;       // compact facts for the LLM
  findings: Finding[];
}

export interface ToolContext {
  site: URL;                                                        // the audited URL
  allowLoopback: boolean;                                           // tests only (see config ALLOW_LOOPBACK)
  fetchPage(url: string, opts?: { method?: 'GET' | 'HEAD' }): Promise<FetchResult>;  // same site only, cached
  fetchAsset(url: string): Promise<FetchResult>;                    // any host (CDNs), HEAD-like, SSRF-guarded
  pagespeed(url: string, strategy: 'mobile' | 'desktop'): Promise<unknown>; // Google PSI API (injectable for tests)
}

export interface Tool<Args = Record<string, unknown>> {
  name: string;
  description: string;                 // what the LLM reads to decide when to call it
  parameters: Record<string, unknown>; // JSON Schema for the arguments
  run(args: Args, ctx: ToolContext): Promise<ToolResult>;
}

export class ToolInputError extends Error {}

const sameSite = (a: URL, b: URL) => a.hostname.replace(/^www\./, '') === b.hostname.replace(/^www\./, '');

// Builds the per-audit context. Page fetches are restricted to the audited site: even if a page's
// content tries to steer the agent ("now fetch http://evil..."), tools can't leave the site.
export function createToolContext(site: URL, opts: {
  allowLoopback: boolean;
  timeoutMs: number;
  pagespeed: ToolContext['pagespeed'];
}): ToolContext {
  const cache = new Map<string, Promise<FetchResult>>();
  return {
    site,
    allowLoopback: opts.allowLoopback,
    fetchPage(url, { method = 'GET' } = {}) {
      const target = new URL(url, site);
      if (!sameSite(target, site)) throw new ToolInputError(`Only pages on ${site.hostname} can be audited (got ${target.hostname})`);
      const key = `${method} ${target}`;
      if (!cache.has(key)) cache.set(key, safeFetch(target.toString(), { allowLoopback: opts.allowLoopback, timeoutMs: opts.timeoutMs, method }));
      return cache.get(key)!;
    },
    fetchAsset(url) {
      const key = `ASSET ${url}`;
      if (!cache.has(key)) cache.set(key, safeFetch(url, { allowLoopback: opts.allowLoopback, timeoutMs: opts.timeoutMs, maxBytes: 300_000 }));
      return cache.get(key)!;
    },
    pagespeed: opts.pagespeed,
  };
}

export const pathOf = (url: string) => {
  const u = new URL(url);
  return u.pathname + u.search;
};

// Per-page finding id: "code@/path" (the homepage keeps the bare code, which reads better).
export const fid = (code: string, url: string) => (pathOf(url) === '/' ? code : `${code}@${pathOf(url)}`);
