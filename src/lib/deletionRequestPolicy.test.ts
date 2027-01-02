import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { canSubmitDeletionRequest, deletionStatusCopy, normalizeDeletionStatus } from './deletionRequestPolicy';

test('deletion request states behave as on Android', () => {
  assert.equal(normalizeDeletionStatus('requested'), 'requested');
  assert.equal(normalizeDeletionStatus('bogus'), null);
  assert.equal(canSubmitDeletionRequest(null), true);
  assert.equal(canSubmitDeletionRequest('rejected'), true);
  assert.equal(canSubmitDeletionRequest('requested'), false);
  assert.match(deletionStatusCopy('requested').body, /7 days/);
});

test('the web copy matches the Android module, when the app repo is next to this one', () => {
  const android = join(__dirname, '..', '..', '..', 'matrimony-app', 'src', 'services', 'deletionRequestPolicy.ts');
  if (!existsSync(android)) return;
  const web = readFileSync(join(__dirname, 'deletionRequestPolicy.ts'), 'utf8').replace(/^\/\/ Copy of [^\n]*\n/, '');
  assert.equal(web, readFileSync(android, 'utf8'));
});
