import { FieldValue } from 'firebase-admin/firestore';
import { addressGate } from '@/lib/server/rateLimit';
import { requesterFor } from '@/lib/server/adminAuthorization';
import { adminAuth, adminFirestore } from '@/lib/server/firebaseAdmin';
import { readLimitedBody } from '@/lib/server/readLimitedBody';

export const runtime = 'nodejs';

function reply(error: string | null, status: number) {
  return Response.json(error ? { error } : { ok: true }, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(request: Request, context: { params: Promise<{ uid: string }> }) {
  const limited = addressGate(request, 'admin');
  if (limited) return limited;
  const actor = await requesterFor(request);
  if (!actor) return reply('Sign in again to continue.', 401);

  const { uid } = await context.params;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid) || uid === actor.uid) return reply('Choose another valid member.', 400);

  let body;
  try {
    body = JSON.parse(new TextDecoder().decode(await readLimitedBody(request, 2048)));
  } catch {
    return reply('Enter a valid account action.', 400);
  }
  const action = body?.action;
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
  // Optional review outcome for urgent reports when restoring: 'dismissed' (false report, counts as a strike) or 'upheld'.
  const outcome = ['upheld', 'dismissed'].includes(body?.outcome) ? body.outcome as 'upheld' | 'dismissed' : null;
  if (!['suspend', 'restore', 'hide', 'unhide', 'review'].includes(action) || !reason || reason.length > 500) {
    return reply('Choose an action and enter a reason up to 500 characters.', 400);
  }

  const sessionAction = action === 'suspend' || action === 'restore';
  const db = adminFirestore();
  try {
    const status = await db.runTransaction(async tx => {
      const role = db.doc(`admins/${actor.uid}`);
      const account = db.doc(`users/${uid}`);
      const profile = db.doc(`profiles/${uid}`);
      const [operator, targetRole, before, currentProfile, deletion] = await tx.getAll(
        role, db.doc(`admins/${uid}`), account, profile, db.doc(`deletionRequests/${uid}`),
      );
      if (operator.get('active') !== true || actor.auth_time < (operator.get('minAuthTime') ?? 0)
          || (operator.get('role') !== 'super_admin'
              && operator.get(`permissions.${sessionAction ? 'manageAccountAccess' : 'manageProfiles'}`) !== true)) return 403;
      if (!before.exists || targetRole.exists || (!sessionAction && !currentProfile.exists)) return 404;
      if (['processing', 'completed'].includes(deletion.get('status'))
          || ['processing', 'completed'].includes(before.get('deletionStatus'))) return 409;

      if (sessionAction) {
        const previous = before.get('accountStatus');
        if (!['active', 'suspended', undefined].includes(previous) || before.get('banned') || before.get('disabled')
            || (action === 'restore' && previous !== 'suspended')) return 409;
        tx.update(account, {
          accountStatus: action === 'suspend' ? 'suspended' : 'active',
          suspended: action === 'suspend',
          minAuthTime: Math.max(before.get('minAuthTime') ?? 0, Math.floor(Date.now() / 1000) + 1),
        });
      } else {
        if (action === 'unhide' && ['requested', 'verifying'].includes(deletion.get('status'))) return 409;
        tx.update(profile, {
          moderationStatus: action === 'hide' ? 'hidden' : action === 'unhide' ? 'visible' : 'under_review',
          updatedAt: Date.now(),
          ...(action === 'review' ? {} : { isVisible: action === 'unhide' }),
          ...(action === 'unhide' ? { restriction: FieldValue.delete() } : {}),
        });
      }

      tx.create(db.collection('adminAuditLogs').doc(), {
        action: action.toUpperCase(), adminUid: actor.uid, targetUid: uid, reason,
        source: 'trusted_admin_api', createdAt: FieldValue.serverTimestamp(),
      });
      return 200;
    });
    if (status !== 200) return reply('You cannot apply this action to this account.', status);
    if (action === 'unhide') {
      // Close the temporary urgent-report restriction(s) on this member and record the reviewer's outcome (best effort; the restore already succeeded).
      const open = await db.collection('reports').where('reportedUid', '==', uid).get().catch(() => null);
      const batch = db.batch();
      for (const doc of open?.docs ?? []) {
        if (doc.get('restrictionState') !== 'active') continue;
        batch.update(doc.ref, { restrictionState: 'restored', reviewedAt: Date.now(), reviewedBy: actor.uid, status: 'reviewed', ...(outcome ? { urgentOutcome: outcome } : {}) });
      }
      await batch.commit().catch(() => console.error('Urgent report closure failed'));
    }
    if (action === 'suspend') {
      // The account gate and auth-time floor already reject old sessions across both clients.
      // Do not automatically re-enable disabled Firebase Auth accounts on restore.
      await adminAuth().revokeRefreshTokens(uid).catch(() => console.error('Admin refresh-token revocation failed'));
    }
    return reply(null, 200);
  } catch {
    return reply('Could not apply this action. Please try again.', 503);
  }
}
