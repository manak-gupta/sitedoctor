import { fetchJsonWithRetry } from '../llm/http.ts';
import { type Finding, type Tool } from './types.ts';

// Shape of the parts of the PageSpeed Insights v5 response we use.
interface PsiResponse {
  lighthouseResult?: {
    categories?: Record<string, { score: number | null }>;
    audits?: Record<string, {
      title?: string; numericValue?: number; displayValue?: string; score?: number | null;
      details?: { type?: string; overallSavingsMs?: number };
    }>;
  };
  loadingExperience?: {
    overall_category?: string;
    metrics?: Record<string, { percentile?: number; category?: string }>;
  };
}

// Calls Google's PageSpeed Insights API (Lighthouse lab data + Chrome UX Report field data).
export function createPagespeedClient(apiKey?: string) {
  return async (url: string, strategy: 'mobile' | 'desktop') => {
    const q = new URLSearchParams({ url, strategy });
    for (const c of ['performance', 'seo', 'accessibility', 'best-practices']) q.append('category', c);
    if (apiKey) q.set('key', apiKey);
    return fetchJsonWithRetry<PsiResponse>(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${q}`, {}, {
      timeoutMs: 90_000, retries: 2, baseDelayMs: 3_000,
    });
  };
}

export const runPagespeed: Tool<{ url?: string; strategy?: 'mobile' | 'desktop' }> = {
  name: 'run_pagespeed',
  description: 'Run Google PageSpeed Insights (Lighthouse) for a URL: performance/SEO/accessibility scores, lab Core Web Vitals (LCP, CLS, TBT), real-user field data (LCP, INP, CLS from the Chrome UX Report) and the biggest optimisation opportunities. Slow (20-40 s): run it once, usually for mobile.',
  parameters: {
    type: 'object',
    properties: { url: { type: 'string' }, strategy: { type: 'string', enum: ['mobile', 'desktop'] } },
  },
  async run({ url, strategy = 'mobile' }, ctx) {
    const target = new URL(url ?? ctx.site.toString(), ctx.site).toString();
    let psi: PsiResponse;
    try {
      psi = (await ctx.pagespeed(target, strategy)) as PsiResponse;
    } catch (err) {
      const message = (err as Error).message;
      // Without a key, requests share Google's anonymous quota, which is usually exhausted.
      const reason = /429|quota/i.test(message) ? 'daily quota exhausted: set PAGESPEED_API_KEY' : message.slice(0, 120);
      return { summary: `PageSpeed Insights unavailable (${reason})`, data: { error: message.slice(0, 300) }, findings: [] };
    }

    const lh = psi.lighthouseResult ?? {};
    const audits = lh.audits ?? {};
    const score = (c: string) => (lh.categories?.[c]?.score == null ? null : Math.round(lh.categories[c]!.score! * 100));
    const metric = (id: string) => audits[id]?.numericValue ?? null;
    const lcp = metric('largest-contentful-paint');
    const cls = metric('cumulative-layout-shift');
    const tbt = metric('total-blocking-time');
    const field = psi.loadingExperience?.metrics ?? {};
    const fieldInp = field.INTERACTION_TO_NEXT_PAINT?.percentile ?? null;
    const fieldLcp = field.LARGEST_CONTENTFUL_PAINT_MS;

    const f: Finding[] = [];
    const add = (id: string, severity: Finding['severity'], title: string, evidence: string) =>
      f.push({ id, category: 'performance', severity, title, evidence });
    const perf = score('performance');
    if (perf != null && perf < 50) add('performance.psi_score', 'critical', `Poor ${strategy} performance score (${perf}/100)`, `Lighthouse performance ${perf}/100 on ${strategy}.`);
    else if (perf != null && perf < 90) add('performance.psi_score', 'medium', `${strategy} performance score needs improvement (${perf}/100)`, `Lighthouse performance ${perf}/100 (good is 90+).`);
    else if (perf != null) add('performance.psi_score', 'pass', `Good ${strategy} performance score (${perf}/100)`, 'Lighthouse performance is 90+.');
    if (lcp != null && lcp > 4000) add('performance.lcp', 'high', 'Slow Largest Contentful Paint', `Lab LCP ${(lcp / 1000).toFixed(1)} s (good: ≤ 2.5 s).`);
    else if (lcp != null && lcp > 2500) add('performance.lcp', 'medium', 'Largest Contentful Paint needs improvement', `Lab LCP ${(lcp / 1000).toFixed(1)} s (good: ≤ 2.5 s).`);
    if (cls != null && cls > 0.25) add('performance.cls', 'high', 'Severe layout shift (CLS)', `CLS ${cls.toFixed(2)} (good: ≤ 0.1).`);
    else if (cls != null && cls > 0.1) add('performance.cls', 'medium', 'Layout shift needs improvement (CLS)', `CLS ${cls.toFixed(2)} (good: ≤ 0.1).`);
    if (tbt != null && tbt > 600) add('performance.tbt', 'high', 'Main thread blocked by JavaScript', `Total Blocking Time ${Math.round(tbt)} ms (good: ≤ 200 ms).`);
    else if (tbt != null && tbt > 200) add('performance.tbt', 'medium', 'JavaScript blocks interactivity', `Total Blocking Time ${Math.round(tbt)} ms (good: ≤ 200 ms).`);
    if (fieldInp != null && fieldInp > 500) add('performance.field_inp', 'high', 'Real users see slow interactions (INP)', `Field INP p75 ${fieldInp} ms (good: ≤ 200 ms).`);
    else if (fieldInp != null && fieldInp > 200) add('performance.field_inp', 'medium', 'Interaction latency needs improvement (INP)', `Field INP p75 ${fieldInp} ms (good: ≤ 200 ms).`);
    if (fieldLcp?.category === 'SLOW') add('performance.field_lcp', 'high', 'Real users see slow loading (field LCP)', `Field LCP p75 ${fieldLcp.percentile} ms.`);

    const opportunities = Object.entries(audits)
      .filter(([, a]) => a.details?.type === 'opportunity' && (a.details.overallSavingsMs ?? 0) >= 300)
      .sort(([, a], [, b]) => (b.details!.overallSavingsMs ?? 0) - (a.details!.overallSavingsMs ?? 0))
      .slice(0, 4);
    for (const [id, a] of opportunities) {
      add(`performance.opportunity.${id}`, 'medium', a.title ?? id, `Estimated savings ${Math.round(a.details!.overallSavingsMs!)} ms${a.displayValue ? ` (${a.displayValue})` : ''}.`);
    }

    return {
      summary: `${strategy}: performance ${perf ?? 'n/a'}, SEO ${score('seo') ?? 'n/a'}, LCP ${lcp ? `${(lcp / 1000).toFixed(1)} s` : 'n/a'}, CLS ${cls?.toFixed(2) ?? 'n/a'}`,
      data: {
        strategy, scores: { performance: perf, seo: score('seo'), accessibility: score('accessibility'), bestPractices: score('best-practices') },
        lab: { lcpMs: lcp, cls, tbtMs: tbt, fcpMs: metric('first-contentful-paint') },
        field: Object.fromEntries(Object.entries(field).map(([k, v]) => [k, { p75: v.percentile, category: v.category }])),
        opportunities: opportunities.map(([id, a]) => ({ id, title: a.title, savingsMs: Math.round(a.details!.overallSavingsMs ?? 0) })),
      },
      findings: f,
    };
  },
};
