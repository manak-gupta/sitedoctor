import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FixtureRoute {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Buffer;
  delayMs?: number;
}

// A tiny local website for tests: each path returns a canned response (or runs a handler).
// Audits run against it with ALLOW_LOOPBACK, so tool tests are fast, offline and deterministic.
export async function startFixtureSite(routes: Record<string, FixtureRoute | ((req: IncomingMessage, res: ServerResponse) => void)>) {
  const server = createServer(async (req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    const route = routes[path];
    if (!route) {
      res.writeHead(404, { 'content-type': 'text/html' }).end('<h1>Not found</h1>');
      return;
    }
    if (typeof route === 'function') return route(req, res);
    if (route.delayMs) await new Promise((r) => setTimeout(r, route.delayMs));
    res.writeHead(route.status ?? 200, { 'content-type': 'text/html; charset=utf-8', ...route.headers });
    res.end(req.method === 'HEAD' ? undefined : route.body ?? '');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    url: (path = '/') => `http://127.0.0.1:${port}${path}`,
    routes,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// A realistic page with a mix of good and bad practices for the tools to find.
export const sampleHtml = (overrides: { head?: string; body?: string } = {}) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sunrise Dental Clinic | Family Dentist in Mohali</title>
  <meta name="description" content="Family and cosmetic dentistry in Mohali. Book an appointment online with our experienced dentists.">
  <link rel="canonical" href="/">
  ${overrides.head ?? ''}
</head>
<body>
  <h1>Sunrise Dental Clinic</h1>
  <p>Gentle care for the whole family.</p>
  <a href="/about">About</a> <a href="/contact">Contact</a> <a href="https://external.example/">Partner</a>
  ${overrides.body ?? ''}
</body>
</html>`;
