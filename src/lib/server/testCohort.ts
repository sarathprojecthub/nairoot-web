// Time-limited device-testing window, part 2: isolation. While TEST_WINDOW_EMAILS is set, testers may see and interact ONLY with the accounts on
// that same list (the "cohort"). Genuine members' profiles, photos, introductions, conversations and reports are unreachable for them.
// Unset = no effect. The cohort is resolved from Firebase Auth (verified, enabled accounts only) and any failure to resolve it fails CLOSED.
import { AsyncLocalStorage } from 'node:async_hooks';

export type Cohort = ReadonlySet<string>;
type UserLookup = { getUsers(identifiers: { email: string }[]): Promise<{ users: { uid: string; email?: string; emailVerified: boolean; disabled: boolean }[] }> };

const scope = new AsyncLocalStorage<Cohort>();
let cached: { key: string; at: number; uids: Set<string> } | null = null;
const CACHE_MS = 30_000;

export function testWindowEmails(env: Record<string, string | undefined> = process.env): string[] | null {
  const raw = env.TEST_WINDOW_EMAILS;
  if (raw === undefined || raw.trim() === '') return null;
  return [...new Set(raw.split(',').map(x => x.trim().toLowerCase()).filter(Boolean))];
}

/** Resolves the tester accounts, or null when no window is active. Throws if Auth cannot be read (callers must not fall open). */
export async function windowCohort(auth: UserLookup, env: Record<string, string | undefined> = process.env, now = Date.now()): Promise<Cohort | null> {
  const emails = testWindowEmails(env);
  if (!emails) return null;
  const key = emails.join(',');
  if (cached && cached.key === key && now - cached.at < CACHE_MS) return cached.uids;
  const uids = new Set<string>();
  for (let i = 0; i < emails.length; i += 100) {
    const { users } = await auth.getUsers(emails.slice(i, i + 100).map(email => ({ email })));
    for (const user of users) {
      if (user.emailVerified && !user.disabled && user.email && emails.includes(user.email.toLowerCase())) uids.add(user.uid);
    }
  }
  cached = { key, at: now, uids };
  return uids;
}

export function resetCohortCache() { cached = null; }

/** Runs `work` with the cohort in force (null = no restriction). Every member-data path below checks it through `cohortAllows`. */
export function inCohort<T>(cohort: Cohort | null, work: () => Promise<T>): Promise<T> {
  return cohort ? scope.run(cohort, work) : work();
}

/** True when no window is active or `uid` is a tester. */
export function cohortAllows(uid: string): boolean {
  const cohort = scope.getStore();
  return !cohort || cohort.has(uid);
}

/** The tester uids when a window is active, otherwise null. */
export function cohortMembers(): string[] | null {
  const cohort = scope.getStore();
  return cohort ? [...cohort].sort() : null;
}
