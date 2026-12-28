import assert from 'node:assert/strict';
import test from 'node:test';
import { authenticatedPhotoPath, issuePhotoGrant, photoGrantUrl, photoTransformation, verifyPhotoGrant } from './restrictedPhotoToken';

test('restricted grant is opaque, tamper-evident and expires at the deadline', () => {
  process.env.MEMBER_PHOTO_GRANT_KEY = 'ac'.repeat(32);
  const photo = 'https://res.cloudinary.com/dxee0x4hf/image/authenticated/v2/bandhan/users/owner/photos/gallery.jpg';
  const grant = { photo, viewer: 'viewer', owner: 'owner', slot: 1 };
  const token = issuePhotoGrant(grant, 2000)!;
  assert.ok(token);
  assert.equal(Buffer.from(token, 'base64url').includes('gallery'), false);
  assert.equal(verifyPhotoGrant(token, 61_999)?.viewer, grant.viewer);
  assert.equal(verifyPhotoGrant(token, 62_000), null);
  assert.equal(verifyPhotoGrant((token[0] === 'A' ? 'B' : 'A') + token.slice(1), 3000), null);
  assert.ok(authenticatedPhotoPath(photo, 'owner'));
  assert.equal(authenticatedPhotoPath(photo, 'viewer'), null);
  assert.equal(authenticatedPhotoPath(photo.replace('/authenticated/', '/upload/'), 'owner'), null);
});

test('staging delivery accepts only the named namespace and the requested owner', () => {
  const original = process.env.APP_ENV;
  process.env.APP_ENV = 'staging';
  try {
    const prefix = 'https://res.cloudinary.com/dxee0x4hf/image/authenticated/v2/';
    assert.equal(authenticatedPhotoPath(prefix + 'nairroot-staging/users/owner/photos/test.jpg', 'owner'),
      'v2/nairroot-staging/users/owner/photos/test.jpg');
    assert.equal(authenticatedPhotoPath(prefix + 'bandhan/users/owner/photos/test.jpg', 'owner'), null);
    assert.equal(authenticatedPhotoPath(prefix + 'nairroot-staging/users/other/photos/test.jpg', 'owner'), null);
  } finally {
    if (original === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = original;
  }
});

test('plain HTTP grant URLs are limited to loopback, and 10.0.2.2 only in local staging QA', t => {
  const grant = { viewer: 'viewer-1', owner: 'owner-1', slot: 0, photo: '' };
  const saved = { ...process.env };
  t.after(() => { for (const key of ['MEMBER_PHOTO_GRANT_KEY', 'MEMBER_PHOTO_DELIVERY_ORIGIN', 'LOCAL_QA_STAGING']) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } });
  process.env.MEMBER_PHOTO_GRANT_KEY = 'ab'.repeat(32);
  const use = (origin: string, qa?: string) => {
    process.env.MEMBER_PHOTO_DELIVERY_ORIGIN = origin;
    if (qa) process.env.LOCAL_QA_STAGING = qa; else delete process.env.LOCAL_QA_STAGING;
    return photoGrantUrl(grant);
  };
  assert.match(use('http://127.0.0.1:3000') ?? '', /^http:\/\/127\.0\.0\.1:3000\/api\/member-photo\//);
  assert.match(use('http://10.0.2.2:3000', '1') ?? '', /^http:\/\/10\.0\.2\.2:3000\/api\/member-photo\//);
  assert.equal(use('http://10.0.2.2:3000'), null, 'without the local QA flag the emulator alias is refused');
  assert.equal(use('http://10.0.2.2:3000', '0'), null);
  assert.equal(use('http://192.168.1.5:3000', '1'), null, 'no other plain-HTTP host, even in local QA');
  assert.equal(use('http://example.test', '1'), null);
  assert.match(use('https://staging.example.test') ?? '', /^https:\/\/staging\.example\.test\//);
});

test('grants carry a delivery size that is tamper-evident, bounded to known sizes, and optional for owners', () => {
  process.env.MEMBER_PHOTO_GRANT_KEY = 'ac'.repeat(32);
  const photo = 'https://res.cloudinary.com/dxee0x4hf/image/authenticated/v2/bandhan/users/owner/photos/gallery.jpg';
  for (const variant of ['card', 'detail'] as const) {
    const grant = verifyPhotoGrant(issuePhotoGrant({ photo, viewer: 'v', owner: 'o', slot: 0, variant }, 5000)!, 5001);
    assert.equal(grant?.variant, variant);
    assert.match(photoTransformation(variant)!, /^c_limit,w_\d+,q_auto:good,f_jpg$/);
  }
  assert.equal(verifyPhotoGrant(issuePhotoGrant({ photo, viewer: 'v', owner: 'o', slot: 0 }, 5000)!, 5001)?.variant, undefined);
  assert.equal(photoTransformation(undefined), null);
  // An unknown size inside a validly encrypted grant is refused rather than passed to the provider.
  const forged = issuePhotoGrant({ photo, viewer: 'v', owner: 'o', slot: 0, variant: 'original;w_1' as never }, 5000)!;
  assert.equal(verifyPhotoGrant(forged, 5001), null);
  assert.ok(Number(photoTransformation('card')!.match(/w_(\d+)/)![1]) < Number(photoTransformation('detail')!.match(/w_(\d+)/)![1]));
});
