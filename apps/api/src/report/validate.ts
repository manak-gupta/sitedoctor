import type { Finding } from '../tools/types.ts';

export interface Priority {
  title: string;
  impact: 'high' | 'medium' | 'low';
  effort: 'low' | 'medium' | 'high';
  why: string;          // plain-English consequence for the business
  fix: string;          // concrete steps
  findingIds: string[]; // evidence: must exist in the tool results
  source: 'agent' | 'guardrail';
}

export interface Report {
  summary: string;
  priorities: Priority[];
  rejectedReferences: number;   // finding ids the model cited that don't exist
  addedByGuardrail: number;     // serious findings the model left out, added back
}

// JSON schema for the submit_report tool (what the model must produce).
export const REPORT_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: '2-3 plain-English sentences for a non-technical business owner' },
    priorities: {
      type: 'array',
      description: 'Most important first, at most 10. Group related findings into one priority.',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          impact: { type: 'string', enum: ['high', 'medium', 'low'] },
          effort: { type: 'string', enum: ['low', 'medium', 'high'] },
          why: { type: 'string', description: 'Why it matters for visitors, search visibility or conversions' },
          fix: { type: 'string', description: 'Concrete steps: what to change and where' },
          findingIds: { type: 'array', items: { type: 'string' }, description: 'Ids of the findings this priority addresses (from tool results)' },
        },
        required: ['title', 'impact', 'effort', 'why', 'fix', 'findingIds'],
      },
    },
  },
  required: ['summary', 'priorities'],
};

const SEVERITY_RANK = { critical: 0, high: 1, medium: 2, low: 3, pass: 4 } as const;
const clip = (s: unknown, n: number) => (typeof s === 'string' ? s.trim().slice(0, n) : '');
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);

// The model's report is untrusted input. Same principle as DocuMind's citation check:
//  1. Every priority must cite findings that really exist; invented ids are removed, and a
//     priority left with no real evidence is dropped.
//  2. Nothing serious may be silently omitted: critical/high findings the model didn't cover
//     are added back as guardrail priorities.
export function validateReport(raw: unknown, findings: Finding[]): Report {
  const known = new Map(findings.filter((f) => f.severity !== 'pass').map((f) => [f.id, f]));
  const input = (raw && typeof raw === 'object' ? raw : {}) as { summary?: unknown; priorities?: unknown };
  let rejectedReferences = 0;
  const priorities: Priority[] = [];

  for (const p of Array.isArray(input.priorities) ? input.priorities.slice(0, 12) : []) {
    const item = (p ?? {}) as Record<string, unknown>;
    const cited = Array.isArray(item.findingIds) ? item.findingIds.filter((x): x is string => typeof x === 'string') : [];
    const real = [...new Set(cited.filter((id) => known.has(id)))];
    rejectedReferences += cited.length - cited.filter((id) => known.has(id)).length;
    if (!real.length) continue;
    priorities.push({
      title: clip(item.title, 140) || known.get(real[0]!)!.title,
      impact: oneOf(item.impact, ['high', 'medium', 'low'] as const, 'medium'),
      effort: oneOf(item.effort, ['low', 'medium', 'high'] as const, 'medium'),
      why: clip(item.why, 800),
      fix: clip(item.fix, 1500),
      findingIds: real,
      source: 'agent',
    });
  }

  const covered = new Set(priorities.flatMap((p) => p.findingIds));
  const omitted = [...known.values()]
    .filter((f) => (f.severity === 'critical' || f.severity === 'high') && !covered.has(f.id))
    .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  for (const f of omitted) {
    priorities.push({
      title: f.title, impact: 'high', effort: 'medium', why: f.evidence, fix: 'See the evidence above; this issue was detected by an automated check.',
      findingIds: [f.id], source: 'guardrail',
    });
  }

  return {
    summary: clip(input.summary, 1200) || fallbackSummary(findings),
    priorities: priorities.slice(0, 12),
    rejectedReferences,
    addedByGuardrail: omitted.length,
  };
}

// Used when the model produced no usable report at all: the audit still completes.
export function fallbackReport(findings: Finding[]): Report {
  const top = findings.filter((f) => f.severity !== 'pass')
    .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]).slice(0, 10);
  return {
    summary: fallbackSummary(findings),
    priorities: top.map((f) => ({
      title: f.title, impact: f.severity === 'critical' || f.severity === 'high' ? 'high' : f.severity === 'medium' ? 'medium' : 'low',
      effort: 'medium', why: f.evidence, fix: 'See the evidence; this issue was detected by an automated check.',
      findingIds: [f.id], source: 'guardrail',
    })),
    rejectedReferences: 0,
    addedByGuardrail: top.length,
  };
}

function fallbackSummary(findings: Finding[]): string {
  const issues = findings.filter((f) => f.severity !== 'pass');
  const serious = issues.filter((f) => f.severity === 'critical' || f.severity === 'high').length;
  return `The audit found ${issues.length} issues, ${serious} of them serious. The most important are listed first below.`;
}
