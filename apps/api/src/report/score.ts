import type { Category, Finding } from '../tools/types.ts';

// Scores are computed by code from the findings, never by the LLM: the same site always gets
// the same score, and every point lost traces to a specific finding.
const PENALTY: Record<Finding['severity'], number> = { critical: 35, high: 20, medium: 8, low: 3, pass: 0 };

export const CATEGORY_WEIGHTS: Record<Category, number> = {
  performance: 0.3, seo: 0.25, security: 0.2, structured_data: 0.1, caching: 0.1, tracking: 0.05,
};

export const CATEGORY_LABELS: Record<Category, string> = {
  performance: 'Performance', seo: 'SEO & indexing', security: 'Security', structured_data: 'Structured data',
  caching: 'Caching & delivery', tracking: 'Analytics & tags',
};

export interface Scores {
  overall: number | null;
  categories: Record<Category, number | null>; // null = not checked
}

export function computeScores(findings: Finding[], psiPerformance: number | null): Scores {
  const categories = {} as Record<Category, number | null>;
  for (const cat of Object.keys(CATEGORY_WEIGHTS) as Category[]) {
    const own = findings.filter((f) => f.category === cat);
    if (!own.length && !(cat === 'performance' && psiPerformance != null)) {
      categories[cat] = null;
      continue;
    }
    // The same issue on several pages counts once at full weight, then half for each repeat:
    // a site-wide template problem shouldn't zero a category on its own.
    const byCode = new Map<string, Finding[]>();
    for (const f of own) byCode.set(f.id.split('@')[0]!, [...(byCode.get(f.id.split('@')[0]!) ?? []), f]);
    let penalty = 0;
    for (const group of byCode.values()) {
      const worst = Math.max(...group.map((f) => PENALTY[f.severity]));
      penalty += worst + (group.length - 1) * worst * 0.5;
    }
    let score = Math.max(0, 100 - penalty);
    // Performance blends Lighthouse's measured score with our own findings.
    if (cat === 'performance' && psiPerformance != null) score = Math.round(0.6 * psiPerformance + 0.4 * score);
    categories[cat] = Math.round(score);
  }

  let weight = 0;
  let sum = 0;
  for (const [cat, w] of Object.entries(CATEGORY_WEIGHTS) as [Category, number][]) {
    if (categories[cat] == null) continue;
    weight += w;
    sum += w * categories[cat]!;
  }
  return { overall: weight ? Math.round(sum / weight) : null, categories };
}
