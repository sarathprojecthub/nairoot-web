import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import sharp from 'sharp';
import {
  acceptIntroduction, authorizeRestrictedPhoto, createIntroduction, discoverMembers, declineIntroduction, markChatRead, MemberError, ownerPhotoGrant, profileAge, readProfile, readProfiles,
  completeAdultProfile, reportMember, requestMemberData, requestAccountDeletion, requireMemberSession, reservePhotoUpload, sendMessage, updateContactPhone,
} from '../src/lib/server/memberSafety';
import { uploadPhoto } from '../src/lib/server/memberPhoto';
import { ReviewError, reviewUrgentReport } from '../src/lib/server/urgentReportReview';
import { inCohort } from '../src/lib/server/testCohort';
import { verifyPhotoGrant } from '../src/lib/server/restrictedPhotoToken';
import { memberMediaRoot } from '../src/lib/server/mediaNamespace';

if (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) {
  throw new Error('These tests require a loopback Firestore emulator.');
}
const app = initializeApp({ projectId: 'demo-nairoot-safety' });
const db = getFirestore(app);
after(() => deleteApp(app));

async function member(uid: string, gender = 'female', profile: object = {}, user: object = {}) {
  await Promise.all([
    db.doc(`users/${uid}`).set({ gender, phone: '+919123456789', policyAcceptedVersion: 1, ...user }),
    db.doc(`profiles/${uid}`).set({
      uid, gender, name: uid, isVisible: true, dob: '1996-01-01', createdAt: 1, ...profile,
    }),
  ]);
}

function rejectsWith(status: number) {
  return (error: unknown) => error instanceof MemberError && error.status === status;
}

const authTime = Math.floor(Date.now() / 1000);
const cdn = 'https://res.cloudinary.com/dxee0x4hf/image/upload/v1';
const primary = `${cdn}/primary.jpg`;
const secondary = 'https://res.cloudinary.com/dxee0x4hf/image/authenticated/v1/bandhan/users/locked/photos/secondary.jpg';
process.env.MEMBER_PHOTO_GRANT_KEY = 'ab'.repeat(32);
process.env.MEMBER_PHOTO_DELIVERY_ORIGIN = 'https://photos.example.test';

test('Discover and detail enforce both directions of blocks, moderation, suspension and safe field projection', async () => {
  await Promise.all([
    member('viewer', 'male'), member('viewer-blocked'), member('blocked-viewer'),
    member('moderated', 'female', { moderationStatus: 'hidden' }),
    member('suspended', 'female', {}, { accountStatus: 'suspended' }),
    member('available', 'female', { dob: '1998-01-01', photos: [primary, 'https://tracking.invalid/image.gif'] }),
    member('locked', 'female', { photoVisibility: 'on_introduction', photos: [primary, secondary] }),
  ]);
  await Promise.all([
    db.doc('blocks/viewer_viewer-blocked').set({ blockerUid: 'viewer', blockedUid: 'viewer-blocked' }),
    db.doc('blocks/blocked-viewer_viewer').set({ blockerUid: 'blocked-viewer', blockedUid: 'viewer' }),
  ]);
  const first = await discoverMembers(db, 'viewer', null, 3, authTime);
  assert.ok(first.cursor);
  const second = await discoverMembers(db, 'viewer', first.cursor, 3, authTime);
  const profiles = [...first.profiles, ...second.profiles];
  assert.deepEqual(profiles.map(profile => profile.uid).sort(), ['available', 'locked']);
  const { profile } = await readProfile(db, 'viewer', 'available', authTime);
  assert.equal('dob' in profile, false);
  assert.deepEqual(profile.photos, [primary]);
  assert.deepEqual((await readProfile(db, 'viewer', 'locked', authTime)).profile.photos, [primary]);
  await db.doc('introductions/accepted-photo').set({ senderId: 'viewer', recipientId: 'locked', status: 'accepted' });
  const unlocked = (await readProfile(db, 'viewer', 'locked', authTime)).profile.photos;
  assert.equal(unlocked[0], primary);
  assert.match(unlocked[1], /^https:\/\/photos[.]example[.]test\/api\/member-photo\//);
  for (const uid of ['viewer-blocked', 'blocked-viewer', 'moderated', 'suspended']) {
    await assert.rejects(readProfile(db, 'viewer', uid, authTime), rejectsWith(404));
    await assert.rejects(createIntroduction(db, 'viewer', uid, undefined), rejectsWith(404));
  }
  await assert.rejects(discoverMembers(db, 'suspended', null, 20, authTime), rejectsWith(403));
  await assert.rejects(discoverMembers(db, 'unknown', null, 20, authTime), rejectsWith(403));
});

test('introductions are idempotent, serialize both directions and cap concurrent requests at five', async () => {
  const recipients = Array.from({ length: 7 }, (_, index) => `receiver${index}`);
  await Promise.all([member('sender', 'male'), ...recipients.map(uid => member(uid)), member('opposite')]);
  const paired = await Promise.allSettled([
    createIntroduction(db, 'sender', 'opposite', 'note'),
    createIntroduction(db, 'opposite', 'sender', undefined),
  ]);
  assert.equal(paired.filter(result => result.status === 'fulfilled').length, 1);
  const pairedDocs = await db.collection('introductions').where('recipientId', 'in', ['sender', 'opposite']).get();
  assert.equal(pairedDocs.size, 1);
  const pairedIntro = pairedDocs.docs[0].data();
  assert.deepEqual(
    await createIntroduction(db, pairedIntro.senderId, pairedIntro.recipientId, undefined),
    { id: pairedDocs.docs[0].id },
  );

  const results = await Promise.allSettled(recipients.map(uid => createIntroduction(db, 'sender', uid, undefined)));
  const used = pairedIntro.senderId === 'sender' ? 1 : 0;
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 5 - used);
  for (const result of results) {
    if (result.status === 'rejected') assert.ok(rejectsWith(429)(result.reason), String(result.reason));
  }
  const quota = db.doc('users/sender/memberQuotas/introductions');
  assert.equal((await quota.get()).get('count'), 5);
  await quota.update({ startedAt: Date.now() - 86_400_001 });
  const fresh = await createIntroduction(db, 'sender', 'receiver-extra', undefined).catch(error => error);
  assert.ok(rejectsWith(404)(fresh));
  await member('receiver-extra');
  await createIntroduction(db, 'sender', 'receiver-extra', undefined);
  assert.equal((await quota.get()).get('count'), 1);
});

