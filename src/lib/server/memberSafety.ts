import { meetsMarriageAge, minimumMarriageAge } from './eligibility';
import { decideRestriction, isUrgentCategory, URGENT_CATEGORIES, URGENT_LIMITS } from './urgentReportPolicy';
import { memberMediaRoot, stagingMediaEnabled } from './mediaNamespace';
import { authenticatedPhotoPath, photoGrantUrl, type PhotoVariant, type RestrictedPhotoGrant } from './restrictedPhotoToken';
import { isMemberMessage, messagePolicy, withinWindow } from './messagePolicy';
import { FieldPath, FieldValue, type DocumentData, type Firestore, type QueryDocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { createHash, randomUUID } from 'node:crypto';
import { singleFlight } from './inflight';
import { cohortAllows, cohortMembers } from './testCohort';

const DAY = 86_400_000;
const LEGACY_PHONE_CUTOFF = 1796688000000;
const ACCEPTANCE_MESSAGE =
  'Thanks for reaching out — I liked your profile too. Happy to connect and get to know you better.';

export class MemberError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function documentId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new MemberError(400, 'Invalid identifier.');
  }
  return value;
}

function accountAllowed(data: DocumentData | undefined): data is DocumentData {
  return !!data && !data.disabled && !data.banned && !data.suspended
    && !['disabled', 'banned', 'suspended', 'deleted'].includes(data.accountStatus)
    && !['suspended', 'banned'].includes(data.moderationStatus)
    && !['processing', 'completed'].includes(data.deletionStatus);
}

function deletionPending(data: DocumentData | undefined): boolean {
  return ['requested', 'verifying', 'processing', 'completed'].includes(data?.status);
}

function deletionLocked(data: DocumentData | undefined): boolean {
  return data?.status === 'processing' || data?.status === 'completed';
}

// `allowPendingDeletion` is only for the idempotent `delete-account` call, so a member can still read their request status.
export async function requireMemberSession(db: Firestore, uid: string, authTime: number, allowPendingDeletion = false) {
  const [account, deletion, lock] = await db.getAll(
    db.doc(`users/${uid}`), db.doc(`deletionRequests/${uid}`), db.doc(`accountDeletionLocks/${uid}`),
  );
  assertSession(account.data(), deletion.data(), lock.exists, authTime, allowPendingDeletion);
}

function profileAllowed(data: DocumentData | undefined): data is DocumentData {
  return !!data && !['hidden', 'suspended', 'banned'].includes(data.moderationStatus);
}

function adultProfile(data: DocumentData | undefined): data is DocumentData {
  if (!profileAllowed(data)) return false;
  return meetsMarriageAge(data.gender, profileAge(data.dob, 0));
}

function accountComplete(data: DocumentData | undefined): boolean {
  return accountAllowed(data) && typeof data.policyAcceptedVersion === 'number'
    && data.policyAcceptedVersion >= 1
    && ((typeof data.phone === 'string' && !!data.phone) || (data.createdAt ?? 0) < LEGACY_PHONE_CUTOFF);
}

function blockRefs(db: Firestore, a: string, b: string) {
  return [db.doc(`blocks/${a}_${b}`), db.doc(`blocks/${b}_${a}`)];
}

const SESSION_DENIED = 'This account session no longer has access. Sign in again or contact support.';

const DELETION_PENDING_DENIED = 'Your account deletion request is in progress, so this account can no longer be used.';

// The member session gate. A deletion request that is requested, verifying, processing or completed ends all member
// access immediately, whatever the age of the caller's token: the state is read from Firestore on every request, so
// sessions issued before the request cannot carry on. Only a rejected request lifts the restriction.
function assertSession(account: DocumentData | undefined, deletion: DocumentData | undefined, lockExists: boolean, authTime: number, allowPendingDeletion = false) {
  if ((account && (!accountAllowed(account) || authTime < (account.minAuthTime ?? 0))) || deletionLocked(deletion) || lockExists) {
    throw new MemberError(403, SESSION_DENIED);
  }
  if (!allowPendingDeletion && deletionPending(deletion)) throw new MemberError(403, DELETION_PENDING_DENIED);
}

const IN_QUERY_LIMIT = 30;

// Reads documents that are usually absent (blocks, deletion requests). `__name__ in` queries bill only the
// documents that exist, with a one-read minimum per query, instead of one read per id. Semantics are identical
// to reading each document by id: the same collection, the same ids, inside the same transaction.
async function existingDocs(db: Firestore, tx: Transaction, collection: string, ids: string[], fields: string[] = []) {
  const unique = [...new Set(ids)];
  const found = new Map<string, DocumentData>();
  const chunks: string[][] = [];
  for (let index = 0; index < unique.length; index += IN_QUERY_LIMIT) chunks.push(unique.slice(index, index + IN_QUERY_LIMIT));
  const results = await Promise.all(chunks.map(chunk =>
    tx.get(db.collection(collection).where(FieldPath.documentId(), 'in', chunk).select(...fields))));
  for (const result of results) for (const doc of result.docs) found.set(doc.id, doc.data());
  return found;
}

