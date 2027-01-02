// One image, three public faces. SERVICE_ROLE decides which routes a deployment answers; everything else is a plain 404 before any route code runs.
//   site   : the member website (pages). Vercel. This is also the default in production, so a deployment that forgets the setting exposes no API or admin.
//   member : the member API and restricted-photo delivery. Public Cloud Run service.
//   admin  : the administration console and its API. Private Cloud Run service (no public access), reached through an authenticated proxy.
//   all    : everything, for local development and the staging environment only. Never honoured in a production build.
export type ServiceRole = 'site' | 'member' | 'admin' | 'all';

export function serviceRole(env: Record<string, string | undefined> = process.env): ServiceRole {
  const allAllowed = env.NODE_ENV !== 'production' || env.APP_ENV === 'staging';
  const raw = env.SERVICE_ROLE;
  if (raw === 'member' || raw === 'admin' || raw === 'site') return raw;
  if (raw === 'all') return allAllowed ? 'all' : 'site';
  return allAllowed ? 'all' : 'site';
}

function normalise(pathname: string): string | null {
  let path: string;
  try { path = decodeURIComponent(pathname); } catch { return null; }
  // Decode twice so a double-encoded prefix cannot hide; refuse anything that still changes or contains traversal.
  try { if (decodeURIComponent(path) !== path) return null; } catch { return null; }
  if (path.includes('\\') || path.includes('\0') || path.split('/').some(part => part === '..' || part === '.')) return null;
  return path.replace(/\/{2,}/g, '/').toLowerCase().replace(/(.)\/$/, '$1');
}

const under = (path: string, prefix: string) => path === prefix || path.startsWith(prefix + '/');

export type Surface = 'health' | 'dev' | 'admin' | 'member' | 'login' | 'page';

export function surfaceOf(path: string): Surface {
  if (path === '/api/health') return 'health';
  if (under(path, '/dev') || under(path, '/api/dev')) return 'dev';
  if (under(path, '/admin') || under(path, '/api/admin')) return 'admin';
  if (under(path, '/api/member') || under(path, '/api/member-photo')) return 'member';
  if (path === '/login') return 'login';
  return 'page';
}

export function pathAllowed(role: ServiceRole, pathname: string): boolean {
  const path = normalise(pathname);
  if (path === null) return false;
  const surface = surfaceOf(path);
  if (surface === 'health') return true;
  if (role === 'all') return true;
  switch (surface) {
    case 'dev': return false;
    case 'admin': return role === 'admin';
    case 'member': return role === 'member';
    case 'login': return role === 'site' || role === 'admin';
    default: return role === 'site';
  }
}
