#!/usr/bin/env node
// Helper for replacing the exposed Cloudinary keys with ONE key limited to the staging folder. NOT RUN.
// Secrets are typed at hidden prompts; they are never printed, logged, put in arguments, environment variables or files.
// Write calls (grant, probe, cleanup) only print the request unless you add --run.
//
//   node cloudinary-scope-key.NOT-RUN.mjs folders                       list root folders and their external ids (admin key)
//   node cloudinary-scope-key.NOT-RUN.mjs grant <external_id> [--run]   give the NEW key a folder role on nairroot-staging (admin key)
//   node cloudinary-scope-key.NOT-RUN.mjs probe [--run]                 prove the NEW key can upload inside and cannot outside
//   node cloudinary-scope-key.NOT-RUN.mjs cleanup <public_id>... [--run] delete the probe assets by exact id (admin key)
//
// "admin key" = an existing key that still has an Admin-level role (the exposed keys, until they are retired). The NEW key must
// be created in the Console with the Media Library User role (Admin-level roles make folder roles irrelevant per Cloudinary's docs).
import { createHash } from 'node:crypto';

const CLOUD = 'dxee0x4hf';
const ROOT = 'nairroot-staging';
const OUTSIDE = 'zz-scope-probe';                         // harmless folder name that exists nowhere in production
const ROLE = process.env.CLOUDINARY_FOLDER_ROLE || 'cld::role::folder::contributor'; // upload only; no delete. Role id unverified.
const base = `https://api.cloudinary.com/v1_1/${CLOUD}`;
const args = process.argv.slice(2);
const run = args.includes('--run');
const [command, ...rest] = args.filter(a => a !== '--run');

function ask(label) {
  return new Promise(resolve => {
    process.stderr.write(label + ': ');
    const stdin = process.stdin;
    if (!stdin.isTTY) { console.error('\nneeds an interactive terminal'); process.exit(2); }
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    let value = '';
    const onData = chunk => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') { stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); process.stderr.write('\n'); return resolve(value.trim()); }
        if (ch === '\u0003') process.exit(130);
        if (ch === '\u007f') value = value.slice(0, -1); else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}
const basic = (key, secret) => 'Basic ' + Buffer.from(`${key}:${secret}`).toString('base64');
const say = (...a) => console.log(...a);
const brief = async r => { const j = await r.json().catch(() => ({})); return { status: r.status, error: j.error?.message, success: j.success }; };

async function folders() {
  const auth = basic(await ask('admin API key'), await ask('admin API secret'));
  const r = await fetch(`${base}/folders`, { headers: { Authorization: auth }, redirect: 'error' });
  const j = await r.json().catch(() => ({}));
  say('HTTP', r.status, j.error?.message ?? '');
  for (const f of j.folders ?? []) say(`  ${f.name}  external_id=${f.external_id ?? '(none)'}`);
  say(`Pick the external_id of "${ROOT}" ONLY. Do not use any other folder.`);
}

async function grant(externalId) {
  if (!/^[A-Za-z0-9]{10,64}$/.test(externalId ?? '')) throw new Error('give the external_id of the nairroot-staging folder');
  const body = JSON.stringify({ principal: { id: await ask('NEW API key (the key string, not the secret)'), type: 'apiKey' }, operation: 'add', roles: [ROLE] });
  say(`POST ${base}/folder_operations/invite/${externalId}  roles=${ROLE}  principal.type=apiKey`);
  if (!run) return say('dry run: add --run to send (will ask for the admin key and secret next)');
  const auth = basic(await ask('admin API key'), await ask('admin API secret'));
  const r = await fetch(`${base}/folder_operations/invite/${externalId}`, { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body, redirect: 'error' });
  say(await brief(r));
}

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
async function upload(key, secret, folder, stamp) {
  const publicId = `${folder}/scope-check-${stamp}`;
  const params = { asset_folder: folder, overwrite: 'false', public_id: publicId, timestamp: String(Math.floor(Date.now() / 1000)), type: 'authenticated' };
  const signature = createHash('sha256').update(Object.entries(params).map(([k, v]) => `${k}=${v}`).join('&') + secret).digest('hex');
  const form = new FormData();
  form.append('file', PNG);
  for (const [k, v] of Object.entries({ ...params, api_key: key, signature })) form.append(k, v);
  const r = await fetch(`${base}/image/upload`, { method: 'POST', body: form, redirect: 'error' });
  return { publicId, ...(await brief(r)) };
}

async function probe() {
  const stamp = Date.now();
  say(`inside : upload to ${ROOT}/probe  -> expect HTTP 200`);
  say(`outside: upload to ${OUTSIDE}      -> expect HTTP 4xx (denied). 200 means the restriction does NOT work.`);
  if (!run) return say('dry run: add --run to send (will ask for the NEW key and secret)');
  const key = await ask('NEW API key'), secret = await ask('NEW API secret');
  const inside = await upload(key, secret, `${ROOT}/probe`, stamp);
  const outside = await upload(key, secret, OUTSIDE, stamp);
  say('inside :', inside); say('outside:', outside);
  say(inside.status === 200 && outside.status >= 400 && outside.status < 500 ? 'RESULT: scoped as intended' : 'RESULT: NOT as intended; do not use this key');
  say('Delete leftovers with:  cleanup', ...[inside, outside].filter(x => x.status === 200).map(x => x.publicId), '--run');
}

async function cleanup(ids) {
  if (!ids.length || !ids.every(id => new RegExp(`^(${ROOT}/probe|${OUTSIDE})/scope-check-[0-9]{13}$`).test(id))) throw new Error('only exact scope-check probe ids are accepted');
  const qs = ids.map(id => 'public_ids[]=' + encodeURIComponent(id)).join('&');
  say(`DELETE ${base}/resources/image/authenticated  ids=${ids.length}`, ids);
  if (!run) return say('dry run: add --run to send (will ask for the admin key and secret)');
  const auth = basic(await ask('admin API key'), await ask('admin API secret'));
  const r = await fetch(`${base}/resources/image/authenticated?${qs}&invalidate=true`, { method: 'DELETE', headers: { Authorization: auth }, redirect: 'error' });
  const j = await r.json().catch(() => ({}));
  say('HTTP', r.status, JSON.stringify(j.deleted ?? j.error ?? {}));
}

const table = { folders, grant: () => grant(rest[0]), probe, cleanup: () => cleanup(rest) };
if (!table[command]) { console.error('commands: folders | grant <external_id> | probe | cleanup <public_id>...'); process.exit(2); }
await table[command]();
