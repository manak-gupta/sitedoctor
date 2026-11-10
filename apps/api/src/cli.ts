// Run an audit from the terminal, no database or web app needed:
//   npm run audit -w @sitedoctor/api -- https://example.com
import { loadConfig } from './config.ts';
import { runAgent } from './agent/agent.ts';
import { createAgentLlm, createPagespeed } from './factory.ts';
import { parseAuditUrl } from './net/safe-fetch.ts';
import { CATEGORY_LABELS } from './report/score.ts';
import { createToolContext } from './tools/types.ts';

const input = process.argv[2];
if (!input) {
  console.error('Usage: npm run audit -- <url>');
  process.exit(1);
}
process.env.WEB_ORIGIN ??= 'http://localhost';
process.env.DATABASE_URL ??= 'postgres://unused/db';
const config = loadConfig();
const site = parseAuditUrl(input, { allowLoopback: config.ALLOW_LOOPBACK });
const ctx = createToolContext(site, { allowLoopback: config.ALLOW_LOOPBACK, timeoutMs: config.FETCH_TIMEOUT_MS, pagespeed: createPagespeed(config) });

const t0 = performance.now();
const outcome = await runAgent(ctx, createAgentLlm(config), {
  maxSteps: config.AGENT_MAX_STEPS,
  onStep: async (s) => {
    const t = ((performance.now() - t0) / 1000).toFixed(1).padStart(5);
    console.log(`${t}s  ${s.kind.padEnd(9)} ${(s.tool ?? '').padEnd(24)} ${s.summary}${s.durationMs ? `  (${s.durationMs} ms)` : ''}`);
  },
});

console.log(`\nScore: ${outcome.scores.overall}/100   (${outcome.steps} agent turns, ${outcome.usage.inputTokens} in / ${outcome.usage.outputTokens} out tokens)`);
for (const [cat, label] of Object.entries(CATEGORY_LABELS)) console.log(`  ${label.padEnd(20)} ${outcome.scores.categories[cat as keyof typeof CATEGORY_LABELS] ?? 'n/a'}`);
console.log(`\n${outcome.report.summary}\n`);
outcome.report.priorities.forEach((p, i) => console.log(`${i + 1}. [${p.impact} impact / ${p.effort} effort${p.source === 'guardrail' ? ' / guardrail' : ''}] ${p.title}\n   Fix: ${p.fix}\n   Evidence: ${p.findingIds.join(', ')}`));
if (outcome.report.rejectedReferences) console.log(`\n(${outcome.report.rejectedReferences} invented finding references were removed)`);
