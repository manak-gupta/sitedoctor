import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeAgentLlm, sensibleAgent } from '../llm/fake-agent.ts';
import { CORE_TOOLS } from '../tools/index.ts';
import { createToolContext, type Finding, type ToolContext } from '../tools/types.ts';
import { computeScores } from '../report/score.ts';
import { validateReport } from '../report/validate.ts';
import { sampleHtml, startFixtureSite } from '../test/fixture-server.ts';
import { runAgent, type StepRecord } from './agent.ts';

const PSI = { lighthouseResult: { categories: { performance: { score: 0.55 } }, audits: { 'largest-contentful-paint': { numericValue: 3100 } } } };

describe('agent loop', () => {
  let site: Awaited<ReturnType<typeof startFixtureSite>>;
  let ctx: () => ToolContext;
  before(async () => {
    site = await startFixtureSite({
      '/': { body: sampleHtml({ head: '<meta name="robots" content="noindex">', body: '<a href="tel:+911">Call</a>' }) },
      '/about': { body: sampleHtml() },
      '/robots.txt': { body: 'User-agent: *\nAllow: /\n', headers: { 'content-type': 'text/plain' } },
    });
    // A fresh context per audit (each audit has its own fetch cache).
    ctx = () => createToolContext(new URL(site.url('/')), { allowLoopback: true, timeoutMs: 5_000, pagespeed: async () => PSI });
  });
  after(() => site.close());

  const run = (llm: FakeAgentLlm, maxSteps = 8) => {
    const steps: StepRecord[] = [];
    return runAgent(ctx(), llm, { maxSteps, onStep: async (s) => void steps.push(s) }).then((outcome) => ({ outcome, steps }));
  };

  test('a well-behaved agent runs every core check, then a grounded report is produced', async () => {
    const { outcome, steps } = await run(new FakeAgentLlm());
    const toolsRun = new Set(steps.filter((s) => s.kind === 'tool').map((s) => s.tool));
    for (const t of CORE_TOOLS) assert.ok(toolsRun.has(t), `${t} ran`);
    assert.equal(steps.at(-1)!.kind, 'report');
    assert.ok(outcome.report.priorities.length > 0);
    const ids = new Set(outcome.findings.map((f) => f.id));
    assert.ok(outcome.report.priorities.every((p) => p.findingIds.every((id) => ids.has(id))), 'every priority cites real evidence');
    assert.equal(outcome.report.priorities[0]!.findingIds[0], 'seo.noindex', 'the critical noindex issue comes first');
    assert.ok(outcome.scores.overall != null && outcome.scores.overall < 100);
    assert.equal(outcome.usage.inputTokens, 2000);
  });

  test('invented finding ids are removed; a priority with no real evidence is dropped', async () => {
    const llm = new FakeAgentLlm((req, turn) => turn === 0 ? sensibleAgent(req, 0) : {
      text: '',
      calls: [{ id: 's', name: 'submit_report', args: {
        summary: 'x',
        priorities: [
          { title: 'Real', impact: 'high', effort: 'low', why: 'w', fix: 'f', findingIds: ['seo.noindex', 'made.up.issue'] },
          { title: 'Invented', impact: 'high', effort: 'low', why: 'w', fix: 'f', findingIds: ['totally.fake'] },
        ],
      } }],
    });
    const { outcome } = await run(llm);
    assert.equal(outcome.report.rejectedReferences, 2);
    assert.ok(!outcome.report.priorities.some((p) => p.title === 'Invented'));
    assert.deepEqual(outcome.report.priorities.find((p) => p.title === 'Real')!.findingIds, ['seo.noindex']);
  });

  test('serious findings the model left out are added back by the guardrail', async () => {
    const llm = new FakeAgentLlm((req, turn) => turn === 0 ? sensibleAgent(req, 0) : {
      text: '', calls: [{ id: 's', name: 'submit_report', args: { summary: 'All good!', priorities: [] } }],
    });
    const { outcome } = await run(llm);
    assert.ok(outcome.report.addedByGuardrail >= 1);
    const added = outcome.report.priorities.find((p) => p.findingIds.includes('seo.noindex'));
    assert.equal(added?.source, 'guardrail');
  });

  test('a report submitted before the required checks is bounced back to the agent', async () => {
    const llm = new FakeAgentLlm((req, turn) => {
      if (turn === 0) return { text: '', calls: [{ id: 'early', name: 'submit_report', args: { summary: 'done', priorities: [] } }] };
      return sensibleAgent(req, turn - 1);
    });
    const { outcome } = await run(llm);
    const bounce = llm.requests[1]!.messages.at(-1) as { role: 'tool'; results: { output: { error?: string } }[] };
    assert.match(bounce.results[0]!.output.error!, /run these required checks first/);
    assert.ok(outcome.findings.length > 0);
  });

  test('when the budget runs out, missing core checks run anyway and a report is still produced', async () => {
    // A stubborn model that keeps calling the same tool and never submits.
    const llm = new FakeAgentLlm(() => ({ text: '', calls: [{ id: 'x', name: 'analyze_page', args: { url: '/' } }] }));
    const { outcome, steps } = await run(llm, 3);
    const guarded = new Set(steps.filter((s) => s.kind === 'guardrail').map((s) => s.tool));
    assert.ok(guarded.has('check_indexing') && guarded.has('check_tracking'));
    assert.equal(steps.filter((s) => s.kind === 'tool' && s.tool === 'analyze_page').length, 1, 'duplicate calls are not re-run');
    assert.ok(outcome.report.priorities.length > 0, 'fallback report built from findings');
  });

  test('unknown tools and tool errors go back to the model instead of crashing the audit', async () => {
    const llm = new FakeAgentLlm((req, turn) => turn === 0
      ? { text: '', calls: [{ id: 'a', name: 'hack_the_planet', args: {} }, { id: 'b', name: 'analyze_page', args: { url: 'https://evil.example/' } }] }
      : sensibleAgent(req, turn - 1));
    const { outcome, steps } = await run(llm);
    const firstResults = (llm.requests[1]!.messages.at(-1) as { results: { output: { error?: string } }[] }).results;
    assert.match(firstResults[0]!.output.error!, /Unknown tool/);
    assert.match(firstResults[1]!.output.error!, /Only pages on/);
    assert.ok(steps.some((s) => s.kind === 'error'));
    assert.ok(outcome.report.priorities.length > 0);
  });
});

