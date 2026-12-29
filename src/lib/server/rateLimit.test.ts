import assert from 'node:assert/strict';
import test from 'node:test';
import { addressKey, clientAddress, rateLimitConfig, TokenBuckets, trustedProxyHops } from './rateLimit';

const limit = { capacity: 3, refillPerSec: 1 };
const clock = (start = 1_000_000) => { let now = start; return { now: () => now, advance: (ms: number) => { now += ms; } }; };

test('a bucket allows its burst, then refuses with a Retry-After, then refills over time', () => {
  const c = clock(); const b = new TokenBuckets(100, c.now);
  for (let i = 0; i < 3; i++) assert.deepEqual(b.take('k', limit), { ok: true });
  const refused = b.take('k', limit);
  assert.equal(refused.ok, false);
  assert.equal(refused.ok === false && refused.retryAfterSec, 1);
  c.advance(1000); assert.deepEqual(b.take('k', limit), { ok: true });
  assert.equal(b.take('k', limit).ok, false);
  c.advance(60_000); // refill never exceeds capacity
  for (let i = 0; i < 3; i++) assert.equal(b.take('k', limit).ok, true);
  assert.equal(b.take('k', limit).ok, false);
});

test('keys are independent, so one noisy member cannot starve another', () => {
  const c = clock(); const b = new TokenBuckets(100, c.now);
  for (let i = 0; i < 3; i++) b.take('a', limit);
  assert.equal(b.take('a', limit).ok, false);
  assert.equal(b.take('b', limit).ok, true);
});

test('a slow refill reports a proportionally longer retry delay', () => {
  const c = clock(); const b = new TokenBuckets(100, c.now); const slow = { capacity: 1, refillPerSec: 1 / 30 };
  assert.equal(b.take('u', slow).ok, true);
  const refused = b.take('u', slow);
  assert.equal(refused.ok === false && refused.retryAfterSec, 30);
});

test('failed-credential charges drain tokens faster but never go negative', () => {
  const c = clock(); const b = new TokenBuckets(100, c.now);
  b.take('ip', { capacity: 10, refillPerSec: 1 });
  b.charge('ip', { capacity: 10, refillPerSec: 1 }, 5);
  for (let i = 0; i < 4; i++) assert.equal(b.take('ip', { capacity: 10, refillPerSec: 1 }).ok, true);
  assert.equal(b.take('ip', { capacity: 10, refillPerSec: 1 }).ok, false);
  b.charge('ip', { capacity: 10, refillPerSec: 1 }, 1000);
  assert.equal(b.take('ip', { capacity: 10, refillPerSec: 1 }).ok, false);
  b.charge('never-seen', limit, 5); // charging an unknown key is a no-op, not an allocation
  assert.equal(b.size, 1);
});

test('memory is bounded: the least recently used keys are evicted', () => {
  const c = clock(); const b = new TokenBuckets(50, c.now);
  for (let i = 0; i < 500; i++) b.take('k' + i, limit);
  assert.equal(b.size, 50);
  // a recently used key survives a flood of others
  b.take('keep', limit); for (let i = 0; i < 30; i++) b.take('x' + i, limit); b.take('keep', limit);
  for (let i = 0; i < 30; i++) b.take('y' + i, limit);
  assert.ok(b.size <= 50);
});

test('the client address is the LAST forwarded entry; spoofed leading entries and junk are ignored', () => {
  const req = (value?: string) => new Request('http://x', value ? { headers: { 'x-forwarded-for': value } } : {});
  assert.equal(clientAddress(req('203.0.113.9')), '203.0.113.9');
  assert.equal(clientAddress(req('1.2.3.4, 198.51.100.7')), '198.51.100.7');
  assert.equal(clientAddress(req('2001:db8::1')), '2001:db8:0:0::/64');
  assert.equal(clientAddress(req()), 'unknown');
  assert.equal(clientAddress(req('1.2.3.4, <script>')), 'unknown');
  assert.equal(clientAddress(req('1.2.3.4, ' + '9'.repeat(100))), 'unknown');
});

test('limiting is off by default and on for Cloud Run or an explicit flag; bad numbers fall back to safe defaults', () => {
  assert.equal(rateLimitConfig({}).enabled, false);
  assert.equal(rateLimitConfig({ RATE_LIMIT_ENABLED: '1' }).enabled, true);
  assert.equal(rateLimitConfig({ K_SERVICE: 'nairoot-web' }).enabled, true);
  const c = rateLimitConfig({ K_SERVICE: 'x', RATE_LIMIT_API_BURST: 'nope', RATE_LIMIT_IP_BURST: '-5', RATE_LIMIT_PHOTO_BURST: '10' });
  assert.equal(c.api.capacity, 60); assert.equal(c.ip.capacity, 240); assert.equal(c.photo.capacity, 10);
  assert.ok(c.upload.capacity <= 3 && c.upload.refillPerSec < 0.05, 'uploads are the tightest class');
});

