import assert from 'node:assert/strict';
import test from 'node:test';
import { validateStagingEnvironment } from './stagingEnvironment';

const env = {
  APP_ENV: 'staging',
  VERCEL_ENV: 'preview',
  VERCEL_PROJECT_ID: 'prj_DxJMWDwFSD1PD639NfxuV6fEnsDZ',
  VERCEL_URL: 'fixture-staging-unique.vercel.app',
  VERCEL_BRANCH_URL: 'fixture-staging-branch.vercel.app',
  NEXT_PUBLIC_FIREBASE_API_KEY: 'AIzaSyDZHQwYvu99FrG5Aapue1py18JcnzrUyIs',
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: 'nairroot-staging.firebaseapp.com',
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'nairroot-staging',
  NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: 'nairroot-staging.firebasestorage.app',
  NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: '709778888904',
  NEXT_PUBLIC_FIREBASE_APP_ID: '1:709778888904:web:b97826891cd68c9fa12dfd',
  FIREBASE_ADMIN_PROJECT_ID: 'nairroot-staging',
  FIREBASE_ADMIN_CLIENT_EMAIL: 'nairoot-staging-web-admin@nairroot-staging.iam.gserviceaccount.com',
  FIREBASE_ADMIN_AUTH_MODE: 'vercel-oidc',
  CLOUDINARY_CLOUD_NAME: 'fixture-staging',
  CLOUDINARY_STAGING_ASSET_NAMESPACE: 'nairroot-staging',
  CLOUDINARY_API_KEY: 'synthetic-key',
  CLOUDINARY_API_SECRET: 'synthetic-secret',
  MEMBER_PHOTO_GRANT_KEY: 'ab'.repeat(32),
  MEMBER_PHOTO_DELIVERY_ORIGIN: 'https://fixture-staging-branch.vercel.app',
};

test('accepts staging settings and the Vercel preview branch URL', () => {
  assert.deepEqual(validateStagingEnvironment(env), { projectId: 'nairroot-staging', cloud: 'fixture-staging' });
});

test('leaves normal production configuration alone and rejects a staging marker in production', () => {
  assert.equal(validateStagingEnvironment({ VERCEL_ENV: 'production', NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'nairoot-app' }), null);
  assert.throws(() => validateStagingEnvironment({ ...env, VERCEL_ENV: 'production' }), /cannot run as.*Production/);
});

test('fails closed on Preview without explicit staging settings', () => {
  assert.throws(() => validateStagingEnvironment({ VERCEL_ENV: 'preview' }), /APP_ENV.*FIREBASE_ADMIN_PROJECT_ID/);
  assert.throws(() => validateStagingEnvironment({ VERCEL: '1' }), /deployment metadata is missing/);
});

for (const [key, value] of Object.entries({
  NEXT_PUBLIC_FIREBASE_API_KEY: 'another-project-key',
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'nairoot-app',
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: 'nairoot-app.firebaseapp.com',
  FIREBASE_ADMIN_PROJECT_ID: 'nairoot-app',
  FIREBASE_ADMIN_CLIENT_EMAIL: 'fixture@nairoot-app.iam.gserviceaccount.com',
  FIREBASE_ADMIN_PRIVATE_KEY: 'bad-private-key',
  FIREBASE_ADMIN_AUTH_MODE: 'service-key',
  VERCEL_PROJECT_ID: 'different-vercel-project',
  GOOGLE_APPLICATION_CREDENTIALS: '/tmp/unverified-credentials.json',
  FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
  NEXT_PUBLIC_CLOUDINARY_UPLOAD_PRESET: 'shared-preset',
  CLOUDINARY_STAGING_ASSET_NAMESPACE: 'bandhan',
  MEMBER_PHOTO_DELIVERY_ORIGIN: 'https://nairoot-web.vercel.app',
  MEMBER_PHOTO_GRANT_KEY: 'bad-grant-key',
})) {
  test('rejects an unsafe value for ' + key + ' without printing the value', () => {
    assert.throws(() => validateStagingEnvironment({ ...env, [key]: value }), (error: Error) =>
      error.message.includes(key) && !error.message.includes(value));
  });
}

test('shared cloud requires explicit opt-in and the fixed staging namespace', () => {
  const shared = { ...env, CLOUDINARY_CLOUD_NAME: 'dxee0x4hf' };
  assert.throws(() => validateStagingEnvironment(shared), /CLOUDINARY_STAGING_SHARED_CLOUD/);
  assert.equal(validateStagingEnvironment({ ...shared, CLOUDINARY_STAGING_SHARED_CLOUD: 'true' })?.cloud, 'dxee0x4hf');
});

