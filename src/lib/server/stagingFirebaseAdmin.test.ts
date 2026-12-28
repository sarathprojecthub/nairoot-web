import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertStagingImpersonation, stagingAuthCredential, stagingExternalAccount, stagingFirestoreClient, stagingLocalQaAuth, stagingLocalQaFirestore,
} from './stagingFirebaseAdmin';
import { stagingFirebaseIdentity as identity } from './stagingFirebaseIdentity';

function token(overrides = {}) {
  const claims = {
    iss: identity.issuer, aud: identity.audience, sub: identity.subject,
    project_id: identity.vercelProjectId, environment: 'preview',
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...overrides,
  };
  return 'eyJhbGciOiJSUzI1NiJ9.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture';
}

test('exchanges a Preview token through STS and impersonates the exact staging account', async t => {
  const oidc = token();
  const client = stagingExternalAccount(async () => oidc);
  const requests: { url: string; data: unknown; headers: Headers }[] = [];
  t.mock.method(Object.getPrototypeOf(client.transporter), 'request', async (options: Parameters<typeof client.transporter.request>[0]) => {
    assert.ok(options);
    const url = String(options.url);
    requests.push({ url, data: options.data, headers: new Headers(options.headers) });
    if (url === 'https://sts.googleapis.com/v1/token') return { data: { access_token: 'mock-sts', expires_in: 3600 } };
    assert.equal(url, `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${identity.serviceAccount}:generateAccessToken`);
    return { data: { accessToken: 'mock-service-account', expireTime: new Date(Date.now() + 3_600_000).toISOString() } };
  });
  const result = await stagingAuthCredential(client).getAccessToken();
  assert.equal(result.access_token, 'mock-service-account');
  assert.ok(result.expires_in > 3500);
  const sts = new URLSearchParams(String(requests[0].data));
  assert.equal(sts.get('subject_token'), oidc);
  assert.equal(sts.get('audience'), '//iam.googleapis.com/projects/709778888904/locations/global/workloadIdentityPools/vercel-staging/providers/vercel-preview');
  assert.equal(requests[1].headers.get('authorization'), 'Bearer mock-sts');

  const firestore = stagingFirestoreClient(client);
  const settings = Reflect.get(firestore, '_settings');
  assert.equal(settings.projectId, identity.projectId);
  assert.equal(settings.databaseId, '(default)');
  assert.equal(await settings.auth.getClient(), client);
  assert.equal((await settings.auth.getRequestHeaders()).get('authorization'), 'Bearer mock-service-account');
  assert.equal(requests.length, 2, 'both clients reuse the same short-lived Google credential');
});

test('refuses missing, expired, Production and wrong-project tokens before any Google request', async t => {
  const rejected = [
    async () => { throw new Error('no request context'); },
    async () => token({ exp: 1 }),
    async () => token({ environment: 'production' }),
    async () => token({ project_id: 'prj_other' }),
    async () => token({ iss: 'https://oidc.vercel.com/other' }),
    async () => token({ aud: 'https://vercel.com/other' }),
    async () => token({ sub: 'owner:other:project:nairoot-web-staging:environment:preview' }),
  ];
  for (const readToken of rejected) {
    const client = stagingExternalAccount(readToken);
    const request = t.mock.method(client.transporter, 'request', async () => { throw new Error('unexpected network request'); });
    await assert.rejects(stagingAuthCredential(client).getAccessToken(), /valid Vercel staging Preview identity token/);
    assert.equal(request.mock.callCount(), 0);
  }
});

test('local QA accepts only credentials that impersonate the exact staging service account', () => {
  const impersonated = (account: string) => JSON.stringify({
    type: 'impersonated_service_account',
    service_account_impersonation_url: `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${account}:generateAccessToken`,
    source_credentials: { type: 'authorized_user' },
  });
  assertStagingImpersonation(impersonated(identity.serviceAccount));
  for (const bad of [
    impersonated('other@nairroot-staging.iam.gserviceaccount.com'),
    impersonated('x' + identity.serviceAccount),
    JSON.stringify({ type: 'authorized_user', refresh_token: 'owner-level-user-credential' }),
    JSON.stringify({ type: 'service_account', private_key: 'a-long-lived-key' }),
    'not json',
  ]) {
    assert.throws(() => assertStagingImpersonation(bad), (error: Error) => !error.message.includes('owner-level') && !error.message.includes('long-lived'));
  }
  assert.throws(() => stagingLocalQaAuth('/nonexistent/adc.json'), /impersonate the staging service account/);
});

test('local QA Firestore client discovers credentials itself and is pinned to the staging project', () => {
  const firestore = stagingLocalQaFirestore({} as never);
  const settings = Reflect.get(firestore, '_settings');
  assert.equal(settings.projectId, identity.projectId);
  assert.equal(settings.databaseId, '(default)');
  assert.equal(settings.preferRest, true);
  assert.equal(settings.auth, undefined, 'a custom auth object is ignored by the client and would send unauthenticated requests');
  assert.throws(() => stagingLocalQaFirestore(undefined as never), /Verify the local QA credentials/);
});
