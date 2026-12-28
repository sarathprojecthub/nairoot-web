import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { randomUUID } from 'node:crypto';
import { getFirestore } from 'firebase-admin/firestore';

const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '';
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST ?? '';
if (![authHost, firestoreHost].every(host => /^127\.0\.0\.1:\d+$/.test(host))) {
  throw new Error('This smoke test requires loopback Firebase emulators.');
}
const origin = 'http://127.0.0.1:3134';

test('built member route verifies bearer identity and email before introducing members', async () => {
  const app = initializeApp({ projectId: 'demo-nairoot-safety' });
  try {
    const auth = getAuth(app);
    const db = getFirestore(app);
    const request = (action: string, body: object, token?: string) => fetch(`${origin}/api/member/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    const diagnostics = await fetch(`${origin}/api/dev`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    assert.equal(diagnostics.status, 404);
    const missing = await request('discover', {});
    assert.equal(missing.status, 401);
    assert.equal(missing.headers.get('cache-control'), 'private, no-store');
    assert.equal((await request('discover', {}, 'invalid')).status, 401);

    const sender = 'http-sender';
    const recipient = 'http-recipient';
    const email = 'member@example.test';
    const password = 'local-emulator-password';
    await auth.createUser({ uid: sender, email, password });
    const legacy = 'http-legacy';
    const incomplete = 'http-incomplete';
    const noProfile = 'http-no-profile';
    for (const uid of [legacy, incomplete, noProfile, recipient]) {
      await auth.createUser({ uid, email: `${uid}@example.test`, password, emailVerified: true });
    }
    for (const [uid, gender] of [[sender, 'male'], [recipient, 'female']]) {
      await db.doc(`users/${uid}`).set({ phone: '+919123456789', gender, policyAcceptedVersion: 1 });
      await db.doc(`profiles/${uid}`).set({ uid, gender, name: uid, isVisible: true, dob: '1996-01-01', createdAt: Date.now() });
    }
    const legacyPhoto = 'https://res.cloudinary.com/dxee0x4hf/image/upload/v1/legacy/primary.jpg';
    const privatePhoto = `https://res.cloudinary.com/dxee0x4hf/image/authenticated/v1/bandhan/users/${recipient}/photos/gallery.jpg`;
    await db.doc(`profiles/${recipient}`).update({ photos: [legacyPhoto, privatePhoto], photoVisibility: 'on_introduction' });
    for (const [uid, createdAt, phone] of [
      [legacy, 1796687999999, ''],
      [incomplete, 1796688000001, ''],
      [noProfile, 1796688000001, '+919123456789'],
    ] as const) {
      await db.doc(`users/${uid}`).set({ uid, phone, gender: 'male', policyAcceptedVersion: 1, createdAt });
      if (uid !== noProfile) await db.doc(`profiles/${uid}`).set({ uid, gender: 'male', isVisible: true, dob: '1996-01-01', createdAt });
    }
    await db.doc('users/http-hidden').set({ gender: 'female' });
    await db.doc('profiles/http-hidden').set({
      uid: 'http-hidden', gender: 'female', moderationStatus: 'hidden', isVisible: true, createdAt: 1,
    });
    await db.doc('conversations/http-existing').set({
      participants: [legacy, recipient], status: 'active', unreadCounts: { [legacy]: 0, [recipient]: 0 },
    });
    await db.doc('conversations/http-incomplete').set({
      participants: [incomplete, recipient], status: 'active', unreadCounts: { [incomplete]: 0, [recipient]: 0 },
    });
    await db.doc('introductions/http-legacy-accepted').set({
      senderId: legacy, recipientId: recipient, status: 'accepted', conversationId: 'http-existing',
    });
    await db.doc('conversations/http-existing/messages/old-message').set({
      senderId: recipient, text: 'Existing message', createdAt: 1,
    });
    const newId = () => randomUUID().replace(/-/g, '').slice(0, 20);
    const idToken = async (loginEmail = email) => {
      const response = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: loginEmail, password, returnSecureToken: true }),
      });
      assert.ok(response.ok);
      return (await response.json()).idToken as string;
    };
    assert.equal((await request('introduce', { recipientId: recipient }, await idToken())).status, 403);
    await auth.updateUser(sender, { emailVerified: true });
    const token = await idToken();
    const created = await request('introduce', { senderId: 'forged', recipientId: recipient }, token);
    assert.equal(created.status, 200, await created.clone().text());
    const result = await created.json();
    assert.equal((await db.doc(`introductions/${result.id}`).get()).get('senderId'), sender);
    const duplicates = await Promise.all([
      request('introduce', { recipientId: recipient }, token),
      request('introduce', { recipientId: recipient }, token),
    ]);
    for (const response of duplicates) {
      assert.equal(response.status, 200);
      assert.equal((await response.json()).id, result.id);
    }
    assert.equal((await db.collection('introductions').where('senderId', '==', sender)
      .where('recipientId', '==', recipient).where('status', '==', 'pending').get()).size, 1);

    const legacyToken = await idToken(`${legacy}@example.test`);
    for (const viewerToken of [token, legacyToken]) {
      const page = await request('discover', {}, viewerToken);
      assert.equal(page.status, 200);
      const cards = (await page.json()).profiles as { uid: string; photos: string[] }[];
      assert.deepEqual(cards.find(profile => profile.uid === recipient)?.photos, [legacyPhoto]);
      assert.ok(!cards.some(profile => profile.uid === 'http-hidden'));
      const detail = await request('profile', { uid: recipient }, viewerToken);
      assert.equal(detail.status, 200);
      const photos = (await detail.json()).profile.photos as string[];
      assert.equal(photos[0], legacyPhoto);
      assert.equal(photos.length, viewerToken === legacyToken ? 2 : 1);
      if (viewerToken === legacyToken) assert.match(photos[1], /\/api\/member-photo\//);
      assert.equal((await request('profile', { uid: 'http-hidden' }, viewerToken)).status, 404);
    }
    for (const uid of [incomplete, noProfile]) {
      const incompleteToken = await idToken(`${uid}@example.test`);
      assert.equal((await request('discover', {}, incompleteToken)).status, 403);
      assert.equal((await request('profile', { uid: recipient }, incompleteToken)).status, 403);
      assert.equal((await request('introduce', { recipientId: recipient }, incompleteToken)).status, 403);
    }
    const incompleteToken = await idToken(`${incomplete}@example.test`);
    assert.equal((await request('message', {
      convId: 'http-incomplete', messageId: newId(), text: 'No',
    }, incompleteToken)).status, 403);
    const orphanedChat = db.doc('conversations/http-unlinked');
    await orphanedChat.set({ participants: [legacy, recipient], status: 'active' });
    await orphanedChat.collection('messages').doc('history').set({ senderId: legacy, text: 'Old message', createdAt: 1 });
    assert.equal((await request('message', { convId: orphanedChat.id, messageId: newId(), text: 'No' }, legacyToken)).status, 409);
    const messageId = newId();
    assert.equal((await request('message', {
      convId: 'http-existing', messageId, text: 'A new message in an existing conversation',
    }, legacyToken)).status, 200);
    assert.equal((await db.doc('conversations/http-existing/messages/old-message').get()).get('text'), 'Existing message');
    const recipientToken = await idToken(`${recipient}@example.test`);
    assert.equal((await request('accept', { introId: result.id }, recipientToken)).status, 200);
    const unlocked = await request('profile', { uid: recipient }, token);
    assert.equal(unlocked.status, 200);
    const unlockedPhotos = (await unlocked.json()).profile.photos as string[];
    assert.equal(unlockedPhotos.length, 2);
    assert.equal(unlockedPhotos[0], legacyPhoto);
    assert.match(unlockedPhotos[1], /\/api\/member-photo\//);
    await db.doc(`blocks/${recipient}_${sender}`).set({ blockerUid: recipient, blockedUid: sender });
    assert.equal((await request('profile', { uid: recipient }, token)).status, 404);
    const review = (body: object, operator: string) => fetch(`${origin}/api/admin/read`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${operator}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const caseId = 'test-photo-review';
    await db.doc(`reports/${caseId}`).set({ reportedUid: recipient, status: 'pending' });
    const photoReview = { kind: 'photo', caseId, slot: 1 };
    assert.equal((await review(photoReview, token)).status, 403);
    await db.doc(`admins/${legacy}`).set({ active: true, permissions: { viewReports: true, manageProfiles: true, viewProfiles: true } });
    assert.equal((await review(photoReview, legacyToken)).status, 403);
    await db.doc(`moderationCaseAssignments/${caseId}`).set({
      assignedUid: legacy, targetUid: recipient, active: true, expiresAt: Date.now() + 60_000,
    });
    const allowed = await review(photoReview, legacyToken);
    assert.equal(allowed.status, 200, await allowed.clone().text());
    const { data: { url: grant } } = await allowed.json();
    assert.match(grant, /\/api\/member-photo\//);
    const projection = await review({ kind: 'profiles', id: recipient }, legacyToken);
    assert.equal(projection.status, 200);
    const projected = (await projection.json()).data[0].data;
    assert.equal('dob' in projected, false);
    assert.equal('photos' in projected, false);
    assert.equal((await review({ kind: 'users', id: recipient }, legacyToken)).status, 403);
    assert.equal((await review({ kind: 'phoneIndex', id: recipient }, legacyToken)).status, 403);
    assert.equal((await review({ kind: 'messages', caseId }, legacyToken)).status, 403);
    assert.equal((await db.collection('adminAuditLogs').where('caseId', '==', caseId).get()).size, 1);
    await db.doc(`admins/${legacy}`).update({ 'permissions.viewMessages': true });
    await db.doc(`moderationCaseAssignments/${caseId}`).update({ conversationId: 'http-existing' });
    const caseMessages = await review({ kind: 'messages', id: 'http-existing', caseId }, legacyToken);
    assert.equal(caseMessages.status, 200, await caseMessages.clone().text());
    const caseRows = (await caseMessages.json()).data;
    assert.equal(caseRows.find((row: { id: string }) => row.id === 'old-message').data.text, 'Existing message');
    assert.equal('readBy' in caseRows[0].data, false);
    assert.equal((await review({ kind: 'messages', id: 'http-unlinked', caseId }, legacyToken)).status, 403);
    assert.equal((await db.collection('adminAuditLogs').where('caseId', '==', caseId).get()).size, 2);
    await db.doc(`moderationCaseAssignments/${caseId}`).update({ active: false });
    assert.equal((await fetch(grant)).status, 404);
    assert.equal((await review(photoReview, legacyToken)).status, 403);
    const apply = (member: string, action: string, operatorToken?: string) =>
      fetch(`${origin}/api/admin/users/${member}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(operatorToken ? { Authorization: `Bearer ${operatorToken}` } : {}) },
        body: JSON.stringify({ action, reason: 'Synthetic moderation check' }),
      });
    assert.equal((await apply(sender, 'hide')).status, 401);
    assert.equal((await apply(sender, 'hide', recipientToken)).status, 403);
    await db.doc(`admins/${recipient}`).set({ active: true, permissions: { viewUsers: true } });
    assert.equal((await apply(sender, 'hide', recipientToken)).status, 403);
    await db.doc(`admins/${recipient}`).update({ 'permissions.manageProfiles': true, 'permissions.manageAccountAccess': true });
    assert.equal((await apply(sender, 'hide', recipientToken)).status, 200);
    assert.equal((await db.doc(`profiles/${sender}`).get()).get('isVisible'), false);
    assert.equal((await db.collection('adminAuditLogs').where('targetUid', '==', sender).get()).size, 1);
    assert.equal((await apply(sender, 'suspend', recipientToken)).status, 200);
    assert.ok([401, 403].includes((await request('discover', {}, token)).status));
    assert.equal((await apply(sender, 'restore', recipientToken)).status, 200);
    assert.ok([401, 403].includes((await request('discover', {}, token)).status));
    await auth.updateUser(sender, { disabled: true });
    assert.equal((await request('discover', {}, token)).status, 401);
  } finally {
    await deleteApp(app);
  }
});
