import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchProviderPhoto } from './photoFetch';

const jpeg = () => new Response('x', { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
const sequence = (...steps: Array<() => Response | Promise<Response>>) => {
  let calls = 0;
  const fetchImpl = (async () => { const step = steps[Math.min(calls, steps.length - 1)]; calls++; return step(); }) as typeof fetch;
  return { fetchImpl, calls: () => calls };
};

test('a JPEG answer is delivered on the first attempt', async () => {
  const s = sequence(jpeg);
  assert.equal((await fetchProviderPhoto('https://x.test/a', { fetchImpl: s.fetchImpl })).kind, 'ok');
  assert.equal(s.calls(), 1);
});

test('definitive provider answers are unavailable and never retried', async () => {
  for (const status of [400, 401, 403, 404, 410]) {
    const s = sequence(() => new Response(null, { status }));
    assert.deepEqual(await fetchProviderPhoto('https://x.test/a', { fetchImpl: s.fetchImpl }), { kind: 'unavailable', status });
    assert.equal(s.calls(), 1, `status ${status}`);
  }
});

test('a non-JPEG success is unavailable, not a delivered image', async () => {
  const s = sequence(() => new Response('<html>', { status: 200, headers: { 'Content-Type': 'text/html' } }));
  assert.equal((await fetchProviderPhoto('https://x.test/a', { fetchImpl: s.fetchImpl })).kind, 'unavailable');
});

test('timeouts, network errors and 5xx/408/429 are transient: retried once, then reported as transient', async () => {
  for (const step of [
    () => new Response(null, { status: 503 }), () => new Response(null, { status: 408 }), () => new Response(null, { status: 429 }),
    () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); },
    () => { throw new TypeError('fetch failed'); },
  ]) {
    const s = sequence(step);
    const result = await fetchProviderPhoto('https://x.test/a', { fetchImpl: s.fetchImpl });
    assert.equal(result.kind, 'transient');
    assert.equal(s.calls(), 2);
  }
});

test('a cold first attempt that times out succeeds on the warmed retry', async () => {
  const s = sequence(() => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); }, jpeg);
  assert.equal((await fetchProviderPhoto('https://x.test/a', { fetchImpl: s.fetchImpl })).kind, 'ok');
  assert.equal(s.calls(), 2);
});

test('a real timeout aborts a hung provider', async () => {
  const hung = ((_url: unknown, init?: RequestInit) => new Promise((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
  })) as typeof fetch;
  const result = await fetchProviderPhoto('https://x.test/a', { fetchImpl: hung, attempts: 1, timeoutMs: 30 });
  assert.deepEqual(result, { kind: 'transient', reason: 'timeout' });
});
