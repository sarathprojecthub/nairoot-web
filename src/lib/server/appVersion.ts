// Actual app-version adoption tracking. The new app sends `X-NairRoot-App: <versionName>+<versionCode>` on every member API call.
// The server stores it on the member's users document (appVersion, appVersionCode, appSeenAt), at most once per interval per member per
// instance, so adoption can be counted from real use (not from policy acceptance). Nothing else is collected; the value is validated and
// a failure here never affects the request. The field disappears with the user document on account deletion.
import type { Firestore } from 'firebase-admin/firestore';

const PATTERN = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\+(\d{1,6})$/;
export const APP_VERSION_REFRESH_MS = 12 * 3_600_000;
const MAX_TRACKED = 5_000;
const lastWritten = new Map<string, number>();

export function parseAppVersion(header: string | null | undefined): { appVersion: string; appVersionCode: number } | null {
  const m = typeof header === 'string' ? PATTERN.exec(header.trim()) : null;
  return m ? { appVersion: m[1], appVersionCode: Number(m[2]) } : null;
}

export async function recordAppVersion(db: Firestore, uid: string, header: string | null | undefined, now = Date.now()): Promise<boolean> {
  const parsed = parseAppVersion(header);
  if (!parsed) return false;
  const key = `${uid}:${parsed.appVersionCode}`;
  const previous = lastWritten.get(key);
  if (previous !== undefined && now - previous < APP_VERSION_REFRESH_MS) return false;
  try {
    await db.doc(`users/${uid}`).update({ ...parsed, appSeenAt: now });
    if (lastWritten.size >= MAX_TRACKED) lastWritten.clear();
    lastWritten.set(key, now);
    return true;
  } catch {
    return false;
  }
}

export function resetAppVersionThrottle() { lastWritten.clear(); }