const local = {
  ...Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('VERCEL'))),
  LOCAL_QA_STAGING: '1',
  NODE_ENV: 'development',
  FIREBASE_ADMIN_AUTH_MODE: 'adc-impersonation',
  MEMBER_PHOTO_DELIVERY_ORIGIN: 'http://10.0.2.2:3000',
};

test('local QA accepts only the staging project with the emulator loopback origin', () => {
  assert.deepEqual(validateStagingEnvironment(local), { projectId: 'nairroot-staging', cloud: 'fixture-staging', localQa: true });
  assert.equal(validateStagingEnvironment({ ...local, MEMBER_PHOTO_DELIVERY_ORIGIN: 'http://127.0.0.1:3000' })?.localQa, true);
});

test('local QA can never run on Vercel or in a production build', () => {
  for (const extra of [{ VERCEL: '1' }, { VERCEL_ENV: 'preview' }, { VERCEL_URL: 'x.vercel.app' }, { NODE_ENV: 'production' }]) {
    assert.throws(() => validateStagingEnvironment({ ...local, ...extra }), /cannot run on Vercel or in a production build/);
  }
});

for (const [key, value] of Object.entries({
  MEMBER_PHOTO_DELIVERY_ORIGIN: 'https://10.0.2.2:3000',
  FIREBASE_ADMIN_AUTH_MODE: 'vercel-oidc',
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'nairoot-app',
  FIREBASE_ADMIN_PROJECT_ID: 'nairoot-app',
  FIREBASE_ADMIN_PRIVATE_KEY: 'bad-private-key',
  GOOGLE_APPLICATION_CREDENTIALS: '/tmp/key.json',
  DEV_ADMIN_SECRET: 'secret',
  CLOUDINARY_STAGING_ASSET_NAMESPACE: 'bandhan',
  APP_ENV: 'production',
})) {
  test('local QA rejects an unsafe value for ' + key, () => {
    assert.throws(() => validateStagingEnvironment({ ...local, [key]: value }), (error: Error) =>
      error.message.includes(key) && !error.message.includes(value));
  });
}

for (const origin of ['http://localhost:3000', 'http://192.168.1.5:3000', 'http://10.0.2.2:3000/', 'http://10.0.2.2', 'http://example.test:3000', 'http://10.0.2.2:80']) {
  test('local QA rejects the delivery origin ' + origin, () => {
    assert.throws(() => validateStagingEnvironment({ ...local, MEMBER_PHOTO_DELIVERY_ORIGIN: origin }), /MEMBER_PHOTO_DELIVERY_ORIGIN/);
  });
}

test('without the opt-in flag a loopback origin is still rejected on Preview', () => {
  assert.throws(() => validateStagingEnvironment({ ...env, MEMBER_PHOTO_DELIVERY_ORIGIN: 'http://10.0.2.2:3000' }), /MEMBER_PHOTO_DELIVERY_ORIGIN/);
});

const cloudRun = {
  ...Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('VERCEL'))),
  K_SERVICE: 'nairoot-web',
  FIREBASE_ADMIN_AUTH_MODE: 'cloud-run-adc',
  FIREBASE_ADMIN_CLIENT_EMAIL: 'web-runtime@nairoot-host-staging.iam.gserviceaccount.com',
  MEMBER_PHOTO_DELIVERY_ORIGIN: 'https://nairoot-web-abc123-el.a.run.app',
};

test('accepts Cloud Run staging that uses the pinned host service account and a run.app origin', () => {
  assert.deepEqual(validateStagingEnvironment(cloudRun), { projectId: 'nairroot-staging', cloud: 'fixture-staging', cloudRun: true });
});

test('Cloud Run without the staging marker is the normal production path', () => {
  assert.equal(validateStagingEnvironment({ K_SERVICE: 'nairoot-web', NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'nairoot-app' }), null);
});

for (const [key, value] of Object.entries({
  FIREBASE_ADMIN_CLIENT_EMAIL: 'nairoot-staging-web-admin@nairroot-staging.iam.gserviceaccount.com', // the Vercel identity must not run here
  FIREBASE_ADMIN_AUTH_MODE: 'vercel-oidc',
  FIREBASE_ADMIN_PRIVATE_KEY: 'a-key',
  GOOGLE_APPLICATION_CREDENTIALS: '/tmp/key.json',
  MEMBER_PHOTO_DELIVERY_ORIGIN: 'https://example.com',
  DEV_ADMIN_SECRET: 'secret',
  VERCEL_ENV: 'preview',
})) {
  test('Cloud Run staging rejects ' + key + ' without printing the value', () => {
    assert.throws(() => validateStagingEnvironment({ ...cloudRun, [key]: value }), (error: Error) =>
      !error.message.includes(value));
  });
}
