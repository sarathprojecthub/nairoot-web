import { createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import sharp from 'sharp';
import { MemberError, reservePhotoUpload } from './memberSafety';
import { productionMediaRoot, stagingMediaEnabled, stagingMediaRoot } from './mediaNamespace';
import { photoGrantUrl } from './restrictedPhotoToken';
import { readLimitedBody } from './readLimitedBody';

const MAX_BYTES = 3 * 1024 * 1024;

/**
 * Signed Cloudinary upload parameters. The shared cloud uses dynamic folders, where a slash-separated public_id is only
 * a name, so the asset folder is signed explicitly in BOTH environments: it is what the folder-scoped runtime keys are
 * authorised on (staging: nairroot-staging/..., production: bandhan/...). The public_id, authenticated delivery type and
 * overwrite=false are unchanged. Keys are sorted because Cloudinary signs them alphabetically.
 */
/**
 * A 4xx answer from the provider means it refused the request and can never create the asset later, so the
 * pending-upload guard can be released. Timeouts (408), 5xx and network failures stay pending because the
 * provider may still have stored the file; those need operator reconciliation before account deletion.
 */
export function isDefinitiveUploadRejection(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408;
}

export function photoUploadParams(publicId: string, uid: string, timestamp: string, staging = stagingMediaEnabled()) {
  const assetFolder = `${staging ? stagingMediaRoot : productionMediaRoot}/users/${uid}/photos`;
  if (!publicId.startsWith(`${assetFolder}/`)) throw new MemberError(503, 'Photo uploads are temporarily unavailable.');
  const params: Record<string, string> = { overwrite: 'false', public_id: publicId, timestamp, type: 'authenticated', asset_folder: assetFolder };
  return { params: Object.fromEntries(Object.entries(params).sort(([a], [b]) => (a < b ? -1 : 1))), assetFolder };
}

export async function uploadPhoto(db: Firestore, uid: string, request: Request, fetchImpl = fetch) {
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const secret = process.env.CLOUDINARY_API_SECRET;
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  if (!apiKey || !secret || !cloudName || !/^[a-z0-9_-]+$/.test(cloudName)) throw new MemberError(503, 'Photo uploads are temporarily unavailable.');
  if (request.headers.get('content-type') !== 'image/jpeg') throw new MemberError(415, 'Choose a JPEG image.');

  if (!photoGrantUrl({ viewer: uid, owner: uid, slot: 0, photo: '' })) {
    throw new MemberError(503, 'Protected photo uploads are temporarily unavailable.');
  }
  const raw = await readLimitedBody(request, MAX_BYTES);
  // Charge attempts before invoking the image decoder or remote API.
  const publicId = await reservePhotoUpload(db, uid);
  let jpeg: Buffer;
  try {
    const image = sharp(raw, { limitInputPixels: 6_000_000, failOn: 'warning' });
    if ((await image.metadata()).format !== 'jpeg') throw new Error('Invalid image format.');
    jpeg = await image.autoOrient().resize(1200, 1600, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 88 }).toBuffer();
  } catch {
    throw new MemberError(415, 'Choose a valid JPEG image.');
  }

  const assetId = publicId.split('/').at(-1)!;
  const lock = db.doc(`accountDeletionLocks/${uid}`);
  const pending = db.doc(`photoUploadOperations/${uid}/pending/${assetId}`);
  const timestamp = await db.runTransaction(async tx => {
    if ((await tx.get(lock)).exists) throw new MemberError(403, 'Photo uploads are restricted.');
    const signedAt = Math.floor(Date.now() / 1000);
    tx.create(pending, { publicId, signedAt });
    return String(signedAt);
  });
  const { params, assetFolder } = photoUploadParams(publicId, uid, timestamp);
  const signature = createHash('sha256')
    .update(Object.entries(params).map(([key, value]) => `${key}=${value}`).join('&') + secret)
    .digest('hex');
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }), 'photo.jpg');
  for (const [key, value] of Object.entries({ ...params, api_key: apiKey, signature })) form.append(key, value);

  const response = await fetchImpl(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, {
    method: 'POST', body: form, signal: AbortSignal.timeout(20_000),
    ...(process.env.APP_ENV === 'staging' && { redirect: 'error' }),
  });
  if (!response.ok) {
    if (isDefinitiveUploadRejection(response.status)) await pending.delete().catch(() => undefined);
    throw new MemberError(502, 'Photo upload failed. Please try again.');
  }
  const result = await response.json();
  if (result.public_id !== publicId || result.format !== 'jpg' || !Number.isSafeInteger(result.version)
      || result.version < 1) throw new MemberError(502, 'Photo upload could not be confirmed.');
  if (result.type !== 'authenticated') throw new MemberError(502, 'Protected upload could not be confirmed.');
  if (result.asset_folder !== assetFolder) throw new MemberError(502, 'Photo upload could not be confirmed.');
  const url = `https://res.cloudinary.com/${cloudName}/image/authenticated/v${result.version}/${publicId}.jpg`;
  const attached = await db.runTransaction(async tx => {
    const [operation, deletion] = await tx.getAll(pending, lock);
    if (!operation.exists) return false;
    if (!deletion.exists) {
      tx.create(db.doc(`users/${uid}/photoReceipts/${assetId}`), { url, createdAt: Date.now() });
    }
    tx.delete(pending);
    return !deletion.exists;
  });
  if (!attached) throw new MemberError(403, 'Photo uploads are restricted.');
  return { public_id: publicId, secure_url: url };
}
