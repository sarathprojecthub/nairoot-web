import { sharedStagingCloud, stagingMediaRoot } from './mediaNamespace';
import { stagingFirebaseIdentity as identity } from './stagingFirebaseIdentity';

const { projectId } = identity;
const expectedFirebase = {
  NEXT_PUBLIC_FIREBASE_API_KEY: 'AIzaSyDZHQwYvu99FrG5Aapue1py18JcnzrUyIs',
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: 'nairroot-staging.firebaseapp.com',
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: projectId,
  NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: 'nairroot-staging.firebasestorage.app',
  NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: '709778888904',
  NEXT_PUBLIC_FIREBASE_APP_ID: '1:709778888904:web:b97826891cd68c9fa12dfd',
  FIREBASE_ADMIN_PROJECT_ID: projectId,
  FIREBASE_ADMIN_AUTH_MODE: 'vercel-oidc',
  FIREBASE_ADMIN_CLIENT_EMAIL: identity.serviceAccount,
} as const;

// Local QA mode runs the staging member API on the developer's Mac for the Android emulator.
// It is opt-in, never valid on Vercel or in a production build, still pinned to the same staging
// Firebase project and Cloudinary namespace, and reaches Google only through short-lived
// Application Default Credentials that impersonate the staging service account (no key files).
const localQaOrigin = /^http:\/\/(?:10\.0\.2\.2|127\.0\.0\.1):[1-9][0-9]{3,4}$/;

export function validateStagingEnvironment(env: Readonly<Record<string, string | undefined>>) {
  const local = env.LOCAL_QA_STAGING === '1';
  // Cloud Run is recognised only by the platform-set K_SERVICE variable and only for the staging marker; it uses the attached
  // service account through Application Default Credentials, never a key.
  const cloudRun = Boolean(env.K_SERVICE) && env.APP_ENV === 'staging';
  if (local && (env.NODE_ENV === 'production' || Object.keys(env).some(name => /^VERCEL(?:_|$)/.test(name) && env[name]))) {
    throw new Error('Local staging QA cannot run on Vercel or in a production build.');
  }
  if (cloudRun && (local || Object.keys(env).some(name => /^VERCEL(?:_|$)/.test(name) && env[name]))) {
    throw new Error('Cloud Run staging cannot be combined with local QA or Vercel settings.');
  }
  const preview = env.VERCEL_ENV === 'preview';
  if (env.VERCEL_ENV === 'production' && env.APP_ENV === 'staging') {
    throw new Error('The staging environment cannot run as a Vercel Production deployment.');
  }
  if (env.VERCEL === '1' && !['preview', 'production'].includes(env.VERCEL_ENV ?? '')) {
    throw new Error('Vercel deployment metadata is missing. Enable exposure of system environment variables.');
  }
  if (!preview && !local && env.APP_ENV !== 'staging') return null;

  const issues = new Set<string>();
  if (env.APP_ENV !== 'staging') issues.add('APP_ENV');
  const expected = {
    ...expectedFirebase,
    ...(local && { FIREBASE_ADMIN_AUTH_MODE: 'adc-impersonation' }),
    ...(cloudRun && { FIREBASE_ADMIN_AUTH_MODE: 'cloud-run-adc', FIREBASE_ADMIN_CLIENT_EMAIL: identity.cloudRunServiceAccount }),
  };
  for (const [name, value] of Object.entries(expected)) {
    if (env[name] !== value) issues.add(name);
  }
  if (!preview && !local && !cloudRun) issues.add('VERCEL_ENV');
  if (!local && !cloudRun && env.VERCEL_PROJECT_ID !== identity.vercelProjectId) issues.add('VERCEL_PROJECT_ID');
  for (const name of Object.keys(env)) {
    if (env[name] && (
      /^(?:NEXT_PUBLIC_)?CLOUDINARY_.*(?:PRESET|UPLOAD_URL)/.test(name)
      || ['CLOUDINARY_URL', 'FIREBASE_ADMIN_PRIVATE_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'FIRESTORE_EMULATOR_HOST',
        'FIREBASE_AUTH_EMULATOR_HOST', 'DEV_ADMIN_SECRET'].includes(name)
      || (name === 'DEV_ADMIN_ENABLED' && env[name] !== 'false')
    )) issues.add(name);
  }

  const cloud = env.CLOUDINARY_CLOUD_NAME;
  if (!cloud || !/^[a-z0-9_-]+$/.test(cloud)) issues.add('CLOUDINARY_CLOUD_NAME');
  if (cloud === sharedStagingCloud && env.CLOUDINARY_STAGING_SHARED_CLOUD !== 'true') issues.add('CLOUDINARY_STAGING_SHARED_CLOUD');
  if (cloud !== sharedStagingCloud && env.CLOUDINARY_STAGING_SHARED_CLOUD) issues.add('CLOUDINARY_STAGING_SHARED_CLOUD');
  if (env.CLOUDINARY_STAGING_ASSET_NAMESPACE !== stagingMediaRoot) issues.add('CLOUDINARY_STAGING_ASSET_NAMESPACE');
  for (const name of ['CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'] as const) {
    if (!env[name]?.trim()) issues.add(name);
  }
  if (!/^[a-f0-9]{64}$/i.test(env.MEMBER_PHOTO_GRANT_KEY ?? '')) issues.add('MEMBER_PHOTO_GRANT_KEY');

  const delivery = env.MEMBER_PHOTO_DELIVERY_ORIGIN;
  try {
    const url = new URL(delivery ?? '');
    const vercelHosts = [env.VERCEL_URL, env.VERCEL_BRANCH_URL];
    if (local) {
      if (!localQaOrigin.test(delivery ?? '') || url.origin !== delivery) issues.add('MEMBER_PHOTO_DELIVERY_ORIGIN');
    } else if (cloudRun && !url.hostname.endsWith('.run.app')) {
      issues.add('MEMBER_PHOTO_DELIVERY_ORIGIN');
    } else if (url.protocol !== 'https:' || url.origin !== delivery || url.hostname === 'nairoot-web.vercel.app'
      || url.hostname === 'thenairroot.com' || url.hostname.endsWith('.thenairroot.com')
      || (preview && !vercelHosts.includes(url.host))) {
      issues.add('MEMBER_PHOTO_DELIVERY_ORIGIN');
    }
  } catch {
    issues.add('MEMBER_PHOTO_DELIVERY_ORIGIN');
  }

  if (issues.size) {
    throw new Error('Unsafe or incomplete staging environment. Check: ' + [...issues].sort().join(', '));
  }
  return { cloud: cloud!, projectId, ...(local && { localQa: true as const }), ...(cloudRun && { cloudRun: true as const }) };
}
