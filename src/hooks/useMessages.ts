'use client';

import { useEffect, useRef, useState } from 'react';
import { fetchOlderMessages, subscribeMessages, markConversationRead } from '@/lib/chat';
import { liveWindowChanged, mergeMessages, MESSAGE_PAGE_SIZE } from '@/lib/messagePagination';
import type { Message } from '@/lib/types';

interface Snapshot {
  key: string;
  messages: Message[];
  error: string | null;
  hasOlder: boolean;
  loadingOlder: boolean;
  historyError: boolean;
}

export function useMessages(convId: string | undefined, uid: string | null) {
  const key = convId && uid ? `${uid}/${convId}` : null;
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [attempt, setAttempt] = useState(0);
  const version = useRef(0);
  const pagination = useRef<symbol | null>(null);

  useEffect(() => {
    if (!convId || !key) return;
    let active = true;
    let live: Message[] = [];
    let initialized = false;
    let acknowledged: string | undefined;
    const failed = (error: string) => {
      if (!active) return;
      version.current++;
      pagination.current = null;
      setSnapshot({ key, error, messages: [], hasOlder: false, loadingOlder: false, historyError: false });
    };
    const timer = setTimeout(() => failed('Could not reach the conversation.'), 12_000);
    const stop = subscribeMessages(convId, messages => {
      if (!active) return;
      clearTimeout(timer);
      const reset = !initialized || liveWindowChanged(live, messages);
      if (reset) {
        version.current++;
        pagination.current = null;
      }
      live = messages;
      initialized = true;
      setSnapshot(previous => {
        const keep = !reset && previous?.key === key ? previous : null;
        return {
          key, messages: mergeMessages(keep?.messages ?? [], messages), error: null,
          hasOlder: keep?.hasOlder ?? messages.length === MESSAGE_PAGE_SIZE,
          loadingOlder: keep?.loadingOlder ?? false, historyError: keep?.historyError ?? false,
        };
      });
      const last = messages.at(-1);
      if (last && last.id !== acknowledged) {
        acknowledged = last.id;
        void markConversationRead(convId, last.id).catch(() => {
          if (acknowledged === last.id) acknowledged = undefined;
        });
      }
    }, () => { clearTimeout(timer); failed('Could not load messages.'); });
    const invalidate = () => { version.current++; pagination.current = null; };
    return () => { active = false; invalidate(); clearTimeout(timer); stop(); };
  }, [convId, key, uid, attempt]);

  const current = snapshot?.key === key ? snapshot : null;

  async function loadOlder() {
    const cursor = current?.messages[0];
    if (!convId || !key || !cursor || !current.hasOlder || pagination.current) return;
    const request = Symbol();
    pagination.current = request;
    const start = version.current;
    setSnapshot({ ...current, loadingOlder: true, historyError: false });
    try {
      const page = await fetchOlderMessages(convId, cursor);
      if (start !== version.current) return;
      setSnapshot(previous => previous?.key === key ? {
        ...previous, messages: mergeMessages(page, previous.messages),
        hasOlder: page.length === MESSAGE_PAGE_SIZE, loadingOlder: false,
      } : previous);
    } catch {
      if (start === version.current) setSnapshot(previous => previous?.key === key ? {
        ...previous, historyError: true, loadingOlder: false,
      } : previous);
    } finally {
      if (pagination.current === request) pagination.current = null;
    }
  }

  return {
    messages: current?.messages ?? [], loading: !!key && !current, error: current?.error ?? null,
    hasOlder: current?.hasOlder ?? false, loadingOlder: current?.loadingOlder ?? false,
    historyError: current?.historyError ?? false, loadOlder,
    retry: () => { setSnapshot(null); setAttempt(value => value + 1); },
  };
}
