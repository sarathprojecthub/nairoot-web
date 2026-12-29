// In-memory token-bucket rate limiting for the member API and photo proxy.
//
// Purpose: cost and abuse control on Cloud Run, where billing follows CPU time and egress. Cloud Run has no built-in request
// rate limit, and a public invoker is required because the Android app calls the API directly.
//
// Honest limits of this design:
//  - Buckets live in one instance's memory. With max-instances N the effective limit is up to N times the configured rate,
//    and a cold start resets them. This bounds a runaway client or a naive flood; it is NOT a hard spending cap.
//  - It never blocks a legitimate pattern the app produces: the app's cold start sends one Discover plus about six parallel
//    photo requests, and scrolling a page loads about eleven photos.
//  - Disabled unless RATE_LIMIT_ENABLED=1 or the code runs on Cloud Run (K_SERVICE), so tests and other hosts are unaffected.

import { isIP } from 'node:net';

export interface Limit { capacity: number; refillPerSec: number }
export type Take = { ok: true } | { ok: false; retryAfterSec: number };

interface Bucket { tokens: number; at: number }

export class TokenBuckets {
  private readonly buckets = new Map<string, Bucket>();
  constructor(private readonly maxKeys = 20_000, private readonly now: () => number = Date.now) {}

  take(key: string, limit: Limit, cost = 1): Take {
    const t = this.now();
    let bucket = this.buckets.get(key);
    if (bucket) {
      this.buckets.delete(key); // re-insert below so the Map stays in least-recently-used order
      bucket.tokens = Math.min(limit.capacity, bucket.tokens + ((t - bucket.at) / 1000) * limit.refillPerSec);
      bucket.at = t;
    } else {
      bucket = { tokens: limit.capacity, at: t };
    }
    this.buckets.set(key, bucket);
    // Bounded memory: evict the least recently used keys. An attacker rotating keys can only evict other keys' history,
    // which resets those keys to a full bucket; that is acceptable for abuse control and keeps memory fixed.
    while (this.buckets.size > this.maxKeys) {
      const oldest = this.buckets.keys().next().value;
      if (oldest === undefined) break;
      this.buckets.delete(oldest);
    }
    if (bucket.tokens >= cost) {
      bucket.tokens -= cost;
      return { ok: true };
    }
    const missing = cost - bucket.tokens;
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil(missing / limit.refillPerSec)) };
  }

  /** Spend up to `cost` tokens without ever refusing; used to make failed-credential attempts more expensive than good ones. */
  charge(key: string, limit: Limit, cost: number): void {
    const t = this.now();
    const bucket = this.buckets.get(key);
    if (!bucket) return;
    bucket.tokens = Math.max(0, Math.min(limit.capacity, bucket.tokens + ((t - bucket.at) / 1000) * limit.refillPerSec) - cost);
    bucket.at = t;
  }

  get size() { return this.buckets.size; }
}

