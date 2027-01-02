// Where the website sends member API calls. Unset means the same origin as the page (local development and the all-in-one Cloud Run image).
// In production the website is on Vercel and the member API is on Cloud Run: set NEXT_PUBLIC_MEMBER_API_ORIGIN to that https origin.
export function memberApiOrigin(raw: string | undefined): string {
  const value = (raw ?? '').trim();
  if (!value) return '';
  try {
    const url = new URL(value);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol === 'https:' || (local && url.protocol === 'http:')) return url.origin;
  } catch { /* fall through */ }
  throw new Error('NEXT_PUBLIC_MEMBER_API_ORIGIN must be an https origin.');
}

export function memberApiUrl(action: string, raw: string | undefined): string {
  return `${memberApiOrigin(raw)}/api/member/${action}`;
}
