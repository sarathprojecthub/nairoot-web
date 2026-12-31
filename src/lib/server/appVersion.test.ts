import assert from 'node:assert/strict';
import test from 'node:test';
import type { Firestore } from 'firebase-admin/firestore';
import { APP_VERSION_REFRESH_MS, parseAppVersion, recordAppVersion, resetAppVersionThrottle } from './appVersion';

const fakeDb = (calls: Array<{ path: string; data: unknown }>, fail = false) => ({
  doc: (path: string) => ({ update: async (data: unknown) => { if (fail) throw new Error('boom'); calls.push({ path, data }); } }),
}) as unknown as Firestore;

test('only well-formed version headers are accepted', () => {
  assert.deepEqual(parseAppVersion('1.0.0+13'), { appVersion: '1.0.0', appVersionCode: 13 });
  for (const bad of [null, undefined, '', '1.0+13', '1.0.0', '1.0.0+13; drop', '<script>', '1.0.0+1234567']) assert.equal(parseAppVersion(bad), null);
});
test('writes once per interval per member and version, never throws', async () => {
  resetAppVersionThrottle();
  const calls: Array<{ path: string; data: unknown }> = [];
  const db = fakeDb(calls);
  assert.equal(await recordAppVersion(db, 'u1', '1.0.0+13', 1000), true);
  assert.equal(await recordAppVersion(db, 'u1', '1.0.0+13', 1000 + APP_VERSION_REFRESH_MS - 1), false);
  assert.equal(await recordAppVersion(db, 'u1', '1.0.0+13', 1000 + APP_VERSION_REFRESH_MS), true);
  assert.equal(await recordAppVersion(db, 'u1', '1.0.0+14', 1000), true);
  assert.equal(await recordAppVersion(db, 'u2', 'garbage', 1000), false);
  assert.deepEqual(calls[0], { path: 'users/u1', data: { appVersion: '1.0.0', appVersionCode: 13, appSeenAt: 1000 } });
  resetAppVersionThrottle();
  assert.equal(await recordAppVersion(fakeDb([], true), 'u3', '1.0.0+13', 5), false);
});
