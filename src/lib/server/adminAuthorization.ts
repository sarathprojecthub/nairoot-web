import { adminAuth, adminFirestore } from './firebaseAdmin';
import { parseBearerToken } from './adminAccountService';

export async function verifyOperatorToken(token: string) {
  const decoded = await adminAuth().verifyIdToken(token, true);
  const firestore = adminFirestore();
  const [role, account, deletion, lock] = await firestore.getAll(
    firestore.doc(`admins/${decoded.uid}`), firestore.doc(`users/${decoded.uid}`),
    firestore.doc(`deletionRequests/${decoded.uid}`), firestore.doc(`accountDeletionLocks/${decoded.uid}`),
  );
  if (lock.exists || ['processing', 'completed'].includes(deletion.get('status'))
      || ['suspended', 'banned'].includes(account.get('moderationStatus'))
      || decoded.auth_time < (role.get('minAuthTime') ?? 0)
      || decoded.auth_time < (account.get('minAuthTime') ?? 0)
      || account.get('disabled') || account.get('banned') || account.get('suspended')
      || ['disabled', 'banned', 'suspended', 'deleted'].includes(account.get('accountStatus'))
      || ['processing', 'completed'].includes(account.get('deletionStatus'))) {
    throw new Error('Operator session is no longer authorized.');
  }
  return decoded;
}

export async function requesterFor(request: Request) {
  const token = parseBearerToken(request.headers.get('authorization'));
  return token ? verifyOperatorToken(token).catch(() => null) : null;
}
