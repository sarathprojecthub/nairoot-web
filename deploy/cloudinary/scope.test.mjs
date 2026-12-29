import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { client, verifyIsolation, isExposedKey, isProbeId, ROOT, OUTSIDE } from './scope.mjs';

const KEYS = { adminKey: '111111111111111', adminSecret: 'ADMIN-SECRET-VALUE', rtKey: '222222222222222', rtSecret: 'RUNTIME-SECRET-VALUE', opKey: '333333333333333', opSecret: 'OPERATOR-SECRET-VALUE' };

// A small model of Cloudinary: assets, per-key permissions by folder. `leaky` makes the runtime key unrestricted (a broken grant).
function mockCloudinary({ leaky = false, runtimeCanDelete = false, operatorEverywhere = false } = {}) {
  const assets = new Map(); let version = 100;
  const who = key => ({ [KEYS.adminKey]: 'admin', [KEYS.rtKey]: 'runtime', [KEYS.opKey]: 'operator' })[key];
  const can = (who, action, id) => {
    if (who === 'admin') return true;
    const inside = id.startsWith(ROOT + '/');
    if (who === 'runtime') return action === 'delete' ? runtimeCanDelete : (inside || leaky);
    if (who === 'operator') return inside || operatorEverywhere;
    return false;
  };
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url); const reply = (status, body = {}) => new Response(JSON.stringify(body), { status });
    if (u.hostname === 'res.cloudinary.com') {
      const m = u.pathname.match(/authenticated\/s--([^-]+)--\/v(\d+)\/(.+)\.png$/); if (!m) return reply(404);
      const secret = [KEYS.rtSecret, KEYS.opSecret, KEYS.adminSecret].find(s => createHash('sha256').update(`v${m[2]}/${m[3]}.png` + s).digest('base64url').slice(0, 8) === m[1]);
      return secret && assets.has(decodeURIComponent(m[3])) ? reply(200) : reply(404);
    }
    let actor, key;
    if (init.method === 'POST' && init.body instanceof FormData) {
      key = init.body.get('api_key'); actor = who(key);
      const id = init.body.get('public_id');
      const secret = { admin: KEYS.adminSecret, runtime: KEYS.rtSecret, operator: KEYS.opSecret }[actor];
      const params = ['asset_folder', 'overwrite', 'public_id', 'timestamp', 'type'].map(k => `${k}=${init.body.get(k)}`).join('&');
      if (!actor || createHash('sha256').update(params + secret).digest('hex') !== init.body.get('signature')) return reply(401, { error: { message: 'bad signature' } });
      if (!can(actor, 'write', id)) return reply(403, { error: { message: 'denied' } });
      assets.set(id, { version: ++version }); return reply(200, { public_id: id, version, format: 'png' });
    }
    const [, user] = Buffer.from(init.headers.Authorization.split(' ')[1], 'base64').toString().match(/^([^:]+):/) ?? [];
    actor = who(user); if (!actor) return reply(401);
    const path = decodeURIComponent(u.pathname.replace('/v1_1/dxee0x4hf', ''));
    if (path === '/folders') {
      const all = [{ name: ROOT, external_id: 'ext123456789' }, { name: 'bandhan', external_id: 'ext987654321' }];
      return reply(200, { folders: actor === 'admin' || (actor === 'runtime' && leaky) || (actor === 'operator' && operatorEverywhere) ? all : all.slice(0, 1) });
    }
    if (init.method === 'GET' && path.startsWith('/resources/image/authenticated/')) {
      const id = path.slice('/resources/image/authenticated/'.length); return assets.has(id) && can(actor, 'read', id) ? reply(200, {}) : reply(assets.has(id) ? 403 : 404);
    }
    if (init.method === 'GET' && path === '/resources/image/authenticated') {
      const prefix = u.searchParams.get('prefix'); const hits = [...assets.keys()].filter(i => i.startsWith(prefix) && can(actor, 'read', i));
      return reply(200, { resources: hits.map(public_id => ({ public_id })) });
    }
    if (init.method === 'DELETE') {
      const id = u.searchParams.get('public_ids[]'); const ok = assets.has(id) && can(actor, 'delete', id) && (actor !== 'runtime' || runtimeCanDelete);
      if (ok) assets.delete(id); return reply(200, { deleted: { [id]: ok ? 'deleted' : 'not_found' } });
    }
    return reply(404);
  };
  return { fetchImpl, assets };
}
const make = opts => {
  const m = mockCloudinary(opts);
  const c = (key, secret) => client({ key, secret, fetchImpl: m.fetchImpl });
  return { m, admin: c(KEYS.adminKey, KEYS.adminSecret), runtime: c(KEYS.rtKey, KEYS.rtSecret), operator: c(KEYS.opKey, KEYS.opSecret) };
};

