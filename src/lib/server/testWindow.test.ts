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
