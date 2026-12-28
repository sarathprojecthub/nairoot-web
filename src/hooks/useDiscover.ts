'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchDiscoverPage, type Cursor } from '@/lib/profiles';
import { mergeDiscoverProfiles } from '@/lib/discoverPagination';
import { useUid } from './useUid';
import type { Profile } from '@/lib/types';

export function useDiscover() {
  const uid = useUid();
  const [owner, setOwner] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);

  const cursorRef = useRef<Cursor>(null);
  const generation = useRef(0);
  // Guards against overlapping loadInitial calls — e.g. 'visibilitychange'
  // and 'focus' both firing when the tab regains focus.
  const inFlightRef = useRef(false);
  const pageInFlight = useRef(false);

  const loadInitial = useCallback(async () => {
    if (!uid || inFlightRef.current) return;
    inFlightRef.current = true;
    const request = ++generation.current;
    pageInFlight.current = false;
    setOwner(uid);
    setLoading(true);
    setLoadingMore(false);
    setProfiles([]);
    setHasMore(false);
    setError(null);
    try {
      const page = await fetchDiscoverPage(null);
      if (request !== generation.current) return;
      setProfiles(page.profiles);
      cursorRef.current = page.cursor;
      setHasMore(page.hasMore);
    } catch (e) {
      if (request === generation.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (request === generation.current) { setLoading(false); inFlightRef.current = false; }
    }
  }, [uid]);

  const loadMore = useCallback(async () => {
    if (!uid || owner !== uid || !hasMore || pageInFlight.current || inFlightRef.current) return;
    const pageGeneration = generation.current;
    pageInFlight.current = true;
    setLoadingMore(true);
    try {
      const page = await fetchDiscoverPage(cursorRef.current);
      if (generation.current !== pageGeneration) return;
      setProfiles(previous => mergeDiscoverProfiles(previous, page.profiles));
      setError(null);
      cursorRef.current = page.cursor;
      setHasMore(page.hasMore);
    } catch (e) {
      if (generation.current === pageGeneration) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (generation.current === pageGeneration) {
        pageInFlight.current = false;
        setLoadingMore(false);
      }
    }
  }, [hasMore, owner, uid]);

  useEffect(() => {
    let active = true;
    const invalidate = () => { generation.current++; inFlightRef.current = false; pageInFlight.current = false; };
    queueMicrotask(() => { if (active) void loadInitial(); });
    return () => { active = false; invalidate(); };
  }, [loadInitial]);

  // Re-fetch when the tab/window becomes active again so a profile deleted
  // or hidden by admin while this tab was backgrounded doesn't linger —
  // no polling, just event-driven refresh on actual return-to-tab.
  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState === 'visible') void loadInitial();
    }
    function handleFocus() {
      void loadInitial();
    }
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleFocus);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleFocus);
    };
  }, [loadInitial]);

  const current = !!uid && owner === uid;
  return { profiles: current ? profiles : [], loading: !current || loading,
    loadingMore: current && loadingMore, error: current ? error : null, hasMore: current && hasMore,
    loadMore, reload: loadInitial };

}