function numberFromEnv(env: Readonly<Record<string, string | undefined>>, name: string, fallback: number) {
  const parsed = Number(env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export interface RateLimitConfig {
  enabled: boolean;
  ip: Limit;        // before authentication; generous because carrier NAT puts many members behind one address
  api: Limit;       // per authenticated member, all /api/member actions except photo upload
  photo: Limit;     // per member for photo proxy requests
  upload: Limit;    // per member for photo uploads (a per-account attempt charge also exists in memberPhoto.ts)
  authFailureCost: number; // extra tokens an address spends when it presents a missing or invalid credential
}

export function rateLimitConfig(env: Readonly<Record<string, string | undefined>> = process.env): RateLimitConfig {
  return {
    enabled: env.RATE_LIMIT_ENABLED === '1' || Boolean(env.K_SERVICE),
    ip: { capacity: numberFromEnv(env, 'RATE_LIMIT_IP_BURST', 240), refillPerSec: numberFromEnv(env, 'RATE_LIMIT_IP_PER_SEC', 8) },
    api: { capacity: numberFromEnv(env, 'RATE_LIMIT_API_BURST', 60), refillPerSec: numberFromEnv(env, 'RATE_LIMIT_API_PER_SEC', 2) },
    photo: { capacity: numberFromEnv(env, 'RATE_LIMIT_PHOTO_BURST', 80), refillPerSec: numberFromEnv(env, 'RATE_LIMIT_PHOTO_PER_SEC', 4) },
    upload: { capacity: numberFromEnv(env, 'RATE_LIMIT_UPLOAD_BURST', 3), refillPerSec: numberFromEnv(env, 'RATE_LIMIT_UPLOAD_PER_SEC', 1 / 30) },
    authFailureCost: numberFromEnv(env, 'RATE_LIMIT_AUTH_FAILURE_COST', 5),
  };
}

/**
 * Rate-limit key for an IPv6 address: the first 64 bits. A single subscriber is normally delegated a whole /64 (or larger), so
 * keying on the full address would let one client mint 2^64 free buckets. IPv4-mapped IPv6 addresses collapse to the IPv4 key.
 */
export function addressKey(address: string): string | null {
  const family = isIP(address);
  if (family === 4) return address;
  if (family !== 6) return null;
  const mapped = address.toLowerCase().match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped && isIP(mapped[1]) === 4) return mapped[1];
  let head: string[];
  let tail: string[] = [];
  const [first, second, ...extra] = address.toLowerCase().split('::');
  if (extra.length) return null;
  head = first ? first.split(':') : [];
  if (second !== undefined) tail = second ? second.split(':') : [];
  // A trailing dotted-quad (e.g. 64:ff9b::1.2.3.4) occupies two groups; only the leading 64 bits matter, so a placeholder is enough.
  const expand = (groups: string[]) => groups.flatMap(g => g.includes('.') ? ['0', '0'] : [g]);
  head = expand(head);
  tail = expand(tail);
  const fill = second === undefined ? 0 : 8 - head.length - tail.length;
  if (fill < 0 || (second === undefined && head.length !== 8)) return null;
  const groups = [...head, ...Array<string>(fill).fill('0'), ...tail];
  return groups.slice(0, 4).map(g => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

/** Number of trusted proxies that append to X-Forwarded-For in front of the app. Defaults to 1 (Cloud Run's own front end). */
export function trustedProxyHops(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const parsed = Number(env.RATE_LIMIT_TRUSTED_PROXY_HOPS);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 5 ? parsed : 1;
}

/**
 * Client address behind Google's front end. Each trusted proxy appends the address it observed to X-Forwarded-For, so the entry
 * `hops` positions from the RIGHT is the one a trusted hop saw; everything to its left is client-supplied and ignored. With one
 * hop (a direct run.app URL) that is the last entry; behind a Google load balancer or custom domain the load balancer adds a
 * second entry, so RATE_LIMIT_TRUSTED_PROXY_HOPS must be 2. Which is right for a given deployment must be confirmed by the
 * forged-header check in the staging acceptance checklist; it is not assumed. Falls back to one shared key when the header is
 * missing, malformed or shorter than the hop count, so a bad header cannot be used to dodge the limit (it only joins the
 * shared bucket). IPv6 addresses are keyed by /64.
 */
export function clientAddress(request: Request, hops = trustedProxyHops()): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (!forwarded || forwarded.length > 1024) return 'unknown';
  const entries = forwarded.split(',');
  const candidate = entries.length >= hops ? entries[entries.length - hops].trim() : '';
  return (candidate.length <= 64 && addressKey(candidate)) || 'unknown';
}

/** Address gate for routes that do credential work. Returns a 429 response when the address is over its rate, else null. */
export function addressGate(request: Request, scope: string): Response | null {
  const limits = rateLimitConfig();
  if (!limits.enabled) return null;
  const taken = sharedBuckets.take(`${scope}:${clientAddress(request)}`, limits.ip);
  return taken.ok ? null : tooManyRequests(taken.retryAfterSec);
}

export function tooManyRequests(retryAfterSec: number, headers: Record<string, string> = {}) {
  return Response.json({ error: 'Too many requests. Try again shortly.' }, {
    status: 429,
    headers: { 'Cache-Control': 'private, no-store', 'Retry-After': String(retryAfterSec), ...headers },
  });
}

const shared = new TokenBuckets();
export const sharedBuckets = shared;