// `authTime` (seconds) folds the member-session check into this same transaction: it reuses the actor's
// user and deletion documents instead of reading them a second time, and checks the deletion lock atomically.
async function requirePair(db: Firestore, tx: Transaction, actor: string, peer: string, visiblePeer = false, authTime?: number) {
  if (actor === peer) throw new MemberError(400, 'Choose another member.');
  if (!cohortAllows(peer)) throw new MemberError(404, 'Member unavailable.');   // test window: only other testers exist
  const [user, profile, peerUser, peerProfile, outgoingBlock, incomingBlock, actorDeletion, peerDeletion, actorLock] = await tx.getAll(
    db.doc(`users/${actor}`), db.doc(`profiles/${actor}`),
    db.doc(`users/${peer}`), db.doc(`profiles/${peer}`), ...blockRefs(db, actor, peer),
    db.doc(`deletionRequests/${actor}`), db.doc(`deletionRequests/${peer}`),
    ...(authTime === undefined ? [] : [db.doc(`accountDeletionLocks/${actor}`)]),
  );
  if (authTime !== undefined) assertSession(user.data(), actorDeletion.data(), !!actorLock?.exists, authTime);
  if (!accountComplete(user.data()) || !adultProfile(profile.data()) || deletionLocked(actorDeletion.data())) {
    throw new MemberError(403, 'Member access is restricted. Check account and adult profile eligibility.');
  }
  const target = peerProfile.data();
  if (outgoingBlock.exists || incomingBlock.exists || !accountAllowed(peerUser.data())
      || deletionLocked(peerDeletion.data())
      || !adultProfile(target) || (visiblePeer && (target.isVisible !== true || deletionPending(peerDeletion.data())))) {
    throw new MemberError(404, 'Member unavailable.');
  }
  return target;
}

async function quota(db: Firestore, tx: Transaction, uid: string, key: string, limit: number, now: number) {
  const ref = db.doc(`users/${uid}/memberQuotas/${key}`);
  const previous = (await tx.get(ref)).data();
  const current = previous && now < previous.startedAt + DAY;
  const count = current ? previous.count : 0;
  if (count >= limit) throw new MemberError(429, 'Daily limit reached. Try again later.');
  return () => tx.set(ref, { startedAt: current ? previous.startedAt : now, count: count + 1 });
}

function relationshipQueries(db: Firestore, first: string, second: string, statuses: string[]) {
  return [[first, second], [second, first]].map(([sender, recipient]) => db.collection('introductions')
    .where('senderId', '==', sender).where('recipientId', '==', recipient)
    .where('status', 'in', statuses));
}

export async function createIntroduction(db: Firestore, uid: string, recipient: string, note: unknown) {
  if (note !== undefined && (typeof note !== 'string' || note.length > 500)) {
    throw new MemberError(400, 'Introduction note is too long.');
  }
  return db.runTransaction(async tx => {
    const now = Date.now();
    await requirePair(db, tx, uid, recipient, true);
    // The pair document serializes opposite-direction requests. Querying also
    // protects pending and accepted relationships created before this API.
    const pairKey = createHash('sha256').update(JSON.stringify([uid, recipient].sort())).digest('hex');
    const pair = db.doc(`introductionPairs/${pairKey}`);
    await tx.get(pair);
    const matches = await Promise.all(relationshipQueries(db, uid, recipient, ['pending', 'accepted'])
      .map(query => tx.get(query)));
    for (const existing of matches.flatMap(result => result.docs)) {
      const data = existing.data();
      if (data.status === 'accepted') throw new MemberError(409, 'You are already connected.');
      if (typeof data.expiresAt === 'number' && data.expiresAt <= now) continue;
      if (data.senderId === uid) return { id: existing.id };
      throw new MemberError(409, 'An introduction from this member is already pending.');
    }
    const charge = await quota(db, tx, uid, 'introductions', 5, now);
    const ref = db.collection('introductions').doc();
    tx.set(pair, { participants: [uid, recipient] });
    tx.create(ref, {
      senderId: uid, recipientId: recipient, status: 'pending', seenByRecipient: false,
      sentAt: now, expiresAt: now + 7 * DAY, ...(note === undefined ? {} : { note }),
    });
    tx.create(db.doc(`notifications/introduction_${ref.id}`), {
      recipientUid: recipient, type: 'new_introduction', title: 'New introduction',
      body: 'A member sent you an introduction.', relatedUid: uid, relatedIntroductionId: ref.id,
      read: false, pushSent: false, createdAt: now,
    });
    charge();
    return { id: ref.id };
  });
}

export async function acceptIntroduction(db: Firestore, uid: string, introId: string) {
  return db.runTransaction(async tx => {
    const ref = db.doc(`introductions/${introId}`);
    const intro = (await tx.get(ref)).data();
    if (!intro || intro.recipientId !== uid) throw new MemberError(404, 'Introduction unavailable.');
    const sender = documentId(intro.senderId);
    await requirePair(db, tx, uid, sender);
    if (intro.status === 'accepted' && intro.conversationId) return { id: intro.conversationId as string };
    const now = Date.now();
    if (intro.status !== 'pending' || typeof intro.expiresAt !== 'number' || intro.expiresAt <= now) {
      throw new MemberError(409, 'This introduction is no longer pending.');
    }
    const conversation = db.collection('conversations').doc();
    const message = conversation.collection('messages').doc(`acceptance_${introId}`);
    const match = db.collection('matches').doc(conversation.id);
    tx.create(conversation, {
      id: conversation.id, participants: [sender, uid], introductionId: introId, status: 'active',
      unreadCounts: { [sender]: 1, [uid]: 0 }, createdAt: now, updatedAt: now,
      lastMessage: { text: ACCEPTANCE_MESSAGE, senderId: uid, sentAt: now }, lastMessageId: message.id,
    });
    tx.create(message, {
      id: message.id, senderId: uid, text: ACCEPTANCE_MESSAGE, createdAt: now, readBy: [uid], deleted: false,
    });
    tx.create(match, {
      id: match.id, userA: sender, userB: uid, introductionId: introId, conversationId: conversation.id, createdAt: now,
    });
    tx.update(ref, { status: 'accepted', respondedAt: now, conversationId: conversation.id, seenByRecipient: true });
    tx.create(db.doc(`notifications/accepted_${introId}`), {
      recipientUid: sender, type: 'intro_accepted', title: 'Introduction accepted',
      body: 'Your introduction was accepted.', relatedUid: uid, relatedIntroductionId: introId,
      relatedConversationId: conversation.id, read: false, pushSent: false, createdAt: now,
    });
    return { id: conversation.id };
  });
}

