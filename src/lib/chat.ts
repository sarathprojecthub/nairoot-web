import { MESSAGE_PAGE_SIZE, type MessageCursor } from './messagePagination';
// Chat data layer — a verbatim mirror of the Android conversationService
// (which already uses the JS modular SDK). Same collections, same document
// shapes, same writes. No new chat model.
import { db, auth } from './firebase';
import { memberRequest } from './memberApi';
import {
  collection,
  doc,
  getDoc,
  getDocsFromServer,
  documentId,
  limit,
  startAfter,
  query,
  where,
  orderBy,
  onSnapshot,
  type Unsubscribe,
} from 'firebase/firestore';
import type { Conversation, Message } from './types';

const CONVERSATIONS = 'conversations';
const MESSAGES = 'messages';

export function subscribeConversations(
  uid: string,
  onUpdate: (conversations: Conversation[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  return onSnapshot(
    query(
      collection(db, CONVERSATIONS),
      where('participants', 'array-contains', uid),
      where('status', '==', 'active'),
      orderBy('updatedAt', 'desc'),
    ),
    (snap) => onUpdate(snap.docs.map((d) => ({ ...(d.data() as object), id: d.id } as Conversation))),
    (err) => onError?.(err),
  );
}

function messagesQuery(convId: string) {
  return query(collection(db, CONVERSATIONS, convId, MESSAGES),
    orderBy('createdAt', 'desc'), orderBy(documentId(), 'desc'));
}

export function subscribeMessages(
  convId: string,
  onUpdate: (messages: Message[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  return onSnapshot(query(messagesQuery(convId), limit(MESSAGE_PAGE_SIZE)),
    { includeMetadataChanges: true },
    snap => {
      if (!snap.metadata.fromCache) {
        onUpdate(snap.docs.map(d => ({ ...d.data(), id: d.id }) as Message).reverse());
      }
    },
    err => onError?.(err),
  );
}

export async function fetchOlderMessages(convId: string, before: MessageCursor): Promise<Message[]> {
  const snap = await getDocsFromServer(query(messagesQuery(convId),
    startAfter(before.createdAt, before.id), limit(MESSAGE_PAGE_SIZE)));
  return snap.docs.map(d => ({ ...d.data(), id: d.id }) as Message).reverse();
}

export async function fetchConversation(convId: string): Promise<Conversation | null> {
  const snap = await getDoc(doc(db, CONVERSATIONS, convId));
  if (!snap.exists()) return null;
  return { ...(snap.data() as object), id: snap.id } as Conversation;
}

export function newMessageId(): string {
  return doc(collection(db, CONVERSATIONS)).id;
}

export async function sendMessage(
  convId: string,
  senderId: string,
  text: string,
  _participants: string[],
  messageId = newMessageId(),
): Promise<string> {
  if (auth.currentUser?.uid !== senderId) throw new Error('Sign in to continue.');
  const { id } = await memberRequest<{ id: string }>('message', JSON.stringify({ convId, text, messageId }));
  return id;
}

export async function markConversationRead(convId: string, messageId: string): Promise<void> {
  await memberRequest('read', JSON.stringify({ convId, messageId }));
}
