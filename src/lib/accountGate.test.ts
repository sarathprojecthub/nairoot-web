import assert from 'node:assert/strict';
import test from 'node:test';
import { accountStep } from './accountGate';
import { POLICY_VERSION } from './policyLinks';

const OLD = 1_700_000_000_000;               // before the phone cutoff (2026-12-08)
const NEW = 1_800_000_000_000;               // after it
const step = (user: Record<string, unknown> | null, providerIds: string[]) => accountStep({ uid: 'u1', user, providerIds });

test('a legacy email member without a phone is asked only to accept policies', () => {
  assert.equal(step({ phone: '', createdAt: OLD, policyAcceptedVersion: undefined }, ['password']), 'accept-policies');
  assert.equal(step({ phone: '', createdAt: OLD, policyAcceptedVersion: 1 }, ['password']), 'accept-policies');
  assert.equal(step({ phone: '', createdAt: OLD, policyAcceptedVersion: POLICY_VERSION }, ['password']), null);
});
test('a Google-only account without a phone completes the account before policies', () => {
  assert.equal(step({ phone: '', createdAt: OLD }, ['google.com']), 'complete-account');
  assert.equal(step({ phone: '+919876543210', createdAt: OLD }, ['google.com']), 'accept-policies');
});
test('a new account without a phone must add one; with phone and policy it is complete', () => {
  assert.equal(step({ phone: '', createdAt: NEW, policyAcceptedVersion: POLICY_VERSION }, ['password']), 'complete-account');
  assert.equal(step({ phone: '+919876543210', createdAt: NEW, policyAcceptedVersion: POLICY_VERSION }, ['password']), null);
});
test('no step is decided before the users document is known', () => {
  assert.equal(step(null, ['password']), null);
});
