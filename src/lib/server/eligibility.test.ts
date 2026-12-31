import assert from 'node:assert/strict';
import test from 'node:test';
import { meetsMarriageAge, minimumMarriageAge } from './eligibility';

test('minimum marriage age is 21 for men and unknown genders, 18 for women', () => {
  assert.equal(minimumMarriageAge('female', {}), 18);
  assert.equal(minimumMarriageAge('male', {}), 21);
  assert.equal(minimumMarriageAge('other', {}), 21);
  assert.equal(minimumMarriageAge(undefined, {}), 21);
});
test('boundaries and upper limit', () => {
  assert.equal(meetsMarriageAge('male', 20, {}), false);
  assert.equal(meetsMarriageAge('male', 21, {}), true);
  assert.equal(meetsMarriageAge('female', 17, {}), false);
  assert.equal(meetsMarriageAge('female', 18, {}), true);
  assert.equal(meetsMarriageAge('female', 121, {}), false);
});
test('documented rollback switch falls back to 18+', () => {
  assert.equal(meetsMarriageAge('male', 19, { MARRIAGE_AGE_ENFORCEMENT: 'off' }), true);
  assert.equal(meetsMarriageAge('male', 17, { MARRIAGE_AGE_ENFORCEMENT: 'off' }), false);
});
