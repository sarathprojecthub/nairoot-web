// Bidirectional web <-> Android journey against a LOCAL server and the Firebase emulators, using synthetic members only.
//   "android" calls the member API exactly as the app does (Bearer token, JSON, X-NairRoot-App header) and reads Firestore as a signed-in client.
//   "web" calls it exactly as the website does (Bearer token, JSON, Origin header) and reads Firestore as a signed-in client.
// Requires: the dev server (default http://localhost:3100) with FIREBASE_*_EMULATOR_HOST set, the emulators running with the NEW rules, and the
// seed members ananya (web) and arjun (android). Never run against a real project: it refuses anything but localhost and demo-x.
import assert from 'node:assert/strict';
const BASE = process.env.BASE ?? 'http://localhost:3100';
const AUTH = 'http://127.0.0.1:9099'; const FS = 'http://127.0.0.1:8086';
if (!/^http:\/\/localhost:\d+$/.test(BASE)) throw new Error('local server only');
const PASSWORD = 'Passw0rd!x';
const results = [];
const step = async (name, run) => { try { await run(); results.push(['PASS', name]); console.log('PASS', name); } catch (error) { results.push(['FAIL', name, String(error.message).slice(0, 300)]); console.log('FAIL', name, '-', String(error.message).slice(0, 300)); } };

