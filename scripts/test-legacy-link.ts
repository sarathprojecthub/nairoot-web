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
main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