describe('scoring', () => {
  const f = (id: string, category: Finding['category'], severity: Finding['severity']): Finding => ({ id, category, severity, title: id, evidence: '' });

  test('deterministic, category-weighted, unchecked categories excluded', () => {
    const s = computeScores([f('seo.noindex', 'seo', 'critical'), f('security.no_hsts', 'security', 'medium')], null);
    assert.equal(s.categories.seo, 65);
    assert.equal(s.categories.security, 92);
    assert.equal(s.categories.tracking, null);
    assert.equal(s.overall, Math.round((0.25 * 65 + 0.2 * 92) / 0.45));
  });

  test('the same issue on several pages costs less than distinct issues', () => {
    const repeated = computeScores([f('seo.h1_missing', 'seo', 'medium'), f('seo.h1_missing@/a', 'seo', 'medium'), f('seo.h1_missing@/b', 'seo', 'medium')], null);
    const distinct = computeScores([f('seo.a', 'seo', 'medium'), f('seo.b', 'seo', 'medium'), f('seo.c', 'seo', 'medium')], null);
    assert.ok(repeated.categories.seo! > distinct.categories.seo!);
  });

  test('performance blends the Lighthouse score with our findings', () => {
    assert.equal(computeScores([], 80).categories.performance, 88);
  });
});

describe('report validation', () => {
  test('clips text, enforces enums and tolerates garbage input', () => {
    const findings: Finding[] = [{ id: 'a', category: 'seo', severity: 'medium', title: 'A', evidence: 'e' }];
    const r = validateReport({ summary: 'x'.repeat(5000), priorities: [{ impact: 'catastrophic', effort: 42, findingIds: ['a'] }, null, 'nope'] }, findings);
    assert.equal(r.summary.length, 1200);
    assert.equal(r.priorities[0]!.impact, 'medium');
    assert.equal(r.priorities[0]!.title, 'A');
    assert.deepEqual(validateReport(null, findings).priorities, []);
  });
});
