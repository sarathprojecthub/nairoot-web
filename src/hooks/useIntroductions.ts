'use client';

import { useEffect, useState } from 'react';
import { useUid } from './useUid';
import { subscribeReceived, subscribeSent, type Introduction } from '@/lib/introductions';
import { filterMemberVisibleIntroductions } from '@/lib/memberIntroductionVisibility';
import { useCounterpartProfiles } from './useCounterpartProfiles';
import type { Profile } from '@/lib/types';

// 'loading' = not yet resolved (genuinely in flight or awaiting retry after a
// transient error); 'unavailable' = terminal — the profile document doesn't
// exist or is permission-denied (admin-hidden); 'loaded' = resolved successfully.
export type ProfileStatus = 'loading' | 'loaded' | 'unavailable';

export interface IntroItem {
  intro: Introduction;
  profile: Profile | null; // the OTHER party; null when unresolved or unavailable
  profileStatus: ProfileStatus;
}

// Mirrors Android introductionStore: four realtime listeners — received/sent ×
// pending/accepted — joined with the counterpart's profile.
export function useIntroductions() {
  const uid = useUid();
  const [state, setState] = useState<{ uid: string; feeds: Record<string, Introduction[]> } | null>(null);
  useEffect(() => {
    if (!uid) return;
    let active = true;
    const update = (name: string) => (intros: Introduction[]) => {
      if (active) setState(previous => ({
        uid, feeds: { ...(previous?.uid === uid ? previous.feeds : {}), [name]: intros },
      }));
    };
    const stops = [
      subscribeReceived(uid, 'pending', update('recvPending')),
      subscribeReceived(uid, 'accepted', update('recvAccepted')),
      subscribeSent(uid, 'pending', update('sentPending')),
      subscribeSent(uid, 'accepted', update('sentAccepted')),
    ];
    return () => { active = false; stops.forEach(stop => stop()); };
  }, [uid]);
  const feeds = state?.uid === uid ? state.feeds : {};
  const { recvPending = [], recvAccepted = [], sentPending = [], sentAccepted = [] } = feeds;
  const profiles = useCounterpartProfiles(uid, [
    ...recvPending.map(intro => intro.senderId), ...recvAccepted.map(intro => intro.senderId),
    ...sentPending.map(intro => intro.recipientId), ...sentAccepted.map(intro => intro.recipientId),
  ]);

  const resolveStatus = (id: string): ProfileStatus => {
    if (id === 'deleted-member') return 'unavailable';
    if (!(id in profiles)) return 'loading';
    return profiles[id] ? 'loaded' : 'unavailable';
  };

  const receivedAll: IntroItem[] = [...recvPending, ...recvAccepted].map((intro) => ({
    intro,
    profile: profiles[intro.senderId] ?? null,
    profileStatus: resolveStatus(intro.senderId),
  }));
  const sentAll: IntroItem[] = [...sentPending, ...sentAccepted].map((intro) => ({
    intro,
    profile: profiles[intro.recipientId] ?? null,
    profileStatus: resolveStatus(intro.recipientId),
  }));
  const received = filterMemberVisibleIntroductions(receivedAll);
  const sent = filterMemberVisibleIntroductions(sentAll);
  const loading = !!uid && Object.keys(feeds).length < 4;

  return { received, sent, loading };
}
