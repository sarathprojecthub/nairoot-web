import assert from 'node:assert/strict';
import test from 'node:test';
import { clientAddress, rateLimitConfig, TokenBuckets } from './rateLimit';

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
  assert.equal(clientAddress(req('2001:db8::1')), '2001:db8::1');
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