export async function declineIntroduction(db: Firestore, uid: string, introId: string) {
  return db.runTransaction(async tx => {
    const ref = db.doc(`introductions/${introId}`);
    const intro = (await tx.get(ref)).data();
    if (!intro || intro.recipientId !== uid || !cohortAllows(documentId(intro.senderId))) throw new MemberError(404, 'Introduction unavailable.');
    const [account, profile, deletion] = await tx.getAll(
      db.doc(`users/${uid}`), db.doc(`profiles/${uid}`), db.doc(`deletionRequests/${uid}`),
    );
    if (!accountComplete(account.data()) || !adultProfile(profile.data()) || deletionLocked(deletion.data())) {
      throw new MemberError(403, 'Member access is restricted. Check account and adult profile eligibility.');
    }
    if (intro.status === 'declined') return { id: introId };
    const now = Date.now();
    if (intro.status !== 'pending' || (typeof intro.expiresAt === 'number' && intro.expiresAt <= now)) {
      throw new MemberError(409, 'This introduction is no longer pending.');
    }
    tx.update(ref, { status: 'declined', respondedAt: now });
    return { id: introId };
  });
}

export async function sendMessage(db: Firestore, uid: string, convId: string, messageId: string, text: unknown) {
  if (typeof text !== 'string' || !text.trim() || text.length > 2000) {
    throw new MemberError(400, 'Enter a message of up to 2,000 characters.');
  }
  if (!/^[A-Za-z0-9]{20}$/.test(messageId)) throw new MemberError(400, 'Invalid message identifier.');
  return db.runTransaction(async tx => {
    const ref = db.doc(`conversations/${convId}`);
    const data = (await tx.get(ref)).data();
    const participants = data?.participants;
    if (!data || !Array.isArray(participants) || participants.length !== 2 || !participants.includes(uid)) {
      throw new MemberError(404, 'Conversation unavailable.');
    }
    const peer = documentId(participants.find(value => value !== uid));
    await requirePair(db, tx, uid, peer);
    if (data.status !== 'active') throw new MemberError(409, 'This conversation is archived.');
    const refMessage = ref.collection('messages').doc(messageId);
    const previous = (await tx.get(refMessage)).data();
    if (previous) {
      if (previous.senderId === uid && previous.text === text) return { id: messageId };
      throw new MemberError(409, 'Message identifier already used.');
    }
    const now = Date.now();
    const policy = messagePolicy();
    const introId = data.introductionId;
    const relationship = typeof introId === 'string' && introId
      ? (await tx.get(db.doc(`introductions/${documentId(introId)}`))).data()
      : (await tx.get(db.collection('introductions').where('conversationId', '==', convId)
        .where('status', '==', 'accepted').limit(1))).docs[0]?.data();
    if (!relationship || relationship.status !== 'accepted' || relationship.conversationId !== convId
        || !participants.includes(relationship.senderId) || !participants.includes(relationship.recipientId)
        || relationship.senderId === relationship.recipientId) {
      throw new MemberError(409, 'This conversation requires an accepted introduction.');
    }
    // Serialize both participants on the conversation and the sender across
    // conversations on their private minute document.
    const dayRef = db.doc(`users/${uid}/memberQuotas/chatDay_${convId}`);
    const minuteRef = db.doc(`users/${uid}/memberQuotas/chatMinute`);
    const [dayState, minuteState] = await tx.getAll(dayRef, minuteRef);
    const messages = ref.collection('messages');
    const recent = (query: FirebaseFirestore.Query, threshold: number, count: number) =>
      tx.get(query.where('senderId', '==', uid).where('createdAt', '>', threshold)
        .orderBy('createdAt', 'desc').limit(count + 1));
    const timestamps = (snapshot: FirebaseFirestore.QuerySnapshot) => snapshot.docs
      .filter(doc => isMemberMessage(doc.id)).map(doc => doc.get('createdAt') as number);
    const day = withinWindow(dayState.exists ? dayState.get('timestamps')
      : timestamps(await recent(messages, now - DAY, policy.daily)), now, 'day');
    if (day.length >= policy.daily) throw new MemberError(429, 'You have reached the daily message limit for this conversation.');
    const minute = withinWindow(minuteState.exists ? minuteState.get('timestamps')
      : timestamps(await tx.get(db.collectionGroup('messages').where('senderId', '==', uid)
          .where('createdAt', '>', now - 60_000).orderBy('createdAt', 'desc'))), now, 'minute');
    if (minute.length >= policy.minute) throw new MemberError(429, 'You are sending messages quickly. Wait a minute and try again.');
    let unanswered = 0;
    if (data.memberMessageRun?.senderId === uid) {
      unanswered = data.memberMessageRun.count;
    } else if (!data.memberMessageRun) {
      const tail = await tx.get(messages.orderBy('createdAt', 'desc').limit(policy.unanswered + 1));
      for (const doc of tail.docs) {
        if (!isMemberMessage(doc.id)) continue;
        if (doc.get('senderId') !== uid) break;
        unanswered++;
      }
    }
    if (unanswered >= policy.unanswered) {
      throw new MemberError(429, 'Wait for a reply before sending another message in this conversation.');
    }
    tx.set(dayRef, { timestamps: [...day, now] });
    tx.set(minuteRef, { timestamps: [...minute, now] });
    const sentAt = Math.max(now, (typeof data.lastMessage?.sentAt === 'number' && data.lastMessage.sentAt <= now + 1000)
      ? data.lastMessage.sentAt + 1 : now);
    tx.create(refMessage, { id: messageId, senderId: uid, text, createdAt: sentAt, readBy: [uid], deleted: false });
    tx.update(ref, {
      lastMessage: { text, senderId: uid, sentAt },
      lastMessageId: messageId,
      updatedAt: now,
      memberMessageRun: { senderId: uid, count: unanswered + 1 },
      [`unreadCounts.${peer}`]: FieldValue.increment(1),
    });
    return { id: messageId };
  });
}

