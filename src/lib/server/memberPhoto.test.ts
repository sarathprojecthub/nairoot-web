import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { isDefinitiveUploadRejection, photoUploadParams } from './memberPhoto';
import { memberMediaRoot } from './mediaNamespace';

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

test('production signs the same explicit asset folder inside bandhan/ and keeps id, type and overwrite unchanged', () => {
  const id = `bandhan/users/${uid}/photos/abc`;
  const { params, assetFolder } = photoUploadParams(id, uid, '100', false);
  assert.equal(assetFolder, `bandhan/users/${uid}/photos`);
  assert.deepEqual(params, { asset_folder: `bandhan/users/${uid}/photos`, overwrite: 'false', public_id: id, timestamp: '100', type: 'authenticated' });
  assert.deepEqual(Object.keys(params), ['asset_folder', 'overwrite', 'public_id', 'timestamp', 'type']);
});

test('each environment refuses a public id outside its own member photo namespace', () => {
  const prodIds = [`nairroot-staging/users/${uid}/photos/abc`, `bandhan/users/other/photos/abc`, 'bandhan/x', `bandhan/users/${uid}/photos`, `bandhan/users/${uid}/photos/`.slice(0, -1), `bandhan/users/${uid}/other/abc`, `xbandhan/users/${uid}/photos/abc`];
  for (const id of prodIds) assert.throws(() => photoUploadParams(id, uid, '100', false), /temporarily unavailable/, id);
  for (const id of [`bandhan/users/${uid}/photos/abc`, `nairroot-staging/users/other/photos/abc`, 'nairroot-staging/x', `nairroot-staging/users/${uid}/photos/`.slice(0, -1)]) {
    assert.throws(() => photoUploadParams(id, uid, '100', true), /temporarily unavailable/, id);
  }
});

test('the signature covers the asset folder in both environments (changing it changes the signature)', () => {
  for (const [id, staging_] of [[`bandhan/users/${uid}/photos/abc`, false], [staging, true]] as const) {
    const sign = (params: Record<string, string>) => createHash('sha256').update(Object.entries(params).map(([k, v]) => `${k}=${v}`).join('&') + 'secret').digest('hex');
    const { params } = photoUploadParams(id, uid, '100', staging_);
    assert.notEqual(sign(params), sign({ ...params, asset_folder: 'bandhan/users/other/photos' }));
  }
});

test('the environment decides the namespace; the reserved public id always sits inside it', () => {
  const prev = { app: process.env.APP_ENV, vercel: process.env.VERCEL_ENV };
  try {
    delete process.env.APP_ENV; delete process.env.VERCEL_ENV;
    assert.equal(memberMediaRoot(), 'bandhan');
    process.env.APP_ENV = 'staging';
    assert.equal(memberMediaRoot(), 'nairroot-staging');
  } finally {
    if (prev.app === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = prev.app;
    if (prev.vercel === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = prev.vercel;
  }
});

test('only definitive provider rejections release the pending-upload guard', () => {
  for (const status of [400, 401, 403, 404, 409, 413, 415, 420, 429]) assert.equal(isDefinitiveUploadRejection(status), true, String(status));
  for (const status of [200, 302, 408, 500, 502, 503, 504]) assert.equal(isDefinitiveUploadRejection(status), false, String(status));
});
