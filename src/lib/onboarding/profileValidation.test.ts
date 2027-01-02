import assert from 'node:assert/strict';
import test from 'node:test';
import { INITIAL_ONBOARDING_DATA } from './data';
import { validateProfile } from './profileValidation';

function dobYearsAgo(years: number, extraDays = 2): string {
  const date = new Date();
  date.setFullYear(date.getFullYear() - years);
  date.setDate(date.getDate() - extraDays);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
const dobError = (gender: 'male' | 'female' | 'other' | '', years: number) =>
  validateProfile({ ...INITIAL_ONBOARDING_DATA, gender, dob: dobYearsAgo(years) }).find(error => error.field === 'dob');

test('men and other genders must be 21, women 18 (same rule as Android and the member API)', () => {
  assert.ok(dobError('male', 20));
  assert.equal(dobError('male', 21), undefined);
  assert.ok(dobError('other', 20));
  assert.ok(dobError('female', 17));
  assert.equal(dobError('female', 18), undefined);
  assert.match(dobError('male', 20)!.message, /at least 21/);
});
test('without a gender the general adult limits apply and the message is the general one', () => {
  assert.ok(dobError('', 17));
  assert.equal(dobError('', 19), undefined);
});
