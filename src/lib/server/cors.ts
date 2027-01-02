// Cross-origin access for the member API. The website (Vercel) calls the member API on Cloud Run from the browser with a Bearer token.
// Only exact origins listed in MEMBER_API_ALLOWED_ORIGINS are allowed; there is no wildcard, and no cookies or credentials are involved.
const METHODS = 'POST, OPTIONS';
const REQUEST_HEADERS = 'Authorization, Content-Type, X-NairRoot-App';

export function allowedOrigins(env: Record<string, string | undefined> = process.env): Set<string> {
  const origins = new Set<string>();
  for (const entry of (env.MEMBER_API_ALLOWED_ORIGINS ?? '').split(',')) {
    try {
      const url = new URL(entry.trim());
      const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
      // https only, except a developer's own machine; never a path, query or wildcard.
      if ((url.protocol === 'https:' || (local && url.protocol === 'http:')) && url.origin === entry.trim().replace(/\/$/, '')) origins.add(url.origin);
    } catch { /* ignore an invalid entry */ }
  }
  return origins;
}

export function corsHeaders(request: Request, env: Record<string, string | undefined> = process.env): Record<string, string> {
  const origin = request.headers.get('origin');
  if (!origin || !allowedOrigins(env).has(origin)) return { Vary: 'Origin' };
  return { 'Access-Control-Allow-Origin': origin, 'Access-Control-Expose-Headers': 'Retry-After', Vary: 'Origin' };
}

export function preflight(request: Request, env: Record<string, string | undefined> = process.env): Response {
  const origin = request.headers.get('origin');
  if (!origin || !allowedOrigins(env).has(origin)) return new Response(null, { status: 403, headers: { Vary: 'Origin' } });
  return new Response(null, {
    status: 204,
    headers: {
      ...corsHeaders(request, env),
      'Access-Control-Allow-Methods': METHODS,
      'Access-Control-Allow-Headers': REQUEST_HEADERS,
      'Access-Control-Max-Age': '600',
    },
  });
}

export function withCors(response: Response, request: Request, env: Record<string, string | undefined> = process.env): Response {
  for (const [key, value] of Object.entries(corsHeaders(request, env))) response.headers.set(key, value);
  return response;
}