test('acceptance is recipient-only and atomic, honors expiry, and deduplicates concurrent accept', async () => {
  await Promise.all([member('introfrom'), member('introto'), member('introoutsider')]);
  const pending = await createIntroduction(db, 'introfrom', 'introto', 'hello');
  await assert.rejects(acceptIntroduction(db, 'introoutsider', pending.id), rejectsWith(404));
  await db.doc(`introductions/${pending.id}`).update({ expiresAt: Date.now() - 1 });
  await assert.rejects(acceptIntroduction(db, 'introto', pending.id), rejectsWith(409));
  const next = await createIntroduction(db, 'introfrom', 'introto', undefined);
  assert.notEqual(next.id, pending.id);
  await db.doc('blocks/introto_introfrom').set({ blockerUid: 'introto', blockedUid: 'introfrom' });
  await assert.rejects(acceptIntroduction(db, 'introto', next.id), rejectsWith(404));
  await db.doc('blocks/introto_introfrom').delete();

  const [first, retry] = await Promise.all([
    acceptIntroduction(db, 'introto', next.id), acceptIntroduction(db, 'introto', next.id),
  ]);
  assert.deepEqual(first, retry);
  const conv = db.doc(`conversations/${first.id}`);
  assert.equal((await conv.get()).get('unreadCounts.introfrom'), 1);
  assert.equal((await conv.collection('messages').get()).size, 1);
  assert.equal((await db.doc(`matches/${first.id}`).get()).get('conversationId'), first.id);
});

test('chat enforces rolling daily, unanswered and cross-conversation limits without charging retries', async () => {
  await Promise.all([member('chatone'), member('chattwo'), member('chatvisitor'), member('chatthird')]);
  const ref = db.doc('conversations/chat');
  const init = async (conversation: string, peer: string) => {
    const intro = await createIntroduction(db, 'chatone', peer, undefined);
    await db.doc(`introductions/${intro.id}`).update({ status: 'accepted', conversationId: conversation });
    await db.doc(`conversations/${conversation}`).set({
      introductionId: intro.id, participants: ['chatone', peer], status: 'active', unreadCounts: { chatone: 0, [peer]: 0 },
    });
  };
  await init('chat', 'chattwo');
  await init('chat-other', 'chatthird');
  const messageId = () => ref.collection('messages').doc().id;
  await assert.rejects(sendMessage(db, 'chatvisitor', 'chat', messageId(), 'No'), rejectsWith(404));
  const id = messageId();
  const [original, retry] = await Promise.all([
    sendMessage(db, 'chatone', 'chat', id, 'Hello'), sendMessage(db, 'chatone', 'chat', id, 'Hello'),
  ]);
  assert.deepEqual(original, retry);
  await assert.rejects(sendMessage(db, 'chatone', 'chat', id, 'different'), rejectsWith(409));
  for (let i = 0; i < 4; i++) await sendMessage(db, 'chatone', 'chat', messageId(), 'Hi');
  await assert.rejects(sendMessage(db, 'chatone', 'chat', messageId(), 'Sixth'), /Wait for a reply/);
  assert.deepEqual(await sendMessage(db, 'chatone', 'chat', id, 'Hello'), original);
  const reply = await sendMessage(db, 'chattwo', 'chat', messageId(), 'Reply');
  assert.deepEqual(await markChatRead(db, 'chattwo', 'chat', id), { read: false });
  assert.equal((await ref.get()).get('unreadCounts.chattwo'), 5);
  assert.deepEqual(await markChatRead(db, 'chattwo', 'chat', reply.id), { read: true });
  for (let i = 0; i < 4; i++) await sendMessage(db, 'chatone', 'chat-other', messageId(), 'Hello');
  const finalMinute = await Promise.allSettled([
    sendMessage(db, 'chatone', 'chat', messageId(), 'Ten'),
    sendMessage(db, 'chatone', 'chat-other', messageId(), 'Eleven'),
  ]);
  assert.equal(finalMinute.filter(result => result.status === 'fulfilled').length, 1);
  const minuteFailure = finalMinute.find(result => result.status === 'rejected');
  assert.ok(minuteFailure && /Wait a minute/.test(String(minuteFailure.reason)));
  const quota = db.doc('users/chatone/memberQuotas/chatDay_chat');
  const minute = db.doc('users/chatone/memberQuotas/chatMinute');
  await minute.set({ timestamps: Array(10).fill(Date.now() - 60_001) });
  await quota.set({ timestamps: Array(199).fill(Date.now() - 1000) });
  await sendMessage(db, 'chatone', 'chat', messageId(), 'Two hundred');
  await assert.rejects(sendMessage(db, 'chatone', 'chat', messageId(), 'Over daily'), /daily message limit/);
  await quota.set({ timestamps: [...Array(199).fill(Date.now() - 1000), Date.now() - 86_400_001] });
  await sendMessage(db, 'chatone', 'chat', messageId(), 'Oldest has expired');
  await db.doc('blocks/chattwo_chatone').set({ blockerUid: 'chattwo', blockedUid: 'chatone' });
  await assert.rejects(sendMessage(db, 'chattwo', 'chat', messageId(), 'Blocked'), rejectsWith(404));
  await assert.rejects(sendMessage(db, 'chatone', 'chat', messageId(), 'Blocked'), rejectsWith(404));
  await db.doc('blocks/chattwo_chatone').delete();
  await ref.update({ status: 'archived' });
  await assert.rejects(sendMessage(db, 'chatone', 'chat', messageId(), 'Archived'), rejectsWith(409));
  await ref.update({ status: 'active' });
  await db.doc('deletionRequests/chattwo').set({ status: 'processing' });
  await assert.rejects(sendMessage(db, 'chatone', 'chat', messageId(), 'Deletion processing'), rejectsWith(404));
  await db.doc('deletionRequests/chattwo').delete();
  await db.doc('users/chatone').update({ suspended: true });
  await assert.rejects(sendMessage(db, 'chatone', 'chat', messageId(), 'Suspended'), rejectsWith(403));
});

