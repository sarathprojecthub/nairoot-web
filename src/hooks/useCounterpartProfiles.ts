'use client';

import { useEffect, useState } from 'react';
import { fetchCounterpartProfiles } from '@/lib/profiles';
import type { Profile } from '@/lib/types';

const EMPTY: Record<string, Profile | null> = {};

export function useCounterpartProfiles(uid: string | null, ids: string[]) {
  const idsKey = [...new Set(ids.filter(id => id && id !== uid && id !== 'deleted-member'))].sort().join(',');
  const [visibilityRevision, setVisibilityRevision] = useState(0);
  const key = uid && idsKey ? `${uid}/${visibilityRevision}/${idsKey}` : null;
  const [snapshot, setSnapshot] = useState<{ key: string; profiles: Record<string, Profile | null> } | null>(null);

  useEffect(() => {
    const refresh = () => setVisibilityRevision(value => value + 1);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);

  useEffect(() => {
    if (!key) return;
    let active = true;
    const targets = idsKey.split(',');
    void (async () => {
      for (let offset = 0; active && offset < targets.length; offset += 24) {
        const batch = targets.slice(offset, offset + 24);
        try {
          const found = await fetchCounterpartProfiles(batch);
          if (!active) return;
          const lookup = new Map(found.map(profile => [profile.id, profile]));
          const entries = Object.fromEntries(batch.map(id => [id, lookup.get(id) ?? null]));
          setSnapshot(previous => ({
            key, profiles: { ...(previous?.key === key ? previous.profiles : {}), ...entries },
          }));
        } catch {
          if (!active) return;
          setSnapshot(previous => ({
            key, profiles: { ...(previous?.key === key ? previous.profiles : {}),
              ...Object.fromEntries(batch.map(id => [id, null])) },
          }));
        }
      }
    })();
    return () => { active = false; };
  }, [idsKey, key]);

  return snapshot?.key === key ? snapshot?.profiles ?? EMPTY : EMPTY;
}
