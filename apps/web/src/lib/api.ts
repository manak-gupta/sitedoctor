export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'pass';
export type Category = 'performance' | 'seo' | 'security' | 'structured_data' | 'caching' | 'tracking';

export interface Finding {
  id: string;
  category: Category;
  severity: Severity;
  title: string;
  evidence: string;
  page?: string;
}

export interface Priority {
  title: string;
  impact: 'high' | 'medium' | 'low';
  effort: 'low' | 'medium' | 'high';
  why: string;
  fix: string;
  findingIds: string[];
  source: 'agent' | 'guardrail';
}

export interface Audit {
  id: string;
  url: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  score: number | null;
  scores: Record<Category, number | null> | null;
  findings: Finding[];
  report: { summary: string; priorities: Priority[]; rejectedReferences: number; addedByGuardrail: number } | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface Step {
  seq: number;
  kind: 'thinking' | 'tool' | 'guardrail' | 'report' | 'error';
  tool: string | null;
  summary: string;
  durationMs: number | null;
}

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.message ?? `Request failed (${res.status})`);
  return data as T;
}

export const api = {
  createAudit: (url: string) => request<{ audit: Audit; reused: boolean }>('POST', '/audits', { url }),
  getAudit: (id: string) => request<{ audit: Audit; steps: Step[] }>('GET', `/audits/${id}`),
  eventsUrl: (id: string) => `/api/audits/${id}/events`,
  pdfUrl: (id: string) => `/api/audits/${id}/report.pdf`,
};

export const CATEGORY_LABELS: Record<Category, string> = {
  performance: 'Performance', seo: 'SEO & indexing', security: 'Security', structured_data: 'Structured data',
  caching: 'Caching & delivery', tracking: 'Analytics & tags',
};

export const TOOL_LABELS: Record<string, string> = {
  analyze_page: 'Page analysis', check_indexing: 'Indexing signals', check_robots_and_sitemap: 'robots.txt & sitemap',
  check_structured_data: 'Structured data', check_https_security: 'HTTPS & security', check_caching_and_cdn: 'Caching & CDN',
  run_pagespeed: 'PageSpeed Insights', check_tracking: 'Analytics & tags',
};
