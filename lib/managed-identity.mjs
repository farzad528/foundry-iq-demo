import { createHash } from 'node:crypto';
import { HttpError, readBounded } from './protocol.mjs';

// Keyless Search on Azure App Service: the platform's local managed identity endpoint (IDENTITY_ENDPOINT, IDENTITY_HEADER)
// issues Microsoft Entra tokens for Azure AI Search. Tokens stay in memory; they are never logged or returned to a client.
export const SEARCH_TOKEN_RESOURCE = 'https://search.azure.com';
export const IDENTITY_API_VERSION = '2019-08-01';
export const TOKEN_TIMEOUT_MS = 5000;
// A cached token is replaced this long before it expires, so it never expires during a 55-second comparison.
export const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const MAX_TOKEN_RESPONSE_BYTES = 64 * 1024;
const TOKEN_SHAPE = /^[A-Za-z0-9._~+/=-]{20,16384}$/;

/** The platform's managed identity endpoint, or null when none is configured. Values are never echoed. */
export function managedIdentity(env = {}) {
  const endpoint = typeof env.IDENTITY_ENDPOINT === 'string' ? env.IDENTITY_ENDPOINT.trim() : '';
  const header = typeof env.IDENTITY_HEADER === 'string' ? env.IDENTITY_HEADER.trim() : '';
  if (!endpoint || !header || /[\r\n]/.test(header)) return null;
  try {
    const url = new URL(endpoint);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) return null;
    return { endpoint: url.href, header };
  } catch { return null; }
}

const unavailable = () => new HttpError(503, 'studio_search_auth_unavailable',
  'The server could not get a Foundry IQ access token from its managed identity.', { upstreamService: 'search' });

function abortable(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/**
 * Search token provider for one process: caches the token until shortly before it expires and shares one in-flight
 * request between concurrent callers. A failed request is not retried; the next comparison asks again.
 */
export function createTokenProvider({ fetchImpl = (...args) => fetch(...args), clock = () => Date.now(), timeoutMs = TOKEN_TIMEOUT_MS,
  refreshMarginMs = TOKEN_REFRESH_MARGIN_MS, resource = SEARCH_TOKEN_RESOURCE } = {}) {
  let cached = null;
  let pending = null;
  const acquire = async identity => {
    const url = new URL(identity.endpoint);
    url.searchParams.set('resource', resource);
    url.searchParams.set('api-version', IDENTITY_API_VERSION);
    const signal = AbortSignal.timeout(timeoutMs);
    let body;
    try {
      const response = await fetchImpl(url.href, { method: 'GET', redirect: 'error', signal,
        headers: { 'X-IDENTITY-HEADER': identity.header, accept: 'application/json' } });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw unavailable();
      }
      body = JSON.parse(await readBounded(response.body, MAX_TOKEN_RESPONSE_BYTES, signal));
    } catch { throw unavailable(); }
    const token = typeof body?.access_token === 'string' ? body.access_token : '';
    const now = clock();
    // expires_on is seconds since the epoch (a string on App Service); expires_in is a fallback some endpoints send.
    const expiresAt = /^\d+$/.test(String(body?.expires_on ?? '')) ? Number(body.expires_on) * 1000
      : /^\d+$/.test(String(body?.expires_in ?? '')) ? now + Number(body.expires_in) * 1000 : NaN;
    if (!TOKEN_SHAPE.test(token) || !(expiresAt > now) || (body.token_type && !/^bearer$/i.test(body.token_type))) throw unavailable();
    return { token, refreshAt: expiresAt - Math.min(refreshMarginMs, (expiresAt - now) / 2) };
  };
  return {
    /** Resolves a bearer token for Azure AI Search; the caller's signal bounds only its own wait. */
    getToken(identity, signal) {
      const id = createHash('sha256').update(`${identity.endpoint}\n${identity.header}`).digest('hex');
      if (cached?.id === id && clock() < cached.refreshAt) return Promise.resolve(cached.token);
      if (pending?.id !== id) {
        const promise = acquire(identity).then(result => {
          if (pending?.promise === promise) pending = null;
          cached = { id, ...result };
          return result.token;
        }, error => {
          if (pending?.promise === promise) pending = null;
          throw error;
        });
        pending = { id, promise };
        // Callers that stop waiting don't leave the shared request's failure unhandled.
        void promise.catch(() => {});
      }
      return abortable(pending.promise, signal);
    },
  };
}
