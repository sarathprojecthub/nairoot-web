// Human review of an urgent report: dismiss it as unfounded (restores the temporarily hidden profile) or uphold it (profile stays hidden for
// further action with the existing admin tools). Never bans, suspends or deletes anything by itself. Every review is audit-logged.
import { FieldValue, type Firestore } from 'firebase-admin/firestore';

export class ReviewError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function reviewUrgentReport(
  db: Firestore,
  actor: { uid: string; authTime: number },
  reportId: string,
  decision: unknown,
  note: unknown,
) {
  if (decision !== 'dismissed' && decision !== 'upheld') throw new ReviewError(400, 'Choose dismissed or upheld.');
  if (typeof note !== 'string' || !note.trim() || note.length > 500) throw new ReviewError(400, 'Enter a review note up to 500 characters.');
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(reportId)) throw new ReviewError(400, 'Invalid report.');
  return db.runTransaction(async tx => {
    const reportRef = db.doc(`reports/${reportId}`);
    const [operator, report] = await tx.getAll(db.doc(`admins/${actor.uid}`), reportRef);
    if (operator.get('active') !== true || actor.authTime < (operator.get('minAuthTime') ?? 0)
        || (operator.get('role') !== 'super_admin' && operator.get('permissions.manageProfiles') !== true)) throw new ReviewError(403, 'You cannot review reports.');
    if (!report.exists || report.get('urgent') !== true) throw new ReviewError(404, 'Report not found.');
    if (report.get('status') !== 'pending') throw new ReviewError(409, 'This report was already reviewed.');
    const target = String(report.get('reportedUid'));
    const profileRef = db.doc(`profiles/${target}`);
    const [profile, deletion, others] = await Promise.all([
      tx.get(profileRef), tx.get(db.doc(`deletionRequests/${target}`)),
      tx.get(db.collection('reports').where('reportedUid', '==', target)),
    ]);
    const wasActive = report.get('restrictionState') === 'active';
    const otherActive = others.docs.some(d => d.id !== reportId && d.get('restrictionState') === 'active');
    let restored = false;
    if (wasActive && decision === 'dismissed' && !otherActive && profile.exists
        && profile.get('restriction')?.kind === 'urgent_report' && profile.get('moderationStatus') === 'hidden'
        && !['requested', 'verifying', 'processing', 'completed'].includes(deletion.get('status'))) {
      tx.update(profileRef, { moderationStatus: 'visible', isVisible: true, updatedAt: Date.now(), restriction: FieldValue.delete() });
      restored = true;
    }
    tx.update(reportRef, {
      status: 'reviewed', urgentOutcome: decision, reviewedAt: Date.now(), reviewedBy: actor.uid, reviewNote: note.trim(),
      ...(wasActive ? { restrictionState: decision === 'dismissed' ? 'restored' : 'upheld' } : {}),
    });
    tx.create(db.collection('adminAuditLogs').doc(), {
      action: 'URGENT_REPORT_REVIEW', adminUid: actor.uid, targetUid: target, reportId, decision, restored, reason: note.trim(),
      source: 'trusted_admin_api', createdAt: FieldValue.serverTimestamp(),
    });
    return { decision, restored };
  });
}
