import 'server-only';

import { applicationDefault, cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { validateStagingEnvironment } from './stagingEnvironment';
import { GoogleAuth } from 'google-auth-library';
import {
  stagingAuthCredential, stagingExternalAccount, stagingFirestoreClient,
  stagingLocalQaAuth, stagingLocalQaCredential, stagingLocalQaFirestore,
} from './stagingFirebaseAdmin';

export class FirebaseAdminConfigError extends Error {}

function getProjectId(): string {
  const projectId = process.env.FIREBASE_ADMIN_PROJECT_ID ?? process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  if (!projectId) {
    throw new FirebaseAdminConfigError(
      'Firebase Admin is not configured. Set FIREBASE_ADMIN_PROJECT_ID or NEXT_PUBLIC_FIREBASE_PROJECT_ID.',
    );
  }
  return projectId;
}

function getPrivateKey(): string | null {
  const raw = process.env.FIREBASE_ADMIN_PRIVATE_KEY;
  if (!raw) return null;
  return raw.replace(/\\n/g, '\n');
}

function getClientEmail(): string | null {
  return process.env.FIREBASE_ADMIN_CLIENT_EMAIL ?? null;
}

let federatedClient: ReturnType<typeof stagingExternalAccount> | undefined;
let federatedFirestore: ReturnType<typeof stagingFirestoreClient> | undefined;

let localQaAuth: GoogleAuth | undefined;
let localQaFirestore: ReturnType<typeof stagingLocalQaFirestore> | undefined;

function stagingClient() {
  return federatedClient ??= stagingExternalAccount();
}

function localAuth() {
  return localQaAuth ??= stagingLocalQaAuth();
}

function ensureAdminApp() {
  const staging = validateStagingEnvironment(process.env);
  if (staging) {
    const name = staging.localQa ? 'staging-local-qa' : staging.cloudRun ? 'staging-cloud-run' : 'staging-vercel-oidc';
    const active = getApps().find(app => app.name === name);
    if (active) {
      if (active.options.projectId !== staging.projectId) throw new FirebaseAdminConfigError('The existing Firebase Admin app is outside staging.');
      return active;
    }
    // Cloud Run: the runtime service account of the host project, reached through the metadata server (no key, no federation).
    const credential = staging.localQa ? stagingLocalQaCredential(localAuth())
      : staging.cloudRun ? applicationDefault() : stagingAuthCredential(stagingClient());
    return initializeApp({ projectId: staging.projectId, credential }, name);
  }

  const active = getApps()[0];
  if (active) return active;
  const projectId = getProjectId();
  if (
    projectId.startsWith('demo-')
    && /^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')
    && /^127\.0\.0\.1:\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '')
  ) {
    return initializeApp({ projectId });
  }
  const clientEmail = getClientEmail();
  const privateKey = getPrivateKey();

  if (process.env.K_SERVICE && (clientEmail || privateKey)) {
    throw new FirebaseAdminConfigError('Service account keys must not be configured on Cloud Run; use the attached service account.');
  }

  if (clientEmail && privateKey) {
    return initializeApp({
      credential: cert({
        projectId,
        clientEmail,
        privateKey,
      }),
      projectId,
    });
  }

  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    return initializeApp({
      credential: applicationDefault(),
      projectId,
    });
  }

  // Cloud Run production: the attached service account through the metadata server. Keys are refused on this platform.
  if (process.env.K_SERVICE) {
    return initializeApp({ credential: applicationDefault(), projectId });
  }

  throw new FirebaseAdminConfigError(
    'Firebase Admin credentials are not configured. Set FIREBASE_ADMIN_CLIENT_EMAIL and FIREBASE_ADMIN_PRIVATE_KEY for Vercel, or GOOGLE_APPLICATION_CREDENTIALS for local/server ADC.',
  );
}

export function adminAuth() {
  return getAuth(ensureAdminApp());
}

export function adminFirestore() {
  const staging = validateStagingEnvironment(process.env);
  if (staging?.localQa) return localQaFirestore ??= stagingLocalQaFirestore(localAuth());
  if (staging?.cloudRun) return getFirestore(ensureAdminApp());
  if (staging) return federatedFirestore ??= stagingFirestoreClient(stagingClient());
  return getFirestore(ensureAdminApp());
}

