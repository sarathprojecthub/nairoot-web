import { auth, db } from './firebase';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { doc, getDoc, type DocumentData } from 'firebase/firestore';
import { memberRequest, MemberApiError } from './memberApi';
import type { Profile } from './types';

const PROFILES = 'profiles';
export type Cursor = { id: string; createdAt: number } | null;

// Firestore Security Rules require an authenticated request. Production web auth
// is Firebase Email + Password (see lib/auth.ts) — there is NO anonymous fallback.
// App pages are behind a login guard, so callers here always run signed-in; this
// resolves the current user (waiting once for the initial auth state) or rejects
// with 'not_authenticated' if somehow called while signed out.
export function ensureAuth(): Promise<User> {
  if (auth.currentUser) return Promise.resolve(auth.currentUser);
  return new Promise<User>((resolve, reject) => {
    const unsub = onAuthStateChanged(auth, (u) => {
      unsub();
      if (u) resolve(u);
      else reject(new Error('not_authenticated'));
    });
  });
}

// Port of Android's dbProfileToMockProfile field mapping.
function mapProfile(id: string, p: DocumentData): Profile {
  return {
    id,
    name: p.name ?? '',
    age: p.age ?? 0,
    city: p.city ?? '',
    state: p.state,
    profession: p.profession ?? '',
    education: p.education ?? '',
    religion: p.religion ?? '',
    height: p.height,
    bio: p.bio ?? '',
    family: p.family ?? '',
    lookingFor: p.lookingFor ?? '',
    photo: p.photos?.[0] ?? '',
    photos: p.photos ?? [],
    traits: p.traits ?? [],
    lifestyle: p.lifestyle ?? [],
    verifiedFields: p.verifiedFields ?? [],
    activityStatus: p.activityStatus ?? 'active-this-week',
    maritalStatus: p.maritalStatus,
    motherTongue: p.motherTongue,
    subcaste: p.subcaste,
    isPremium: p.isPremium ?? false,
    prompt: p.prompt,
    createdAt: p.createdAt ?? 0,
  };
}

export interface DiscoverPage {
  profiles: Profile[];
  cursor: Cursor;
  hasMore: boolean;
}

export async function fetchDiscoverPage(cursor: Cursor): Promise<DiscoverPage> {
  const page = await memberRequest<{ profiles: DocumentData[]; cursor: Cursor }>(
    'discover', JSON.stringify({ cursor, size: 24 }),
  );
  return {
    profiles: page.profiles.map(profile => mapProfile(profile.uid, profile)),
    cursor: page.cursor,
    hasMore: !!page.cursor,
  };
}

export async function fetchCounterpartProfiles(uids: string[]): Promise<Profile[]> {
  const { profiles } = await memberRequest<{ profiles: DocumentData[] }>('profiles', JSON.stringify({ uids }));
  return profiles.map(profile => mapProfile(profile.uid, profile));
}

export async function fetchProfile(id: string): Promise<Profile | null> {
  const user = await ensureAuth();
  if (id === user.uid) {
    const snap = await getDoc(doc(db, PROFILES, id));
    return snap.exists() ? mapProfile(snap.id, snap.data()) : null;
  }
  try {
    const { profile } = await memberRequest<{ profile: DocumentData }>('profile', JSON.stringify({ uid: id }));
    return mapProfile(id, profile);
  } catch (error) {
    if (error instanceof MemberApiError && error.status === 404) return null;
    throw error;
  }
}
