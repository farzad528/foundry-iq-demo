// Azure App Service hosting: bind address and proxy trust (scripts/serve.mjs), the managed identity token provider,
// the optional per-client rate limit and the deployment package. No Azure calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, crc32, gunzipSync, inflateRawSync } from 'node:zlib';
import { acceptedEncoding, createLocalServer, listenAddress, proxyTrusted } from './serve.mjs';
import { APP_PACKAGE, dosDateTime, packageBuild, packageEntries, packagePathAllowed, parseArgs, readArchive, waitForHealth, zipArchive } from './deploy-appservice.mjs';
import { createTokenProvider, managedIdentity, IDENTITY_API_VERSION, SEARCH_TOKEN_RESOURCE } from '../lib/managed-identity.mjs';
import { clientAddress, clientBucket, createRateLimiter, rateLimitSettings } from '../lib/rate-limit.mjs';

const fakeDist = () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-appservice-test-'));
  mkdirSync(join(dir, 'server'), { recursive: true });
  mkdirSync(join(dir, 'public', 'assets'), { recursive: true });
  writeFileSync(join(dir, 'server', 'app.mjs'), 'export const app = { handle: async (route, request, env, host) => Response.json({ route, url: request.url, host }) };\n');
  writeFileSync(join(dir, 'vercel.json'), JSON.stringify({ headers: [{ source: '/(.*)', headers: [{ key: 'X-Frame-Options', value: 'DENY' }] }] }));
  writeFileSync(join(dir, 'public', 'index.html'), '<!doctype html><title>Studio</title>');
  writeFileSync(join(dir, 'public', '404.html'), '<!doctype html><title>Not found</title>');
  writeFileSync(join(dir, 'public', 'assets', 'client.mjs'), 'export {};\n');
  return dir;
};

