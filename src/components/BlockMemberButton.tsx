'use client';

import { useRef, useState } from 'react';
import { arrayUnion, doc, runTransaction } from 'firebase/firestore';
import { auth, db } from '@/lib/firebase';

interface Props {
  memberId: string;
  conversationId?: string;
  onBlocked: () => void;
}

export function BlockMemberButton({ memberId, conversationId, onBlocked }: Props) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState(false);
  const inFlight = useRef(false);

  async function blockMember() {
    if (inFlight.current || !window.confirm('Block this member? You will no longer be able to view each other’s profiles or send messages.')) return;
    inFlight.current = true;
    setWorking(true);
    setError(false);
    try {
      await auth.authStateReady();
      const uid = auth.currentUser?.uid;
      if (!uid || uid === memberId) throw new Error('Invalid block.');
      const ref = doc(db, 'blocks', `${uid}_${memberId}`);
      await runTransaction(db, async transaction => {
        const existing = await transaction.get(ref);
        if (!existing.exists()) transaction.set(ref, {
          id: ref.id, blockerUid: uid, blockedUid: memberId, createdAt: Date.now(),
        });
        transaction.update(doc(db, 'users', uid), { blockedUids: arrayUnion(memberId) });
        if (conversationId) transaction.update(doc(db, 'conversations', conversationId), {
          status: 'archived', updatedAt: Date.now(),
        });
      });
      onBlocked();
    } catch {
      setError(true);
    } finally {
      inFlight.current = false;
      setWorking(false);
    }
  }

  return (
    <div>
      <button type="button" disabled={working} onClick={blockMember} className="text-xs font-medium text-maroon underline disabled:opacity-50">
        {working ? 'Blocking…' : 'Block member'}
      </button>
      {error && <p className="mt-1 text-xs text-red-700" role="alert">Could not block this member. Please try again.</p>}
    </div>
  );
}
