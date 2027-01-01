import { addressGate } from '@/lib/server/rateLimit';
import { requesterFor } from '@/lib/server/adminAuthorization';
import { adminFirestore } from '@/lib/server/firebaseAdmin';
import { readLimitedBody } from '@/lib/server/readLimitedBody';
import { ReviewError, reviewUrgentReport } from '@/lib/server/urgentReportReview';

export const runtime = 'nodejs';

function reply(body: object, status: number) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(request: Request, context: { params: Promise<{ reportId: string }> }) {
  const limited = addressGate(request, 'admin');
  if (limited) return limited;
  const actor = await requesterFor(request);
  if (!actor) return reply({ error: 'Sign in again to continue.' }, 401);
  const { reportId } = await context.params;
  let body;
  try {
    body = JSON.parse(new TextDecoder().decode(await readLimitedBody(request, 2048)));
  } catch {
    return reply({ error: 'Enter a valid review.' }, 400);
  }
  try {
    return reply({ ok: true, ...(await reviewUrgentReport(adminFirestore(), { uid: actor.uid, authTime: actor.auth_time }, reportId, body?.decision, body?.note)) }, 200);
  } catch (error) {
    if (error instanceof ReviewError) return reply({ error: error.message }, error.status);
    return reply({ error: 'Could not record the review. Please try again.' }, 503);
  }
}
