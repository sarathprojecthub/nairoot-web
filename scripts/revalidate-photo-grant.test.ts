import assert from 'node:assert/strict';
import test from 'node:test';
import { authenticatedPhotoPath, issuePhotoGrant, verifyPhotoGrant } from '../src/lib/server/restrictedPhotoToken';

test('an operator can invalidate outstanding image grants by rotating the delivery key', () => {
  const original = process.env.MEMBER_PHOTO_GRANT_KEY;
  try {
    const now = 120_000;
    process.env.MEMBER_PHOTO_GRANT_KEY = '11'.repeat(32);
    const token = issuePhotoGrant({ viewer: 'viewer', owner: 'owner', slot: 0,
      photo: 'https://res.cloudinary.com/dxee0x4hf/image/authenticated/v4/bandhan/users/owner/photos/portrait.jpg' }, now);
    assert.ok(token);
    assert.equal(verifyPhotoGrant(token, now)?.issuedAt, now);
    assert.equal(verifyPhotoGrant(token, now - 1), null);
    process.env.MEMBER_PHOTO_GRANT_KEY = '22'.repeat(32);
    assert.equal(verifyPhotoGrant(token, now), null);
  } finally {
    if (original === undefined) delete process.env.MEMBER_PHOTO_GRANT_KEY;
    else process.env.MEMBER_PHOTO_GRANT_KEY = original;
  }
});

test('media path validation preserves exact trusted-cloud namespace and delivery type', () => {
  const original = process.env.CLOUDINARY_CLOUD_NAME;
  process.env.CLOUDINARY_CLOUD_NAME = 'local-review-cloud';
  try {
    const valid = 'https://res.cloudinary.com/local-review-cloud/image/authenticated/v4/bandhan/users/owner/photos/portrait.jpg';
    assert.ok(authenticatedPhotoPath(valid, 'owner'));
    assert.equal(authenticatedPhotoPath(valid, 'other'), null);
    assert.equal(authenticatedPhotoPath(valid.replace('local-review-cloud', 'another-cloud'), 'owner'), null);
    assert.equal(authenticatedPhotoPath(valid.replace('/authenticated/', '/upload/'), 'owner'), null);
  } finally {
    if (original === undefined) delete process.env.CLOUDINARY_CLOUD_NAME;
    else process.env.CLOUDINARY_CLOUD_NAME = original;
  }
});
