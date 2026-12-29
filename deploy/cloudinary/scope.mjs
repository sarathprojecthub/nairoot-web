// Logic for verifying that the Cloudinary replacement keys are folder-restricted. Pure functions with injected fetch, so the
// decision rules are unit-tested without any network or credential. Secrets exist only inside the closures that sign requests;
// nothing here prints, logs or returns a key, a secret or an Authorization header.
import { createHash } from 'node:crypto';

export const CLOUD = 'dxee0x4hf';
export const ROOT = 'nairroot-staging';
export const OUTSIDE = 'zz-scope-probe';          // a synthetic folder that must not exist anywhere in the account
export const EXPOSED_KEY_SUFFIXES = ['5452', '6415'];   // the two keys being retired; never used, never granted anything
const PROBE_ID = new RegExp(`^(${ROOT}/probe|${OUTSIDE})/scope-(seed|rt|op)-[0-9]{13}(-[a-z]+)?$`);
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

export const isProbeId = id => typeof id === 'string' && PROBE_ID.test(id);
export const isExposedKey = key => EXPOSED_KEY_SUFFIXES.some(s => String(key).endsWith(s));

export function client({ key, secret, fetchImpl = fetch, cloud = CLOUD }) {
  if (isExposedKey(key)) throw new Error('Refusing to use one of the exposed keys. Create a new key instead.');
  const base = `https://api.cloudinary.com/v1_1/${cloud}`;
  const auth = 'Basic ' + Buffer.from(`${key}:${secret}`).toString('base64');
  const json = async res => ({ status: res.status, body: await res.json().catch(() => ({})) });
  const api = async (method, path, body) => json(await fetchImpl(base + path, {
    method, redirect: 'error', headers: { Authorization: auth, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body),
  }));
  return {
    /** Signed upload exactly like the app's (type authenticated, asset_folder set). Only synthetic probe ids are accepted. */
    async upload(publicId, folder) {
      if (!isProbeId(publicId)) throw new Error('not a probe id');
      const params = { asset_folder: folder, overwrite: 'false', public_id: publicId, timestamp: String(Math.floor(Date.now() / 1000)), type: 'authenticated' };
      const signature = createHash('sha256').update(Object.entries(params).map(([k, v]) => `${k}=${v}`).join('&') + secret).digest('hex');
      const form = new FormData();
      form.append('file', PNG);
      for (const [k, v] of Object.entries({ ...params, api_key: key, signature })) form.append(k, v);
      const res = await fetchImpl(`${base}/image/upload`, { method: 'POST', body: form, redirect: 'error' });
      const { status, body } = await json(res);
      return { status, version: body.version, format: body.format, publicId: body.public_id };
    },
    async read(publicId) {   // Admin API: single asset
      const { status } = await api('GET', `/resources/image/authenticated/${publicId.split('/').map(encodeURIComponent).join('/')}`);
      return status;
    },
    async list(prefix) {     // Admin API: assets by prefix; returns { status, count }
      const { status, body } = await api('GET', `/resources/image/authenticated?prefix=${encodeURIComponent(prefix)}&max_results=20`);
      return { status, count: Array.isArray(body.resources) ? body.resources.length : 0 };
    },
    async remove(publicId) { // true only when Cloudinary says that exact id was deleted
      if (!isProbeId(publicId)) throw new Error('not a probe id');
      const { status, body } = await api('DELETE', `/resources/image/authenticated?public_ids[]=${encodeURIComponent(publicId)}&invalidate=true`);
      return status === 200 && body.deleted?.[publicId] === 'deleted';
    },
    async rootFolders() {
      const { status, body } = await api('GET', '/folders');
      return { status, folders: (body.folders ?? []).map(f => ({ name: f.name, id: f.external_id })) };
    },
    /** Delivery check: GET the authenticated image through the CDN with a URL signed by THIS key's secret. */
    async deliver(version, publicId, format) {
      const path = `v${version}/${publicId}.${format}`;
      const sig = createHash('sha256').update(path + secret).digest('base64url').slice(0, 8);
      const res = await fetchImpl(`https://res.cloudinary.com/${cloud}/image/authenticated/s--${sig}--/${path}`, { redirect: 'error' });
      await res.arrayBuffer().catch(() => undefined);
      return res.status;
    },
  };
}

const denied = status => status >= 400 && status < 500;

