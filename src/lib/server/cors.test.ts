import assert from 'node:assert/strict';
import test from 'node:test';
import { allowedOrigins, corsHeaders, preflight, withCors } from './cors';

const env = { MEMBER_API_ALLOWED_ORIGINS: 'https://nairoot-web.vercel.app, https://www.example.org/, http://localhost:3000, *, http://evil.example, https://x.example/path' };
const req = (origin?: string, method = 'POST') => new Request('https://api.example/api/member/discover', { method, headers: origin ? { origin } : {} });

test('only exact https origins (and a local developer machine) are accepted', () => {
  assert.deepEqual([...allowedOrigins(env)].sort(), ['http://localhost:3000', 'https://nairoot-web.vercel.app', 'https://www.example.org']);
  assert.equal(allowedOrigins({}).size, 0);
});
test('an allowed origin is echoed; others get no allow header', () => {
  assert.equal(corsHeaders(req('https://nairoot-web.vercel.app'), env)['Access-Control-Allow-Origin'], 'https://nairoot-web.vercel.app');
  assert.equal(corsHeaders(req('https://evil.example'), env)['Access-Control-Allow-Origin'], undefined);
  assert.equal(corsHeaders(req(), env)['Access-Control-Allow-Origin'], undefined);
  assert.equal(corsHeaders(req('null'), env)['Access-Control-Allow-Origin'], undefined);
  assert.equal(corsHeaders(req('https://nairoot-web.vercel.app.evil.example'), env)['Access-Control-Allow-Origin'], undefined);
});
test('preflight answers allowed origins only, never allows credentials or wildcard', () => {
  const ok = preflight(req('https://nairoot-web.vercel.app', 'OPTIONS'), env);
  assert.equal(ok.status, 204);
  assert.match(ok.headers.get('access-control-allow-headers') ?? '', /Authorization/);
  assert.equal(ok.headers.get('access-control-allow-credentials'), null);
  assert.notEqual(ok.headers.get('access-control-allow-origin'), '*');
  const refused = preflight(req('https://evil.example', 'OPTIONS'), env);
  assert.equal(refused.status, 403);
  assert.equal(refused.headers.get('access-control-allow-origin'), null);
});
test('withCors adds headers to a normal response and Vary always', () => {
  const allowed = withCors(Response.json({ ok: true }), req('https://nairoot-web.vercel.app'), env);
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://nairoot-web.vercel.app');
  const other = withCors(Response.json({ ok: true }), req('https://evil.example'), env);
  assert.equal(other.headers.get('access-control-allow-origin'), null);
  assert.equal(other.headers.get('vary'), 'Origin');
});
