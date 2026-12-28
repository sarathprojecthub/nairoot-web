import { expiryUpdates, pendingExpired } from './introductionExpiry';
// Introductions data layer — writes/reads the SHARED `introductions`,
// `conversations`, and `matches` collections, mirroring the Android
// introductionService exactly so Website ↔ Android interoperate.
import { db } from './firebase';
import { selectRelationshipIntroduction } from './introductionSelection';
import { memberRequest } from './memberApi';
import {
  collection,
  query,
  where,
  orderBy,
  getDocs,
  onSnapshot,
  type DocumentData,
  type Unsubscribe,
} from 'firebase/firestore';

const INTRODUCTIONS = 'introductions';

export type IntroStatus = 'pending' | 'accepted' | 'declined' | 'archived' | 'expired' | 'blocked';

export interface Introduction {
  id: string;
  senderId: string;
  recipientId: string;
  status: IntroStatus;
  sentAt: number;
  expiresAt?: number;
  conversationId?: string;
  seenByRecipient: boolean;
}

function mapIntro(id: string, d: DocumentData): Introduction {
  return {
    id,
    senderId: d.senderId,
    recipientId: d.recipientId,
    status: d.status === 'pending' && pendingExpired(d.expiresAt) ? 'expired' : d.status,
    expiresAt: d.expiresAt,
    sentAt: d.sentAt ?? 0,
    conversationId: d.conversationId,
    seenByRecipient: d.seenByRecipient ?? false,
  };
}

// ─── Duplicate-prevention + send (M2) ────────────────────────────────────────

export async function fetchIntroductionBetween(
  uid: string,
  otherUid: string,
): Promise<Introduction | null> {
  const [sentSnap, recvSnap] = await Promise.all([
    getDocs(query(collection(db, INTRODUCTIONS), where('senderId', '==', uid), where('recipientId', '==', otherUid))),
    getDocs(query(collection(db, INTRODUCTIONS), where('senderId', '==', otherUid), where('recipientId', '==', uid))),
  ]);
  const docs = [...sentSnap.docs, ...recvSnap.docs].map((d) => mapIntro(d.id, d.data()));
  return selectRelationshipIntroduction(docs, uid, otherUid);
}

export async function sendInterest(recipientId: string): Promise<string> {
  const { id } = await memberRequest<{ id: string }>('introduce', JSON.stringify({ recipientId }));
  return id;
}

export function subscribeSentInterests(uid: string, onUpdate: (recipientIds: string[]) => void): Unsubscribe {
  const expiry = expiryUpdates<Introduction>(items => onUpdate(items.map(item => item.recipientId)));
  const stop = onSnapshot(
    query(collection(db, INTRODUCTIONS), where('senderId', '==', uid), where('status', '==', 'pending'), orderBy('sentAt', 'desc')),
    (snap) => expiry.update(snap.docs.map((d) => mapIntro(d.id, d.data())).filter(item => item.status === 'pending')),
    () => {},
  );
  return () => { stop(); expiry.cancel(); };
}

// ─── Realtime listeners (M3) — mirror Android introductionStore ──────────────

export function subscribeReceived(uid: string, status: IntroStatus, cb: (intros: Introduction[]) => void): Unsubscribe {
  const expiry = expiryUpdates<Introduction>(cb);
  const stop = onSnapshot(
    query(collection(db, INTRODUCTIONS), where('recipientId', '==', uid), where('status', '==', status), orderBy('sentAt', 'desc')),
    (snap) => expiry.update(snap.docs.map((d) => mapIntro(d.id, d.data())).filter(item => item.status === status)),
    () => cb([]),
  );
  return () => { stop(); expiry.cancel(); };
}

export function subscribeSent(uid: string, status: IntroStatus, cb: (intros: Introduction[]) => void): Unsubscribe {
  const expiry = expiryUpdates<Introduction>(cb);
  const stop = onSnapshot(
    query(collection(db, INTRODUCTIONS), where('senderId', '==', uid), where('status', '==', status), orderBy('sentAt', 'desc')),
    (snap) => expiry.update(snap.docs.map((d) => mapIntro(d.id, d.data())).filter(item => item.status === status)),
    () => cb([]),
  );
  return () => { stop(); expiry.cancel(); };
}

export async function acceptIntroduction(introId: string): Promise<string> {
  const { id } = await memberRequest<{ id: string }>('accept', JSON.stringify({ introId }));
  return id;
}

export async function declineIntroduction(introId: string): Promise<void> {
  await memberRequest('decline', JSON.stringify({ introId }));
}
