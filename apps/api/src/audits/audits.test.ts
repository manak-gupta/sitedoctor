// Integration: HTTP API + worker handler + Postgres, auditing a local fixture site with the offline agent.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { buildApp } from '../app.ts';
import { createAgentLlm, createPagespeed } from '../factory.ts';
import { createTestDb } from '../test/db.ts';
import { testConfig } from '../test/config.ts';
import { sampleHtml, startFixtureSite } from '../test/fixture-server.ts';
import { AuditEventHub } from './events.ts';
import { runAudit } from './run-audit.ts';

const parseSse = (body: string) => body.split('\n\n').flatMap((block) => {
  const event = /^event: (.+)$/m.exec(block)?.[1];
  const data = /^data: (.+)$/m.exec(block)?.[1];
  return event && data ? [{ event, data: JSON.parse(data) }] : [];
});

describe('audits API', () => {
  let pool: pg.Pool;
  let events: AuditEventHub;
  let site: Awaited<ReturnType<typeof startFixtureSite>>;
  const config = testConfig();
  let app: Awaited<ReturnType<typeof buildApp>>;

  before(async () => {
    pool = await createTestDb();
    events = await AuditEventHub.start(pool);
    site = await startFixtureSite({
      '/': { body: sampleHtml({ head: '<meta name="robots" content="noindex">' }) },
      '/robots.txt': { body: 'User-agent: *\nAllow: /\n', headers: { 'content-type': 'text/plain' } },
    });
    app = await buildApp(config, { db: pool, events });
  });
  after(async () => {
    await app.close();
    await events.close();
    await site.close();
    await pool.end();
  });

  const deps = () => ({ pool, llm: createAgentLlm(config), config, pagespeed: createPagespeed(config) });
  const create = (url: string, ip = '203.0.113.1') =>
    app.inject({ method: 'POST', url: '/audits', payload: { url }, headers: { 'x-forwarded-for': ip } });
  // Each test audits a unique path so the 10-minute reuse window doesn't interfere.
  const uniqueUrl = () => site.url(`/?t=${crypto.randomUUID()}`);

  test('rejects invalid and private targets with 422', async () => {
    for (const bad of ['not a url ::', 'http://169.254.169.254/latest/meta-data/', 'ftp://example.com/']) {
      const res = await create(bad);
      assert.equal(res.statusCode, 422, bad);
      assert.equal(res.json().error, 'invalid_url');
    }
  });

  test('a full audit: queued -> worker -> report, timeline and PDF', async () => {
    const res = await create(uniqueUrl());
    assert.equal(res.statusCode, 202);
    const { id, status } = res.json().audit;
    assert.equal(status, 'queued');

    await runAudit(deps(), id);

    const detail = (await app.inject({ method: 'GET', url: `/audits/${id}` })).json();
    assert.equal(detail.audit.status, 'done');
    assert.ok(detail.audit.score > 0 && detail.audit.score < 100);
    assert.ok(detail.audit.report.priorities.length > 0);
    assert.equal(detail.audit.report.priorities[0].findingIds[0], 'seo.noindex', 'the critical issue is the top priority');
    assert.deepEqual(detail.steps.map((s: { seq: number }) => s.seq), detail.steps.map((_: unknown, i: number) => i + 1));
    assert.equal(detail.steps.at(-1).kind, 'report');
    assert.equal(detail.audit.client_ip_hash, undefined, 'the IP hash is never exposed');

    const pdf = await app.inject({ method: 'GET', url: `/audits/${id}/report.pdf` });
    assert.equal(pdf.statusCode, 200);
    assert.equal(pdf.headers['content-type'], 'application/pdf');
    assert.equal(pdf.rawPayload.subarray(0, 5).toString(), '%PDF-');
  });

  test('the live stream replays the stored timeline in order, then closes when done', async () => {
    const { id } = (await create(uniqueUrl())).json().audit;
    await runAudit(deps(), id);
    const res = await app.inject({ method: 'GET', url: `/audits/${id}/events` });
    const evts = parseSse(res.body);
    const steps = evts.filter((e) => e.event === 'step').map((e) => e.data.seq);
    assert.deepEqual(steps, [...steps].sort((a, b) => a - b));
    assert.ok(steps.length >= 9);
    assert.deepEqual(evts.at(-1), { event: 'status', data: { status: 'done', error: null } });
  });

  test('the same URL within 10 minutes reuses the existing audit', async () => {
    const url = uniqueUrl();
    const first = (await create(url)).json();
    const second = await create(url);
    assert.equal(second.statusCode, 200);
    assert.equal(second.json().reused, true);
    assert.equal(second.json().audit.id, first.audit.id);
  });

  test('per-IP hourly limit returns 429; other IPs are unaffected', async () => {
    const strict = await buildApp(testConfig({ AUDITS_PER_IP_PER_HOUR: 2 }), { db: pool });
    const post = (ip: string) => strict.inject({ method: 'POST', url: '/audits', payload: { url: uniqueUrl() }, headers: { 'x-forwarded-for': ip } });
    // IPs unique to this run: the test database keeps audits between runs, so a fixed or
    // small-range IP would already be rate-limited on a re-run within the hour (a flaky test).
    const uniqueIp = () => `2001:db8::${crypto.randomUUID().slice(0, 4)}:${crypto.randomUUID().slice(0, 4)}`;
    const ip = uniqueIp();
    assert.equal((await post(ip)).statusCode, 202);
    assert.equal((await post(ip)).statusCode, 202);
    const limited = await post(ip);
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.json().error, 'rate_limited');
    assert.equal((await post(uniqueIp())).statusCode, 202);
    await strict.close();
  });

  test('unknown audits are 404; a PDF before completion is 409', async () => {
    assert.equal((await app.inject({ method: 'GET', url: `/audits/${crypto.randomUUID()}` })).statusCode, 404);
    const { id } = (await create(uniqueUrl())).json().audit;
    assert.equal((await app.inject({ method: 'GET', url: `/audits/${id}/report.pdf` })).statusCode, 409);
  });
});
