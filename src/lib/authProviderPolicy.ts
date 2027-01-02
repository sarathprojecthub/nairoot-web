// <web-shim>
// Copy of the Android policy module (matrimony-app/src/services/authProviderPolicy.ts). Do not edit below the shim: change the Android file,
// then copy it here (authProviderPolicy.test.ts fails when the two differ).
export interface AuthUser {
  uid: string;
  phone: string;
  phoneKey?: string;
  phoneCountryCode?: string;
  isOnboarded: boolean;
  policyAcceptedVersion?: number;
  needsPhone?: boolean;
}
// </web-shim>
// ─────────────────────────────────────────────────────────────────────────────
// Pure auth-provider policy helpers (no React Native / Firebase imports) so the
// rules can be unit tested with `node --test`.
//
// Decisions encoded here:
//   • A Google-only account (google.com provider, no password provider) without
//     a stored mobile number must complete the "complete account" step before
//     policies/onboarding/app. Legacy password accounts without a phone are NOT
//     re-gated — this only applies to Google-only accounts.
//   • Email verification is offered only to accounts that have a password
//     provider and an unverified email. Google-only accounts never get it.
//   • Linking Google is offered only to password accounts that don't already
//     have Google linked.
// ─────────────────────────────────────────────────────────────────────────────


export const PROVIDER_PASSWORD = 'password';
export const PROVIDER_GOOGLE = 'google.com';

export interface ProviderInfoLike {
  providerId: string;
}

export interface AuthUserLike {
  providerData?: ReadonlyArray<ProviderInfoLike> | null;
}

export function providerIdsOf(user: AuthUserLike | null | undefined): string[] {
  if (!user?.providerData) return [];
  return user.providerData
    .map((p) => p?.providerId)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
}

export function isGoogleOnly(providerIds: ReadonlyArray<string>): boolean {
  return providerIds.includes(PROVIDER_GOOGLE) && !providerIds.includes(PROVIDER_PASSWORD);
}

export function accountNeedsPhone(input: {
  providerIds: ReadonlyArray<string>;
  phone: string | null | undefined;
}): boolean {
  const hasPhone = typeof input.phone === 'string' && input.phone.trim().length > 0;
  return !hasPhone && isGoogleOnly(input.providerIds);
}

export function shouldOfferEmailVerification(input: {
  providerIds: ReadonlyArray<string>;
  emailVerified: boolean | null | undefined;
}): boolean {
  return input.providerIds.includes(PROVIDER_PASSWORD) && input.emailVerified !== true;
}

export function canLinkGoogle(providerIds: ReadonlyArray<string>): boolean {
  return providerIds.includes(PROVIDER_PASSWORD) && !providerIds.includes(PROVIDER_GOOGLE);
}

export interface StoredUserFields {
  phone?: string | null;
  phoneKey?: string;
  phoneCountryCode?: string;
  isOnboarded?: boolean;
  policyAcceptedVersion?: number;
  createdAt?: number;
}

/**
 * Single place that turns Firebase providers + users/{uid} into the auth-store
 * user, so the onAuthStateChanged listener and the interactive sign-in paths
 * always agree on routing flags (needsPhone in particular).
 */
export function buildAuthUser(
  uid: string,
  userData: StoredUserFields | null | undefined,
  providerIds: ReadonlyArray<string>,
): AuthUser {
  const phone = userData?.phone ?? '';
  return {
    uid,
    phone,
    phoneKey: userData?.phoneKey,
    phoneCountryCode: userData?.phoneCountryCode,
    isOnboarded: userData?.isOnboarded ?? false,
    policyAcceptedVersion: userData?.policyAcceptedVersion,
    needsPhone: accountNeedsPhone({ providerIds, phone })
      || (!phone.trim() && (userData?.createdAt ?? 0) >= 1796688000000),
  };
}

// ── Error codes ──────────────────────────────────────────────────────────────
// Native Google Sign-In failures are normalised to these codes by
// googleAuthService so screens never depend on platform-specific values.
export const GOOGLE_CANCELLED = 'google/cancelled';
export const GOOGLE_IN_PROGRESS = 'google/in-progress';
export const GOOGLE_PLAY_SERVICES = 'google/play-services-unavailable';
export const GOOGLE_NETWORK = 'google/network';
export const GOOGLE_DEVELOPER_ERROR = 'google/developer-error';
export const GOOGLE_NO_ID_TOKEN = 'google/no-id-token';
export const GOOGLE_FAILED = 'google/failed';

