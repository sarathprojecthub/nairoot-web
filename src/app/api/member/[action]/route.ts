import { adminAuth, adminFirestore } from '@/lib/server/firebaseAdmin';
import {
  acceptIntroduction, completeAdultProfile, createIntroduction, declineIntroduction, discoverMembers, documentId, MemberError, markChatRead, ownerPhotoGrant, readProfile, readProfiles, reportMember, requestMemberData, requestAccountDeletion, requireMemberSession, sendMessage, updateContactPhone,
} from '@/lib/server/memberSafety';
import { uploadPhoto } from '@/lib/server/memberPhoto';
import { testWindowAllows } from '@/lib/server/testWindow';
import { inCohort, windowCohort } from '@/lib/server/testCohort';
import { recordAppVersion } from '@/lib/server/appVersion';
import { readLimitedBody } from '@/lib/server/readLimitedBody';
import { isMemberAction, VERIFIED_EMAIL_ACTIONS } from '@/lib/memberApiContract';
import { preflight, withCors } from '@/lib/server/cors';
import { clientAddress, rateLimitConfig, sharedBuckets, tooManyRequests } from '@/lib/server/rateLimit';

export const runtime = 'nodejs';

function reply(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

async function handle(request: Request, context: RouteContext<'/api/member/[action]'>) {
  const limits = rateLimitConfig();
  const address = 'ip:' + clientAddress(request);
  // Cheapest check first: no credential work, network call or database read happens for an address that is over its rate.
  if (limits.enabled) {
    const gate = sharedBuckets.take(address, limits.ip);
    if (!gate.ok) return tooManyRequests(gate.retryAfterSec);
  }
  const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) {
    if (limits.enabled) sharedBuckets.charge(address, limits.ip, limits.authFailureCost);
    return reply({ error: 'Authentication required.' }, 401);
  }
  try {
    const auth = adminAuth();
    const decoded = await auth.verifyIdToken(token, true).catch(() => null);
    if (!decoded) {
      if (limits.enabled) sharedBuckets.charge(address, limits.ip, limits.authFailureCost);
      return reply({ error: 'Authentication required.' }, 401);
    }
    if (!testWindowAllows(decoded)) return reply({ error: 'This service is in a private testing window.' }, 403);
    // Test window: the tester may only reach other testers. The cohort is resolved from Auth; if that fails the request fails closed (503 below).
    const found = await windowCohort(auth);
    const cohort = found ? new Set([...found, decoded.uid]) : null;
    return await inCohort(cohort, async () => {
      const uid = documentId(decoded.uid);
      const { action } = await context.params;
      if (limits.enabled) {
        const member = action === 'photo'
          ? sharedBuckets.take('upload:' + uid, limits.upload)
          : sharedBuckets.take('api:' + uid, limits.api);
        if (!member.ok) return tooManyRequests(member.retryAfterSec);
      }
      const db = adminFirestore();
      // Discover, profile and batch reads fold the same session check into their own transaction (fewer reads).
      if (!['discover', 'profile', 'profiles'].includes(action)) await requireMemberSession(db, uid, decoded.auth_time, action === 'delete-account');
      if (!['discover', 'profile', 'profiles'].includes(action)) await recordAppVersion(db, uid, request.headers.get('x-nairroot-app'));
      if (action === 'photo') return reply(await uploadPhoto(db, uid, request));
      if (!isMemberAction(action)) {
        return reply({ error: 'Unknown operation.' }, 404);
      }
      const bytes = await readLimitedBody(request, 8192);
      let input;
      try {
        input = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        throw new MemberError(400, 'Invalid request.');
      }
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new MemberError(400, 'Invalid request.');
      }
      if (action === 'discover') { const result = await discoverMembers(db, uid, input.cursor, input.size === 24 ? 24 : 20, decoded.auth_time); await recordAppVersion(db, uid, request.headers.get('x-nairroot-app')); return reply(result); }
      if (action === 'profiles') { const result = await readProfiles(db, uid, input.uids, decoded.auth_time); await recordAppVersion(db, uid, request.headers.get('x-nairroot-app')); return reply(result); }
      if (action === 'profile') { const result = await readProfile(db, uid, documentId(input.uid), decoded.auth_time); await recordAppVersion(db, uid, request.headers.get('x-nairroot-app')); return reply(result); }
      if (action === 'owner-photo') return reply(await ownerPhotoGrant(db, uid, input.photo));
      if (action === 'adult-profile') return reply(await completeAdultProfile(db, uid, input.dob));
      if (action === 'report') return reply(await reportMember(db, uid, documentId(input.uid), input.note, input.category));
      if (action === 'data-request') return reply(await requestMemberData(db, uid, decoded.email ?? '', input.type, input.note));
      if (action === 'contact') return reply(await updateContactPhone(db, uid, input.phone));
      if (action === 'delete-account') return reply(await requestAccountDeletion(db, uid, decoded.email ?? '', input.note));
      if (action === 'read') return reply(await markChatRead(db, uid, documentId(input.convId), documentId(input.messageId)));
      if (action === 'decline') return reply(await declineIntroduction(db, uid, documentId(input.introId)));
      if (VERIFIED_EMAIL_ACTIONS.has(action) && decoded.email_verified !== true) {
        // A legacy account has no email at all: point to the upgrade instead of an email that does not exist.
        return reply({ error: decoded.email ? 'Verify your email to continue.' : 'Add an email to your account to continue: open Profile → Account → Secure your account.' }, 403);
      }
      if (action === 'introduce') return reply(await createIntroduction(db, uid, documentId(input.recipientId), input.note));
      if (action === 'accept') return reply(await acceptIntroduction(db, uid, documentId(input.introId)));
      if (action === 'message') return reply(await sendMessage(db, uid, documentId(input.convId), documentId(input.messageId), input.text));
      return reply({ error: 'Unknown operation.' }, 404);
    });
  } catch (error) {
    if (error instanceof MemberError) return reply({ error: error.message }, error.status);
    console.error('Member API request failed', (error as { code?: unknown }).code);
    return reply({ error: 'Service temporarily unavailable.' }, 503);
  }
}

export async function POST(request: Request, context: RouteContext<'/api/member/[action]'>) {
  return withCors(await handle(request, context), request);
}

// The website calls this API from another origin (Vercel to Cloud Run). Only origins in MEMBER_API_ALLOWED_ORIGINS pass the preflight.
export async function OPTIONS(request: Request) {
  return preflight(request);
}
