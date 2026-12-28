import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Firestore } from 'firebase-admin/firestore';
import { getVercelOidcToken } from '@vercel/oidc';
import type { Credential } from 'firebase-admin/app';
import { ExternalAccountClient, GoogleAuth, type AuthClient } from 'google-auth-library';
import { stagingFirebaseIdentity as identity } from './stagingFirebaseIdentity';

async function previewToken(readToken: () => Promise<string>): Promise<string> {
  let token: string;
  try {
    token = await readToken();
    const parts = token.split('.');
    if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) throw new Error();
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    if (claims.iss !== identity.issuer || claims.aud !== identity.audience || claims.sub !== identity.subject
      || claims.project_id !== identity.vercelProjectId || claims.environment !== 'preview'
      || !Number.isFinite(claims.exp) || claims.exp <= Date.now() / 1000) throw new Error();
  } catch {
    throw new Error('A valid Vercel staging Preview identity token is required.');
  }
  // This is a local routing check. Google STS verifies the signature and provider policy.
  return token;
}

export function stagingExternalAccount(readToken = getVercelOidcToken) {
  const client = ExternalAccountClient.fromJSON({
    type: 'external_account',
    audience: `//iam.googleapis.com/projects/${identity.projectNumber}/locations/global/workloadIdentityPools/${identity.poolId}/providers/${identity.providerId}`,
    subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
    token_url: 'https://sts.googleapis.com/v1/token',
    service_account_impersonation_url: `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${identity.serviceAccount}:generateAccessToken`,
    subject_token_supplier: { getSubjectToken: () => previewToken(readToken) },
    scopes: ['https://www.googleapis.com/auth/cloud-platform'],
  });
  if (!client) throw new Error('Could not initialize the staging federated credential.');
  return client;
}

export function stagingAuthCredential(client: AuthClient): Credential {
  return {
    async getAccessToken() {
      const { token } = await client.getAccessToken();
      const expiresAt = client.credentials.expiry_date;
      if (!token || !expiresAt || expiresAt <= Date.now()) throw new Error('Staging credential returned no usable access token.');
      return { access_token: token, expires_in: Math.max(1, Math.floor((expiresAt - Date.now()) / 1000)) };
    },
  };
}

export function stagingFirestoreClient(client: AuthClient): Firestore {
  // Firebase Admin getFirestore() accepts only certificate credentials or ADC.
  // Supply GoogleAuth to the Google Cloud Firestore client directly so it uses
  // the same federated identity as Firebase Auth without ambient ADC.
  const auth = new GoogleAuth({ authClient: client, projectId: identity.projectId });
  return new Firestore({ projectId: identity.projectId, databaseId: '(default)', auth, preferRest: true });
}

// Local QA only (see validateStagingEnvironment): reuse the developer's Application Default
// Credentials, but only when they impersonate the exact staging service account. That keeps the
// server at least-privilege, with short-lived tokens, and refuses owner-level user credentials.
export function defaultAdcPath(env: Readonly<Record<string, string | undefined>> = process.env) {
  return join(env.CLOUDSDK_CONFIG ?? join(homedir(), '.config', 'gcloud'), 'application_default_credentials.json');
}

export function assertStagingImpersonation(adcFile: string) {
  let credential: { type?: string; service_account_impersonation_url?: string };
  try {
    credential = JSON.parse(adcFile);
  } catch {
    throw new Error('Local QA needs Application Default Credentials that impersonate the staging service account.');
  }
  const expected = `/serviceAccounts/${identity.serviceAccount}:generateAccessToken`;
  if (credential.type !== 'impersonated_service_account'
    || typeof credential.service_account_impersonation_url !== 'string'
    || !credential.service_account_impersonation_url.endsWith(expected)) {
    throw new Error('Local QA refuses credentials that do not impersonate the staging service account.');
  }
}

export function stagingLocalQaAuth(path = defaultAdcPath()): GoogleAuth {
  let file: string;
  try {
    file = readFileSync(path, 'utf8');
  } catch {
    throw new Error('Local QA needs Application Default Credentials that impersonate the staging service account.');
  }
  assertStagingImpersonation(file);
  // keyFilename (not GOOGLE_APPLICATION_CREDENTIALS, which the validator forbids) points at the verified file.
  return new GoogleAuth({
    keyFilename: path,
    projectId: identity.projectId,
    scopes: ['https://www.googleapis.com/auth/cloud-platform'],
  });
}

export function stagingLocalQaCredential(auth: GoogleAuth): Credential {
  return { getAccessToken: async () => stagingAuthCredential(await auth.getClient()).getAccessToken() };
}

// The Firestore client ignores a custom `auth` object (it then sends unauthenticated requests that
// Security Rules reject), so it must discover the credentials itself. That is safe here because
// stagingLocalQaAuth() has already verified that the well-known file impersonates exactly the staging
// service account, and the validator forbids GOOGLE_APPLICATION_CREDENTIALS from redirecting it.
export function stagingLocalQaFirestore(verified: GoogleAuth): Firestore {
  if (!verified) throw new Error('Verify the local QA credentials before creating a Firestore client.');
  return new Firestore({ projectId: identity.projectId, databaseId: '(default)', preferRest: true });
}