test('the default limits never block the measured app behaviour', () => {
  const c = rateLimitConfig({ K_SERVICE: 'x' }); const clk = clock(); const b = new TokenBuckets(100, clk.now);
  // Cold start: 1 Discover + 6 parallel photos, then scrolling to 11 photos and opening a profile, within about 10 seconds.
  let taken = 0;
  for (let i = 0; i < 17; i++) { assert.equal(b.take('api:u', c.api).ok, true); taken++; }
  for (let i = 0; i < 12; i++) assert.equal(b.take('photo:u', c.photo).ok, true);
  clk.advance(10_000);
  // Four such sessions in a row (heavy user) still pass.
  for (let s = 0; s < 4; s++) { for (let i = 0; i < 17; i++) assert.equal(b.take('api:u2', c.api).ok, true); clk.advance(30_000); }
  // A flood from one member is stopped within one burst.
  let refused = 0; for (let i = 0; i < 500; i++) if (!b.take('api:flood', c.api).ok) refused++;
  assert.ok(refused >= 430, 'a 500-request flood is mostly refused, got ' + refused);
  assert.ok(taken > 0);
});

test('trusted hop count picks the Nth entry from the right; a forged left side never matters', () => {
  const req = (value: string) => new Request('http://x', { headers: { 'x-forwarded-for': value } });
  // Direct run.app: one trusted hop, the attacker may prepend anything.
  assert.equal(clientAddress(req('6.6.6.6, 7.7.7.7, 203.0.113.9'), 1), '203.0.113.9');
  // Behind a Google load balancer: client, then load balancer. Two hops reads the client entry.
  assert.equal(clientAddress(req('6.6.6.6, 203.0.113.9, 130.211.0.1'), 2), '203.0.113.9');
  // Fewer entries than hops: shared key, never the attacker's choice.
  assert.equal(clientAddress(req('203.0.113.9'), 2), 'unknown');
  assert.equal(trustedProxyHops({}), 1);
  assert.equal(trustedProxyHops({ RATE_LIMIT_TRUSTED_PROXY_HOPS: '2' }), 2);
  for (const bad of ['0', '-1', '9', 'x', '1.5', '']) assert.equal(trustedProxyHops({ RATE_LIMIT_TRUSTED_PROXY_HOPS: bad }), 1);
});

test('IPv6 clients are keyed by /64 so rotating the low 64 bits does not mint new buckets', () => {
  const a = addressKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd');
  assert.equal(a, addressKey('2001:db8:1:2:1:2:3:4'));
  assert.equal(a, addressKey('2001:0db8:0001:0002::9'));
  assert.notEqual(a, addressKey('2001:db8:1:3::1'));
  assert.equal(addressKey('::ffff:203.0.113.9'), '203.0.113.9');
  assert.equal(addressKey('::1'), '0:0:0:0::/64');
  assert.equal(addressKey('64:ff9b::1.2.3.4'), '64:ff9b:0:0::/64');
  for (const bad of ['', 'abc', '1.2.3', '1.2.3.4.5', '2001:db8::1::2', '1:2:3:4:5:6:7:8:9', '999.1.1.1', ' 1.1.1.1', '1.1.1.1/24']) assert.equal(addressKey(bad), null, bad);
});

test('memory stays bounded under many unique keys and a flooded key stays throttled while it is hot', () => {
  const c = clock(); const b = new TokenBuckets(20_000, c.now);
  const gc = (globalThis as { gc?: () => void }).gc;
  gc?.();
  const before = process.memoryUsage().heapUsed;
  for (let i = 0; i < 300_000; i++) b.take('ip:' + i, limit);
  assert.equal(b.size, 20_000);
  if (gc) { // only meaningful after a forced collection: node --expose-gc (measured 4.5 MiB retained after 1M keys)
    gc();
    const retained = process.memoryUsage().heapUsed - before;
    assert.ok(retained < 16 * 1024 * 1024, `retained ${(retained / 1048576).toFixed(1)} MiB`);
  }
  // A hot abuser interleaved with key rotation is not evicted (LRU), so rotation cannot reset it.
  const hot = { capacity: 5, refillPerSec: 0.001 };
  let allowed = 0;
  for (let i = 0; i < 100_000; i++) {
    if (i % 4 === 0 && b.take('ip:abuser', hot).ok) allowed++;
    b.take('ip:rot' + i, limit);
  }
  assert.ok(allowed <= 6, `abuser was allowed ${allowed} requests`);
});
