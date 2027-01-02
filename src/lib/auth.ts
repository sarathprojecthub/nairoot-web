// -----------------------------------------------------------------------------
// Website authentication - Firebase Email + Password.
//
// Beta runs on the Firebase Spark (free) plan, which does not include Phone Auth
// SMS. Email/Password needs no billing. It preserves the SAME uid-based
// architecture: createUser/signIn return a normal Firebase Auth user whose
// uid owns users/{uid} + profiles/{uid} exactly as before. Session persistence
// is the SDK default (getAuth -> IndexedDB), so login survives refresh/close.
//
// No Firestore schema or rule changes: the resulting request.auth.uid is an
// ordinary uid, so Discover / Introductions / Matches / Chats / Profile-editing
// and Android interop are unaffected.
// -----------------------------------------------------------------------------

import {
  EmailAuthProvider, GoogleAuthProvider, createUserWithEmailAndPassword, linkWithCredential, linkWithPopup, reauthenticateWithPopup,
  sendEmailVerification, sendPasswordResetEmail, signInWithEmailAndPassword, signInWithPopup, signOut,
} from 'firebase/auth';
import { auth } from './firebase';
import {
  completeSignInBootstrap,
  completeSignupBootstrap,
} from './authBootstrap';
import { createUserDoc } from './user';
import { setAuthMutationPending } from './authMutation';
import { normalizeIndianPhone } from './phoneIndex';
import { POLICY_VERSION } from './policyLinks';
import { PROVIDER_GOOGLE, canAddPassword, canLinkGoogle, providerIdsOf, newPasswordProblem } from './authProviderPolicy';

/**
 * Create a new account, then ensure the private users/{uid} doc exists.
 * `phone` (already normalised, e.g. +91XXXXXXXXXX) is stored on the PRIVATE
 * users/{uid} doc only - never on the public profiles/{uid} doc - so it is not
 * exposed on Discover/profile pages. Optional for backward compatibility.
 *
 * Callers must gate this behind explicit Terms/Privacy/Community Guidelines
 * acceptance in the UI - by the time this runs, acceptance is assumed and
 * stamped with the current POLICY_VERSION.
 */
export async function signUpWithEmail(email: string, password: string, phone = ''): Promise<string> {
  setAuthMutationPending(true);
  const normalizedPhone = phone ? normalizeIndianPhone(phone) : null;
  try {
    const { uid } = await completeSignupBootstrap(
      {
        createAuthUser: () => createUserWithEmailAndPassword(auth, email, password),
        createUserDoc,
        signOut: () => signOut(auth),
        getUid: (user) => user.uid,
      },
      normalizedPhone?.phone ?? '',
      {
        ...(phone ? { phoneVerified: false, phoneCountryCode: '+91' } : {}),
        policyAcceptedVersion: POLICY_VERSION,
      },
    );
    // Best effort: the profile becomes discoverable once the email is verified.
    if (auth.currentUser) await sendEmailVerification(auth.currentUser).catch(() => {});
    return uid;
  } finally {
    setAuthMutationPending(false);
  }
}

/** Sign in an existing account. createUserDoc is idempotent (no-op if present). */
export async function signInWithEmail(email: string, password: string): Promise<string> {
  const { uid } = await completeSignInBootstrap({
    signIn: () => signInWithEmailAndPassword(auth, email, password),
    createUserDoc,
    getUid: (user) => user.uid,
  });
  return uid;
}

/** Request a recovery email without revealing whether the account exists. */
export async function requestPasswordReset(email: string): Promise<void> {
  try {
    await sendPasswordResetEmail(auth, email.trim());
  } catch (error) {
    if ((error as { code?: string })?.code !== 'auth/user-not-found') throw error;
  }
}

/** Sign out. */
export async function logout(): Promise<void> {
  await signOut(auth);
  try {
    for (const key of Object.keys(window.sessionStorage)) {
      if (key.startsWith('tnr.chatRetry:')) window.sessionStorage.removeItem(key);
    }
  } catch { /* browser storage may be unavailable */ }
}

// ── Google ───────────────────────────────────────────────────────────────────
// Same behaviour as the Android app (authService.ts): the same Firebase Google provider, the same users/{uid} bootstrap, and the same rule that
// accounts are never merged by this code. If the email already belongs to a password account Firebase decides (same account or
// auth/account-exists-with-different-credential); either way the uid and all data stay exactly as they were.

export type GoogleSignInResult = 'signed_in' | 'cancelled';
const SILENT_POPUP_CODES = new Set(['auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'auth/user-cancelled']);

function googleProvider(): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return provider;
}

/** Sign in or sign up with Google. A new account is routed to "complete account" (contact number) and policy acceptance afterwards. */
export async function signInWithGoogle(): Promise<GoogleSignInResult> {
  setAuthMutationPending(true);
  try {
    await completeSignInBootstrap({
      signIn: () => signInWithPopup(auth, googleProvider()),
      createUserDoc,
      getUid: (user) => user.uid,
    });
    return 'signed_in';
  } catch (error) {
    if (SILENT_POPUP_CODES.has((error as { code?: string })?.code ?? '')) return 'cancelled';
    throw error;
  } finally {
    setAuthMutationPending(false);
  }
}

/** Connect Google to the signed-in password account (same uid). Returns the connected Google email. */
export async function linkGoogleAccount(): Promise<{ status: 'linked'; email: string } | { status: 'cancelled' }> {
  const current = auth.currentUser;
  if (!current) throw Object.assign(new Error('auth/requires-recent-login'), { code: 'auth/requires-recent-login' });
  if (!canLinkGoogle(providerIdsOf(current))) {
    const code = providerIdsOf(current).includes(PROVIDER_GOOGLE) ? 'auth/provider-already-linked' : 'auth/operation-not-allowed';
    throw Object.assign(new Error(code), { code });
  }
  try {
    const result = await linkWithPopup(current, googleProvider());
    await result.user.reload().catch(() => {});
    return { status: 'linked', email: result.user.providerData.find(p => p.providerId === PROVIDER_GOOGLE)?.email ?? '' };
  } catch (error) {
    if (SILENT_POPUP_CODES.has((error as { code?: string })?.code ?? '')) return { status: 'cancelled' };
    throw error;
  }
}

/** Add a password to a Google-only account after a fresh Google confirmation (same uid). The member always chooses a new password. */
export async function addPasswordToGoogleAccount(password: string, confirmation: string): Promise<{ status: 'added' | 'cancelled' }> {
  const current = auth.currentUser;
  if (!current || !current.email) throw Object.assign(new Error('auth/requires-recent-login'), { code: 'auth/requires-recent-login' });
  if (!canAddPassword(providerIdsOf(current))) throw Object.assign(new Error('NOT_GOOGLE_ONLY'), { code: 'NOT_GOOGLE_ONLY' });
  if (!current.emailVerified) throw Object.assign(new Error('EMAIL_NOT_VERIFIED'), { code: 'EMAIL_NOT_VERIFIED' });
  const problem = newPasswordProblem(password, confirmation);
  if (problem) throw Object.assign(new Error(problem), { code: 'auth/weak-password' });
  try {
    await reauthenticateWithPopup(current, googleProvider());
    await linkWithCredential(current, EmailAuthProvider.credential(current.email, password));
    await current.reload().catch(() => {});
    return { status: 'added' };
  } catch (error) {
    if (SILENT_POPUP_CODES.has((error as { code?: string })?.code ?? '')) return { status: 'cancelled' };
    throw error;
  }
}
