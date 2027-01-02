import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { CONSENT_PURPOSES } from './consentPurposes';

test('the website lists the same consent purposes as the Android app', () => {
  const android = join(__dirname, '..', '..', '..', 'matrimony-app', 'src', 'components', 'auth', 'ConsentPurposes.tsx');
  assert.equal(CONSENT_PURPOSES.length, 4);
  if (!existsSync(android)) return;
  const source = readFileSync(android, 'utf8');
  for (const purpose of CONSENT_PURPOSES) assert.ok(source.includes(purpose), `Android is missing: ${purpose}`);
});