async function signIn(key) {
  const r = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `${key}@example.test`, password: PASSWORD, returnSecureToken: true }) });
  const body = await r.json(); assert.ok(body.idToken, `sign-in failed for ${key}`);
  return { uid: body.localId, token: body.idToken };
}
const client = (platform, session) => ({
  platform, ...session,
  async api(action, body = {}) {
    const headers = { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json', ...(platform === 'android' ? { 'X-NairRoot-App': '1.0.0+13' } : { Origin: BASE }) };
    const r = await fetch(`${BASE}/api/member/${action}`, { method: 'POST', headers, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    return { status: r.status, data };
  },
  async firestore(path, init = {}) {   // a signed-in client read/write, so the security rules apply
    const r = await fetch(`${FS}/v1/projects/demo-x/databases/(default)/documents${path.startsWith(':') ? '' : '/'}${path}`, { ...init, headers: { Authorization: `Bearer ${session.token}`, 'content-type': 'application/json', ...(init.headers ?? {}) } });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  },
});
const admin = (path, init = {}) => fetch(`${FS}/v1/projects/demo-x/databases/(default)/documents/${path}`, { ...init, headers: { Authorization: 'Bearer owner', 'content-type': 'application/json', ...(init.headers ?? {}) } });

await admin('introductions/i1', { method: 'DELETE' });   // start from a clean slate (the seed created one directly)
const web = client('web', await signIn('ananya'));
const android = client('android', await signIn('arjun'));
let introId, convId;
const text = r => JSON.stringify(r.data);

await step('android: Discover lists the web member (age and gender rules applied by the server)', async () => {
  const r = await android.api('discover', {}); assert.equal(r.status, 200); assert.ok(r.data.profiles.some(p => p.uid === web.uid), text(r));
});
await step('web: Discover lists the Android member', async () => {
  const r = await web.api('discover', {}); assert.equal(r.status, 200); assert.ok(r.data.profiles.some(p => p.uid === android.uid), text(r));
});
await step('android introduces to web (idempotent on retry)', async () => {
  const a = await android.api('introduce', { recipientId: web.uid }); assert.equal(a.status, 200, text(a)); introId = a.data.id;
  const b = await android.api('introduce', { recipientId: web.uid }); assert.equal(b.data.id, introId);
});
await step('web sees the introduction from Android through its own Firestore query (rules)', async () => {
  const q = { structuredQuery: { from: [{ collectionId: 'introductions' }], where: { compositeFilter: { op: 'AND', filters: [
    { fieldFilter: { field: { fieldPath: 'recipientId' }, op: 'EQUAL', value: { stringValue: web.uid } } },
    { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'pending' } } }] } } } };
  const r = await web.firestore(':runQuery', { method: 'POST', body: JSON.stringify(q) });
  assert.equal(r.status, 200, text(r)); assert.ok(text(r).includes(introId), 'the pending introduction is visible to the recipient');
});
await step('web accepts; a conversation exists for both', async () => {
  const r = await web.api('accept', { introId }); assert.equal(r.status, 200, text(r)); convId = r.data.id; assert.ok(convId);
  const a = await android.firestore(`conversations/${convId}`); assert.equal(a.status, 200, text(a));
  const w = await web.firestore(`conversations/${convId}`); assert.equal(w.status, 200, text(w));
});
await step('web sends a message; Android reads it (client read) and marks it read', async () => {
  const m = await web.api('message', { convId, messageId: 'WebMessage0000000001', text: 'Hello from the website' }); assert.equal(m.status, 200, text(m));
  const list = await android.firestore(`conversations/${convId}/messages`); assert.equal(list.status, 200, text(list)); assert.ok(text(list).includes('Hello from the website'));
  const read = await android.api('read', { convId, messageId: 'WebMessage0000000001' }); assert.equal(read.status, 200, text(read));
});
await step('Android replies; web reads it (client read)', async () => {
  const m = await android.api('message', { convId, messageId: 'AndMessage0000000001', text: 'Hello from the Android app' }); assert.equal(m.status, 200, text(m));
  const list = await web.firestore(`conversations/${convId}/messages`); assert.equal(list.status, 200, text(list)); assert.ok(text(list).includes('Hello from the Android app'));
});
await step('client-side creation of introductions and messages is refused on both platforms (API only)', async () => {
  for (const c of [web, android]) {
    const r = await c.firestore(`conversations/${convId}/messages/direct-${c.platform}`, { method: 'PATCH', body: JSON.stringify({ fields: { senderId: { stringValue: c.uid }, text: { stringValue: 'bypass' }, createdAt: { integerValue: String(Date.now()) } } }) });
    assert.ok([403, 401].includes(r.status), `${c.platform} direct message write was ${r.status}`);
  }
});
await step('both platforms file a report on the other member (same server action and record)', async () => {
  const a = await android.api('report', { uid: web.uid, note: 'Synthetic report from the Android app' }); assert.equal(a.status, 200, text(a));
  const w = await web.api('report', { uid: android.uid, note: 'Synthetic report from the website' }); assert.equal(w.status, 200, text(w));
});
await step('data access and correction requests from both platforms leave both members signed in and unrestricted', async () => {
  for (const c of [web, android]) for (const type of ['access', 'correction']) { const r = await c.api('data-request', { type }); assert.equal(r.status, 200, `${c.platform} ${type}: ${text(r)}`); }
  for (const c of [web, android]) { const r = await c.api('discover', {}); assert.equal(r.status, 200, `${c.platform} session after requests`); }
  const fresh = await signIn('ananya'); assert.ok(fresh.token, 'sign-in still works');
  const own = await web.firestore(`users/${web.uid}`); assert.equal(own.status, 200, 'own account is still readable under the release rules');
});
await step('a block made on the website (client write) is honoured for Android, and the other direction on Android', async () => {
  const now = String(Date.now());
  const block = await web.firestore(`blocks/${web.uid}_${android.uid}`, { method: 'PATCH', body: JSON.stringify({ fields: { id: { stringValue: `${web.uid}_${android.uid}` }, blockerUid: { stringValue: web.uid }, blockedUid: { stringValue: android.uid }, createdAt: { integerValue: now } } }) });
  assert.equal(block.status, 200, text(block));
  const seen = await android.api('profile', { uid: web.uid }); assert.ok([403, 404].includes(seen.status), `the blocked member can still open the blocker's profile (${seen.status})`);
  const back = await web.api('profile', { uid: android.uid }); assert.ok([403, 404].includes(back.status), 'the blocker can still open the blocked profile');
});
await step('deletion requested on Android ends Android access, hides the member from web, and does not affect web', async () => {
  const d = await android.api('delete-account', { note: 'synthetic' }); assert.equal(d.status, 200, text(d));
  const after = await android.api('discover', {}); assert.ok([401, 403, 404].includes(after.status), `discover after deletion request was ${after.status}`);
  const list = await web.api('discover', {}); assert.equal(list.status, 200); assert.ok(!list.data.profiles.some(p => p.uid === android.uid), 'deleted-pending member is not shown');
});
const failed = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - failed.length}/${results.length} journey steps passed`);
process.exit(failed.length ? 1 : 0);
