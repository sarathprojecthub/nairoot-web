// Copy of matrimony-app/src/services/deletionRequestPolicy.ts (deletionRequestPolicy.test.ts fails when they differ). Change the Android file first.
// ─────────────────────────────────────────────────────────────────────────────
// Pure helpers for in-app account deletion requests (no React Native / Firebase
// imports) so they can be unit tested with `node --test`.
//
// A request is the document deletionRequests/{uid}. Security rules only allow
// the signed-in member to create it for themselves with status 'requested',
// and to re-submit after a 'rejected' outcome. Every later status change is
// made by the team when the request is processed.
// ─────────────────────────────────────────────────────────────────────────────

export type DeletionRequestStatus =
  | 'requested'
  | 'verifying'
  | 'processing'
  | 'completed'
  | 'rejected';

export const DELETION_REQUEST_SOURCE = 'android_account_settings';
export const DELETION_NOTE_MAX = 500;
export const DELETION_PROFILE_NAME_MAX = 120;

const KNOWN: ReadonlySet<string> = new Set([
  'requested', 'verifying', 'processing', 'completed', 'rejected',
]);

export function normalizeDeletionStatus(value: unknown): DeletionRequestStatus | null {
  return typeof value === 'string' && KNOWN.has(value) ? (value as DeletionRequestStatus) : null;
}

/** A new request may be sent when none exists or the previous one was rejected. */
export function canSubmitDeletionRequest(status: DeletionRequestStatus | null): boolean {
  return status === null || status === 'rejected';
}

export function deletionStatusCopy(status: DeletionRequestStatus): { title: string; body: string } {
  switch (status) {
    case 'requested':
      return {
        title: 'Deletion requested',
        body: 'We have your request. We check it and complete deletion within 7 days. You will be signed out when your account is deleted.',
      };
    case 'verifying':
      return {
        title: 'Confirming your request',
        body: 'We are confirming this request belongs to you. We may email you at your registered address.',
      };
    case 'processing':
      return {
        title: 'Deletion in progress',
        body: 'Your account and data are being deleted. You will be signed out when this is finished.',
      };
    case 'completed':
      return {
        title: 'Deletion completed',
        body: 'Your account has been deleted.',
      };
    case 'rejected':
      return {
        title: 'Request not completed',
        body: 'We could not complete your last request. Check your email for details, or send a new request.',
      };
  }
}

/** Build the exact document shape the security rules accept (timestamps added by the caller). */
export function buildDeletionRequestFields(input: {
  uid: string;
  email: string;
  profileName?: string | null;
  note?: string | null;
}): Record<string, string> {
  const fields: Record<string, string> = {
    userId: input.uid,
    email: input.email,
    status: 'requested',
    source: DELETION_REQUEST_SOURCE,
  };
  const name = (input.profileName ?? '').trim().slice(0, DELETION_PROFILE_NAME_MAX);
  if (name) fields.profileName = name;
  const note = (input.note ?? '').trim().slice(0, DELETION_NOTE_MAX);
  if (note) fields.requestNote = note;
  return fields;
}
