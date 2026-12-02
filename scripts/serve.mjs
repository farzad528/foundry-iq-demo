// Serves dist/vercel the way Vercel does: static files from public/ with the vercel.json headers, and the four API routes
// through the built server bundle. Used for local development and as the Azure App Service web server.
// Usage: node scripts/serve.mjs. PORT defaults to 3000; HOST defaults to 127.0.0.1, or 0.0.0.0 on App Service.
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, extname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { brotliCompressSync, gzipSync, constants as zlib } from 'node:zlib';

const ROUTES = Object.freeze({ '/api/scenarios': 'scenarios', '/api/health': 'health', '/healthz': 'health', '/api/demo/prepare': 'prepare', '/api/demo/run': 'run' });
const TYPES = Object.freeze({ '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.pdf': 'application/pdf',
  '.csv': 'text/csv; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.json': 'application/json' });
// The app enforces its own 64 KiB request limit; this only stops an unbounded local upload.
const MAX_BODY_BYTES = 1024 * 1024;
// Text responses at least this large are compressed when the client accepts it (Vercel does the same at its edge).
const MIN_COMPRESS_BYTES = 1024;
const COMPRESSIBLE = /^(?:text\/|application\/json|image\/svg\+xml)/;
// Static files aren't fingerprinted, so browsers revalidate with the ETag (Vercel's default for static files).
const STATIC_CACHE_CONTROL = 'public, max-age=0, must-revalidate';

/** The preferred encoding the client accepts: br, then gzip, else undefined. q=0 excludes an encoding. */
export function acceptedEncoding(header) {
  const accepted = new Set(String(header ?? '').toLowerCase().split(',').map(part => part.trim().split(';'))
    .filter(([, ...params]) => !params.some(param => /^\s*q\s*=\s*0(?:\.0*)?\s*$/.test(param))).map(([name]) => name.trim()));
  return accepted.has('br') ? 'br' : accepted.has('gzip') ? 'gzip' : undefined;
}

const encode = (buffer, encoding) => encoding === 'br'
  ? brotliCompressSync(buffer, { params: { [zlib.BROTLI_PARAM_QUALITY]: 5, [zlib.BROTLI_PARAM_SIZE_HINT]: buffer.length } })
  : gzipSync(buffer, { level: 6 });

