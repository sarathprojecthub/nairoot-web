import { FieldValue, type Transaction, type Firestore } from 'firebase-admin/firestore';

export interface EvidenceActor {
  uid: string;
  authTime: number;
}

export async function operatorPermissions(db: Firestore, tx: Transaction, actor: EvidenceActor) {
  const [role, account, deletion, lock] = await tx.getAll(db.doc(`admins/${actor.uid}`),
    db.doc(`users/${actor.uid}`), db.doc(`deletionRequests/${actor.uid}`), db.doc(`accountDeletionLocks/${actor.uid}`));
  const data = account.data();
  const suspended = data?.disabled || data?.banned || data?.suspended
    || ['disabled', 'banned', 'suspended', 'deleted'].includes(data?.accountStatus)
    || ['banned', 'suspended'].includes(data?.moderationStatus)
    || ['processing', 'completed'].includes(data?.deletionStatus);
  const active = role.get('active') === true && !suspended && !lock.exists
    && !['processing', 'completed'].includes(deletion.get('status'))
    && actor.authTime >= Math.max(role.get('minAuthTime') ?? 0, data?.minAuthTime ?? 0);
  return (permission: string) => active &&
    (role.get('role') === 'super_admin' || role.get(`permissions.${permission}`) === true);
}

export async function assignedEvidence(db: Firestore, tx: Transaction, actor: EvidenceActor, caseId: string, permission: string) {
  const allowed = await operatorPermissions(db, tx, actor);
  if (!allowed('viewReports') || !allowed(permission)) return null;
  const [assignment, report] = await tx.getAll(db.doc(`moderationCaseAssignments/${caseId}`), db.doc(`reports/${caseId}`));
  if (assignment.get('assignedUid') !== actor.uid || assignment.get('active') !== true
      || typeof assignment.get('expiresAt') !== 'number' || assignment.get('expiresAt') <= Date.now()
      || !['pending', 'under_review'].includes(report.get('status'))) return null;
  return { assignment, report };
}

export function auditEvidence(db: Firestore, tx: Transaction, actor: EvidenceActor, action: string, caseId: string, targetUid: string) {
  tx.create(db.collection('adminAuditLogs').doc(), {
    adminUid: actor.uid, action, caseId, targetUid, source: 'trusted_admin_api',
    createdAt: FieldValue.serverTimestamp(),
  });
}
