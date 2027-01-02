import assert from 'node:assert/strict';
import test from 'node:test';
import { testWindowAllows } from './testWindow';

test('no window configured: everyone passes (normal operation)', () => {
  assert.equal(testWindowAllows({ email: 'a@x.test' }, {}), true);
  assert.equal(testWindowAllows({}, { TEST_WINDOW_EMAILS: '  ' }), true);
});
test('window configured: only listed, verified addresses pass (case-insensitive)', () => {
  const env = { TEST_WINDOW_EMAILS: 'Tester.One@Example.test, two@example.test' };
  assert.equal(testWindowAllows({ email: 'tester.one@example.test', email_verified: true }, env), true);
  assert.equal(testWindowAllows({ email: 'two@example.test', email_verified: true }, env), true);
  assert.equal(testWindowAllows({ email: 'two@example.test', email_verified: false }, env), false);
  assert.equal(testWindowAllows({ email: 'stranger@example.test', email_verified: true }, env), false);
  assert.equal(testWindowAllows({ email_verified: true }, env), false);
});

import { testWindowExpired } from './testWindow';
test('TEST_WINDOW_UNTIL is a hard stop: after it even listed testers are refused; garbage fails closed; absent = no effect', () => {
  const env = { TEST_WINDOW_EMAILS: 'a@x.test', TEST_WINDOW_UNTIL: '2027-01-02T10:00:00Z' };
  const tester = { email: 'a@x.test', email_verified: true };
  const at = Date.parse('2027-01-02T10:00:00Z');
  assert.equal(testWindowAllows(tester, env, at - 1), true);
  assert.equal(testWindowAllows(tester, env, at), false);
  assert.equal(testWindowAllows(tester, { ...env, TEST_WINDOW_UNTIL: String(at) }, at + 1), false);
  assert.equal(testWindowAllows(tester, { ...env, TEST_WINDOW_UNTIL: 'soon' }, 0), false);
  assert.equal(testWindowAllows(tester, { TEST_WINDOW_EMAILS: 'a@x.test' }, at), true);
  assert.equal(testWindowExpired({}, at), false);
});