/** Android GoogleSignInStatusCodes / CommonStatusCodes → normalised code. */
export function normalizeNativeGoogleCode(
  code: string | number | null | undefined,
  known: { cancelled?: string; inProgress?: string; playServices?: string } = {},
): string {
  const c = code === null || code === undefined ? '' : String(code);
  if (c && (c === known.cancelled || c === '12501' || c === 'SIGN_IN_CANCELLED')) return GOOGLE_CANCELLED;
  if (c && (c === known.inProgress || c === 'IN_PROGRESS')) return GOOGLE_IN_PROGRESS;
  if (c && (c === known.playServices || c === 'PLAY_SERVICES_NOT_AVAILABLE')) return GOOGLE_PLAY_SERVICES;
  if (c === '7') return GOOGLE_NETWORK; // CommonStatusCodes.NETWORK_ERROR
  if (c === '10') return GOOGLE_DEVELOPER_ERROR; // DEVELOPER_ERROR — SHA-1 / client mismatch
  return GOOGLE_FAILED;
}

export function isSilentGoogleOutcome(code: string | null | undefined): boolean {
  return code === GOOGLE_CANCELLED;
}

/** User-facing message for Google sign-in / linking failures. */
export function googleAuthMessage(code: string | null | undefined, context: 'signin' | 'link'): string {
  switch (code) {
    case GOOGLE_CANCELLED:
      return '';
    case GOOGLE_IN_PROGRESS:
      return 'Google sign-in is already in progress.';
    case GOOGLE_PLAY_SERVICES:
      return 'Google Play services is unavailable or out of date on this device. Please update it and try again.';
    case GOOGLE_NETWORK:
    case 'auth/network-request-failed':
      return 'Network error. Check your connection and try again.';
    case GOOGLE_DEVELOPER_ERROR:
      return 'Google sign-in is not available in this version of the app yet. Please use email and password, or contact support.';
    case 'auth/account-exists-with-different-credential':
      return 'This email is already registered with a password. Sign in with your email and password below, then connect Google from Profile → Account.';
    case 'auth/credential-already-in-use':
      return 'This Google account is already linked to a different The Nair Root account. Accounts are never merged automatically — please contact support if you need help.';
    case 'auth/provider-already-linked':
      return 'A Google account is already connected to this account.';
    case 'auth/email-already-in-use':
      return 'This Google account’s email is already used by another account. Please contact support.';
    case 'auth/requires-recent-login':
      return 'For your security, please sign out, sign in again, and then retry.';
    case 'auth/user-disabled':
      return 'This account has been disabled.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a little and try again.';
    case 'auth/operation-not-allowed':
      return 'Google sign-in is not enabled for this app yet. Please use email and password.';
    case 'auth/invalid-credential':
    case GOOGLE_NO_ID_TOKEN:
    default:
      return context === 'link'
        ? 'Could not connect your Google account. Please try again.'
        : 'Google sign-in failed. Please try again.';
  }
}

/**
 * Password-reset outcome message. Deliberately identical for "sent" and
 * "no such account" so the screen never reveals whether an email is registered.
 */
export const PASSWORD_RESET_SENT_MESSAGE =
  'If an account exists for this email, a password reset link is on its way. Check your inbox and spam folder.';

export function passwordResetErrorMessage(code: string | null | undefined): string | null {
  switch (code) {
    case 'auth/user-not-found':
      return null; // treated as success — no account enumeration
    case 'auth/invalid-email':
    case 'auth/missing-email':
      return 'Enter a valid email address.';
    case 'auth/too-many-requests':
      return 'Too many requests. Please wait a little and try again.';
    case 'auth/network-request-failed':
      return 'Network error. Check your connection and try again.';
    default:
      return 'Could not send the reset email. Please try again.';
  }
}

export function emailVerificationErrorMessage(code: string | null | undefined): string {
  switch (code) {
    case 'auth/too-many-requests':
      return 'A verification email was sent recently. Please wait a few minutes before requesting another.';
    case 'auth/network-request-failed':
      return 'Network error. Check your connection and try again.';
    default:
      return 'Could not send the verification email. Please try again.';
  }
}

// ── Add a password to a Google-only account ──────────────────────────────────
// The password is attached to the SAME uid after a fresh Google
// re-authentication. A password that existed before Google took the account
// over is never restored: the member always chooses a new one.

