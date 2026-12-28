'use client';

import { useEffect, useState } from 'react';
import { useUid } from './useUid';
import { subscribeConversations } from '@/lib/chat';
import { useCounterpartProfiles } from './useCounterpartProfiles';
import type { Conversation, Profile } from '@/lib/types';
import type { MemberConversationProfileStatus } from '@/lib/memberConversationVisibility';

export interface ConversationItem {
  conversation: Conversation;
  other: Profile | null;
  otherUid: string;
  unread: number;
  profileStatus: MemberConversationProfileStatus;
}

export function useConversations() {
  const uid = useUid();
  const [snapshot, setSnapshot] = useState<{ uid: string; conversations: Conversation[] } | null>(null);
  useEffect(() => {
    if (!uid) return;
    let active = true;
    const stop = subscribeConversations(uid, conversations => {
      if (active) setSnapshot({ uid, conversations });
    }, () => {
      if (active) setSnapshot({ uid, conversations: [] });
    });
    return () => { active = false; stop(); };
  }, [uid]);
  const conversations = snapshot?.uid === uid ? snapshot?.conversations ?? [] : [];
  const loading = !!uid && snapshot?.uid !== uid;
  const profiles = useCounterpartProfiles(uid, conversations.map(chat => chat.participants.find(id => id !== uid) ?? ''));

  const items: ConversationItem[] = conversations.map((c) => {
    const otherUid = c.participants.find((p) => p !== uid) ?? '';
    return {
      conversation: c,
      other: profiles[otherUid] ?? null,
      otherUid,
      unread: uid ? c.unreadCounts?.[uid] ?? 0 : 0,
      profileStatus: otherUid === 'deleted-member' ? 'unavailable'
        : otherUid in profiles ? (profiles[otherUid] ? 'loaded' : 'unavailable') : 'loading',
    };
  });

  return { items, loading, uid };
}
