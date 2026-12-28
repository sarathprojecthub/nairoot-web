import { mergeDiscoverProfiles } from './discoverPagination';
import test from 'node:test';
import assert from 'node:assert/strict';
import { liveWindowChanged, mergeMessages, MESSAGE_PAGE_SIZE } from './messagePagination';
import { deliveryPhoto } from './photoDelivery';

test('chat windows merge by timestamp and ID and retain live changes', () => {
  const old = [{ id: 'a', createdAt: 1, text: 'old' }, { id: 'b', createdAt: 1, text: 'before' }];
  const updates = [{ id: 'b', createdAt: 1, text: 'after' }, { id: 'c', createdAt: 2, text: 'new' }];
  assert.equal(MESSAGE_PAGE_SIZE, 30);
  assert.deepEqual(mergeMessages(old, updates), [old[0], ...updates]);
  assert.equal(liveWindowChanged(old, updates), false);
  assert.equal(liveWindowChanged(old, [updates[1]]), true);
  assert.equal(liveWindowChanged([], updates), false);
});

test('photo delivery retains original asset identity and preserves protected URLs', () => {
  const cdn = 'https://res.cloudinary.com/dxee0x4hf/image/upload/';
  const asset = 'v1/legacy/family/profile.jpg';
  assert.equal(deliveryPhoto(cdn + asset, 'card'), cdn + 'c_limit,w_640/f_auto/q_auto/' + asset);
  assert.equal(deliveryPhoto(cdn + asset, 'gallery'), cdn + 'c_limit,w_1280/f_auto/q_auto/' + asset);
  for (const uri of [cdn + asset + '?x=1', 'file:///tmp/profile.jpg', cdn + 's--sig--/' + asset,
    cdn + 'c_fill,w_50/' + asset, cdn.replace('dxee0x4hf', 'other') + asset,
    cdn.replace('/upload/', '/authenticated/') + asset]) {
    assert.equal(deliveryPhoto(uri, 'avatar'), uri);
  }
});

test('Discover keeps source order and replaces duplicate IDs with their fresh projection', () => {
  const older = [{ id: 'a', age: 30 }, { id: 'b', age: 31 }];
  const next = [{ id: 'b', age: 32 }, { id: 'c', age: 33 }];
  assert.deepEqual(mergeDiscoverProfiles(older, next), [older[0], ...next]);
  assert.deepEqual(mergeDiscoverProfiles(older, []), older);
});