/** Runs the whole isolation check with synthetic assets only. Returns { rows, ok, leftovers }. */
export async function verifyIsolation({ admin, runtime, operator, stamp = String(Date.now()) }) {
  const rows = []; const created = new Set();
  const check = (name, pass, detail) => rows.push({ name, result: pass ? 'PASS' : 'FAIL', detail });
  const info = (name, detail) => rows.push({ name, result: 'INFO', detail });
  const id = (folder, kind, extra = '') => `${folder}/scope-${kind}-${stamp}${extra}`;
  const track = r => { if (r.publicId) created.add(r.publicId); return r; };

  const { status: fs, folders } = await admin.rootFolders();
  check('admin credential works', fs === 200, `HTTP ${fs}`);
  if (fs !== 200) return { rows, ok: false, leftovers: [] };
  if (folders.some(f => f.name === OUTSIDE)) {
    check(`synthetic folder ${OUTSIDE} must not pre-exist`, false, 'it exists; refusing to continue');
    return { rows, ok: false, leftovers: [] };
  }
  try {
    const inSeed = track(await admin.upload(id(`${ROOT}/probe`, 'seed'), `${ROOT}/probe`));
    const outSeed = track(await admin.upload(id(OUTSIDE, 'seed'), OUTSIDE));
    const opTarget = track(await admin.upload(id(`${ROOT}/probe`, 'op', '-del'), `${ROOT}/probe`));
    check('admin created synthetic inside/outside/operator assets', [inSeed, outSeed, opTarget].every(r => r.status === 200), [inSeed.status, outSeed.status, opTarget.status].join('/'));
    if (![inSeed, outSeed, opTarget].every(r => r.status === 200)) return { rows, ok: false, leftovers: [...created] };

    // Runtime key: may write inside only, may not delete, reads follow the folder.
    const rtIn = track(await runtime.upload(id(`${ROOT}/probe`, 'rt'), `${ROOT}/probe`));
    check('runtime: write inside folder is allowed', rtIn.status === 200, `HTTP ${rtIn.status}`);
    const rtOut = track(await runtime.upload(id(OUTSIDE, 'rt'), OUTSIDE));
    check('runtime: write outside folder is denied', denied(rtOut.status), `HTTP ${rtOut.status}`);
    const rtFolders = await runtime.rootFolders();
    check('runtime: root folders visible are only the staging root', denied(rtFolders.status) || rtFolders.folders.every(f => f.name === ROOT), `HTTP ${rtFolders.status}, ${rtFolders.folders.length} visible`);
    const rtReadIn = await runtime.read(inSeed.publicId);
    const rtReadOut = await runtime.read(outSeed.publicId);
    check('runtime: read inside (positive control)', rtReadIn === 200, `HTTP ${rtReadIn}`);
    check('runtime: read outside is denied', rtReadIn === 200 && denied(rtReadOut), `HTTP ${rtReadOut}`);
    const rtListOut = await runtime.list(`${OUTSIDE}/`);
    const adminListOut = await admin.list(`${OUTSIDE}/`);
    check('runtime: listing outside shows nothing', adminListOut.count > 0 && (denied(rtListOut.status) || rtListOut.count === 0), `HTTP ${rtListOut.status}, ${rtListOut.count} visible vs ${adminListOut.count} real`);
    check('runtime: cannot delete inside asset', !(await runtime.remove(inSeed.publicId)), 'delete refused');
    check('runtime: cannot delete outside asset', !(await runtime.remove(outSeed.publicId)), 'delete refused');
    const dIn = await runtime.deliver(inSeed.version, inSeed.publicId, inSeed.format);
    check('runtime: signed delivery of inside asset works (app photo path)', dIn === 200, `HTTP ${dIn}`);
    const dOut = await runtime.deliver(outSeed.version, outSeed.publicId, outSeed.format);
    info('runtime: signed delivery of OUTSIDE synthetic asset', `HTTP ${dOut}${dOut === 200 ? ' (a leaked runtime secret could sign reads of any authenticated asset in this cloud; folder roles do not limit URL signing)' : ' (not deliverable)'}`);

    // Operator key (account deletion path): list and delete inside by exact id; nothing outside.
    const opFolders = await operator.rootFolders();
    check('operator: root folders visible are only the staging root', denied(opFolders.status) || opFolders.folders.every(f => f.name === ROOT), `HTTP ${opFolders.status}, ${opFolders.folders.length} visible`);
    const opList = await operator.list(`${ROOT}/probe/`);
    check('operator: list inside prefix', opList.status === 200 && opList.count > 0, `HTTP ${opList.status}, ${opList.count} visible`);
    check('operator: delete inside asset by exact id', await operator.remove(opTarget.publicId), 'deleted');
    created.delete(opTarget.publicId);
    check('operator: cannot delete outside asset', !(await operator.remove(outSeed.publicId)), 'delete refused');
    const opOutWrite = track(await operator.upload(id(OUTSIDE, 'op'), OUTSIDE));
    check('operator: write outside folder is denied', denied(opOutWrite.status), `HTTP ${opOutWrite.status}`);
    const opListOut = await operator.list(`${OUTSIDE}/`);
    check('operator: listing outside shows nothing', denied(opListOut.status) || opListOut.count === 0, `HTTP ${opListOut.status}, ${opListOut.count} visible`);

    const stillThere = await admin.read(outSeed.publicId);
    check('admin control: outside asset survived every attempt', stillThere === 200, `HTTP ${stillThere}`);
  } finally {
    // Delete only ids this run created (regex-guarded in remove()).
    for (const publicId of [...created]) if (await admin.remove(publicId).catch(() => false)) created.delete(publicId);
  }
  check('cleanup: all synthetic assets removed', created.size === 0, created.size ? `${created.size} left: ${[...created].join(', ')}` : 'none left');
  return { rows, ok: rows.every(r => r.result !== 'FAIL'), leftovers: [...created] };
}
