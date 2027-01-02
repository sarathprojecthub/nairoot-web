// Time-limited public device-testing window: while the env var TEST_WINDOW_EMAILS is set on a Cloud Run revision, only those verified
// email addresses may use the member API (everyone else gets 403 after token verification, before any data access). Unset = no effect.
// The list lives only in the revision's environment, never in the repository.
export function testWindowAllows(decoded: { email?: string; email_verified?: boolean }, env: Record<string, string | undefined> = process.env, now = Date.now()): boolean {
  const raw = env.TEST_WINDOW_EMAILS;
  if (raw === undefined || raw.trim() === '') return true;
  if (testWindowExpired(env, now)) return false;   // application-level hard stop, independent of the IAM expiry
  const email = typeof decoded.email === 'string' ? decoded.email.toLowerCase() : '';
  return decoded.email_verified === true && raw.split(',').map(x => x.trim().toLowerCase()).filter(Boolean).includes(email);
}

/** TEST_WINDOW_UNTIL (ISO time or epoch ms): after it, a window revision refuses EVERYONE. Set but unparseable also refuses (fail closed). */
export function testWindowExpired(env: Record<string, string | undefined> = process.env, now = Date.now()): boolean {
  const until = env.TEST_WINDOW_UNTIL?.trim();
  if (!until) return false;
  const at = /^\d{10,}$/.test(until) ? Number(until) : Date.parse(until);
  return !Number.isFinite(at) || now >= at;
}