export function profileAge(dob: unknown, storedAge: unknown, now = new Date()): number {
  if (typeof dob === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dob)) {
    const birth = new Date(`${dob}T00:00:00Z`);
    if (Number.isFinite(birth.getTime()) && birth.toISOString().slice(0, 10) === dob && birth <= now) {
      return now.getUTCFullYear() - birth.getUTCFullYear()
        - Number(now.toISOString().slice(5, 10) < dob.slice(5, 10));
    }
  }
  return typeof storedAge === 'number' && Number.isInteger(storedAge) ? storedAge : 0;
}

export async function completeAdultProfile(db: Firestore, uid: string, dob: unknown) {
  const age = profileAge(dob, 0);
  if (age < 18 || age > 120) throw new MemberError(400, 'Enter a valid adult date of birth.');
  return db.runTransaction(async tx => {
    const profile = db.doc(`profiles/${uid}`);
    const user = db.doc(`users/${uid}`);
    const [current, account] = await tx.getAll(profile, user);
    if (!current.exists || !accountAllowed(account.data())) throw new MemberError(404, 'Profile unavailable.');
    if (!meetsMarriageAge(current.get('gender') ?? account.get('gender'), age)) {
      throw new MemberError(400, `You must be at least ${minimumMarriageAge(current.get('gender') ?? account.get('gender'))} (the minimum legal age to marry) to use Nair Root.`);
    }
    const previous = current.get('dob');
    if (previous === dob) return { dob, age };
    if (previous) throw new MemberError(409, 'Contact support to correct an existing date of birth.');
    tx.update(profile, { dob, age });
    tx.update(user, { dob, age });
    return { dob, age };
  });
}

export async function updateContactPhone(db: Firestore, uid: string, phone: unknown) {
  if (typeof phone !== 'string' || !/^\+91[6-9]\d{9}$/.test(phone)) {
    throw new MemberError(400, 'Enter a valid 10-digit Indian mobile number.');
  }
  return db.runTransaction(async tx => {
    const ref = db.doc(`users/${uid}`);
    const [user, deletion] = await tx.getAll(ref, db.doc(`deletionRequests/${uid}`));
    if (!accountAllowed(user.data()) || deletionLocked(deletion.data())) {
      throw new MemberError(403, 'This account cannot update contact information.');
    }
    if (user.get('phone') !== phone) {
      tx.update(ref, { phone, phoneCountryCode: '+91', phoneKey: FieldValue.delete(), phoneVerified: false,
        isPhoneVerified: FieldValue.delete(), verifiedAt: FieldValue.delete() });
    }
    return { phone };
  });
}

export async function requestAccountDeletion(db: Firestore, uid: string, email: string, note: unknown) {
  if (!email) throw new MemberError(400, 'No email is linked. Contact support for help.');
  if (typeof note !== 'string' || note.length > 500) throw new MemberError(400, 'Use up to 500 characters for your note.');
  return db.runTransaction(async tx => {
    const ref = db.doc(`deletionRequests/${uid}`);
    const profile = db.doc(`profiles/${uid}`);
    const [existing, profileDoc] = await tx.getAll(ref, profile);
    if (existing.exists && existing.get('status') !== 'rejected') {
      if (existing.get('status') === 'requested' && profileDoc.get('isVisible') === true) {
        tx.update(profile, { isVisible: false });
      }
      return { status: existing.get('status') as string };
    }
    const name = profileDoc.get('name');
    tx.set(ref, { userId: uid, email, status: 'requested', source: 'android_account_settings',
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      ...(typeof name === 'string' && name ? { profileName: name.slice(0, 120) } : {}),
      ...(note.trim() ? { requestNote: note.trim() } : {}),
    });
    if (profileDoc.exists) tx.update(profile, { isVisible: false });
    return { status: 'requested' };
  });
}

