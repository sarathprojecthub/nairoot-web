// Auth-emulator proof of the legacy-account rules (run with: firebase emulators:exec --only auth --project demo-x "npx tsx scripts/test-legacy-link.ts").
// Uses the same Firebase JS calls the apps use (linkWithCredential). Nothing here touches a real project.
import assert from 'node:assert/strict';
import { initializeApp } from 'firebase/app';
import {
  EmailAuthProvider, connectAuthEmulator, createUserWithEmailAndPassword, getAuth, linkWithCredential, signInAnonymously, signInWithEmailAndPassword, signOut,
} from 'firebase/auth';

const app = initializeApp({ apiKey: 'fake', projectId: 'demo-x' });
const auth = getAuth(app);
connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '127.0.0.1:9099'}`, { disableWarnings: true });

async function main() {
  // 1. A legacy (anonymous) session links an email and password: SAME uid, now has a password provider.
  const legacy = (await signInAnonymously(auth)).user;
  const legacyUid = legacy.uid;
  assert.equal(legacy.providerData.length, 0);
  await linkWithCredential(legacy, EmailAuthProvider.credential('legacy-owner@example.test', 'correct-horse-1'));
  assert.equal(auth.currentUser?.uid, legacyUid);
  assert.deepEqual(auth.currentUser?.providerData.map(p => p.providerId), ['password']);
  await signOut(auth);
  const again = (await signInWithEmailAndPassword(auth, 'legacy-owner@example.test', 'correct-horse-1')).user;
  assert.equal(again.uid, legacyUid, 'signing in with the new credential reaches the same uid, so profile, photos and conversations are unchanged');
  await signOut(auth);

  // 2. Email collision: a second legacy session tries an email that belongs to another account. Firebase refuses; nothing is merged or replaced.
  const other = (await signInAnonymously(auth)).user;
  const otherUid = other.uid;
  await assert.rejects(linkWithCredential(other, EmailAuthProvider.credential('legacy-owner@example.test', 'attacker-guess-1')), (error: { code?: string }) => error.code === 'auth/email-already-in-use');
  assert.equal(auth.currentUser?.uid, otherUid);
  assert.equal(auth.currentUser?.providerData.length, 0, 'the refused link changed nothing on the anonymous account');
  await signOut(auth);
  const owner = (await signInWithEmailAndPassword(auth, 'legacy-owner@example.test', 'correct-horse-1')).user;
  assert.equal(owner.uid, legacyUid, 'the original owner still signs in with the original password');
  await signOut(auth);

  // 3. A wrong password can never reach an existing account by "linking" (no password reset, no takeover through this path).
  await assert.rejects(signInWithEmailAndPassword(auth, 'legacy-owner@example.test', 'attacker-guess-1'));
  // 4. A brand-new email/password account is a different uid (no implicit merge with anything).
  const fresh = (await createUserWithEmailAndPassword(auth, 'someone-new@example.test', 'another-pass-1')).user;
  assert.notEqual(fresh.uid, legacyUid);
  console.log('legacy link tests passed');
}
const part1 = main();

// ── Part 2: the whole upgrade journey, with the same Firebase calls the Android app makes ────────────────────────────────────────────────
import { initializeApp as initAdmin } from 'firebase-admin/app';
import { getAuth as adminAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { GoogleAuthProvider, applyActionCode, sendEmailVerification, signInWithCredential } from 'firebase/auth';

const host = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '127.0.0.1:9099';
const admin = initAdmin({ projectId: 'demo-x' }, 'journey');
const fireAuth = adminAuth(admin);
const google = (sub: string, email: string) => GoogleAuthProvider.credential(JSON.stringify({ sub, email, email_verified: true }));

async function oobCodeFor(email: string): Promise<string> {
  const response = await fetch(`http://${host}/emulator/v1/projects/demo-x/oobCodes`);
  const { oobCodes } = await response.json() as { oobCodes: { email: string; requestType: string; oobCode: string }[] };
  const match = oobCodes.filter(code => code.email === email && code.requestType === 'VERIFY_EMAIL').at(-1);
  assert.ok(match, `no verification email was sent to ${email}`);
  return match.oobCode;
}

