import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cohortAllows, cohortMembers, inCohort, resetCohortCache, testWindowEmails, windowCohort } from './testCohort';

const users = [
  { uid: 'u-a', email: 'A@x.test', emailVerified: true, disabled: false },
  { uid: 'u-b', email: 'b@x.test', emailVerified: true, disabled: false },
  { uid: 'u-unverified', email: 'c@x.test', emailVerified: false, disabled: false },
  { uid: 'u-disabled', email: 'd@x.test', emailVerified: true, disabled: true },
  { uid: 'u-other', email: 'other@x.test', emailVerified: true, disabled: false },
];
function fakeAuth(calls: { n: number }, fail = false) {
  return { async getUsers(ids: { email: string }[]) {
    calls.n++;
    if (fail) throw new Error('auth down');
    return { users: users.filter(u => ids.some(i => i.email.toLowerCase() === u.email.toLowerCase())) };
  } };
}

test('no window: no cohort and nothing is restricted', async () => {
  resetCohortCache();
  assert.equal(testWindowEmails({}), null);
  assert.equal(await windowCohort(fakeAuth({ n: 0 }), {}), null);
  assert.equal(cohortAllows('anyone'), true);
  assert.equal(cohortMembers(), null);
});

test('window cohort contains only verified, enabled accounts on the list (case-insensitive) and is cached briefly', async () => {
  resetCohortCache();
  const calls = { n: 0 };
  const env = { TEST_WINDOW_EMAILS: ' a@x.test, B@x.test ,c@x.test,d@x.test,nobody@x.test ' };
  const first = await windowCohort(fakeAuth(calls), env, 1000);
  assert.deepEqual([...first!].sort(), ['u-a', 'u-b']);
  await windowCohort(fakeAuth(calls), env, 2000);
  assert.equal(calls.n, 1, 'cached within 30 s');
  await windowCohort(fakeAuth(calls), env, 40_000);
  assert.equal(calls.n, 2, 'refreshed after the cache expires');
  await windowCohort(fakeAuth(calls), { TEST_WINDOW_EMAILS: 'a@x.test' }, 40_001);
  assert.equal(calls.n, 3, 'a different list is never served from the cache');
});

test('a failed Auth lookup is an error, never an open window', async () => {
  resetCohortCache();
  await assert.rejects(windowCohort(fakeAuth({ n: 0 }, true), { TEST_WINDOW_EMAILS: 'a@x.test' }), /auth down/);
});

test('cohortAllows applies inside inCohort only, and concurrent requests do not leak into each other', async () => {
  const seen: string[] = [];
  await Promise.all([
    inCohort(new Set(['t1', 't2']), async () => { await new Promise(r => setTimeout(r, 5)); seen.push(`in:${cohortAllows('t2')}:${cohortAllows('g1')}`); }),
    inCohort(null, async () => { await new Promise(r => setTimeout(r, 1)); seen.push(`open:${cohortAllows('g1')}`); }),
    inCohort(new Set(['x']), async () => { seen.push(`other:${cohortAllows('t2')}`); }),
  ]);
  assert.deepEqual(seen.sort(), ['in:true:false', 'open:true', 'other:false']);
  assert.equal(cohortAllows('g1'), true, 'nothing leaks out of the scope');
});
