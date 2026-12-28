import { memberMediaRoot } from './mediaNamespace';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const LIFETIME_MS = 60_000;

// Delivery size. Absent means the original upload (owner views). Lists use 'card', profile views 'detail'.
export type PhotoVariant = 'card' | 'detail';
const TRANSFORMATIONS: Record<PhotoVariant, string> = {
  card: 'c_limit,w_640,q_auto:good,f_jpg',
  detail: 'c_limit,w_960,q_auto:good,f_jpg',
};
export function photoTransformation(variant: PhotoVariant | undefined): string | null {
  return variant ? TRANSFORMATIONS[variant] : null;
}

export interface RestrictedPhotoGrant {
  viewer: string;
  owner: string;
  slot: number;
  photo: string;
  variant?: PhotoVariant;
  issuedAt?: number;
  caseId?: string;
  operatorAuthTime?: number;
}

function keyFromEnvironment(): Buffer | null {
  const key = process.env.MEMBER_PHOTO_GRANT_KEY;
  return key && /^[a-f0-9]{64}$/i.test(key) ? Buffer.from(key, 'hex') : null;
}

export function issuePhotoGrant(grant: RestrictedPhotoGrant, now = Date.now()): string | null {
  const key = keyFromEnvironment();
  if (!key) return null;
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify({ ...grant, issuedAt: now, expires: now + LIFETIME_MS })), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url');
}

export function verifyPhotoGrant(token: string, now = Date.now()): RestrictedPhotoGrant | null {
  const key = keyFromEnvironment();
  if (!key || !/^[A-Za-z0-9_-]{40,2048}$/.test(token)) return null;
  try {
    const raw = Buffer.from(token, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const grant = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString());
    if (typeof grant.issuedAt !== 'number' || grant.issuedAt > now || typeof grant.expires !== 'number' || grant.expires <= now || grant.expires > now + LIFETIME_MS
        || typeof grant.viewer !== 'string' || typeof grant.owner !== 'string' || typeof grant.photo !== 'string'
        || !Number.isInteger(grant.slot) || grant.slot < 0 || grant.slot > 3
        || (grant.variant !== undefined && !Object.hasOwn(TRANSFORMATIONS, grant.variant))) return null;
    return grant;
  } catch {
    return null;
  }
}

export function authenticatedPhotoPath(photo: string, owner: string): string | null {
  const cloud = process.env.CLOUDINARY_CLOUD_NAME ?? 'dxee0x4hf';
  if (!/^[a-z0-9_-]+$/.test(cloud) || !/^[A-Za-z0-9_-]{1,128}$/.test(owner)) return null;
  const prefix = `https://res.cloudinary.com/${cloud}/image/authenticated/`;
  if (!photo.startsWith(prefix)) return null;
  const path = photo.slice(prefix.length);
  return new RegExp(`^v[0-9]+/${memberMediaRoot()}/users/${owner}/photos/[A-Za-z0-9_-]+[.]jpg$`).test(path) ? path : null;
}

export function photoGrantUrl(grant: RestrictedPhotoGrant): string | null {
  const origin = process.env.MEMBER_PHOTO_DELIVERY_ORIGIN;
  if (!origin) return null;
  const url = new URL(origin);
  // Plain HTTP is only for loopback, plus the Android emulator's host alias in local staging QA
  // (validateStagingEnvironment already restricts that mode to the staging project on this machine).
  const localQaAlias = process.env.LOCAL_QA_STAGING === '1' && url.hostname === '10.0.2.2';
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname) && !localQaAlias) return null;
  const token = issuePhotoGrant(grant);
  return token ? new URL(`/api/member-photo/${token}`, url).toString() : null;
}
