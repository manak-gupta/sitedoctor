import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { BlockedUrlError, guardedLookup, isPrivateIp, parseAuditUrl, safeFetch } from './safe-fetch.ts';
import { startFixtureSite } from '../test/fixture-server.ts';

test('classifies private, loopback, link-local and metadata addresses', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) {
    assert.equal(isPrivateIp(ip), true, `${ip} is private`);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '93.184.216.34', '2606:4700::6810:84e5']) {
    assert.equal(isPrivateIp(ip), false, `${ip} is public`);
  }
});

test('normalizes user input into a safe URL', () => {
  assert.equal(parseAuditUrl('example.com').toString(), 'https://example.com/');
  assert.equal(parseAuditUrl('  https://example.com/page#section ').toString(), 'https://example.com/page');
});

test('rejects unsafe targets before any network call', () => {
  for (const bad of ['ftp://example.com', 'https://user:pass@example.com', 'http://localhost/', 'http://127.0.0.1/',
    'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://10.0.0.5/', 'https://example.com:6379/',
    'http://printer.local/', 'http://intranet/', 'not a url at all ::']) {
    assert.throws(() => parseAuditUrl(bad), BlockedUrlError, bad);
  }
});

test('the connection-time DNS guard refuses names that resolve to private addresses', async () => {
  // "localhost" resolves locally (no internet needed) to 127.0.0.1 / ::1.
  const err = await new Promise<Error | null>((resolve) => guardedLookup(false)('localhost', {}, (e) => resolve(e)));
  assert.ok(err instanceof BlockedUrlError);
  const ok = await new Promise<Error | null>((resolve) => guardedLookup(true)('localhost', {}, (e) => resolve(e)));
  assert.equal(ok, null, 'loopback is allowed only when explicitly enabled (tests)');
});

describe('safeFetch against a local site', () => {
  let site: Awaited<ReturnType<typeof startFixtureSite>>;
  before(async () => {
    site = await startFixtureSite({
      '/': { body: '<h1>Home</h1>', headers: { 'cache-control': 'max-age=60' } },
      '/old': { status: 301, headers: { location: '/new' } },
      '/new': { status: 302, headers: { location: '/' } },
      '/to-metadata': { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } },
      '/loop': { status: 302, headers: { location: '/loop' } },
      '/gzip': { body: gzipSync('<p>compressed body</p>'), headers: { 'content-encoding': 'gzip' } },
      '/big': { body: 'x'.repeat(50_000) },
      '/slow': { body: 'late', delayMs: 2_000 },
    });
  });
  after(() => site.close());
  const opts = { allowLoopback: true };

  test('loopback is blocked unless explicitly allowed', async () => {
    await assert.rejects(safeFetch(site.url('/')), BlockedUrlError);
    const res = await safeFetch(site.url('/'), opts);
    assert.equal(res.status, 200);
    assert.equal(res.body, '<h1>Home</h1>');
    assert.equal(res.headers['cache-control'], 'max-age=60');
    assert.ok(res.ttfbMs >= 0);
  });

  test('records the redirect chain and lands on the final URL', async () => {
    const res = await safeFetch(site.url('/old'), opts);
    assert.deepEqual(res.redirects.map((r) => r.status), [301, 302]);
    assert.equal(res.url, site.url('/'));
  });

  test('a redirect into the private network (cloud metadata) is blocked, even in test mode', async () => {
    await assert.rejects(safeFetch(site.url('/to-metadata'), opts), BlockedUrlError);
  });

  test('redirect loops stop', async () => {
    await assert.rejects(safeFetch(site.url('/loop'), opts), /Too many redirects/);
  });

  test('decompresses gzip and reports wire vs decoded size', async () => {
    const res = await safeFetch(site.url('/gzip'), opts);
    assert.equal(res.body, '<p>compressed body</p>');
    assert.ok(res.encodedBytes > 0 && res.decodedBytes === '<p>compressed body</p>'.length);
  });

  test('stops reading at the size cap', async () => {
    const res = await safeFetch(site.url('/big'), { ...opts, maxBytes: 10_000 });
    assert.equal(res.truncated, true);
  });

  test('times out instead of hanging on a slow server', async () => {
    await assert.rejects(safeFetch(site.url('/slow'), { ...opts, timeoutMs: 300 }));
  });
});