/** Listen address. HOST wins; otherwise 127.0.0.1 locally, or 0.0.0.0 on App Service (WEBSITE_SITE_NAME), whose front end forwards to PORT. */
export function listenAddress(env = process.env) {
  const host = typeof env.HOST === 'string' && env.HOST.trim() ? env.HOST.trim() : env.WEBSITE_SITE_NAME ? '0.0.0.0' : '127.0.0.1';
  if (!isIP(host) && host !== 'localhost') throw new Error('HOST must be an IP address such as 127.0.0.1 or 0.0.0.0.');
  const port = env.PORT === undefined || String(env.PORT).trim() === '' ? 3000 : Number(env.PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be an integer from 0 to 65535.');
  return { host, port };
}

/**
 * Whether X-Forwarded-* headers come from a trusted TLS-terminating front end: TRUST_PROXY=true|false, defaulting to true
 * on App Service. Elsewhere they are ignored, so a client cannot choose its own scheme or rate-limit bucket.
 */
export function proxyTrusted(env = process.env) {
  return env.TRUST_PROXY === undefined || env.TRUST_PROXY === '' ? Boolean(env.WEBSITE_SITE_NAME) : env.TRUST_PROXY === 'true';
}

const forwardedProto = value => {
  const proto = String(value ?? '').split(',')[0].trim().toLowerCase();
  return proto === 'https' ? 'https' : 'http';
};

/** Creates (but doesn't start) a server for a built dist/vercel directory. */
export async function createLocalServer({ dir = fileURLToPath(new URL('../dist/vercel', import.meta.url)), env = process.env, trustProxy = proxyTrusted(env) } = {}) {
  const root = resolve(dir);
  if (!existsSync(join(root, 'server', 'app.mjs'))) throw new Error('dist/vercel is missing. Run npm run build first.');
  const { app } = await import(pathToFileURL(join(root, 'server', 'app.mjs')).href);
  const headers = Object.fromEntries(JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8')).headers[0].headers.map(({ key, value }) => [key, value]));
  const publicDir = join(root, 'public');
  const files = new Map();
  // dist/vercel doesn't change while the server runs: each file is read, hashed and compressed once, off the request path after first use.
  const staticFile = path => {
    let file = files.get(path);
    if (!file) {
      const body = readFileSync(path);
      const type = TYPES[extname(path)] || 'application/octet-stream';
      file = { body, type, etag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`,
        compressible: COMPRESSIBLE.test(type) && body.length >= MIN_COMPRESS_BYTES, encoded: {} };
      files.set(path, file);
    }
    return file;
  };
  const send = (req, res, status, head, body, encoding) => {
    if (encoding) {
      body = encode(body, encoding);
      head = { ...head, 'Content-Encoding': encoding };
    }
    res.writeHead(status, { ...head, 'Content-Length': body.length });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
  return createServer(async (req, res) => {
    // Cancels the comparison (and its Search calls) when the client disconnects or presses Cancel, as Vercel does.
    const disconnect = new AbortController();
    res.on('close', () => { if (!res.writableFinished) disconnect.abort(); });
    try {
      // Behind App Service, TLS ends at the front end: the original scheme keeps same-origin checks and HSTS correct.
      const url = new URL(req.url, `${trustProxy ? forwardedProto(req.headers['x-forwarded-proto']) : 'http'}://${req.headers.host || '127.0.0.1'}`);
      const route = ROUTES[url.pathname];
      const encoding = acceptedEncoding(req.headers['accept-encoding']);
      if (route) {
        const declared = req.headers['content-length'];
        // Reply 413 and discard the rest of the upload for a few seconds so the client can read the status, then drop the connection.
        const tooLarge = () => {
          res.writeHead(413, { Connection: 'close' }).end();
          req.removeAllListeners('data');
          req.resume();
          setTimeout(() => req.destroy(), 5000).unref();
        };
        if (declared !== undefined && Number(declared) > MAX_BODY_BYTES) { tooLarge(); return; }
        const body = await new Promise((done, fail) => {
          const chunks = [];
          let size = 0;
          req.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) { req.pause(); done(null); } else chunks.push(chunk);
          }).on('end', () => done(Buffer.concat(chunks))).on('error', fail).on('close', () => fail(new Error('Request closed before its body arrived.')));
        });
        if (!body) { tooLarge(); return; }
        const request = new Request(url, { method: req.method, headers: req.headers, signal: disconnect.signal,
          ...(['GET', 'HEAD'].includes(req.method) ? {} : { body }) });
        const response = await app.handle(route, request, env, { remoteAddress: req.socket.remoteAddress, trustForwarded: trustProxy });
        const payload = Buffer.from(await response.arrayBuffer());
        const head = Object.fromEntries(response.headers);
        const compress = encoding && payload.length >= MIN_COMPRESS_BYTES && !head['content-encoding'] && COMPRESSIBLE.test(head['content-type'] || '');
        send(req, res, response.status, compress ? { ...head, Vary: 'Accept-Encoding' } : head, payload, compress ? encoding : undefined);
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { ...headers, Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' }).end('Method not allowed.');
        return;
      }
      let name;
      try {
        name = url.pathname === '/' ? 'index.html' : url.pathname === '/about' ? 'about.html' : decodeURIComponent(url.pathname.slice(1));
      } catch {
        name = undefined; // Malformed percent-encoding is an unknown path, not a server error.
      }
      const path = name !== undefined && !name.includes('\0') && resolve(publicDir, name);
      if (!path || !path.startsWith(publicDir + sep) || !existsSync(path) || statSync(path).isDirectory()) {
        // Like Vercel: unmatched paths get public/404.html with status 404.
        const notFound = staticFile(join(publicDir, '404.html'));
        send(req, res, 404, { ...headers, 'Content-Type': notFound.type, 'Cache-Control': 'no-store' }, notFound.body);
        return;
      }
      const file = staticFile(path);
      const head = { ...headers, 'Content-Type': file.type, 'Cache-Control': STATIC_CACHE_CONTROL, ETag: file.etag, ...(file.compressible ? { Vary: 'Accept-Encoding' } : {}) };
      if (String(req.headers['if-none-match'] ?? '').split(',').some(tag => tag.trim().replace(/^W\//, '') === file.etag)) {
        res.writeHead(304, head).end();
        return;
      }
      if (file.compressible && encoding) {
        file.encoded[encoding] ??= encode(file.body, encoding);
        res.writeHead(200, { ...head, 'Content-Encoding': encoding, 'Content-Length': file.encoded[encoding].length });
        res.end(req.method === 'HEAD' ? undefined : file.encoded[encoding]);
        return;
      }
      send(req, res, 200, head, file.body);
    } catch {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Local server error.');
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { host, port } = listenAddress();
  const server = await createLocalServer();
  server.listen(port, host, () => process.stdout.write(host === '127.0.0.1' || host === 'localhost'
    ? `Foundry IQ Demo Studio on http://localhost:${port} (Ctrl+C to stop)\n` : `Foundry IQ Demo Studio listening on ${host}:${port}\n`));
  // App Service sends SIGTERM before a restart or scale-in: stop accepting connections and let in-flight comparisons finish.
  process.once('SIGTERM', () => {
    server.close(() => process.exit(0));
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 60000).unref(); // Past the 55 s comparison budget; the platform may stop the process sooner.
  });
}