export const ADD_PASSWORD_MIN_LENGTH = 8;

export function canAddPassword(providerIds: ReadonlyArray<string>): boolean {
  return isGoogleOnly(providerIds);
}

/** Returns a user-facing problem with the chosen password, or null when acceptable. */
export function newPasswordProblem(password: string, confirmation: string): string | null {
  if (password.length < ADD_PASSWORD_MIN_LENGTH) {
    return `Use at least ${ADD_PASSWORD_MIN_LENGTH} characters.`;
  }
  if (password.trim().length !== password.length) {
    return 'Passwords cannot start or end with a space.';
  }
  if (password !== confirmation) return 'The two passwords do not match.';
  return null;
}

/**
 * Identity Toolkit REST errors look like "WEAK_PASSWORD : Password should be…".
 * Only the leading code is kept, so nothing user-supplied is echoed back.
 */
export function parseIdentityToolkitErrorCode(message: unknown): string {
  if (typeof message !== 'string') return 'UNKNOWN';
  const code = message.split(/[\s:]/)[0]?.trim();
  return code && /^[A-Z_]+$/.test(code) ? code : 'UNKNOWN';
}

export function addPasswordErrorMessage(code: string | null | undefined): string {
  switch (code) {
    case 'WEAK_PASSWORD':
    case 'auth/weak-password':
      return 'That password is too weak. Choose a longer one.';
    case 'CREDENTIAL_TOO_OLD_LOGIN_AGAIN':
    case 'TOKEN_EXPIRED':
    case 'INVALID_ID_TOKEN':
    case 'USER_NOT_FOUND':
    case 'auth/requires-recent-login':
      return 'For your security, please confirm your Google account again and retry.';
    case 'auth/user-mismatch':
      return 'Choose the same Google account you use for The Nair Root.';
    case 'EMAIL_EXISTS':
    case 'auth/provider-already-linked':
      return 'This account already has a password. Use “Forgot password?” on the sign-in screen if you need a new one.';
    case 'OPERATION_NOT_ALLOWED':
      return 'Adding a password is not available right now. Please contact support.';
    case 'TOO_MANY_ATTEMPTS_TRY_LATER':
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a few minutes and try again.';
    case 'auth/network-request-failed':
    case 'NETWORK':
      return 'No connection. Check your internet and try again.';
    case 'NOT_GOOGLE_ONLY':
      return 'A password can only be added to accounts that sign in with Google only.';
    case 'EMAIL_NOT_VERIFIED':
      return 'Your Google email must be verified before adding a password.';
    default:
      return 'We could not add a password. Please try again.';
  }
}

// ── Legacy accounts (older app versions: anonymous sign-in, no email) ────────
// Ownership of such an account is shown only by still holding its signed-in session. A member who does can attach an email + password
// (or Google) to the SAME uid with Firebase account linking; nothing is merged, no credential is replaced, and nobody else can do it for them.
// A session that no longer exists cannot be proven and is left untouched (never linked by phone number or profile knowledge).

export function isLegacyAccount(providerIds: ReadonlyArray<string>): boolean {
  return providerIds.length === 0;
}

/** Returns a user-facing problem with the email or password chosen for a legacy upgrade, or null when acceptable. */
export function legacyUpgradeProblem(email: string, password: string, confirmation: string): string | null {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return 'Enter a valid email address.';
  return newPasswordProblem(password, confirmation);
}

export function legacyUpgradeMessage(code: string | null | undefined): string {
  switch (code) {
    case 'auth/email-already-in-use':
    case 'auth/credential-already-in-use':
      return 'This email already belongs to another The Nair Root account. Accounts are never merged automatically. Use a different email, or sign in to that account instead. Contact support if you need help.';
    case 'auth/invalid-email':
      return 'Enter a valid email address.';
    case 'auth/weak-password':
      return 'That password is too weak. Choose a longer one.';
    case 'auth/provider-already-linked':
      return 'This account already has a sign-in method.';
    case 'auth/requires-recent-login':
      return 'For your security, please close and reopen the app, then try again.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a little and try again.';
    case 'auth/network-request-failed':
      return 'Network error. Check your connection and try again.';
    case 'auth/operation-not-allowed':
      return 'This sign-in method is not available right now. Please contact support.';
    default:
      return 'We could not secure your account. Please try again.';
  }
}