test('the server binds 127.0.0.1 by default, HOST and PORT when set, and all interfaces on App Service', async () => {
  assert.deepEqual(listenAddress({}), { host: '127.0.0.1', port: 3000 });
  assert.deepEqual(listenAddress({ HOST: '0.0.0.0', PORT: '8080' }), { host: '0.0.0.0', port: 8080 });
  assert.deepEqual(listenAddress({ WEBSITE_SITE_NAME: 'studio', PORT: '8080' }), { host: '0.0.0.0', port: 8080 });
  assert.deepEqual(listenAddress({ WEBSITE_SITE_NAME: 'studio', HOST: '127.0.0.1' }), { host: '127.0.0.1', port: 3000 }, 'HOST wins');
  assert.throws(() => listenAddress({ HOST: 'example.com' }), /HOST must be an IP address/);
  assert.throws(() => listenAddress({ PORT: '70000' }), /PORT must be an integer/);
  assert.throws(() => listenAddress({ PORT: 'eighty' }), /PORT must be an integer/);
  const dir = fakeDist();
  const server = await createLocalServer({ dir, env: {} });
  try {
    const { host } = listenAddress({ HOST: '127.0.0.1' });
    server.listen(0, host);
    await once(server, 'listening');
    assert.equal(server.address().address, host);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('forwarded scheme and client headers are honored only behind a trusted front end', async () => {
  assert.equal(proxyTrusted({}), false);
  assert.equal(proxyTrusted({ WEBSITE_SITE_NAME: 'studio' }), true);
  assert.equal(proxyTrusted({ WEBSITE_SITE_NAME: 'studio', TRUST_PROXY: 'false' }), false);
  assert.equal(proxyTrusted({ TRUST_PROXY: 'true' }), true);
  const dir = fakeDist();
  const forwarded = { 'x-forwarded-proto': 'https', 'x-forwarded-for': '198.51.100.1, 203.0.113.9:50123' };
  try {
    for (const trustProxy of [true, false]) {
      const server = await createLocalServer({ dir, env: {}, trustProxy });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      try {
        const base = `http://127.0.0.1:${server.address().port}`;
        // node:http, because fetch replaces the Host header the App Service front end preserves.
        const body = await new Promise((resolve, reject) => httpRequest(`${base}/api/health`, { headers: { ...forwarded, host: 'studio.azurewebsites.net' } }, response => {
          const chunks = [];
          response.on('data', chunk => chunks.push(chunk)).on('end', () => resolve(JSON.parse(Buffer.concat(chunks)))).on('error', reject);
        }).on('error', reject).end());
        assert.equal(body.route, 'health');
        assert.equal(new URL(body.url).origin, trustProxy ? 'https://studio.azurewebsites.net' : 'http://studio.azurewebsites.net');
        assert.equal(body.host.trustForwarded, trustProxy);
        assert.match(body.host.remoteAddress, /127\.0\.0\.1/);
        const page = await fetch(`${base}/`);
        assert.equal(page.status, 200);
        assert.equal(page.headers.get('x-frame-options'), 'DENY');
        assert.equal((await fetch(`${base}/../server/app.mjs`)).status, 404);
      } finally {
        server.closeAllConnections();
        server.close();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const rawGet = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = httpRequest(url, { method, headers }, response => {
    const chunks = [];
    response.on('data', chunk => chunks.push(chunk)).on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) })).on('error', reject);
  }).on('error', reject);
  req.end(body);
});

test('static files and API responses are compressed, revalidated by ETag, and odd methods or paths fail cleanly', async () => {
  assert.equal(acceptedEncoding('gzip, deflate, br'), 'br');
  assert.equal(acceptedEncoding('br;q=0, gzip'), 'gzip');
  assert.equal(acceptedEncoding('identity'), undefined);
  const dir = fakeDist();
  const script = `export const app = ${'x'.repeat(4000)};\n`;
  writeFileSync(join(dir, 'public', 'assets', 'client.mjs'), script);
  writeFileSync(join(dir, 'server', 'app.mjs'), `export const app = { handle: async () => Response.json({ text: '${'y'.repeat(4000)}' }) };\n`);
  const server = await createLocalServer({ dir, env: {} });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const asset = await rawGet(`${base}/assets/client.mjs`, { headers: { 'accept-encoding': 'gzip' } });
    assert.equal(asset.headers['content-encoding'], 'gzip');
    assert.equal(asset.headers.vary, 'Accept-Encoding');
    assert.equal(asset.headers['x-frame-options'], 'DENY');
    assert.equal(gunzipSync(asset.body).toString(), script);
    assert.ok(asset.body.length < script.length / 10);
    const plain = await rawGet(`${base}/assets/client.mjs`);
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.equal(plain.body.toString(), script);
    assert.equal((await rawGet(`${base}/assets/client.mjs`, { headers: { 'if-none-match': asset.headers.etag } })).status, 304);
    assert.equal((await rawGet(`${base}/assets/client.mjs`, { headers: { 'if-none-match': '"stale"' } })).status, 200);
    const api = await rawGet(`${base}/api/health`, { headers: { 'accept-encoding': 'br' } });
    assert.equal(api.headers['content-encoding'], 'br');
    assert.equal(JSON.parse(brotliDecompressSync(api.body)).text.length, 4000);
    const bad = await rawGet(`${base}/%E0%A4%A`);
    assert.equal(bad.status, 404, 'malformed percent-encoding is not a server error');
    assert.match(bad.body.toString(), /Not found/);
    const post = await rawGet(`${base}/index.html`, { method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal(post.headers.allow, 'GET, HEAD');
    const head = await rawGet(`${base}/`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);
    const oversize = await rawGet(`${base}/api/demo/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: Buffer.alloc(1024 * 1024 + 1) });
    assert.equal(oversize.status, 413);
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a client that disconnects mid-comparison aborts the request signal the app passes to Search', async () => {
  const dir = fakeDist();
  writeFileSync(join(dir, 'server', 'app.mjs'), 'export const app = { handle: (route, request) => new Promise(resolve => {\n'
    + '  globalThis.studioTestStarted?.();\n'
    + '  request.signal.addEventListener("abort", () => { globalThis.studioTestAborted?.(); resolve(new Response(null, { status: 499 })); });\n'
    + '}) };\n');
  const server = await createLocalServer({ dir, env: {} });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const started = new Promise(resolve => { globalThis.studioTestStarted = resolve; });
  const aborted = new Promise(resolve => { globalThis.studioTestAborted = resolve; });
  try {
    const controller = new AbortController();
    const pending = fetch(`http://127.0.0.1:${server.address().port}/api/demo/run`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' }, signal: controller.signal });
    await started;
    controller.abort();
    await assert.rejects(pending);
    await Promise.race([aborted, new Promise((_, reject) => setTimeout(() => reject(new Error('server signal was not aborted')), 5000))]);
  } finally {
    delete globalThis.studioTestStarted;
    delete globalThis.studioTestAborted;
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

const IDENTITY = { endpoint: 'http://169.254.129.4:8081/msi/token', header: 'identity-header-for-tests-0001' };
const TOKEN = 'eyJ0eXAiOiJKV1QifQ.test-only-managed-identity-token.c2lnbmF0dXJl';
const tokenResponse = (expiresOn, token = TOKEN) => Response.json({ access_token: token, expires_on: String(expiresOn), resource: SEARCH_TOKEN_RESOURCE, token_type: 'Bearer' });

test('managed identity settings come from App Service and fail closed without values', () => {
  assert.equal(managedIdentity({}), null);
  assert.equal(managedIdentity({ IDENTITY_ENDPOINT: IDENTITY.endpoint }), null);
  assert.equal(managedIdentity({ IDENTITY_ENDPOINT: 'not a url', IDENTITY_HEADER: 'x' }), null);
  assert.equal(managedIdentity({ IDENTITY_ENDPOINT: 'ftp://169.254.129.4/msi/token', IDENTITY_HEADER: 'x' }), null);
  assert.equal(managedIdentity({ IDENTITY_ENDPOINT: IDENTITY.endpoint, IDENTITY_HEADER: 'a\r\nb' }), null);
  assert.deepEqual(managedIdentity({ IDENTITY_ENDPOINT: ` ${IDENTITY.endpoint} `, IDENTITY_HEADER: IDENTITY.header }), IDENTITY);
});

test('Search tokens come from the identity endpoint, are cached until shortly before expiry and shared by concurrent callers', async () => {
  let now = 1_800_000_000_000;
  const requests = [];
  const provider = createTokenProvider({ clock: () => now, fetchImpl: async (url, init) => {
    requests.push({ url: new URL(url), init });
    await new Promise(resolve => setTimeout(resolve, 5));
    return tokenResponse(Math.floor(now / 1000) + 3600, `${TOKEN}${requests.length}`);
  } });
  const [first, second] = await Promise.all([provider.getToken(IDENTITY), provider.getToken(IDENTITY)]);
  assert.equal(first, `${TOKEN}1`);
  assert.equal(second, first, 'one request serves concurrent callers');
  assert.equal(requests.length, 1);
  const [{ url, init }] = requests;
  assert.equal(`${url.origin}${url.pathname}`, IDENTITY.endpoint);
  assert.equal(url.searchParams.get('resource'), 'https://search.azure.com');
  assert.equal(url.searchParams.get('api-version'), IDENTITY_API_VERSION);
  assert.equal(init.method, 'GET');
  assert.equal(init.headers['X-IDENTITY-HEADER'], IDENTITY.header);
  now += 54 * 60 * 1000;
  assert.equal(await provider.getToken(IDENTITY), `${TOKEN}1`, 'cached while more than 5 minutes remain');
  assert.equal(requests.length, 1);
  now += 2 * 60 * 1000;
  assert.equal(await provider.getToken(IDENTITY), `${TOKEN}1`, 'within 5 minutes of expiry the cached token still serves the request…');
  assert.equal(requests.length, 2, '…while one background refresh starts');
  assert.equal(await provider.getToken(IDENTITY), `${TOKEN}1`);
  assert.equal(requests.length, 2, 'concurrent callers share that refresh');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(await provider.getToken(IDENTITY), `${TOKEN}2`, 'then the refreshed token is used');
  // With less than a minute left, a request waits for a new token; a caller that stops waiting doesn't cancel it for others.
  now += 3600 * 1000;
  const cancelled = new AbortController();
  const waiting = provider.getToken(IDENTITY, cancelled.signal);
  const other = provider.getToken(IDENTITY);
  cancelled.abort(new Error('cancelled'));
  await assert.rejects(waiting, /cancelled/);
  assert.equal(await other, `${TOKEN}3`);
});

test('identity endpoint failures are value-free, are not retried and leave the next request free to try again', async () => {
  let now = 1_800_000_000_000;
  let reply = () => new Response('{"error":"identity-header-for-tests-0001 rejected"}', { status: 500 });
  let calls = 0;
  const provider = createTokenProvider({ clock: () => now, timeoutMs: 50, fetchImpl: async (url, init) => { calls += 1; return reply(url, init); } });
  for (const bad of [
    () => new Response('{"error":"identity-header-for-tests-0001 rejected"}', { status: 500 }),
    () => new Response('not json', { status: 200 }),
    () => tokenResponse(Math.floor(now / 1000) - 10),
    () => tokenResponse(Math.floor(now / 1000) + 3600, 'short'),
    () => tokenResponse(Math.floor(now / 1000) + 3600, `${TOKEN}\r\nX-Injected: 1`),
    () => Response.json({ access_token: TOKEN, expires_on: 'soon' }),
    () => Response.json({ access_token: TOKEN, expires_on: String(Math.floor(now / 1000) + 3600), token_type: 'pop' }),
    (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))),
  ]) {
    reply = bad;
    const before = calls;
    const error = await provider.getToken(IDENTITY).then(() => null, failure => failure);
    assert.equal(error?.code, 'studio_search_auth_unavailable');
    assert.equal(error.status, 503);
    assert.ok(!error.message.includes(IDENTITY.header) && !error.message.includes('169.254'));
    assert.equal(calls, before + 1, 'exactly one identity request, no retry');
  }
  reply = () => tokenResponse(Math.floor(now / 1000) + 3600);
  assert.equal(await provider.getToken(IDENTITY), TOKEN);
  // The platform endpoint can take several seconds on its first calls (about 5 s observed on App Service): within the timeout it succeeds.
  const slow = createTokenProvider({ clock: () => now, timeoutMs: 120, fetchImpl: async () => {
    await new Promise(resolve => setTimeout(resolve, 60));
    return tokenResponse(Math.floor(now / 1000) + 3600);
  } });
  assert.equal(await slow.getToken(IDENTITY), TOKEN);
  // A failed background refresh keeps the still-valid token in use and is attempted again by the next request.
  let refreshCalls = 0;
  let fail = false;
  const flaky = createTokenProvider({ clock: () => now, fetchImpl: async () => { refreshCalls += 1;
    return fail ? new Response('', { status: 500 }) : tokenResponse(Math.floor(now / 1000) + 3600); } });
  await flaky.getToken(IDENTITY);
  now += 57 * 60 * 1000;
  fail = true;
  assert.equal(await flaky.getToken(IDENTITY), TOKEN);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(await flaky.getToken(IDENTITY), TOKEN);
  assert.equal(refreshCalls, 3, 'one refresh attempt per request, never a retry loop');
  // A short-lived token is reused for half its lifetime rather than refetched on every call.
  const short = createTokenProvider({ clock: () => now, fetchImpl: async () => { calls += 1; return Response.json({ access_token: TOKEN, expires_in: 120 }); } });
  const start = calls;
  await short.getToken(IDENTITY);
  now += 59 * 1000;
  await short.getToken(IDENTITY);
  assert.equal(calls, start + 1);
  now += 2 * 1000;
  await short.getToken(IDENTITY);
  assert.equal(calls, start + 2);
});

test('the rate limit is off unless enabled or on App Service, and invalid values fail safe to 30 per minute', () => {
  assert.deepEqual(rateLimitSettings({}), { enabled: false });
  assert.deepEqual(rateLimitSettings({ WEBSITE_SITE_NAME: 'studio' }), { enabled: true, limit: 30 });
  assert.deepEqual(rateLimitSettings({ WEBSITE_SITE_NAME: 'studio', RATE_LIMIT_PER_MINUTE: '0' }), { enabled: false });
  assert.deepEqual(rateLimitSettings({ RATE_LIMIT_PER_MINUTE: ' 12 ' }), { enabled: true, limit: 12 });
  for (const bad of ['-1', 'abc', '1.5', '999999']) assert.deepEqual(rateLimitSettings({ RATE_LIMIT_PER_MINUTE: bad }), { enabled: true, limit: 30 }, bad);
});

test('client addresses ignore spoofable headers unless a trusted front end set them, and IPv6 clients share a /64', () => {
  const headers = new Headers({ 'x-forwarded-for': '198.51.100.1, 203.0.113.9:50123', 'x-client-ip': '192.0.2.5' });
  assert.equal(clientAddress(headers, { remoteAddress: '10.0.0.4' }), '10.0.0.4', 'local server: the socket address');
  assert.equal(clientAddress(headers, { remoteAddress: '10.0.0.4', trustForwarded: true }), '203.0.113.9:50123', 'the entry the front end appended');
  assert.equal(clientAddress(headers), '203.0.113.9:50123', 'serverless platforms pass no socket address and set the header themselves');
  assert.equal(clientAddress(new Headers({ 'x-client-ip': '192.0.2.5' }), { remoteAddress: '10.0.0.4', trustForwarded: true }), '192.0.2.5');
  assert.equal(clientAddress(new Headers(), { remoteAddress: '10.0.0.4', trustForwarded: true }), '10.0.0.4');
  assert.equal(clientBucket('203.0.113.9:50123'), '203.0.113.9');
  assert.equal(clientBucket('::ffff:127.0.0.1'), '127.0.0.1');
  assert.equal(clientBucket('[2001:db8:1:2:3:4:5:6]:443'), '2001:0db8:0001:0002::/64');
  assert.equal(clientBucket('2001:db8:1:2::9'), clientBucket('2001:db8:1:2:ffff::1'));
  // The groups after "::" stay in the prefix, whatever the spelling.
  assert.equal(clientBucket('2001::1:2:3:4:5'), '2001:0000:0000:0001::/64');
  assert.equal(clientBucket('2001::1:2:3:4:5'), clientBucket('2001:0:0:1:2:3:4:5'));
  assert.notEqual(clientBucket('2001::1:2:3:4:5'), clientBucket('2001::2:2:3:4:5'));
  assert.equal(clientBucket('[2001::abcd:1:2:3:4]:443'), '2001:0000:0000:abcd::/64');
  assert.equal(clientBucket('::1.2.3.4'), '0000:0000:0000:0000::/64');
  assert.equal(clientBucket('fe80::1%eth0'), 'fe80:0000:0000:0000::/64');
  assert.equal(clientBucket('::1'), '0000:0000:0000:0000::/64');
  for (const bad of ['', 'not-an-ip', '999.1.1.1', undefined]) assert.equal(clientBucket(bad), 'unknown');
});

test('the limiter allows the limit per one-minute window, reports the wait and stays bounded in memory', () => {
  let now = 0;
  const limiter = createRateLimiter({ clock: () => now, maxClients: 3 });
  for (let i = 0; i < 30; i += 1) assert.equal(limiter.take('a', 30), 0);
  assert.equal(limiter.take('a', 30), 60);
  now = 45500;
  assert.equal(limiter.take('a', 30), 15);
  assert.equal(limiter.take('b', 30), 0, 'other clients are unaffected');
  now = 60000;
  assert.equal(limiter.take('a', 30), 0, 'a new window starts');
  for (const key of ['c', 'd', 'e']) limiter.take(key, 30);
  assert.ok(limiter.size() <= 3);
});

// Minimal ZIP reader: walks the central directory and inflates each entry, as App Service's extraction does.
const unzip = archive => {
  const end = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = archive.readUInt16LE(end + 10);
  let at = archive.readUInt32LE(end + 16);
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    assert.equal(archive.readUInt32LE(at), 0x02014b50);
    const [method, crc, size, nameLength, extra, comment] = [archive.readUInt16LE(at + 10), archive.readUInt32LE(at + 16), archive.readUInt32LE(at + 24),
      archive.readUInt16LE(at + 28), archive.readUInt16LE(at + 30), archive.readUInt16LE(at + 32)];
    const mode = archive.readUInt32LE(at + 38) >>> 16;
    const offset = archive.readUInt32LE(at + 42);
    const name = archive.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const dataStart = offset + 30 + archive.readUInt16LE(offset + 26) + archive.readUInt16LE(offset + 28);
    const data = inflateRawSync(archive.subarray(dataStart, dataStart + archive.readUInt32LE(offset + 18)));
    assert.equal(method, 8);
    assert.equal(data.length, size);
    assert.equal(crc32(data), crc);
    entries.push({ name, data, mode });
    at += 46 + nameLength + extra + comment;
  }
  return entries;
};

test('the App Service package holds the server, its runtime files and a start script, as a portable ZIP', () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-package-test-'));
  try {
    const dist = join(root, 'dist', 'vercel');
    mkdirSync(join(root, 'scripts'), { recursive: true });
    writeFileSync(join(root, 'scripts', 'serve.mjs'), '// server\n');
    for (const [path, text] of [['vercel.json', '{}'], ['server/app.mjs', 'export const app = {};'], ['server/lib/vercel-app.mjs', '//'],
      ['public/index.html', 'é'], ['public/assets/client.mjs', '//'], ['api/health.mjs', '//'], ['.vercelignore', '.env*']]) {
      mkdirSync(join(dist, path, '..'), { recursive: true });
      writeFileSync(join(dist, path), text);
    }
    const entries = packageEntries(root);
    assert.deepEqual(entries.map(entry => entry.name), ['package.json', 'scripts/serve.mjs', 'dist/vercel/vercel.json', 'dist/vercel/server/app.mjs',
      'dist/vercel/server/lib/vercel-app.mjs', 'dist/vercel/public/assets/client.mjs', 'dist/vercel/public/index.html']);
    const pkg = JSON.parse(entries[0].data);
    assert.deepEqual(pkg, APP_PACKAGE);
    assert.equal(pkg.scripts.start, 'node scripts/serve.mjs');
    assert.equal(pkg.engines.node, '26.x');
    assert.equal(Object.keys(pkg).includes('dependencies'), false, 'no runtime dependencies to install');
    const archive = zipArchive(entries);
    assert.deepEqual(zipArchive(entries), archive, 'deterministic');
    const read = unzip(archive);
    assert.deepEqual(read.map(entry => entry.name), entries.map(entry => entry.name));
    read.forEach((entry, i) => assert.deepEqual(entry.data, entries[i].data));
    assert.ok(read.every(entry => entry.mode === 0o100644));
    assert.throws(() => zipArchive([{ name: '../escape', data: Buffer.from('x') }]), /Invalid package path/);
    assert.throws(() => zipArchive([{ name: 'dist\\vercel', data: Buffer.from('x') }]), /Invalid package path/);
    assert.throws(() => packageEntries(join(root, 'missing')), /dist\/vercel is missing/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('package entries carry the build time, so App Service replaces changed files of unchanged size', () => {
  const entries = [{ name: 'dist/vercel/server/notes-data.mjs', data: Buffer.from('export const notes = 1;\n') }];
  const stamps = archive => {
    const central = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    return { local: [archive.readUInt16LE(10), archive.readUInt16LE(12)], central: [archive.readUInt16LE(central + 12), archive.readUInt16LE(central + 14)] };
  };
  // 2026-12-07T14:52:38Z: DOS date (46 << 9 | 12 << 5 | 7) and time (14 << 11 | 52 << 5 | 19), in UTC.
  const expected = [(14 << 11) | (52 << 5) | 19, (46 << 9) | (12 << 5) | 7];
  assert.deepEqual(dosDateTime('2026-12-07T14:52:38.024Z'), { time: expected[0], date: expected[1] });
  const archive = zipArchive(entries, '2026-12-07T14:52:38.024Z');
  assert.deepEqual(stamps(archive), { local: expected, central: expected });
  assert.deepEqual(zipArchive(entries, '2026-12-07T14:52:38.024Z'), archive, 'the same build still gives an identical package');
  const next = stamps(zipArchive(entries, '2026-12-07T15:30:00.000Z'));
  assert.notDeepEqual(next.local, expected, 'a later build is newer than the deployed copy');
  assert.equal(dosDateTime('2026-12-07T23:59:59.999Z').date, expected[1], 'UTC, not the local time zone');
  for (const bad of ['yesterday', '1979-12-31T23:59:59Z', '2108-01-01T00:00:00Z']) assert.throws(() => dosDateTime(bad), /from 1980 to 2107/, bad);
});

test('the deploy helper validates its arguments and never writes the private package into the repository', () => {
  assert.deepEqual(parseArgs(['-g', 'rg-foundryiq-sfi', '-n', 'foundry-iq-demo-studio']),
    { skipBuild: false, sampleOnly: false, resourceGroup: 'rg-foundryiq-sfi', name: 'foundry-iq-demo-studio' });
  const outside = join(tmpdir(), 'studio.zip');
  assert.equal(parseArgs(['--package', outside, '--skip-build']).package, outside);
  assert.throws(() => parseArgs([]), /--package to package only/);
  assert.throws(() => parseArgs(['--name', 'studio']), /go together/);
  assert.throws(() => parseArgs(['-g', 'rg', '-n', 'bad name']), /valid App Service name/);
  assert.throws(() => parseArgs(['-g', 'rg&calc', '-n', 'studio']), /valid resource group/);
  assert.throws(() => parseArgs(['-g', 'rg', '-n', 'studio', '--subscription', 'x"y']), /valid subscription/);
  assert.throws(() => parseArgs(['-g', 'rg', '-n', 'studio', '--force']), /Unknown argument/);
  assert.throws(() => parseArgs(['--package', 'studio.zip']), /outside the repository/);
  assert.throws(() => parseArgs(['--package', '%TEMP%\\studio.zip']), /unsupported characters/);
  const root = join(tmpdir(), 'repo');
  assert.equal(packagePathAllowed(join(root, 'dist', 'studio.zip'), root), true);
  assert.equal(packagePathAllowed(join(root, 'docs', 'studio.zip'), root), false);
  assert.equal(packagePathAllowed(join(tmpdir(), 'elsewhere', 'studio.zip'), root), true);
});

test('after a deployment the helper waits for /api/health instead of the CLI startup tracking', async () => {
  const replies = [() => { throw new TypeError('fetch failed'); }, () => new Response('starting', { status: 503 }),
    () => Response.json({ status: 'ok', live: 'configured', searchAuth: 'managed_identity' })];
  const seen = [];
  const health = await waitForHealth('https://studio.azurewebsites.net', { sleep: async () => {},
    fetchImpl: async url => { seen.push(url); return replies[seen.length - 1](); } });
  assert.equal(health.searchAuth, 'managed_identity');
  assert.deepEqual(seen, Array(3).fill('https://studio.azurewebsites.net/api/health'));
  await assert.rejects(waitForHealth('https://studio.azurewebsites.net', { attempts: 2, sleep: async () => {},
    fetchImpl: async () => new Response('down', { status: 503 }) }), /did not answer/);
});

test('a quick rollback redeploys a kept package as-is, and only with the target web app', () => {
  const kept = join(tmpdir(), 'studio-previous.zip');
  assert.deepEqual(parseArgs(['-g', 'rg', '-n', 'studio', '--redeploy', kept]),
    { skipBuild: false, sampleOnly: false, resourceGroup: 'rg', name: 'studio', redeploy: kept });
  assert.throws(() => parseArgs(['--redeploy', kept]), /--redeploy deploys a kept package as-is/);
  for (const extra of [['--skip-build'], ['--sample-only'], ['--package', kept], ['--bundle-file', kept]]) {
    assert.throws(() => parseArgs(['-g', 'rg', '-n', 'studio', '--redeploy', kept, ...extra]), /--redeploy deploys a kept package as-is/, extra[0]);
  }
  assert.throws(() => parseArgs(['-g', 'rg', '-n', 'studio', '--redeploy', 'a&b.zip']), /--redeploy contains unsupported characters/);
});

test('a kept package carries the build identity its redeploy is verified against', () => {
  const commit = 'a'.repeat(40), builtAt = '2026-09-25T20:00:00.000Z';
  const files = (build = `export const build = ${JSON.stringify({ commit, builtAt })};\n`) => [
    { name: 'package.json', data: Buffer.from('{}') }, { name: 'scripts/serve.mjs', data: Buffer.from('//') },
    { name: 'dist/vercel/server/app.mjs', data: Buffer.from('//') },
    ...(build === null ? [] : [{ name: 'dist/vercel/server/build-info.mjs', data: Buffer.from(build) }])];
  const archive = zipArchive(files());
  assert.deepEqual([...readArchive(archive).keys()], files().map(entry => entry.name));
  assert.deepEqual(packageBuild(archive), { commit, builtAt });
  assert.deepEqual(packageBuild(zipArchive(files(`export const build = ${JSON.stringify({ commit, builtAt, dirty: true })};\n`))), { commit, builtAt, dirty: true });
  assert.throws(() => packageBuild(zipArchive(files(null))), /no build identity/, 'packages from before build reporting');
  assert.throws(() => packageBuild(zipArchive(files('export const build = {"commit":"unknown","builtAt":"2026-09-25T20:00:00.000Z"};\n'))), /no build identity/);
  assert.throws(() => packageBuild(zipArchive(files().slice(1))), /missing package\.json/);
  assert.throws(() => packageBuild(Buffer.from('not a zip')), /not a ZIP/);
});

test('after a deployment or rollback the helper waits until /api/health reports the deployed build', async () => {
  const expectBuild = { commit: 'b'.repeat(40), builtAt: '2026-09-25T21:00:00.000Z' };
  const previous = { status: 'ok', live: 'configured', build: { commit: 'a'.repeat(40), builtAt: '2026-09-24T21:00:00.000Z' } };
  const replies = [previous, { status: 'ok', live: 'configured' }, { status: 'ok', live: 'configured', build: expectBuild }];
  let calls = 0;
  const health = await waitForHealth('https://studio.azurewebsites.net', { expectBuild, sleep: async () => {},
    fetchImpl: async () => Response.json(replies[calls++]) });
  assert.equal(calls, 3, 'the previous build answering during the restart is not success');
  assert.deepEqual(health.build, expectBuild);
  await assert.rejects(waitForHealth('https://studio.azurewebsites.net', { expectBuild, attempts: 2, sleep: async () => {},
    fetchImpl: async () => Response.json(previous) }), /still reports commit a{40}, built 2026-09-24T21:00:00\.000Z, not commit b{40}/);
});