export async function markChatRead(db: Firestore, uid: string, convId: string, messageId: string) {
  return db.runTransaction(async tx => {
    const ref = db.doc(`conversations/${convId}`);
    const [chat, message] = await tx.getAll(ref, ref.collection('messages').doc(messageId));
    const data = chat.data();
    if (!data || !Array.isArray(data.participants) || !data.participants.includes(uid)
        || !data.participants.every((p: unknown) => typeof p === 'string' && cohortAllows(p))) {
      throw new MemberError(404, 'Conversation unavailable.');
    }
    if (!message.exists || !data.unreadCounts?.[uid]) return { read: false };
    const isLatest = data.lastMessageId
      ? data.lastMessageId === messageId
      : data.lastMessage?.sentAt === message.get('createdAt') && data.lastMessage?.senderId === message.get('senderId');
    if (isLatest) tx.update(ref, `unreadCounts.${uid}`, 0);
    return { read: isLatest };
  });
}

const PROFILE_TEXT_FIELDS = [
    'name', 'gender', 'city', 'state', 'profession', 'education', 'religion',
    'height', 'bio', 'family', 'lookingFor',
    'activityStatus', 'maritalStatus', 'motherTongue', 'subcaste',
    'horoscopePreference', 'familyType', 'photoVisibility', 'creatingFor', 'country',
] as const;

function memberProfile(uid: string, data: DocumentData, maySeePhotos: boolean, viewer: string, variant: PhotoVariant = 'detail') {
  const photos = Array.isArray(data.photos) ? data.photos.slice(0, 4) : [];
  const visiblePhotos = maySeePhotos || data.photoVisibility !== 'on_introduction' ? photos : photos.slice(0, 1);
  const text = Object.fromEntries(PROFILE_TEXT_FIELDS.flatMap(key => typeof data[key] === 'string'
    ? [[key, data[key].slice(0, key === 'bio' ? 5000 : 1000)]] : []));
  const labels = Object.fromEntries(['traits', 'lifestyle', 'verifiedFields'].flatMap(key => Array.isArray(data[key])
    ? [[key, data[key].slice(0, 25).filter((item: unknown) => typeof item === 'string' && item.length <= 120)]] : []));
  const prompt = data.prompt;
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME ?? 'dxee0x4hf';
  return {
    ...text,
    ...labels,
    uid,
    age: profileAge(data.dob, data.age),
    createdAt: typeof data.createdAt === 'number' ? data.createdAt : 0,
    isPremium: data.isPremium === true,
    isConcierge: data.isConcierge === true,
    isVisible: data.isVisible === true,
    ...(typeof prompt?.question === 'string' && typeof prompt?.answer === 'string'
      ? { prompt: { question: prompt.question.slice(0, 300), answer: prompt.answer.slice(0, 1000) } } : {}),
    photos: visiblePhotos.flatMap((photo, slot) => {
      if (typeof photo !== 'string' || photo.length > 2048) return [];
      if (authenticatedPhotoPath(photo, uid)) {
        const url = photoGrantUrl({ viewer, owner: uid, slot, photo, variant });
        return url ? [url] : [];
      }
      if (stagingMediaEnabled()) return [];
      if (slot > 0 && data.photoVisibility === 'on_introduction') return [];
      return photo.startsWith(`https://res.cloudinary.com/${cloudName}/image/upload/`) ? [photo] : [];
    }),
  };
}

export async function readProfile(db: Firestore, uid: string, targetUid: string, authTime: number) {
  return db.runTransaction(async tx => {
    const data = await requirePair(db, tx, uid, targetUid, false, authTime);
    const requiresRelationship = data.isVisible !== true || data.photoVisibility === 'on_introduction';
    const accepted = requiresRelationship && (await Promise.all(
      relationshipQueries(db, uid, targetUid, ['accepted']).map(query => tx.get(query.limit(1))),
    )).some(result => !result.empty);
    if (data.isVisible !== true && !accepted) throw new MemberError(404, 'Member unavailable.');
    return { profile: memberProfile(targetUid, data, accepted, uid) };
  }, { readOnly: true });
}

export async function ownerPhotoGrant(db: Firestore, uid: string, photo: unknown) {
  if (typeof photo !== 'string') throw new MemberError(400, 'Choose an account photo.');
  const path = authenticatedPhotoPath(photo, uid);
  if (!path) throw new MemberError(404, 'Photo unavailable.');
  const asset = path.split('/').at(-1)!.slice(0, -4);
  const [receipt, profile] = await db.getAll(db.doc(`users/${uid}/photoReceipts/${asset}`), db.doc(`profiles/${uid}`));
  if (receipt.get('url') !== photo && (stagingMediaEnabled() || !profile.get('photos')?.includes(photo))) {
    throw new MemberError(404, 'Photo unavailable.');
  }
  const url = photoGrantUrl({ viewer: uid, owner: uid, slot: 0, photo });
  if (!url) throw new MemberError(503, 'Protected photo delivery is unavailable.');
  return { url };
}

