// API + worker (+ migrations) in ONE process.
//   npm run dev:api / dev:worker   production-like: two processes
//   npm run demo                   one process, offline fake agent, no API key (also used by e2e tests)
//   node src/all-in-one.ts --api-only | --worker-only
if (process.argv.includes('--demo')) {
  process.env.LLM_PROVIDER ??= 'fake';
  process.env.DATABASE_URL ??= 'postgres://sitedoctor:sitedoctor@localhost:5433/sitedoctor_demo';
  process.env.WEB_ORIGIN ??= 'http://localhost:5175';
}

const { loadConfig } = await import('./config.ts');
const { buildApp } = await import('./app.ts');
const { createPool } = await import('./db/pool.ts');
const { createDatabaseIfMissing } = await import('./db/create.ts');
const { runMigrations } = await import('./db/migrate.ts');
const { AuditEventHub } = await import('./audits/events.ts');
const { runAudit } = await import('./audits/run-audit.ts');
const { startWorker } = await import('./jobs/runner.ts');
const { createAgentLlm, createPagespeed } = await import('./factory.ts');

const config = loadConfig();
const apiOnly = process.argv.includes('--api-only');
const workerOnly = process.argv.includes('--worker-only');

await createDatabaseIfMissing(config.DATABASE_URL);
const pool = createPool(config.DATABASE_URL);
await runMigrations(pool);

const closers: (() => Promise<unknown>)[] = [];

if (!workerOnly) {
  const events = await AuditEventHub.start(pool);
  const app = await buildApp(config, { db: pool, events });
  await app.listen({ port: config.PORT, host: '0.0.0.0' });
  closers.push(() => app.close(), () => events.close());
}

if (!apiOnly) {
  const deps = { pool, llm: createAgentLlm(config), config, pagespeed: createPagespeed(config) };
  const worker = await startWorker(pool, { audit: (job) => runAudit(deps, job.payload.auditId as string) }, { pollIntervalMs: 2_000 });
  closers.push(() => worker.stop());
}

console.log(JSON.stringify({ level: 'info', msg: 'SiteDoctor started', provider: config.LLM_PROVIDER, port: workerOnly ? null : config.PORT, worker: !apiOnly }));

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    for (const close of closers) await close().catch(() => {});
    await pool.end();
    process.exit(0);
  });
}
