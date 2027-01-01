// Time-limited public device-testing window: while the env var TEST_WINDOW_EMAILS is set on a Cloud Run revision, only those verified
// email addresses may use the member API (everyone else gets 403 after token verification, before any data access). Unset = no effect.
// The list lives only in the revision's environment, never in the repository.
export function testWindowAllows(decoded: { email?: string; email_verified?: boolean }, env: Record<string, string | undefined> = process.env): boolean {
  const raw = env.TEST_WINDOW_EMAILS;
  if (raw === undefined || raw.trim() === '') return true;
  const email = typeof decoded.email === 'string' ? decoded.email.toLowerCase() : '';
  return decoded.email_verified === true && raw.split(',').map(x => x.trim().toLowerCase()).filter(Boolean).includes(email);
}