async function journey() {
  // A. Preserved session: an old anonymous session, its data, and its still-valid token survive the upgrade.
  const legacy = (await signInAnonymously(auth)).user;
  const uid = legacy.uid;
  const beforeToken = await legacy.getIdToken();
  await getFirestore(admin).doc(`users/${uid}`).set({ uid, name: 'Legacy Member', isOnboarded: true, createdAt: 1 });
  assert.equal((await fireAuth.verifyIdToken(beforeToken)).uid, uid);
  await linkWithCredential(legacy, EmailAuthProvider.credential('journey@example.test', 'journey-pass-1'));
  // A token issued before the upgrade may or may not be revoked (Firebase revokes at second granularity); the app does not depend on it:
  // the session itself survives the upgrade and yields a fresh token at once (authService refreshes it after linking).
  assert.equal((await fireAuth.verifyIdToken(await legacy.getIdToken(true), true)).uid, uid, 'the same session yields a valid token for the same member straight after the upgrade');
  assert.equal((await getFirestore(admin).doc(`users/${uid}`).get()).get('name'), 'Legacy Member', 'profile data is untouched');

  // B. Email verification: unverified at first (the API would ask for it), verified after the emailed link, same uid.
  let token = await legacy.getIdToken(true);
  let claims = await fireAuth.verifyIdToken(token);
  assert.equal(claims.uid, uid); assert.equal(claims.email, 'journey@example.test'); assert.notEqual(claims.email_verified, true);
  await sendEmailVerification(legacy);
  await applyActionCode(auth, await oobCodeFor('journey@example.test'));
  await legacy.reload();
  token = await legacy.getIdToken(true);
  claims = await fireAuth.verifyIdToken(token);
  assert.equal(claims.uid, uid); assert.equal(claims.email_verified, true, 'after verification the member API would accept introductions');

  // C. Google linking on a second legacy session: same uid, Google email arrives verified.
  await signOut(auth);
  const second = (await signInAnonymously(auth)).user;
  const secondUid = second.uid;
  await linkWithCredential(second, google('g-sub-1', 'google-owner@example.test'));
  assert.equal(auth.currentUser?.uid, secondUid);
  claims = await fireAuth.verifyIdToken(await second.getIdToken(true));
  assert.equal(claims.email, 'google-owner@example.test'); assert.equal(claims.email_verified, true);
  await signOut(auth);
  assert.equal((await signInWithCredential(auth, google('g-sub-1', 'google-owner@example.test'))).user.uid, secondUid, 'signing in with Google reaches the same account');
  await signOut(auth);

  // D. Collisions. (1) The Google identity is already linked to another account: refused, nothing merges.
  const third = (await signInAnonymously(auth)).user;
  const thirdUid = third.uid;
  await assert.rejects(linkWithCredential(third, google('g-sub-1', 'google-owner@example.test')), (error: { code?: string }) => error.code === 'auth/credential-already-in-use');
  assert.equal(auth.currentUser?.uid, thirdUid); assert.equal(auth.currentUser?.providerData.length, 0);
  // (2) The email already belongs to the first upgraded account: refused (proved in part 1); the owner's password still works.
  await assert.rejects(linkWithCredential(third, EmailAuthProvider.credential('journey@example.test', 'someone-elses-guess')), (error: { code?: string }) => error.code === 'auth/email-already-in-use');
  await signOut(auth);
  assert.equal((await signInWithEmailAndPassword(auth, 'journey@example.test', 'journey-pass-1')).user.uid, uid);
  // (3) Neither refused attempt altered the accounts that own the email and the Google identity.
  assert.equal((await fireAuth.getUser(uid)).email, 'journey@example.test');
  assert.equal((await fireAuth.getUser(secondUid)).providerData[0]?.providerId, 'google.com');
  assert.equal((await fireAuth.getUser(thirdUid)).providerData.length, 0);

  // E. Reaching the same account the other way round: what the emulator does when Google signs in with an address that already has a password account.
  await signOut(auth);
  const collision = await signInWithCredential(auth, google('g-sub-2', 'journey@example.test')).then(result => ({ uid: result.user.uid }), (error: { code?: string }) => ({ error: error.code }));
  console.log('Google sign-in over an existing password email (emulator behaviour):', JSON.stringify(collision));
  const owner = await fireAuth.getUser(uid);
  assert.equal(owner.email, 'journey@example.test', 'the existing account keeps its email whatever the outcome');
  console.log('upgrade journey tests passed');
}
part1.then(journey).then(() => process.exit(0), error => { console.error(error); process.exit(1); });
