import { stagingMediaEnabled } from '@/lib/server/mediaNamespace';
import { assignedEvidence, auditEvidence } from '@/lib/server/adminEvidence';
import { createHash } from 'node:crypto';
import { adminAuth, adminFirestore } from '@/lib/server/firebaseAdmin';
import { authorizeRestrictedPhoto } from '@/lib/server/memberSafety';
import { fetchProviderPhoto } from '@/lib/server/photoFetch';
import { authenticatedPhotoPath, photoTransformation, verifyPhotoGrant } from '@/lib/server/restrictedPhotoToken';
import { clientAddress, rateLimitConfig, sharedBuckets, tooManyRequests } from '@/lib/server/rateLimit';
import { windowCohort } from '@/lib/server/testCohort';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// A cold derived image can take several seconds to generate; allow two bounded provider attempts.
export const maxDuration = 30;

const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };

export async function GET(request: Request, context: { params: Promise<{ grant: string }> }) {
  const limits = rateLimitConfig();
  const address = 'ip:' + clientAddress(request);
  if (limits.enabled) {
    const gate = sharedBuckets.take(address, limits.ip);
    if (!gate.ok) return tooManyRequests(gate.retryAfterSec);
  }
  const { grant: token } = await context.params;
  const grant = verifyPhotoGrant(token);
  if (!grant) {
    if (limits.enabled) sharedBuckets.charge(address, limits.ip, limits.authFailureCost);
    return new Response(null, { status: 404, headers });
  }
  // Per-member limit on the bandwidth-heavy route. 429 is retried by the app's photo loader like a transient 503.
  if (limits.enabled) {
    const member = sharedBuckets.take('photo:' + grant.viewer, limits.photo);
    if (!member.ok) return tooManyRequests(member.retryAfterSec);
  }

  try {
    const viewer = await adminAuth().getUser(grant.viewer);
    if (viewer.disabled || (grant.issuedAt ?? 0) < Date.parse(viewer.tokensValidAfterTime ?? '')) return new Response(null, { status: 404, headers });
    // Test window: a photo is delivered only for a tester's own or another tester's photo (operator evidence grants are unaffected).
    if (!grant.caseId) {
      const cohort = await windowCohort(adminAuth());
      if (cohort && grant.viewer !== grant.owner && !(cohort.has(grant.owner) && cohort.has(grant.viewer))) return new Response(null, { status: 404, headers });
    }
    const db = adminFirestore();
    const path = authenticatedPhotoPath(grant.photo, grant.owner);
    if (!path) return new Response(null, { status: 404, headers });
    if (stagingMediaEnabled()) {
      const asset = path.split('/').at(-1)!.slice(0, -4);
      const receipt = await db.doc(`users/${grant.owner}/photoReceipts/${asset}`).get();
      if (receipt.get('url') !== grant.photo) return new Response(null, { status: 404, headers });
    }
    if (grant.caseId) {
      const caseId = grant.caseId;
      const authTime = grant.operatorAuthTime;
      if (typeof authTime !== 'number') return new Response(null, { status: 404, headers });
      const actor = { uid: grant.viewer, authTime };
      const authorized = await db.runTransaction(async tx => {
        const evidence = await assignedEvidence(db, tx, actor, caseId, 'manageProfiles');
        if (!evidence || evidence.assignment.get('targetUid') !== grant.owner
            || (evidence.report.get('reportedUid') ?? evidence.report.get('targetUid')) !== grant.owner) return false;
        const [profile, lock] = await tx.getAll(db.doc(`profiles/${grant.owner}`), db.doc(`accountDeletionLocks/${grant.owner}`));
        if (lock.exists || profile.get('photos')?.[grant.slot] !== grant.photo) return false;
        auditEvidence(db, tx, actor, 'READ_CASE_PHOTO', caseId, grant.owner);
        return true;
      });
      if (!authorized) return new Response(null, { status: 404, headers });
    } else {
      await authorizeRestrictedPhoto(db, grant);
    }
    const secret = process.env.CLOUDINARY_API_SECRET;
    const cloud = process.env.CLOUDINARY_CLOUD_NAME;
    if (!path || !secret || !cloud) return new Response(null, { status: 404, headers });

    // Resized variants are signed over transformation + path, so a viewer can never request another size.
    const transformation = photoTransformation(grant.variant);
    const delivered = transformation ? `${transformation}/${path}` : path;
    const signature = createHash('sha256').update(delivered + secret)
      .digest('base64url').slice(0, 8);
    const result = await fetchProviderPhoto(
      `https://res.cloudinary.com/${cloud}/image/authenticated/s--${signature}--/${delivered}`);
    if (result.kind === 'transient') {
      // The provider is slow or failing, which is not the same as the photo being absent: tell the app it may retry.
      console.warn('Member photo provider unavailable', result.reason);
      return new Response(null, { status: 503, headers: { ...headers, 'Retry-After': '2' } });
    }
    if (result.kind === 'unavailable') {
      console.warn('Member photo not served by provider', result.status);
      return new Response(null, { status: 404, headers });
    }
    return new Response(result.response.body, { headers: { ...headers, 'Content-Type': 'image/jpeg', 'X-Content-Type-Options': 'nosniff' } });
  } catch {
    return new Response(null, { status: 404, headers });
  }
}
