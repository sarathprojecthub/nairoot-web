import { doc, getDoc } from 'firebase/firestore';
import { db } from './firebase';
import { memberRequest } from './memberApi';
import { normalizeDeletionStatus, type DeletionRequestStatus } from './deletionRequestPolicy';

export type DataRequestType = 'access' | 'correction';

/** DPDP: ask for a copy of the member's data, or a correction. One open request per type; the team replies within 30 days. */
export async function submitDataRequest(type: DataRequestType, note?: string): Promise<void> {
  await memberRequest('data-request', JSON.stringify({ type, ...(note?.trim() ? { note: note.trim() } : {}) }));
}

/** The member's own deletion request status (own document only), or null when none exists. */
export async function fetchMyDeletionRequestStatus(uid: string): Promise<DeletionRequestStatus | null> {
  const snap = await getDoc(doc(db, 'deletionRequests', uid));
  return snap.exists() ? normalizeDeletionStatus(snap.data()?.status) : null;
}

/** File a deletion request. The server derives the identity from the signed-in token; the profile is hidden at once. */
export async function submitDeletionRequest(note: string): Promise<void> {
  await memberRequest('delete-account', JSON.stringify({ note: note.trim() }));
}
