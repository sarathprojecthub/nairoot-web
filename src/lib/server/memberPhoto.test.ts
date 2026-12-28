import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { isDefinitiveUploadRejection, photoUploadParams } from './memberPhoto';

const uid = 'uid_A1';
const staging = `nairroot-staging/users/${uid}/photos/abc`;

test('staging signs an explicit asset folder inside the member photo namespace', () => {
  const { params, assetFolder } = photoUploadParams(staging, uid, '100', true);
  assert.equal(assetFolder, `nairroot-staging/users/${uid}/photos`);
  assert.deepEqual(Object.keys(params), ['asset_folder', 'overwrite', 'public_id', 'timestamp', 'type']);
  assert.equal(params.asset_folder, assetFolder);
  assert.equal(params.type, 'authenticated');
  assert.equal(params.overwrite, 'false');
  const signed = Object.entries(params).map(([k, v]) => `${k}=${v}`).join('&');
  assert.match(createHash('sha256').update(signed + 'secret').digest('hex'), /^[0-9a-f]{64}$/);
});

test('production parameters are unchanged and carry no asset folder', () => {
  const { params, assetFolder } = photoUploadParams(`bandhan/users/${uid}/photos/abc`, uid, '100', false);
  assert.equal(assetFolder, undefined);
  assert.deepEqual(params, { overwrite: 'false', public_id: `bandhan/users/${uid}/photos/abc`, timestamp: '100', type: 'authenticated' });
});

test('staging refuses a public id outside the member namespace', () => {
  for (const id of [`bandhan/users/${uid}/photos/abc`, `nairroot-staging/users/other/photos/abc`, 'nairroot-staging/x', `nairroot-staging/users/${uid}/photos/`.slice(0, -1)]) {
    assert.throws(() => photoUploadParams(id, uid, '100', true), /temporarily unavailable/);
  }
});

test('only definitive provider rejections release the pending-upload guard', () => {
  for (const status of [400, 401, 403, 404, 409, 413, 415, 420, 429]) assert.equal(isDefinitiveUploadRejection(status), true, String(status));
  for (const status of [200, 302, 408, 500, 502, 503, 504]) assert.equal(isDefinitiveUploadRejection(status), false, String(status));
});