export async function authorizeRestrictedPhoto(db: Firestore, grant: RestrictedPhotoGrant) {
  if (!cohortAllows(grant.owner) || !cohortAllows(grant.viewer)) throw new MemberError(404, 'Member unavailable.');   // test window: tester-to-tester only
  const authTime = Math.floor((grant.issuedAt ?? 0) / 1000);
  if (grant.viewer === grant.owner) {
    await requireMemberSession(db, grant.viewer, authTime);
    await ownerPhotoGrant(db, grant.owner, grant.photo);
    return;
  }
  const viewer = documentId(grant.viewer);
  const owner = documentId(grant.owner);
  // A page of cards fires many photo requests at once for the same viewer. Concurrent requests share one read of the
  // viewer's own documents (no stored result), and each request still evaluates its own session on that data.
  const [user, profile, deletion, lock] = await singleFlight(`viewer:${viewer}`, () => db.getAll(
    db.doc(`users/${viewer}`), db.doc(`profiles/${viewer}`),
    db.doc(`deletionRequests/${viewer}`), db.doc(`accountDeletionLocks/${viewer}`),
  ));
  assertSession(user.data(), deletion.data(), lock.exists, authTime);
  if (!accountComplete(user.data()) || !adultProfile(profile.data()) || deletionLocked(deletion.data())) {
    throw new MemberError(403, 'Member access is restricted. Check account and adult profile eligibility.');
  }
  return db.runTransaction(async tx => {
    const [peerUser, peerProfile, peerDeletion] = await tx.getAll(
      db.doc(`users/${owner}`), db.doc(`profiles/${owner}`), db.doc(`deletionRequests/${owner}`),
    );
    const blocks = await existingDocs(db, tx, 'blocks', [`${viewer}_${owner}`, `${owner}_${viewer}`]);
    const target = peerProfile.data();
    if (blocks.size || !accountAllowed(peerUser.data()) || deletionLocked(peerDeletion.data()) || !adultProfile(target)) {
      throw new MemberError(404, 'Member unavailable.');
    }
    if (!Array.isArray(target.photos) || target.photos[grant.slot] !== grant.photo) {
      throw new MemberError(404, 'Photo unavailable.');
    }
    if (target.isVisible === true && (grant.slot === 0 || target.photoVisibility !== 'on_introduction')) return;
    const relationships = await Promise.all(
      relationshipQueries(db, viewer, owner, ['accepted']).map(query => tx.get(query.limit(1))),
    );
    if (!relationships.some(result => !result.empty)) throw new MemberError(404, 'Photo unavailable.');
  }, { readOnly: true });
}

export async function readProfiles(db: Firestore, uid: string, input: unknown, authTime: number) {
  if (!Array.isArray(input) || input.length > 24) throw new MemberError(400, 'Choose up to 24 profiles.');
  const targets = [...new Set(input.map(documentId))].filter(target => target !== uid && cohortAllows(target));
  return db.runTransaction(async tx => {
    const [viewer, ownProfile, deletion, lock] = await tx.getAll(
      db.doc(`users/${uid}`), db.doc(`profiles/${uid}`), db.doc(`deletionRequests/${uid}`), db.doc(`accountDeletionLocks/${uid}`),
    );
    assertSession(viewer.data(), deletion.data(), lock.exists, authTime);
    if (!accountComplete(viewer.data()) || !adultProfile(ownProfile.data()) || deletionLocked(deletion.data())) {
      throw new MemberError(403, 'Member access is restricted. Check account and adult profile eligibility.');
    }
    if (!targets.length) return { profiles: [] };
    const [records, requests, blocks] = await Promise.all([
      tx.getAll(...targets.flatMap(target => [db.doc(`users/${target}`), db.doc(`profiles/${target}`)])),
      existingDocs(db, tx, 'deletionRequests', targets, ['status']),
      existingDocs(db, tx, 'blocks', targets.flatMap(target => [`${uid}_${target}`, `${target}_${uid}`])),
    ]);
    const profiles = await Promise.all(targets.map(async (target, index) => {
      const [user, profile] = records.slice(index * 2, index * 2 + 2);
      const data = profile.data();
      if (!adultProfile(data) || !accountAllowed(user.data()) || deletionLocked(requests.get(target))
          || blocks.has(`${uid}_${target}`) || blocks.has(`${target}_${uid}`)) return null;
      if (data.isVisible !== true) {
        const results = await Promise.all(relationshipQueries(db, uid, target, ['accepted']).map(query => tx.get(query.limit(1))));
        if (!results.some(result => !result.empty)) return null;
      }
      // Counterpart lists only render the primary photo. Gallery access is
      // checked and loaded separately when opening a profile.
      const projected = memberProfile(target, data, false, uid, 'card');
      return { ...projected, photos: projected.photos.slice(0, 1) };
    }));
    return { profiles: profiles.filter(profile => profile !== null) };
  }, { readOnly: true });
}

async function testerDiscoverDocs(db: Firestore, tx: Transaction, ids: string[], gender: string) {
  if (!ids.length) return [] as QueryDocumentSnapshot[];
  const snaps = await tx.getAll(...ids.map(id => db.doc(`profiles/${id}`)));
  return snaps.filter(snap => snap.exists && snap.get('isVisible') === true && snap.get('gender') === gender) as unknown as QueryDocumentSnapshot[];
}

