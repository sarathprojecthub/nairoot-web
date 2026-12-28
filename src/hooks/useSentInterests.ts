'use client';

import { useEffect, useState } from 'react';
import { useUid } from './useUid';
import { subscribeSentInterests } from '@/lib/introductions';

// Subscribes to the current user's pending sent introductions and exposes them
// as a Set of recipientIds. `ready` flips true after the first snapshot so the
// UI can avoid flashing "Send Interest" on an already-actioned profile.
export function useSentInterests() {
  const uid = useUid();
  const [snapshot, setSnapshot] = useState<{ uid: string; sentTo: Set<string> } | null>(null);

  useEffect(() => {
    if (!uid) return;
    let active = true;
    const unsubscribe = subscribeSentInterests(uid, recipientIds => {
      if (active) setSnapshot({ uid, sentTo: new Set(recipientIds) });
    });
    return () => { active = false; unsubscribe(); };
  }, [uid]);

  const current = snapshot?.uid === uid ? snapshot : null;
  return { sentTo: current?.sentTo ?? new Set<string>(), ready: !!current };
}
