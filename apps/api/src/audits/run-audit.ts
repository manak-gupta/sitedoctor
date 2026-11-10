import type pg from 'pg';
import type { Config } from '../config.ts';
import { runAgent } from '../agent/agent.ts';
import type { AgentLlm } from '../llm/agent-llm.ts';
import { createToolContext, type ToolContext } from '../tools/types.ts';

export interface AuditDeps {
  pool: pg.Pool;
  llm: AgentLlm;
  config: Pick<Config, 'AGENT_MAX_STEPS' | 'ALLOW_LOOPBACK' | 'FETCH_TIMEOUT_MS'>;
  pagespeed: ToolContext['pagespeed'];
}

// The worker's job handler: run the agent on one audit, recording every step as it happens.
export async function runAudit(deps: AuditDeps, auditId: string): Promise<void> {
  const { pool } = deps;
  const { rows } = await pool.query<{ url: string; status: string }>('SELECT url, status FROM audits WHERE id = $1', [auditId]);
  const audit = rows[0];
  if (!audit || audit.status === 'done') return;

  await setStatus(pool, auditId, 'running');
  // A retried job starts its timeline again rather than appending to a half-finished one.
  await pool.query('DELETE FROM audit_steps WHERE audit_id = $1', [auditId]);

  let seq = 0;
  try {
    const ctx = createToolContext(new URL(audit.url), {
      allowLoopback: deps.config.ALLOW_LOOPBACK, timeoutMs: deps.config.FETCH_TIMEOUT_MS, pagespeed: deps.pagespeed,
    });
    const outcome = await runAgent(ctx, deps.llm, {
      maxSteps: deps.config.AGENT_MAX_STEPS,
      // Each step: stored and broadcast in ONE statement, so the live view and the stored timeline agree.
      onStep: async (step) => {
        await pool.query(
          `WITH s AS (
             INSERT INTO audit_steps (audit_id, seq, kind, tool, input, output, summary, duration_ms)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING audit_id, seq, kind, tool, summary, duration_ms, output, created_at
           )
           SELECT pg_notify('audit_events', json_build_object(
             'auditId', audit_id, 'type', 'step', 'seq', seq, 'kind', kind, 'tool', tool, 'summary', summary,
             'durationMs', duration_ms, 'createdAt', created_at)::text)
           FROM s`,
          [auditId, ++seq, step.kind, step.tool ?? null, JSON.stringify(step.input ?? null), JSON.stringify(step.output ?? null),
           step.summary, step.durationMs ?? null],
        );
      },
    });

    await pool.query(
      `UPDATE audits SET status = 'done', score = $2, scores = $3, findings = $4, report = $5,
              llm_input_tokens = $6, llm_output_tokens = $7, finished_at = now()
        WHERE id = $1`,
      [auditId, outcome.scores.overall, JSON.stringify(outcome.scores.categories), JSON.stringify(outcome.findings),
       JSON.stringify(outcome.report), outcome.usage.inputTokens, outcome.usage.outputTokens],
    );
    await notifyStatus(pool, auditId, 'done');
  } catch (err) {
    const message = friendlyError(err);
    await pool.query(`UPDATE audits SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, [auditId, message]);
    await notifyStatus(pool, auditId, 'failed', message);
    throw err; // the job runner logs it (one retry is configured for transient failures)
  }
}

async function setStatus(pool: pg.Pool, auditId: string, status: string) {
  await pool.query(`UPDATE audits SET status = $2, started_at = coalesce(started_at, now()) WHERE id = $1`, [auditId, status]);
  await notifyStatus(pool, auditId, status);
}

async function notifyStatus(pool: pg.Pool, auditId: string, status: string, error?: string) {
  await pool.query(`SELECT pg_notify('audit_events', $1)`, [JSON.stringify({ auditId, type: 'status', status, error: error ?? null })]);
}

function friendlyError(err: unknown): string {
  const msg = (err as Error).message ?? String(err);
  if (/429|quota/i.test(msg)) return 'The AI service is at its free-tier limit right now. Please try again later.';
  if (/ENOTFOUND|getaddrinfo/i.test(msg)) return 'That website could not be found (DNS lookup failed).';
  if (/private address|can’t be audited/i.test(msg)) return msg;
  return 'The audit could not be completed. Please try again.';
}
