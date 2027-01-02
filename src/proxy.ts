import { NextResponse, type NextRequest } from 'next/server';
import { pathAllowed, serviceRole } from '@/lib/server/serviceRole';

// Deny by default: a deployment answers only the routes of its SERVICE_ROLE (see serviceRole.ts). Runs before any route or page code.
export function proxy(request: NextRequest) {
  if (pathAllowed(serviceRole(), request.nextUrl.pathname)) return NextResponse.next();
  return new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