export async function discoverMembers(db: Firestore, uid: string, cursor: unknown, size: number, authTime: number) {
  return db.runTransaction(async tx => {
    const [viewer, profile, deletion, lock] = await tx.getAll(
      db.doc(`users/${uid}`), db.doc(`profiles/${uid}`), db.doc(`deletionRequests/${uid}`), db.doc(`accountDeletionLocks/${uid}`),
    );
    assertSession(viewer.data(), deletion.data(), lock.exists, authTime);
    const user = viewer.data();
    if (!accountComplete(user) || !adultProfile(profile.data()) || deletionLocked(deletion.data())) {
      throw new MemberError(403, 'Member access is restricted. Check account and adult profile eligibility.');
    }
    const gender = user?.gender === 'male' ? 'female' : user?.gender === 'female' ? 'male' : null;
    if (!gender) return { profiles: [], cursor: null };
    let query = db.collection('profiles').where('isVisible', '==', true).where('gender', '==', gender)
      .where('createdAt', '>=', 0).where('createdAt', '<=', Number.MAX_SAFE_INTEGER)
      .orderBy('createdAt', 'desc').orderBy(FieldPath.documentId(), 'desc')
      .select(...PROFILE_TEXT_FIELDS, 'age', 'dob', 'createdAt', 'isVisible', 'isPremium', 'isConcierge',
        'photos', 'traits', 'lifestyle', 'verifiedFields', 'prompt', 'moderationStatus').limit(size);
    if (cursor !== null && cursor !== undefined) {
      const c = cursor as { id?: unknown; createdAt?: unknown };
      if (typeof c.createdAt !== 'number' || !Number.isFinite(c.createdAt)) throw new MemberError(400, 'Invalid cursor.');
      query = query.startAfter(c.createdAt, documentId(c.id));
    }
    const scope = cohortMembers();   // test window: read ONLY the other testers' profiles, never the genuine collection
    const docs = scope ? await testerDiscoverDocs(db, tx, scope.filter(id => id !== uid), gender) : (await tx.get(query)).docs;
    const candidates = docs.filter(doc => doc.id !== uid && adultProfile(doc.data())
      && !(Array.isArray(user?.hiddenProfileIds) && user.hiddenProfileIds.includes(doc.id)));
    const users = candidates.length ? await tx.getAll(...candidates.map(doc => db.doc(`users/${doc.id}`)), {
      fieldMask: ['disabled', 'banned', 'suspended', 'accountStatus', 'moderationStatus', 'deletionStatus'],
    }) : [];
    const [blocks, requests] = candidates.length ? await Promise.all([
      existingDocs(db, tx, 'blocks', candidates.flatMap(doc => [`${uid}_${doc.id}`, `${doc.id}_${uid}`])),
      existingDocs(db, tx, 'deletionRequests', candidates.map(doc => doc.id), ['status']),
    ]) : [new Map<string, DocumentData>(), new Map<string, DocumentData>()];
    const profiles = candidates.flatMap((doc, index) =>
      accountAllowed(users[index].data()) && !deletionPending(requests.get(doc.id))
        && !blocks.has(`${uid}_${doc.id}`) && !blocks.has(`${doc.id}_${uid}`)
        ? [memberProfile(doc.id, doc.data(), false, uid, 'card')] : [],
    );
    const last = docs.at(-1);
    return { profiles, cursor: !scope && docs.length === size && last ? { id: last.id, createdAt: last.get('createdAt') } : null };
  }, { readOnly: true });
}

async function urgentReport(db: Firestore, uid: string, target: string, note: unknown, category: keyof typeof URGENT_CATEGORIES) {
  const text = typeof note === 'string' && note.trim() ? note.trim() : URGENT_CATEGORIES[category];
  if (uid === target || text.length > 1000) throw new MemberError(400, 'Describe your concern in up to 1,000 characters.');
  const visibleProfiles = (await db.collection('profiles').where('isVisible', '==', true).count().get()).data().count;
  const result = await db.runTransaction(async tx => {
    const now = Date.now();
    const pairId = createHash('sha256').update(JSON.stringify([uid, target])).digest('hex');
    const base = db.doc(`reports/urgent_${category}_${pairId}`);
    const profileRef = db.doc(`profiles/${target}`);
    const quotaRef = db.doc(`users/${uid}/memberQuotas/urgentReports`);
    const [reporter, peer, profile, admin, previous, quotaDoc] = await tx.getAll(
      db.doc(`users/${uid}`), db.doc(`users/${target}`), profileRef, db.doc(`admins/${target}`), base, quotaRef,
    );
    const [history, active] = await Promise.all([
      tx.get(db.collection('reports').where('reporterId', '==', uid)),
      tx.get(db.collection('reports').where('restrictionState', '==', 'active')),
    ]);
    if (!accountAllowed(reporter.data()) || !peer.exists) throw new MemberError(404, 'Report unavailable.');
    // A report that is still waiting for review is never duplicated (retries are idempotent); after review a new complaint is a new report.
    if (previous.exists && previous.get('status') === 'pending') {
      tx.update(base, { repeatCount: (previous.get('repeatCount') ?? 0) + 1, lastRepeatAt: now });
      return { id: base.id, restricted: false, repeat: true, category };
    }
    const ref = previous.exists ? db.doc(`reports/urgent_${category}_${pairId}_${now}`) : base;
    // The daily counter never blocks a genuine complaint: past the restricting limit the report is still stored and alerted, but queued for a human.
    const windowOpen = quotaDoc.exists && now < (quotaDoc.get('startedAt') ?? 0) + DAY;
    const reportsToday = windowOpen ? quotaDoc.get('count') ?? 0 : 0;
    if (reportsToday >= URGENT_LIMITS.hardCapPerDay) throw new MemberError(429, 'Daily limit reached. Please email hello@thenairroot.com.');
    const mine = history.docs.map(d => d.data());
    const decision = decideRestriction({
      reporter: {
        restrictionsLast7d: mine.filter(r => r.autoRestricted === true && typeof r.createdAt === 'number' && r.createdAt > now - 7 * DAY).length,
        dismissedStrikes: mine.filter(r => r.urgentOutcome === 'dismissed').length,
        reportsToday,
      },
      target: { exists: profile.exists, isAdmin: admin.exists, alreadyHidden: profile.get('moderationStatus') === 'hidden' || profile.get('isVisible') === false },
      activeAutoRestrictions: active.size,
      visibleProfiles,
    });
    tx.set(quotaRef, { startedAt: windowOpen ? quotaDoc.get('startedAt') : now, count: reportsToday + 1 });
    tx.create(ref, {
      reporterId: uid, reportedUid: target, reason: category, reasonLabel: URGENT_CATEGORIES[category], additionalContext: text,
      alsoBlocked: false, status: 'pending', createdAt: now, urgent: true, category,
      autoRestricted: decision.restrict, restrictionState: decision.restrict ? 'active' : 'not_applied', guard: decision.reasons,
      evidence: { photos: Array.isArray(profile.get('photos')) ? profile.get('photos').slice(0, 6) : [], profileUpdatedAt: profile.get('updatedAt') ?? null },
    });
    if (decision.restrict) {
      tx.update(profileRef, {
        isVisible: false, moderationStatus: 'hidden', updatedAt: now,
        restriction: { kind: 'urgent_report', reportId: ref.id, category, at: now },
      });
    }
    tx.create(db.collection('adminAuditLogs').doc(), {
      action: decision.restrict ? 'URGENT_REPORT_RESTRICT' : 'URGENT_REPORT_QUEUED', actor: 'system', targetUid: target, reporterId: uid,
      reportId: ref.id, category, guard: decision.reasons, source: 'member_api_urgent_report', createdAt: FieldValue.serverTimestamp(),
    });
    return { id: ref.id, restricted: decision.restrict, repeat: false, category };
  });
  // Structured line picked up by a Cloud Logging alert (administrator notification). No report text or names are logged.
  console.error(JSON.stringify({ severity: 'ALERT', event: result.repeat ? 'urgent_report_repeat' : 'urgent_report', reportId: result.id, category: result.category, restricted: result.restricted }));
  return { id: result.id };
}

