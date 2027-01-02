import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { findCalls, scanTree } from '../../scripts/contract-scan.mjs';
import { memberApiContract, MEMBER_ACTIONS, VERIFIED_EMAIL_ACTIONS } from './memberApiContract';
import { POLICY_VERSION } from './policyLinks';
import { minimumMarriageAge } from './marriageAge';
import { URGENT_CATEGORIES } from './server/urgentReportPolicy';
import { DATA_REQUEST_TYPES } from './server/memberSafety';

const root = join(__dirname, '..', '..');

test('the contract agrees with the server constants', () => {
  assert.deepEqual([...memberApiContract.urgentCategories].sort(), Object.keys(URGENT_CATEGORIES).sort());
  assert.deepEqual([...memberApiContract.dataRequestTypes].sort(), [...DATA_REQUEST_TYPES].sort());
  assert.equal(memberApiContract.policyVersion, POLICY_VERSION);
  assert.equal(minimumMarriageAge('female'), memberApiContract.marriageAge.female);
  for (const gender of ['male', 'other', '', undefined]) assert.equal(minimumMarriageAge(gender), memberApiContract.marriageAge.default);
});

test('the member route serves exactly the contract actions and enforces the contract email rule', () => {
  const route = readFileSync(join(root, 'src/app/api/member/[action]/route.ts'), 'utf8');
  assert.match(route, /isMemberAction\(action\)/);
  assert.match(route, /VERIFIED_EMAIL_ACTIONS\.has\(action\)/);
  for (const action of MEMBER_ACTIONS) assert.ok(route.includes(`'${action}'`) || action === 'message', `route has no handler for ${action}`);
  assert.deepEqual([...VERIFIED_EMAIL_ACTIONS].sort(), ['accept', 'introduce', 'message']);
});

test('every website call site uses a contract action with contract fields and all required fields', () => {
  const calls = scanTree(join(root, 'src'));
  assert.ok(calls.length >= 10, 'expected the website to call the member API');
  for (const { action, keys, file } of calls) {
    const spec = (memberApiContract.actions as Record<string, { request: Record<string, string> }>)[action];
    assert.ok(spec, `${file}: unknown action ${action}`);
    if (!keys) continue;
    for (const key of keys) assert.ok(key in spec.request, `${file}: ${action} sends unknown field ${key}`);
    for (const [field, need] of Object.entries(spec.request)) if (need === 'required') assert.ok(keys.includes(field), `${file}: ${action} is missing ${field}`);
  }
});

test('the call-site scanner understands nested values and spreads', () => {
  const [call] = findCalls("await memberRequest('x', JSON.stringify({ type, ...(note ? { note } : {}), a: f({ b: 1 }) }));");
  assert.deepEqual(call.keys, ['type', 'a']);
});

test('the Android copy of the contract is identical when the app repo is next to this one', () => {
  const app = join(root, '..', 'matrimony-app', 'contracts', 'member-api.v1.json');
  if (!existsSync(app)) return;
  const sum = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
  assert.equal(sum(app), sum(join(root, 'contracts', 'member-api.v1.json')));
});
