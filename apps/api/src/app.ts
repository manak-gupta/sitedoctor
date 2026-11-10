import Fastify from 'fastify';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import type { Config } from './config.ts';
import type { Db } from './db/pool.ts';
import { registerErrorHandler } from './http/errors.ts';
import { auditRoutes } from './audits/routes.ts';
import { type AuditEvents, noEvents } from './audits/events.ts';

export interface Deps {
  db: Db;
  events?: AuditEvents;
}

// Creates the HTTP app without starting it (tests use app.inject()).
export async function buildApp(config: Config, deps: Deps) {
  const app = Fastify({
    logger: config.NODE_ENV === 'test' ? false : { level: config.LOG_LEVEL },
    requestIdHeader: 'x-request-id',
    // Behind Caddy/Cloudflare: the client IP comes from X-Forwarded-For (used for rate limits).
    trustProxy: true,
  });

  registerErrorHandler(app);
  await app.register(helmet);
  // A blunt per-IP ceiling on all requests, on top of the per-audit limits in the routes.
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });
  await app.register(auditRoutes, { config, db: deps.db, events: deps.events ?? noEvents });

  app.get('/health', async (_req, reply) => {
    try {
      await deps.db.query('SELECT 1');
      return { status: 'ok', db: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'degraded', db: 'unreachable' });
    }
  });

  return app;
}
