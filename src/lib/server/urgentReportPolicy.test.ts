import assert from 'node:assert/strict';
import test from 'node:test';
import { decideRestriction, isUrgentCategory, URGENT_LIMITS } from './urgentReportPolicy';

const base = {
  reporter: { restrictionsLast7d: 0, dismissedStrikes: 0, reportsToday: 0 },
  target: { exists: true, isAdmin: false, alreadyHidden: false },
  activeAutoRestrictions: 0,
  visibleProfiles: 40,
};

test('only the four urgent categories are recognised', () => {
  for (const ok of ['intimate_image', 'impersonation', 'minor', 'threat_or_extortion']) assert.equal(isUrgentCategory(ok), true);
  for (const bad of ['other', '', 'toString', '__proto__', undefined, 5]) assert.equal(isUrgentCategory(bad), false);
});
test('a first urgent report from a good-standing reporter restricts temporarily', () => {
  assert.deepEqual(decideRestriction(base), { restrict: true, reasons: [] });
});
test('every false-report guard independently prevents the automatic restriction', () => {
  const cases: Array<[string, typeof base]> = [
    ['missing profile', { ...base, target: { ...base.target, exists: false } }],
    ['administrator target', { ...base, target: { ...base.target, isAdmin: true } }],
    ['already hidden', { ...base, target: { ...base.target, alreadyHidden: true } }],
    ['dismissed strikes', { ...base, reporter: { ...base.reporter, dismissedStrikes: URGENT_LIMITS.dismissedStrikes } }],
    ['daily limit', { ...base, reporter: { ...base.reporter, reportsToday: URGENT_LIMITS.restrictingReportsPerDay } }],
    ['per-reporter limit', { ...base, reporter: { ...base.reporter, restrictionsLast7d: URGENT_LIMITS.restrictionsPerReporter7d } }],
    ['circuit breaker (10% of 40 = 5, min 5)', { ...base, activeAutoRestrictions: 5 }],
  ];
  for (const [name, input] of cases) {
    const result = decideRestriction(input);
    assert.equal(result.restrict, false, name);
    assert.equal(result.reasons.length, 1, name);
  }
  assert.equal(decideRestriction({ ...base, activeAutoRestrictions: 4 }).restrict, true);
  assert.equal(decideRestriction({ ...base, visibleProfiles: 1000, activeAutoRestrictions: 99 }).restrict, true);
  assert.equal(decideRestriction({ ...base, visibleProfiles: 1000, activeAutoRestrictions: 100 }).restrict, false);
});
