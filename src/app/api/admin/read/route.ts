import { adminFirestore } from '@/lib/server/firebaseAdmin';
import { addressGate } from '@/lib/server/rateLimit';
import { requesterFor } from '@/lib/server/adminAuthorization';
import { assignedEvidence, auditEvidence, operatorPermissions } from '@/lib/server/adminEvidence';
import { authenticatedPhotoPath, photoGrantUrl } from '@/lib/server/restrictedPhotoToken';
import { readLimitedBody } from '@/lib/server/readLimitedBody';

export const runtime = 'nodejs';

const scopes = {
  users: ['viewUsers', ['isOnboarded', 'createdAt', 'accountStatus']],
  profiles: ['viewProfiles', ['name', 'age', 'gender', 'city', 'state', 'profession', 'education', 'bio',
    'isVisible', 'moderationStatus', 'createdAt', 'updatedAt', 'profileQuality', 'completed']],
  introductions: ['viewConversations', ['senderId', 'recipientId', 'status', 'conversationId', 'sentAt', 'expiresAt', 'createdAt']],
  conversations: ['viewConversations', ['participants', 'status', 'createdAt', 'updatedAt', 'introductionId']],
} as const;
type Scope = keyof typeof scopes;
const identifier = /^[A-Za-z0-9_-]{1,128}$/;
function validId(value: unknown): value is string {
  return typeof value === 'string' && identifier.test(value);
}
function response(data: unknown, status: number) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}
function project(snapshot: FirebaseFirestore.DocumentSnapshot, fields: readonly string[]) {
  return { id: snapshot.id, data: Object.fromEntries(fields.flatMap(key => {
    const value = snapshot.get(key);
    return value === undefined ? [] : [[key, value]];
  })) };
}

export async function POST(request: Request) {
  const limited = addressGate(request, 'admin');
  if (limited) return limited;
  const decoded = await requesterFor(request);
  if (!decoded) return response({ error: 'Sign in to continue.' }, 401);
  let input;
  try {
    input = JSON.parse(new TextDecoder().decode(await readLimitedBody(request, 4096)));
  } catch {
    return response({ error: 'Invalid review request.' }, 400);
  }
  const actor = { uid: decoded.uid, authTime: decoded.auth_time };
  const db = adminFirestore();
  try {
    const result = await db.runTransaction(async tx => {
      if (input?.kind === 'photo' || input?.kind === 'messages') {
        const { caseId } = input;
        if (!validId(caseId)) return null;
        const evidence = await assignedEvidence(db, tx, actor, caseId, input.kind === 'photo' ? 'manageProfiles' : 'viewMessages');
        if (!evidence) return null;
        const { assignment, report } = evidence;
        const owner = report.get('reportedUid') ?? report.get('targetUid');
        if (!validId(owner) || assignment.get('targetUid') !== owner) return null;
        if (input.kind === 'messages') {
          const conversationId = assignment.get('conversationId');
          const reportedConversation = report.get('conversationId');
          if (!validId(conversationId) || (reportedConversation && reportedConversation !== conversationId)
              || (input.id && input.id !== conversationId)) return null;
          const conversation = db.doc(`conversations/${conversationId}`);
          const chat = await tx.get(conversation);
          if (!chat.get('participants')?.includes(owner)) return null;
          const messages = await tx.get(conversation.collection('messages').orderBy('createdAt', 'desc').limit(100));
          auditEvidence(db, tx, actor, 'READ_CASE_MESSAGES', caseId, owner);
          return messages.docs.map(item => project(item, ['createdAt', 'senderId', 'text', 'deleted'])).reverse();
        }
        const profile = await tx.get(db.doc(`profiles/${owner}`));
        const slot = input.slot;
        if (!Number.isInteger(slot) || slot < 0 || slot > 3) return null;
        const photo = profile.get('photos')?.[slot];
        if (typeof photo !== 'string' || !authenticatedPhotoPath(photo, owner)) return null;
        const url = photoGrantUrl({ viewer: actor.uid, owner, slot, photo, caseId, operatorAuthTime: actor.authTime });
        if (!url) return null;
        auditEvidence(db, tx, actor, 'ISSUE_CASE_PHOTO', caseId, owner);
        return { url };
      }
      if (input?.kind === 'count') {
        const name = input.collection;
        if (!['users', 'profiles', 'introductions', 'conversations', 'premiumWaitlist', 'reports', 'messages'].includes(name)
            || !(await operatorPermissions(db, tx, actor))('viewDashboard')) return null;
        const query = name === 'messages' ? db.collectionGroup(name) : db.collection(name);
        return (await tx.get(query.count())).data().count;
      }
      if (typeof input?.kind !== 'string' || !Object.hasOwn(scopes, input.kind)) return null;
      const scope = input.kind as Scope;
      const [permission, fields] = scopes[scope];
      if (!(await operatorPermissions(db, tx, actor))(permission)) return null;
      const collection = db.collection(scope);
      if (input.id !== undefined) {
        if (!validId(input.id)) return null;
        const record = await tx.get(collection.doc(input.id));
        return record.exists ? [project(record, fields)] : [];
      }
      const pageLimit = Number.isInteger(input.limit) ? Math.min(200, Math.max(1, input.limit)) : 50;
      let query = collection.limit(pageLimit);
      if (scope === 'conversations' && validId(input.member)) query = query.where('participants', 'array-contains', input.member);
      if (scope === 'introductions' && validId(input.member) && ['senderId', 'recipientId'].includes(input.direction)) {
        query = query.where(input.direction, '==', input.member);
      }
      return (await tx.get(query)).docs.map(doc => project(doc, fields));
    });
    return result === null ? response({ error: 'Review access is unavailable.' }, 403) : response({ data: result }, 200);
  } catch {
    return response({ error: 'Review service is temporarily unavailable.' }, 503);
  }
}