export async function reportMember(db: Firestore, uid: string, target: string, note: unknown, category?: unknown) {
  if (!cohortAllows(target)) throw new MemberError(404, 'Report unavailable.');   // a tester can never open a case against a genuine member
  if (category !== undefined) {
    if (!isUrgentCategory(category)) throw new MemberError(400, 'Choose a valid report category.');
    return urgentReport(db, uid, target, note, category);
  }
  if (uid === target || typeof note !== 'string' || !note.trim() || note.length > 1000) {
    throw new MemberError(400, 'Describe your concern in up to 1,000 characters.');
  }
  return db.runTransaction(async tx => {
    const pairId = createHash('sha256').update(JSON.stringify([uid, target])).digest('hex');
    const window = Math.floor(Date.now() / DAY);
    const ref = db.doc(`reports/member_${pairId}_${window}`);
    const [reporter, peer, previous] = await tx.getAll(db.doc(`users/${uid}`), db.doc(`users/${target}`), ref);
    if (!accountAllowed(reporter.data()) || !peer.exists) throw new MemberError(404, 'Report unavailable.');
    if (previous.exists) return { id: ref.id };
    const count = await quota(db, tx, uid, 'reports', 10, Date.now());
    count();
    tx.create(ref, { reporterId: uid, reportedUid: target, reason: 'other', reasonLabel: 'Member safety report',
      additionalContext: note.trim(), alsoBlocked: false, status: 'pending', createdAt: Date.now() });
    return { id: ref.id };
  });
}

export const DATA_REQUEST_TYPES = ['access', 'correction'] as const;

/** DPDP data-principal requests (copy of my data / correction). Manual fulfilment within 30 days; one open request per type. */
export async function requestMemberData(db: Firestore, uid: string, email: string, type: unknown, note: unknown) {
  if (typeof type !== 'string' || !(DATA_REQUEST_TYPES as readonly string[]).includes(type)) throw new MemberError(400, 'Choose a valid request type.');
  if (note !== undefined && (typeof note !== 'string' || note.length > 500)) throw new MemberError(400, 'Note is too long.');
  const result = await db.runTransaction(async tx => {
    const now = Date.now();
    const ref = db.doc(`dataRequests/${uid}_${type}`);
    const [account, previous] = await tx.getAll(db.doc(`users/${uid}`), ref);
    if (!accountAllowed(account.data())) throw new MemberError(404, 'Request unavailable.');
    if (previous.exists && previous.get('status') === 'open') return { id: ref.id, created: false };
    const charge = await quota(db, tx, uid, 'dataRequests', 3, now);
    charge();
    tx.set(ref, {
      uid, email, type, note: typeof note === 'string' ? note.trim() : '', status: 'open', createdAt: now,
      dueBy: now + 30 * DAY, requestCount: (previous.get('requestCount') ?? 0) + 1,
    });
    return { id: ref.id, created: true };
  });
  if (result.created) console.error(JSON.stringify({ severity: 'ALERT', event: 'data_request', requestId: result.id, type }));
  return { id: result.id };
}

export async function reservePhotoUpload(db: Firestore, uid: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid)) throw new MemberError(403, 'Photo uploads are restricted.');
  return db.runTransaction(async tx => {
    const [viewer, profile, deletion, lock] = await tx.getAll(
      db.doc(`users/${uid}`), db.doc(`profiles/${uid}`), db.doc(`deletionRequests/${uid}`), db.doc(`accountDeletionLocks/${uid}`),
    );
    if (!accountComplete(viewer.data()) || deletionPending(deletion.data()) || lock.exists
        || (profile.exists && !adultProfile(profile.data()))) {
      throw new MemberError(403, 'Photo uploads are restricted.');
    }
    const charge = await quota(db, tx, uid, 'photoUploads', 8, Date.now());
    charge();
    return `${memberMediaRoot()}/users/${uid}/photos/${randomUUID()}`;
  });
}
