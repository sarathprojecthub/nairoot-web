import assert from 'node:assert/strict';
import test from 'node:test';
import { memberApiOrigin, memberApiUrl } from './memberApiUrl';

test('unset means same origin', () => {
  assert.equal(memberApiUrl('discover', undefined), '/api/member/discover');
  assert.equal(memberApiUrl('discover', '  '), '/api/member/discover');
});
test('an https origin is used, with path and trailing slash dropped', () => {
  assert.equal(memberApiUrl('report', 'https://nairoot-web-223850111959.asia-south1.run.app/'), 'https://nairoot-web-223850111959.asia-south1.run.app/api/member/report');
  assert.equal(memberApiOrigin('https://api.example.org/some/path'), 'https://api.example.org');
});
test('plain http is refused except for a local machine', () => {
  assert.throws(() => memberApiOrigin('http://api.example.org'));
  assert.throws(() => memberApiOrigin('not a url'));
  assert.equal(memberApiOrigin('http://localhost:8080'), 'http://localhost:8080');
});
