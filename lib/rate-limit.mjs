import { isIP, isIPv4 } from 'node:net';

// Optional in-process per-client rate limit on /api/demo/ (prepare and run), standing in for the Vercel Firewall rule when the
// app runs on Azure App Service. Counters are per instance and reset on restart; it is abuse control, not a durable quota.
export const DEFAULT_RATE_LIMIT_PER_MINUTE = 30;
export const RATE_LIMIT_WINDOW_MS = 60000;
const MAX_RATE_LIMIT_PER_MINUTE = 10000;
const MAX_TRACKED_CLIENTS = 10000;

/**
 * RATE_LIMIT_PER_MINUTE: a positive integer enables the limit, 0 disables it. Unset, it is on (30 per minute) on App Service
 * (WEBSITE_SITE_NAME) and off elsewhere, so Vercel is unchanged. An invalid value fails safe to the default limit.
 */
export function rateLimitSettings(env = {}) {
  const raw = typeof env.RATE_LIMIT_PER_MINUTE === 'string' ? env.RATE_LIMIT_PER_MINUTE.trim() : '';
  if (!raw) return env.WEBSITE_SITE_NAME ? { enabled: true, limit: DEFAULT_RATE_LIMIT_PER_MINUTE } : { enabled: false };
  if (raw === '0') return { enabled: false };
  const limit = /^\d+$/.test(raw) ? Number(raw) : NaN;
  return { enabled: true, limit: limit >= 1 && limit <= MAX_RATE_LIMIT_PER_MINUTE ? limit : DEFAULT_RATE_LIMIT_PER_MINUTE };
}

/**
 * The client address for rate limiting. Forwarded headers count only behind a trusted front end, or on a serverless platform
 * that passes no socket address and sets them itself; otherwise the socket address wins, so a client can't pick its bucket.
 * The rightmost X-Forwarded-For entry is the one the trusted front end added (App Service appends the client it saw).
 */
export function clientAddress(headers, { remoteAddress, trustForwarded = false } = {}) {
  if (remoteAddress && !trustForwarded) return remoteAddress;
  const forwarded = String(headers?.get('x-forwarded-for') ?? '').split(',').map(item => item.trim()).filter(Boolean).at(-1);
  return forwarded || String(headers?.get('x-client-ip') ?? '').trim() || remoteAddress || '';
}

/** Normalizes an address (port, brackets, zone, IPv4-mapped IPv6) to a bucket; IPv6 clients share one bucket per /64. */
export function clientBucket(address) {
  let text = String(address ?? '').trim();
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(text);
  if (bracketed) text = bracketed[1];
  else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(text)) text = text.slice(0, text.lastIndexOf(':'));
  text = text.replace(/%.*$/, '').toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (mapped) text = mapped[1];
  if (isIPv4(text)) return text;
  if (isIP(text) !== 6) return 'unknown';
  const [head, tail] = text.split('::');
  const groups = head ? head.split(':') : [];
  if (tail !== undefined) {
    const rest = tail ? tail.split(':') : [];
    const width = rest.reduce((sum, group) => sum + (group.includes('.') ? 2 : 1), 0);
    groups.push(...Array(Math.max(0, 8 - groups.length - width)).fill('0'), ...rest);
  }
  return `${groups.slice(0, 4).map(group => group.padStart(4, '0')).join(':')}::/64`;
}

/** Fixed one-minute windows per bucket, bounded in memory. take() returns 0 when allowed, else the seconds to wait. */
export function createRateLimiter({ clock = () => Date.now(), windowMs = RATE_LIMIT_WINDOW_MS, maxClients = MAX_TRACKED_CLIENTS } = {}) {
  const windows = new Map();
  return {
    take(bucket, limit) {
      const now = clock();
      let entry = windows.get(bucket);
      if (!entry || now - entry.start >= windowMs) {
        windows.delete(bucket);
        if (windows.size >= maxClients) {
          for (const [key, value] of windows) if (now - value.start >= windowMs) windows.delete(key);
          // Still full: drop the oldest window (best effort under a flood of distinct clients).
          if (windows.size >= maxClients) windows.delete(windows.keys().next().value);
        }
        entry = { start: now, count: 0 };
        windows.set(bucket, entry);
      }
      if (entry.count >= limit) return Math.max(1, Math.ceil((entry.start + windowMs - now) / 1000));
      entry.count += 1;
      return 0;
    },
    size: () => windows.size,
  };
}