test('uploads validate bytes, authenticate ownership upstream and enforce attempt limits with a mocked CDN', async () => {
  await member('photographer');
  process.env.CLOUDINARY_CLOUD_NAME = 'mock-closure-cloud';
  process.env.MEMBER_PHOTO_GRANT_KEY = 'ab'.repeat(32);
  process.env.MEMBER_PHOTO_DELIVERY_ORIGIN = 'https://photos.example.test';
  process.env.CLOUDINARY_API_KEY = 'mock-key';
  process.env.CLOUDINARY_API_SECRET = 'mock-secret';
  let uploads = 0;
  const upload: typeof fetch = async (url, init) => {
    assert.equal(url, 'https://api.cloudinary.com/v1_1/mock-closure-cloud/image/upload');
    uploads++;
    assert.ok(init?.body instanceof FormData);
    const publicId = init.body.get('public_id');
    assert.match(String(publicId), /^bandhan\/users\/photographer\/photos\/[a-f0-9-]+$/);
    assert.equal(init.body.get('overwrite'), 'false');
    assert.equal(init.body.get('type'), 'authenticated');
    assert.equal(init.body.get('asset_folder'), 'bandhan/users/photographer/photos');
    assert.match(String(init.body.get('signature')), /^[a-f0-9]{64}$/);
    return Response.json({ public_id: publicId, format: 'jpg', version: 1, type: 'authenticated', asset_folder: init.body.get('asset_folder') });
  };
  const valid = await sharp({ create: { width: 12, height: 12, channels: 3, background: '#456789' } }).jpeg().toBuffer();
  const request = (body: Buffer, type = 'image/jpeg') => new Request('http://localhost/photo', {
    method: 'POST', headers: { 'Content-Type': type }, body: new Uint8Array(body),
  });
  await assert.rejects(uploadPhoto(db, 'photographer', request(Buffer.alloc(3 * 1024 * 1024 + 1)), upload), rejectsWith(413));
  await assert.rejects(uploadPhoto(db, 'photographer', request(valid, 'image/svg+xml'), upload), rejectsWith(415));
  await assert.rejects(uploadPhoto(db, 'photographer', request(Buffer.from('invalid jpeg')), upload), rejectsWith(415));
  await assert.rejects(uploadPhoto(db, 'nonmember', request(valid), upload), rejectsWith(403));
  const results = await Promise.all(Array.from({ length: 7 }, () => uploadPhoto(db, 'photographer', request(valid), upload)));
  assert.equal(new Set(results.map(result => result.secure_url)).size, 7);
  await assert.rejects(uploadPhoto(db, 'photographer', request(valid), upload), rejectsWith(429));
  assert.equal(uploads, 7);
});