test('a correctly scoped runtime key and operator key pass every check, and nothing is left behind', async () => {
  const { m, ...c } = make();
  const r = await verifyIsolation({ ...c, stamp: '1767000000000' });
  assert.equal(r.ok, true, JSON.stringify(r.rows.filter(x => x.result === 'FAIL')));
  assert.ok(r.rows.filter(x => x.result === 'PASS').length >= 16);
  assert.equal(m.assets.size, 0, 'every synthetic asset was removed');
});

test('a runtime key that is NOT restricted fails write and read isolation, and the run still cleans up', async () => {
  const { m, ...c } = make({ leaky: true });
  const r = await verifyIsolation({ ...c, stamp: '1767000000001' });
  assert.equal(r.ok, false);
  const failed = r.rows.filter(x => x.result === 'FAIL').map(x => x.name);
  assert.ok(failed.includes('runtime: write outside folder is denied'));
  assert.ok(failed.includes('runtime: read outside is denied'));
  assert.ok(failed.includes('runtime: root folders visible are only the staging root'));
  assert.equal(m.assets.size, 0);
});

test('a runtime key that can delete, and an operator key that reaches outside, are both caught', async () => {
  const a = await verifyIsolation({ ...make({ runtimeCanDelete: true }), stamp: '1767000000002' });
  assert.ok(a.rows.some(x => x.result === 'FAIL' && /runtime: cannot delete/.test(x.name)));
  const b = await verifyIsolation({ ...make({ operatorEverywhere: true }), stamp: '1767000000003' });
  assert.ok(b.rows.some(x => x.result === 'FAIL' && /operator: cannot delete outside|operator: write outside/.test(x.name)));
});

test('signed delivery outside the folder is reported as information, not hidden', async () => {
  const r = await verifyIsolation({ ...make(), stamp: '1767000000004' });
  assert.ok(r.rows.some(x => x.result === 'INFO' && /signed delivery of OUTSIDE/.test(x.name)));
});

test('exposed keys are refused as credentials', async () => {
  assert.equal(isExposedKey('100000000005452'), true);
  assert.equal(isExposedKey('100000000006415'), true);
  assert.throws(() => client({ key: '100000000005452', secret: 'x', fetchImpl: async () => new Response('{}') }), /exposed/);
});

test('only exact synthetic probe ids can be uploaded or deleted; real asset paths are refused', async () => {
  const { admin } = make();
  for (const bad of ['nairroot-staging/users/qa-padf-01/photos/abc', 'bandhan/users/x/photos/y', `${ROOT}/probe/scope-seed-123`, `${OUTSIDE}/../bandhan/x`, `${OUTSIDE}/scope-seed-1767000000000/../../x`]) {
    assert.equal(isProbeId(bad), false, bad);
    await assert.rejects(admin.remove(bad), /probe id/);
    await assert.rejects(admin.upload(bad, ROOT), /probe id/);
  }
  assert.equal(isProbeId(`${OUTSIDE}/scope-seed-1767000000000`), true);
  assert.equal(isProbeId(`${ROOT}/users/x/scope-seed-1767000000000`), false, 'only the probe subfolder of the staging root');
  assert.equal(isProbeId(`bandhan/probe/scope-seed-1767000000000`), false);
  assert.equal(isProbeId(`${ROOT}/probe/scope-op-1767000000000-del`), true);
});

test('no secret or key ever appears in the verification output', async () => {
  const r = await verifyIsolation({ ...make(), stamp: '1767000000005' });
  const text = JSON.stringify(r);
  for (const v of Object.values(KEYS)) assert.equal(text.includes(v), false);
});

test('a pre-existing synthetic folder or a bad admin credential stops the run before anything is written', async () => {
  const { m, ...c } = make();
  m.assets.set(`${OUTSIDE}/scope-seed-1767000000000`, { version: 1 });
  const bad = { ...c, admin: client({ key: '999999999999999', secret: 'wrong', fetchImpl: m.fetchImpl }) };
  const r = await verifyIsolation({ ...bad, stamp: '1767000000006' });
  assert.equal(r.ok, false); assert.equal(r.rows.length, 1);
});
