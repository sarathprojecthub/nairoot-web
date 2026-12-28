// -----------------------------------------------------------------------------
// Email verification (web). Discover requires a verified email: the security
// rules only let a profile become visible when the ID token carries
// email_verified=true. Members who have not verified yet get a hidden profile
// (discoverHold: 'email_verification') that is published once they verify.
// Sign-in is never blocked by verification.
// -----------------------------------------------------------------------------

import { sendEmailVerification } from 'firebase/auth';
import { deleteField, doc, getDoc, updateDoc } from 'firebase/firestore';
import { auth, db } from './firebase';

export const VERIFY_EMAIL_TO_SHOW_PROFILE =
  'Profiles appear in Discover once your email is verified. Open the link we emailed you, then choose “I’ve verified”.';

/** Reload the user; when verified, force-refresh the ID token so rules see it. */
export async function refreshEmailVerified(): Promise<boolean> {
  const user = auth.currentUser;
  if (!user) return false;
  await user.reload();
  const fresh = auth.currentUser;
  if (!fresh?.emailVerified) return false;
  await fresh.getIdToken(true);
  return true;
}

export async function sendVerificationEmail(): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Your session has ended. Please sign in again.');
  if (user.emailVerified) return;
  await sendEmailVerification(user);
}

/** Publish a profile that onboarding held back for verification. */
export async function releaseEmailVerificationHold(uid: string): Promise<boolean> {
  const ref = doc(db, 'profiles', uid);
  const snap = await getDoc(ref);
  if (!snap.exists() || snap.data().discoverHold !== 'email_verification') return false;
  await updateDoc(ref, {
    isVisible: true,
    activityStatus: 'active-this-week',
    discoverHold: deleteField(),
    updatedAt: Date.now(),
  });
  return true;
}

export async function confirmEmailVerification(uid: string): Promise<{ verified: boolean; published: boolean }> {
  const verified = await refreshEmailVerified();
  if (!verified) return { verified, published: false };
  const published = await releaseEmailVerificationHold(uid).catch(() => false);
  return { verified, published };
}

export function isPermissionDenied(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === 'permission-denied';
}

export function emailVerificationErrorMessage(code: unknown): string {
  if (code === 'auth/too-many-requests') return 'Too many emails sent. Please wait a few minutes and try again.';
  if (code === 'auth/network-request-failed') return 'No connection. Check your internet and try again.';
  return 'We could not send the verification email. Please try again.';
}