test('definitive provider rejections release the pending upload, transient failures keep it, success clears it', async () => {
  const uid = 'rejected-photographer';
  await member(uid);
  process.env.CLOUDINARY_CLOUD_NAME = 'mock-closure-cloud';
  process.env.CLOUDINARY_API_KEY = 'mock-key';
  process.env.CLOUDINARY_API_SECRET = 'mock-secret';
  const valid = await sharp({ create: { width: 12, height: 12, channels: 3, background: '#456789' } }).jpeg().toBuffer();
  const request = () => new Request('http://localhost/photo', {
    method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: new Uint8Array(valid),
  });
  const pending = async () => (await db.collection(`photoUploadOperations/${uid}/pending`).get()).size;
  const respond = (status: number): typeof fetch => async () => new Response(JSON.stringify({ error: 'x' }), { status });
  const ok: typeof fetch = async (_url, init) => {
    const publicId = (init!.body as FormData).get('public_id');
    return Response.json({ public_id: publicId, format: 'jpg', version: 3, type: 'authenticated', asset_folder: (init!.body as FormData).get('asset_folder') });
  };

  for (const status of [400, 403, 404]) {
    await assert.rejects(uploadPhoto(db, uid, request(), respond(status)), rejectsWith(502));
    assert.equal(await pending(), 0, `HTTP ${status} must release the pending guard`);
  }
  // Nothing was stored, so the rejected attempts must not leave an owner receipt either.
  assert.equal((await db.collection(`users/${uid}/photoReceipts`).get()).size, 0);

  await assert.rejects(uploadPhoto(db, uid, request(), respond(500)), rejectsWith(502));
  assert.equal(await pending(), 1, 'a 5xx may have stored the file, so it stays pending');
  await assert.rejects(uploadPhoto(db, uid, request(), respond(408)), rejectsWith(502));
  assert.equal(await pending(), 2, '408 stays pending');
  await assert.rejects(uploadPhoto(db, uid, request(), (async () => { throw new TypeError('fetch failed'); }) as typeof fetch), TypeError);
  assert.equal(await pending(), 3, 'a network failure stays pending');

  // Success writes the receipt and clears only its own pending record, leaving the unresolved ones for reconciliation.
  const stored = await uploadPhoto(db, uid, request(), ok);
  assert.match(stored.secure_url, /image\/authenticated\/v3\//);
  assert.equal(await pending(), 3);
  assert.equal((await db.collection(`users/${uid}/photoReceipts`).get()).size, 1);
});

test('decline is idempotent, respects expiry and cannot race acceptance into two outcomes', async () => {
  await Promise.all([member('response-from'), member('response-to')]);
  const { id } = await createIntroduction(db, 'response-from', 'response-to', undefined);
  await assert.rejects(declineIntroduction(db, 'response-from', id), rejectsWith(404));
  const response = await Promise.allSettled([
    declineIntroduction(db, 'response-to', id), acceptIntroduction(db, 'response-to', id),
  ]);
  assert.equal(response.filter(outcome => outcome.status === 'fulfilled').length, 1);
  const state = (await db.doc(`introductions/${id}`).get()).data()!;
  assert.ok(['accepted', 'declined'].includes(state.status));
  assert.equal((await db.doc(`notifications/accepted_${id}`).get()).exists, state.status === 'accepted');
  assert.equal((await db.doc(`notifications/introduction_${id}`).get()).get('recipientUid'), 'response-to');
  if (state.status === 'declined') assert.deepEqual(await declineIntroduction(db, 'response-to', id), { id });
});

test('private contact changes and retryable deletion requests preserve identity and hide the profile', async () => {
  await Promise.all([member('delete-owner'), member('contact-peer')]);
  const phone = '+919555555555';
  await assert.rejects(updateContactPhone(db, 'delete-owner', 'invalid'), rejectsWith(400));
  assert.deepEqual(await updateContactPhone(db, 'delete-owner', phone), { phone });
  assert.deepEqual(await updateContactPhone(db, 'contact-peer', phone), { phone });
  assert.equal((await db.doc('users/delete-owner').get()).get('phoneVerified'), false);
  assert.equal((await db.doc('phoneIndex/919555555555').get()).exists, false);
  const first = await requestAccountDeletion(db, 'delete-owner', 'owner@example.test', 'please');
  const retry = await requestAccountDeletion(db, 'delete-owner', 'owner@example.test', 'changed');
  assert.deepEqual(first, retry);
  assert.equal((await db.doc('profiles/delete-owner').get()).get('isVisible'), false);
  assert.equal((await db.doc('deletionRequests/delete-owner').get()).get('requestNote'), 'please');
});

test('a pending deletion request ends member access for sessions issued before it, except the idempotent status call', async () => {
  await Promise.all([member('pend-owner', 'male'), member('pend-peer', 'female')]);
  const sessionBefore = authTime; // a token minted before the request exists
  await requireMemberSession(db, 'pend-owner', sessionBefore);
  await requestAccountDeletion(db, 'pend-owner', 'pend@example.test', '');
  const denied = rejectsWith(403);
  for (const status of ['requested', 'verifying']) {
    await db.doc('deletionRequests/pend-owner').update({ status });
    await assert.rejects(requireMemberSession(db, 'pend-owner', sessionBefore), denied);
    await assert.rejects(discoverMembers(db, 'pend-owner', undefined, 20, sessionBefore), denied);
    await assert.rejects(readProfiles(db, 'pend-owner', ['pend-peer'], sessionBefore), denied);
    await assert.rejects(reservePhotoUpload(db, 'pend-owner'), denied);
    await requireMemberSession(db, 'pend-owner', sessionBefore, true); // delete-account status check stays reachable
    assert.deepEqual(await requestAccountDeletion(db, 'pend-owner', 'pend@example.test', 'again'), { status });
  }
  for (const status of ['processing', 'completed']) {
    await db.doc('deletionRequests/pend-owner').update({ status });
    await assert.rejects(requireMemberSession(db, 'pend-owner', sessionBefore, true), denied); // never reachable once the operator holds it
  }
  await db.doc('deletionRequests/pend-owner').update({ status: 'rejected' });
  await requireMemberSession(db, 'pend-owner', sessionBefore); // a rejected request restores normal access
});

test('profile ages change at UTC calendar boundaries and invalid legacy dates fall back', () => {
  assert.equal(profileAge('2000-02-29', 20, new Date('2026-02-28T23:59:59Z')), 25);
  assert.equal(profileAge('2000-02-29', 20, new Date('2026-03-01T00:00:00Z')), 26);
  assert.equal(profileAge('2000-02-30', 21), 21);
});

test('batched profile reads isolate viewer and recheck both block directions and moderation', async () => {
  await Promise.all([
    member('batch-a', 'male'), member('batch-b', 'male'),
    member('batch-target', 'female', { dob: '1998-01-01' }),
  ]);
  await db.doc('blocks/batch-target_batch-a').set({ blockerUid: 'batch-target', blockedUid: 'batch-a' });
  assert.deepEqual((await readProfiles(db, 'batch-a', ['batch-target'], authTime)).profiles, []);
  const visible = await readProfiles(db, 'batch-b', ['batch-target', 'batch-target', 'batch-b'], authTime);
  assert.deepEqual(visible.profiles.map(profile => profile.uid), ['batch-target']);
  assert.ok(!('dob' in visible.profiles[0]));
  await db.doc('profiles/batch-target').update({ moderationStatus: 'hidden' });
  assert.deepEqual((await readProfiles(db, 'batch-b', ['batch-target'], authTime)).profiles, []);
  await db.doc('profiles/batch-target').update({ moderationStatus: 'visible' });
  await db.doc('users/batch-target').update({ suspended: true });
  assert.deepEqual((await readProfiles(db, 'batch-b', ['batch-target'], authTime)).profiles, []);
  await assert.rejects(readProfiles(db, 'batch-b', Array(25).fill('batch-target'), authTime), rejectsWith(400));
});


test('protected gallery grants recheck relationship, visibility and blocks', async () => {
  const photo = 'https://res.cloudinary.com/dxee0x4hf/image/authenticated/v1/bandhan/users/grant-owner/photos/gallery.jpg';
  const viewer = 'grant-viewer';
  const owner = 'grant-owner';
  await Promise.all([member(viewer), member(owner, 'female', { photos: [primary, photo], photoVisibility: 'on_introduction' })]);
  const grant = { viewer, owner, photo, slot: 1 };
  await assert.rejects(authorizeRestrictedPhoto(db, grant), rejectsWith(404));
  await db.doc('introductions/grant-accepted').set({ senderId: viewer, recipientId: owner, status: 'accepted' });
  await authorizeRestrictedPhoto(db, grant);
  await db.doc(`blocks/${owner}_${viewer}`).set({ blockerUid: owner, blockedUid: viewer });
  await assert.rejects(authorizeRestrictedPhoto(db, grant), rejectsWith(404));
});


test('batched Discover filters blocks, pending deletion and locks across multiple IN-query chunks', async () => {
  const ids = Array.from({ length: 24 }, (_, index) => `page${String(index).padStart(2, '0')}`);
  await Promise.all([member('page-viewer', 'male'), ...ids.map((id, index) => member(id, 'female', { createdAt: 1000 + index }))]);
  await Promise.all([
    db.doc(`blocks/page-viewer_${ids[0]}`).set({ blockerUid: 'page-viewer', blockedUid: ids[0] }),
    db.doc(`blocks/${ids[23]}_page-viewer`).set({ blockerUid: ids[23], blockedUid: 'page-viewer' }),
    db.doc(`deletionRequests/${ids[5]}`).set({ status: 'requested' }),
    db.doc(`deletionRequests/${ids[6]}`).set({ status: 'processing' }),
    db.doc(`deletionRequests/${ids[7]}`).set({ status: 'rejected' }),
  ]);
  const page = await discoverMembers(db, 'page-viewer', null, 24, authTime);
  assert.deepEqual(page.profiles.map(profile => profile.uid).sort(), ids.filter((_, index) => ![0, 5, 6, 23].includes(index)).sort());
  const batch = await readProfiles(db, 'page-viewer', ids, authTime);
  // The batch read has always hidden only locked deletions (processing/completed); Discover also hides pending ones.
  assert.deepEqual(batch.profiles.map(profile => profile.uid).sort(), ids.filter((_, index) => ![0, 6, 23].includes(index)).sort());
});

test('Discover and detail reads enforce session revocation and the deletion lock on the viewer', async () => {
  await Promise.all([member('session-viewer', 'male'), member('session-peer')]);
  await discoverMembers(db, 'session-viewer', null, 20, authTime);
  await db.doc('users/session-viewer').update({ minAuthTime: authTime + 60 });
  await assert.rejects(discoverMembers(db, 'session-viewer', null, 20, authTime), rejectsWith(403));
  await assert.rejects(readProfile(db, 'session-viewer', 'session-peer', authTime), rejectsWith(403));
  await assert.rejects(readProfiles(db, 'session-viewer', ['session-peer'], authTime), rejectsWith(403));
  await discoverMembers(db, 'session-viewer', null, 20, authTime + 60);
  await db.doc('accountDeletionLocks/session-viewer').set({ createdAt: 1 });
  await assert.rejects(discoverMembers(db, 'session-viewer', null, 20, authTime + 60), rejectsWith(403));
});

test('photo authorization shares concurrent viewer reads but never remembers a result', async () => {
  const viewer = 'flight-viewer';
  const owner = 'flight-owner';
  const photo = 'https://res.cloudinary.com/dxee0x4hf/image/authenticated/v1/bandhan/users/flight-owner/photos/card.jpg';
  await Promise.all([member(viewer, 'male'), member(owner, 'female', { photos: [photo] })]);
  const grant = { viewer, owner, photo, slot: 0, issuedAt: authTime * 1000 };
  await Promise.all(Array.from({ length: 12 }, () => authorizeRestrictedPhoto(db, grant)));
  // Each revocation below takes effect on the very next request.
  await db.doc(`blocks/${viewer}_${owner}`).set({ blockerUid: viewer, blockedUid: owner });
  await assert.rejects(authorizeRestrictedPhoto(db, grant), rejectsWith(404));
  await db.doc(`blocks/${viewer}_${owner}`).delete();
  await authorizeRestrictedPhoto(db, grant);
  await db.doc(`users/${viewer}`).update({ minAuthTime: authTime + 60 });
  await assert.rejects(authorizeRestrictedPhoto(db, grant), rejectsWith(403));
  await db.doc(`users/${viewer}`).update({ minAuthTime: 0 });
  await db.doc(`deletionRequests/${owner}`).set({ status: 'processing' });
  await assert.rejects(authorizeRestrictedPhoto(db, grant), rejectsWith(404));
  await db.doc(`deletionRequests/${owner}`).delete();
  await db.doc(`profiles/${owner}`).update({ photos: [primary] });
  await assert.rejects(authorizeRestrictedPhoto(db, grant), rejectsWith(404));
});


test('adult profile recovery can fill a missing date without changing a registered date', async () => {
  await member('recover-adult', 'male', { dob: '' });
  await assert.rejects(discoverMembers(db, 'recover-adult', null, 20, authTime), rejectsWith(403));
  await assert.rejects(completeAdultProfile(db, 'recover-adult', '2018-02-01'), rejectsWith(400));
  await completeAdultProfile(db, 'recover-adult', '1996-02-29');
  assert.equal((await db.doc('profiles/recover-adult').get()).get('dob'), '1996-02-29');
  await assert.rejects(completeAdultProfile(db, 'recover-adult', '1997-02-02'), rejectsWith(409));
  await discoverMembers(db, 'recover-adult', null, 20, authTime);
});

test('website report action validates both accounts and deduplicates concurrent retries', async () => {
  await Promise.all([member('safety-reporter'), member('safety-target')]);
  await assert.rejects(reportMember(db, 'safety-reporter', 'safety-reporter', 'Self'), rejectsWith(400));
  await assert.rejects(reportMember(db, 'safety-reporter', 'missing-report-target', 'No target'), rejectsWith(404));
  const outcomes = await Promise.all([
    reportMember(db, 'safety-reporter', 'safety-target', 'A safety concern'),
    reportMember(db, 'safety-reporter', 'safety-target', 'A safety concern'),
  ]);
  assert.equal(outcomes[0].id, outcomes[1].id);
  assert.equal((await db.doc(`reports/${outcomes[0].id}`).get()).get('status'), 'pending');
});

test('an upload settling after the deletion lock never writes an owner photo receipt', async () => {
  const uid = 'delayed-photo-test';
  await member(uid);
  process.env.CLOUDINARY_CLOUD_NAME = 'mock-closure-cloud';
  process.env.CLOUDINARY_API_KEY = 'mock-key';
  process.env.CLOUDINARY_API_SECRET = 'mock-secret';
  const jpeg = await sharp({ create: { width: 12, height: 12, channels: 3, background: '#456789' } }).jpeg().toBuffer();
  const request = () => new Request('http://localhost/photo', {
    method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: new Uint8Array(jpeg),
  });
  let entered!: () => void;
  const dispatched = new Promise<void>(done => { entered = done; });
  let release!: () => void;
  const settle = new Promise<void>(done => { release = done; });
  const provider: typeof fetch = async (_url, init) => {
    const form = init?.body as FormData;
    entered();
    await settle;
    return Response.json({ public_id: form.get('public_id'), format: 'jpg', type: 'authenticated', version: 1, asset_folder: form.get('asset_folder') });
  };
  const operation = assert.rejects(uploadPhoto(db, uid, request(), provider), rejectsWith(403));
  await Promise.race([operation.then(() => { throw new Error('Upload failed before provider dispatch'); }), dispatched]);
  await db.doc(`accountDeletionLocks/${uid}`).create({ test: true });
  const pending = db.collection(`photoUploadOperations/${uid}/pending`);
  assert.equal((await pending.get()).size, 1);
  await assert.rejects(uploadPhoto(db, uid, request(), provider), rejectsWith(403));
  release();
  await operation;
  assert.equal((await pending.get()).size, 0);
  assert.equal((await db.collection(`users/${uid}/photoReceipts`).get()).size, 0);
});

test('urgent reports temporarily hide the reported profile with audit evidence and stop false-report abuse', async () => {
  await Promise.all([
    member('urg-reporter', 'female'), member('urg-target', 'male', { photos: [primary] }), member('urg-target-2', 'male'), member('urg-target-3', 'male'),
    member('urg-admin', 'male'), member('urg-bystander', 'female'),
  ]);
  await db.doc('admins/urg-admin').set({ active: true, role: 'super_admin' });
  await assert.rejects(reportMember(db, 'urg-reporter', 'urg-target', 'x', 'not_a_category'), rejectsWith(400));
  await assert.rejects(reportMember(db, 'urg-reporter', 'urg-reporter', undefined, 'impersonation'), rejectsWith(400));
  // Non-urgent reports never restrict.
  await reportMember(db, 'urg-reporter', 'urg-target', 'ordinary concern');
  assert.equal((await db.doc('profiles/urg-target').get()).get('moderationStatus'), undefined);
  // Urgent report: temporary restriction, evidence, audit, and the member can no longer be reached.
  const first = await reportMember(db, 'urg-reporter', 'urg-target', undefined, 'intimate_image');
  const again = await reportMember(db, 'urg-reporter', 'urg-target', undefined, 'intimate_image');
  assert.equal(again.id, first.id);
  const profile = (await db.doc('profiles/urg-target').get()).data()!;
  assert.equal(profile.isVisible, false);
  assert.equal(profile.moderationStatus, 'hidden');
  assert.equal(profile.restriction.kind, 'urgent_report');
  const report = (await db.doc(`reports/${first.id}`).get()).data()!;
  assert.equal(report.urgent, true);
  assert.equal(report.restrictionState, 'active');
  assert.deepEqual(report.evidence.photos, [primary]);
  const audits = await db.collection('adminAuditLogs').where('reportId', '==', first.id).get();
  assert.equal(audits.size, 1);
  assert.equal(audits.docs[0].get('action'), 'URGENT_REPORT_RESTRICT');
  await assert.rejects(readProfile(db, 'urg-bystander', 'urg-target', authTime), rejectsWith(404));
  // Nothing permanent: no suspension, ban or deletion fields were written to the account.
  const account = (await db.doc('users/urg-target').get()).data()!;
  assert.equal(account.suspended, undefined);
  assert.equal(account.banned, undefined);
  assert.equal(account.accountStatus, undefined);
  // An administrator is never auto-restricted; the report is queued with the reason.
  const adminReport = await reportMember(db, 'urg-reporter', 'urg-admin', undefined, 'impersonation');
  assert.equal((await db.doc('profiles/urg-admin').get()).get('isVisible'), true);
  assert.deepEqual((await db.doc(`reports/${adminReport.id}`).get()).get('guard'), ['target is an administrator']);
  // The per-reporter restriction cap (2 per 7 days) queues further reports for human review instead of hiding.
  await reportMember(db, 'urg-reporter', 'urg-target-2', undefined, 'minor');
  // Past the restricting limit (3 a day) a genuine complaint is never rejected: it is stored, alerted and queued for a human.
  const fourth = await reportMember(db, 'urg-reporter', 'urg-target-3', undefined, 'threat_or_extortion');
  assert.equal((await db.doc('profiles/urg-target-3').get()).get('isVisible'), true);
  const fourthDoc = (await db.doc(`reports/${fourth.id}`).get()).data()!;
  assert.equal(fourthDoc.status, 'pending');
  assert.equal(fourthDoc.restrictionState, 'not_applied');
  assert.ok(fourthDoc.guard.some((g: string) => g.includes('daily urgent limit')));
});

test('urgent report review: dismissal restores, upholding keeps, reviews are permissioned, single-use and audited; new complaints reopen', async () => {
  await Promise.all([member('rv-reporter', 'female'), member('rv-target', 'male'), member('rv-target-b', 'male')]);
  await db.doc('admins/rv-admin').set({ active: true, role: 'super_admin' });
  await db.doc('admins/rv-limited').set({ active: true, role: 'support', permissions: { viewReports: true } });
  const first = await reportMember(db, 'rv-reporter', 'rv-target', undefined, 'impersonation');
  assert.equal((await db.doc('profiles/rv-target').get()).get('moderationStatus'), 'hidden');
  const repeat = await reportMember(db, 'rv-reporter', 'rv-target', undefined, 'impersonation');
  assert.equal(repeat.id, first.id);
  assert.equal((await db.doc(`reports/${first.id}`).get()).get('repeatCount'), 1);
  const admin = { uid: 'rv-admin', authTime };
  await assert.rejects(reviewUrgentReport(db, { uid: 'rv-limited', authTime }, first.id, 'dismissed', 'no'), (e: unknown) => e instanceof ReviewError && e.status === 403);
  await assert.rejects(reviewUrgentReport(db, admin, first.id, 'maybe', 'x'), (e: unknown) => e instanceof ReviewError && e.status === 400);
  await assert.rejects(reviewUrgentReport(db, admin, first.id, 'dismissed', ''), (e: unknown) => e instanceof ReviewError && e.status === 400);
  await assert.rejects(reviewUrgentReport(db, admin, 'missing', 'dismissed', 'x'), (e: unknown) => e instanceof ReviewError && e.status === 404);
  const done = await reviewUrgentReport(db, admin, first.id, 'dismissed', 'Checked: the account is genuine.');
  assert.deepEqual(done, { decision: 'dismissed', restored: true });
  const profile = (await db.doc('profiles/rv-target').get()).data()!;
  assert.equal(profile.isVisible, true);
  assert.equal(profile.moderationStatus, 'visible');
  assert.equal(profile.restriction, undefined);
  const closed = (await db.doc(`reports/${first.id}`).get()).data()!;
  assert.equal(closed.status, 'reviewed');
  assert.equal(closed.urgentOutcome, 'dismissed');
  assert.equal(closed.restrictionState, 'restored');
  await assert.rejects(reviewUrgentReport(db, admin, first.id, 'upheld', 'again'), (e: unknown) => e instanceof ReviewError && e.status === 409);
  assert.equal((await db.collection('adminAuditLogs').where('reportId', '==', first.id).where('action', '==', 'URGENT_REPORT_REVIEW').get()).size, 1);
  // After a review a new complaint about the same person is a new report, and upholding keeps the profile hidden.
  const again = await reportMember(db, 'rv-reporter', 'rv-target', undefined, 'impersonation');
  assert.notEqual(again.id, first.id);
  const upheld = await reviewUrgentReport(db, admin, again.id, 'upheld', 'Confirmed impersonation.');
  assert.deepEqual(upheld, { decision: 'upheld', restored: false });
  assert.equal((await db.doc('profiles/rv-target').get()).get('isVisible'), false);
  assert.equal((await db.doc(`reports/${again.id}`).get()).get('restrictionState'), 'upheld');
});

test('data requests are member-scoped, idempotent while open, limited and never change member data', async () => {
  await member('dpdp-member');
  await assert.rejects(requestMemberData(db, 'dpdp-member', 'a@example.test', 'erase-everything', undefined), rejectsWith(400));
  await assert.rejects(requestMemberData(db, 'dpdp-member', 'a@example.test', 'access', 'x'.repeat(501)), rejectsWith(400));
  await assert.rejects(requestMemberData(db, 'ghost', 'a@example.test', 'access', undefined), rejectsWith(404));
  const first = await requestMemberData(db, 'dpdp-member', 'a@example.test', 'access', 'please');
  const second = await requestMemberData(db, 'dpdp-member', 'a@example.test', 'access', 'again');
  assert.equal(second.id, first.id);
  const doc = (await db.doc(`dataRequests/${first.id}`).get()).data()!;
  assert.equal(doc.uid, 'dpdp-member');
  assert.equal(doc.status, 'open');
  assert.equal(doc.note, 'please');
  assert.equal(doc.dueBy - doc.createdAt, 30 * 86_400_000);
  const correction = await requestMemberData(db, 'dpdp-member', 'a@example.test', 'correction', undefined);
  assert.notEqual(correction.id, first.id);
  assert.equal((await db.doc('profiles/dpdp-member').get()).get('name'), 'dpdp-member');
});


test('test window: testers can discover and interact only with other testers; genuine members stay unreachable in every direction', async () => {
  await Promise.all([
    member('tw-m', 'male', { createdAt: 9e12 }), member('tw-f', 'female', { name: 'tester-f', createdAt: 9e12 }),
    member('tw-genuine-f', 'female', { name: 'genuine-f', photos: [primary], createdAt: 9e12 }), member('tw-genuine-m', 'male', { createdAt: 9e12 }),
  ]);
  const cohort = new Set(['tw-m', 'tw-f']);
  const asTester = <T>(work: () => Promise<T>) => inCohort(cohort, work);
  const notFound = rejectsWith(404);

  // control: without a window the genuine profile is discoverable, so the filter below is the window's doing
  const open = await discoverMembers(db, 'tw-m', null, 20, authTime);
  assert.ok(open.profiles.some(profile => profile.uid === 'tw-genuine-f'));

  const found = await asTester(() => discoverMembers(db, 'tw-m', null, 20, authTime));
  assert.deepEqual(found.profiles.map(profile => profile.uid), ['tw-f']);
  assert.equal(found.cursor, null);
  assert.equal((await asTester(() => readProfile(db, 'tw-m', 'tw-f', authTime))).profile.uid, 'tw-f');
  await assert.rejects(asTester(() => readProfile(db, 'tw-m', 'tw-genuine-f', authTime)), notFound);
  const batch = await asTester(() => readProfiles(db, 'tw-m', ['tw-genuine-f', 'tw-f'], authTime));
  assert.deepEqual(batch.profiles.map(profile => profile.uid), ['tw-f']);

  // introductions and messages: outward to a genuine member is refused and writes nothing
  await assert.rejects(asTester(() => createIntroduction(db, 'tw-m', 'tw-genuine-f', 'hello')), notFound);
  assert.equal((await db.collection('introductions').where('senderId', '==', 'tw-m').where('recipientId', '==', 'tw-genuine-f').get()).size, 0);
  await asTester(() => createIntroduction(db, 'tw-m', 'tw-f', 'hello'));

  // inward: a genuine member's pending introduction to a tester (created by the old app) cannot be accepted or declined in the window
  await db.doc('introductions/tw-from-genuine').set({ id: 'tw-from-genuine', senderId: 'tw-genuine-m', recipientId: 'tw-f', status: 'pending', createdAt: Date.now(), expiresAt: Date.now() + 86_400_000 });
  await assert.rejects(asTester(() => acceptIntroduction(db, 'tw-f', 'tw-from-genuine')), notFound);
  await assert.rejects(asTester(() => declineIntroduction(db, 'tw-f', 'tw-from-genuine')), notFound);
  assert.equal((await db.doc('introductions/tw-from-genuine').get()).get('status'), 'pending');

  // an existing conversation with a genuine member cannot be read from, marked read, or written to
  const convId = 'twconversationgenuine1';
  await db.doc(`conversations/${convId}`).set({ id: convId, participants: ['tw-f', 'tw-genuine-m'], status: 'active', unreadCounts: { 'tw-f': 1 }, lastMessageId: 'm1' });
  await db.doc(`conversations/${convId}/messages/m1`).set({ id: 'm1', senderId: 'tw-genuine-m', text: 'hi', createdAt: 1 });
  await assert.rejects(asTester(() => markChatRead(db, 'tw-f', convId, 'm1')), notFound);
  await assert.rejects(asTester(() => sendMessage(db, 'tw-f', convId, 'abcdefghij0123456789', 'hello')), notFound);
  assert.equal((await db.doc(`conversations/${convId}`).get()).get('unreadCounts')['tw-f'], 1);

  // reports: a tester cannot open a case (normal or urgent) against a genuine member, and the genuine profile is never restricted
  await assert.rejects(asTester(() => reportMember(db, 'tw-m', 'tw-genuine-f', 'spam')), notFound);
  await assert.rejects(asTester(() => reportMember(db, 'tw-m', 'tw-genuine-f', 'x', 'intimate_image')), notFound);
  assert.equal((await db.collection('reports').where('reporterId', '==', 'tw-m').get()).size, 0);
  assert.equal((await db.doc('profiles/tw-genuine-f').get()).get('isVisible'), true);
  // ...but they can report another tester (needed for the urgent-report device test)
  await asTester(() => reportMember(db, 'tw-m', 'tw-f', 'test report'));
});

test('test window photo delivery: grants are issued and honoured only between testers, in both directions, and owner-photo never crosses accounts', async () => {
  const cdnAuth = `https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME ?? 'dxee0x4hf'}/image/authenticated/v1/${memberMediaRoot()}/users`;
  const photoOf = (uid: string) => `${cdnAuth}/${uid}/photos/p.jpg`;
  await Promise.all([
    member('tp-m', 'male', { createdAt: 9e12, photos: [photoOf('tp-m')] }),
    member('tp-f', 'female', { createdAt: 9e12, photos: [photoOf('tp-f')] }),
    member('tp-gf', 'female', { createdAt: 9e12, photos: [photoOf('tp-gf')] }),
    member('tp-gm', 'male', { createdAt: 9e12, photos: [photoOf('tp-gm')] }),
  ]);
  const cohort = new Set(['tp-m', 'tp-f']);
  const asTester = <T>(work: () => Promise<T>) => inCohort(cohort, work);
  const notFound = rejectsWith(404);
  const grant = (viewer: string, owner: string) => ({ viewer, owner, slot: 0, photo: photoOf(owner), issuedAt: Date.now() });

  // the only photo address a tester's Discover returns belongs to the other tester
  const found = await asTester(() => discoverMembers(db, 'tp-m', null, 20, authTime));
  assert.deepEqual(found.profiles.map(profile => profile.uid), ['tp-f']);
  const owners = found.profiles.flatMap(profile => profile.photos).map(url => verifyPhotoGrant(new URL(url).pathname.split('/').at(-1)!)?.owner);
  assert.deepEqual(owners, ['tp-f']);

  // delivery: tester -> tester and a tester's own photo are served
  await asTester(() => authorizeRestrictedPhoto(db, grant('tp-m', 'tp-f')));
  await asTester(() => authorizeRestrictedPhoto(db, grant('tp-m', 'tp-m')));
  // tester -> genuine member is denied even with a validly signed grant
  await assert.rejects(asTester(() => authorizeRestrictedPhoto(db, grant('tp-m', 'tp-gf'))), notFound);
  // genuine viewer (for example a link issued before the window) -> tester, and a genuine member's own photo, are denied in the window
  await assert.rejects(asTester(() => authorizeRestrictedPhoto(db, grant('tp-gm', 'tp-f'))), notFound);
  await assert.rejects(asTester(() => authorizeRestrictedPhoto(db, grant('tp-gf', 'tp-gf'))), notFound);
  // controls: with no window the same genuine-member grants are authorised, so the denials above are the window's doing
  await authorizeRestrictedPhoto(db, grant('tp-m', 'tp-gf'));
  await authorizeRestrictedPhoto(db, grant('tp-gm', 'tp-f'));

  // owner-photo cannot mint a grant for another account's photo, with or without a window
  await assert.rejects(ownerPhotoGrant(db, 'tp-m', photoOf('tp-gf')), notFound);
  await assert.rejects(asTester(() => ownerPhotoGrant(db, 'tp-m', photoOf('tp-f'))), notFound);
});

test('data access and correction requests neither sign the member out nor restrict the account or profile', async () => {
  await member('keeps-access', 'female', { dob: '1998-01-01', createdAt: 9e12, photos: [primary] }, { policyAcceptedVersion: 2, isOnboarded: true });
  await member('looker', 'male');
  const before = {
    user: (await db.doc('users/keeps-access').get()).data(),
    profile: (await db.doc('profiles/keeps-access').get()).data(),
  };
  const oldSession = authTime - 86_400;   // a token issued a day ago must still be honoured afterwards
  await requireMemberSession(db, 'keeps-access', oldSession);
  await requestMemberData(db, 'keeps-access', 'a@example.test', 'access', undefined);
  await requestMemberData(db, 'keeps-access', 'a@example.test', 'correction', 'fix my city');
  // The same session still works for every kind of call, including the ones that require a complete account.
  await requireMemberSession(db, 'keeps-access', oldSession);
  const { profiles } = await discoverMembers(db, 'looker', null, 20, authTime);
  assert.ok(profiles.some(profile => profile.uid === 'keeps-access'), 'the profile stays visible in Discover');
  assert.ok((await discoverMembers(db, 'keeps-access', null, 20, oldSession)).profiles.length >= 0, 'the member can still browse');
  await readProfile(db, 'looker', 'keeps-access', authTime);
  // Nothing about the account or profile changed.
  const user = (await db.doc('users/keeps-access').get()).data()!;
  assert.deepEqual(user, before.user, 'no user field was added or changed by the requests');
  assert.deepEqual((await db.doc('profiles/keeps-access').get()).data(), before.profile);
  for (const restricting of ['accountStatus', 'minAuthTime', 'deletionPending', 'moderationStatus']) assert.equal(restricting in user, false, `${restricting} was set`);
  assert.equal((await db.doc('deletionRequests/keeps-access').get()).exists, false);
  assert.equal((await db.doc('accountDeletionLocks/keeps-access').get()).exists, false);
  await updateContactPhone(db, 'keeps-access', '+919876543211');   // the member can still manage their own account afterwards
  // The web and Android clients do not sign out on any failure of these calls (only the auth state listener does, on a denied account read).
});
