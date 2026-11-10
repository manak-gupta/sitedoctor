import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Config } from '../config.ts';
import type { Db } from '../db/pool.ts';
import { HttpError } from '../http/errors.ts';
import { openSse } from '../http/sse.ts';
import { BlockedUrlError, parseAuditUrl } from '../net/safe-fetch.ts';
import { renderAuditPdf } from '../report/pdf.ts';
import type { AuditEvent, AuditEvents } from './events.ts';

const CreateBody = z.object({ url: z.string().trim().min(3).max(2048) });
const IdParams = z.object({ id: z.uuid() });

const AUDIT_COLUMNS = `id, url, status, score, scores, findings, report, error,
  created_at AS "createdAt", started_at AS "startedAt", finished_at AS "finishedAt"`;

export async function auditRoutes(app: FastifyInstance, opts: { config: Config; db: Db; events: AuditEvents }) {
  const { config, db, events } = opts;
  // Raw IPs are personal data: store only a salted hash, enough to rate-limit.
  const ipHash = (ip: string) => createHash('sha256').update(`${config.IP_HASH_SALT}:${ip}`).digest('hex').slice(0, 32);

  app.post('/audits', async (req, reply) => {
    const { url: input } = CreateBody.parse(req.body);
    let url: URL;
    try {
      url = parseAuditUrl(input, { allowLoopback: config.ALLOW_LOOPBACK });
    } catch (err) {
      if (err instanceof BlockedUrlError) throw new HttpError(422, 'invalid_url', err.message);
      throw err;
    }

    // Same URL audited in the last 10 minutes? Reuse it: instant for the user, free for us.
    const { rows: recent } = await db.query(
      `SELECT ${AUDIT_COLUMNS} FROM audits WHERE url = $1 AND status IN ('queued', 'running', 'done')
        AND created_at > now() - interval '10 minutes' ORDER BY created_at DESC LIMIT 1`, [url.toString()]);
    if (recent[0]) return reply.code(200).send({ audit: recent[0], reused: true });

    const hash = ipHash(req.ip);
    const { rows: [usage] } = await db.query<{ ip_hour: number; today: number }>(
      `SELECT count(*) FILTER (WHERE client_ip_hash = $1 AND created_at > now() - interval '1 hour')::int AS ip_hour,
              count(*) FILTER (WHERE created_at >= date_trunc('day', now()))::int AS today
         FROM audits WHERE created_at >= least(now() - interval '1 hour', date_trunc('day', now()))`, [hash]);
    if (usage!.ip_hour >= config.AUDITS_PER_IP_PER_HOUR) {
      throw new HttpError(429, 'rate_limited', `You can run ${config.AUDITS_PER_IP_PER_HOUR} audits per hour. Please try again later.`);
    }
    if (usage!.today >= config.AUDITS_PER_DAY) {
      throw new HttpError(429, 'daily_limit', 'SiteDoctor has reached today’s free audit limit. Please come back tomorrow.');
    }

    // Audit row + job in one statement: they can't get out of sync.
    const { rows } = await db.query(
      `WITH a AS (
         INSERT INTO audits (url, client_ip_hash) VALUES ($1, $2) RETURNING ${AUDIT_COLUMNS}
       ), j AS (
         INSERT INTO jobs (type, payload) SELECT 'audit', jsonb_build_object('auditId', id) FROM a
       )
       SELECT * FROM a`, [url.toString(), hash]);
    return reply.code(202).send({ audit: rows[0], reused: false });
  });

  app.get('/audits/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    const { rows } = await db.query(`SELECT ${AUDIT_COLUMNS} FROM audits WHERE id = $1`, [id]);
    if (!rows[0]) throw new HttpError(404, 'not_found', 'Audit not found');
    const { rows: steps } = await db.query(
      `SELECT seq, kind, tool, summary, duration_ms AS "durationMs", output, created_at AS "createdAt"
         FROM audit_steps WHERE audit_id = $1 ORDER BY seq`, [id]);
    return { audit: rows[0], steps };
  });

  // Live timeline. Subscribe FIRST, then replay stored steps, then flush anything that arrived
  // in between (deduplicated by seq): no step can fall into the gap between history and live.
  app.get('/audits/:id/events', async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const { rows } = await db.query<{ status: string }>('SELECT status FROM audits WHERE id = $1', [id]);
    if (!rows[0]) throw new HttpError(404, 'not_found', 'Audit not found');

    const sse = openSse(reply);
    const buffered: AuditEvent[] = [];
    let replaying = true;
    let lastSeq = 0;
    const deliver = (e: AuditEvent) => {
      if (e.type === 'step') {
        if ((e.seq as number) <= lastSeq) return;
        lastSeq = e.seq as number;
        const { auditId: _a, type: _t, ...step } = e;
        sse.send('step', step);
      } else {
        sse.send('status', { status: e.status, error: e.error ?? null });
        if (e.status === 'done' || e.status === 'failed') sse.close();
      }
    };
    const unsubscribe = events.subscribe(id, (e) => (replaying ? buffered.push(e) : deliver(e)));
    sse.onClose(unsubscribe);

    const { rows: steps } = await db.query(
      `SELECT seq, kind, tool, summary, duration_ms AS "durationMs", created_at AS "createdAt"
         FROM audit_steps WHERE audit_id = $1 ORDER BY seq`, [id]);
    for (const s of steps) deliver({ auditId: id, type: 'step', ...s });
    replaying = false;
    for (const e of buffered) deliver(e);

    const { rows: [now] } = await db.query<{ status: string; error: string | null }>('SELECT status, error FROM audits WHERE id = $1', [id]);
    if (now!.status === 'done' || now!.status === 'failed') deliver({ auditId: id, type: 'status', status: now!.status, error: now!.error });
    else sse.send('status', { status: now!.status });
  });

  app.get('/audits/:id/report.pdf', async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const { rows } = await db.query<{ url: string; status: string; score: number | null; scores: never; findings: never; report: never; finished_at: Date | null }>(
      'SELECT url, status, score, scores, findings, report, finished_at FROM audits WHERE id = $1', [id]);
    const a = rows[0];
    if (!a) throw new HttpError(404, 'not_found', 'Audit not found');
    if (a.status !== 'done') throw new HttpError(409, 'not_ready', 'The audit is still running');
    const host = new URL(a.url).hostname.replace(/[^a-z0-9.-]/gi, '');
    return reply
      .type('application/pdf')
      .header('Content-Disposition', `attachment; filename="sitedoctor-${host}.pdf"`)
      .send(renderAuditPdf({ url: a.url, score: a.score, scores: a.scores, findings: a.findings, report: a.report, finishedAt: a.finished_at }));
  });
}
