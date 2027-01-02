import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  accountNeedsPhone, canAddPassword, canLinkGoogle, googleAuthMessage, isGoogleOnly, newPasswordProblem, shouldOfferEmailVerification,
} from './authProviderPolicy';

test('provider rules behave as on Android', () => {
  assert.equal(isGoogleOnly(['google.com']), true);
  assert.equal(isGoogleOnly(['google.com', 'password']), false);
  assert.equal(accountNeedsPhone({ providerIds: ['google.com'], phone: '' }), true);
  assert.equal(accountNeedsPhone({ providerIds: ['password'], phone: '' }), false);
  assert.equal(shouldOfferEmailVerification({ providerIds: ['password'], emailVerified: false }), true);
  assert.equal(shouldOfferEmailVerification({ providerIds: ['google.com'], emailVerified: false }), false);
  assert.equal(canLinkGoogle(['password']), true);
  assert.equal(canLinkGoogle(['password', 'google.com']), false);
  assert.equal(canAddPassword(['google.com']), true);
  assert.match(googleAuthMessage('auth/credential-already-in-use', 'signin'), /never merged automatically/);
  assert.equal(newPasswordProblem('short', 'short') !== null, true);
  assert.equal(newPasswordProblem('longenough1', 'longenough1'), null);
});

test('the web copy is identical to the Android module outside the shim, when the app repo is next to this one', () => {
  const android = join(__dirname, '..', '..', '..', 'matrimony-app', 'src', 'services', 'authProviderPolicy.ts');
  if (!existsSync(android)) return;
  const web = readFileSync(join(__dirname, 'authProviderPolicy.ts'), 'utf8').replace(/\/\/ <web-shim>[\s\S]*?\/\/ <\/web-shim>\n/, '');
  const native = readFileSync(android, 'utf8').replace("import type { AuthUser } from '../types/user';\n", '');
  assert.equal(web, native);
});
