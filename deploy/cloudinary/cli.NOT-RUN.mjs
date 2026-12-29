#!/usr/bin/env node
// Run this yourself in a normal terminal (it needs a real TTY for hidden prompts). Nothing here is run by Claude.
// Keys and secrets are typed at hidden prompts; they are never printed, logged, passed as arguments or written to disk.
//
//   node cli.NOT-RUN.mjs folders
//   (folder roles are granted with the previously verified ~/NairRoot-QA-harness/grant-folder-role.mjs --prompt-key)
//   node cli.NOT-RUN.mjs verify --run                                               # synthetic-asset isolation check, cleans up
//
// "admin" = a TEMPORARY Master Admin key created only for this exercise and deleted straight afterwards. The two exposed keys
// (ending 5452 and 6415) are refused everywhere, so they receive no new permission and are not used at all.
import { client, verifyIsolation, ROOT, OUTSIDE } from './scope.mjs';

const args = process.argv.slice(2);
const run = args.includes('--run');
const [command, ...rest] = args.filter(a => a !== '--run');

function ask(label) {
  return new Promise(resolve => {
    if (!process.stdin.isTTY) { console.error('This needs an interactive terminal.'); process.exit(2); }
    process.stderr.write(label + ': ');
    const stdin = process.stdin; stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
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
const credential = async name => {
  const key = await ask(`${name} API key`);
  if (!/^[0-9]{10,20}$/.test(key)) throw new Error(`${name} key does not look like a Cloudinary key`);
  return client({ key, secret: await ask(`${name} API secret`) });
};

if (command === 'folders') {
  const { status, folders } = await (await credential('temporary admin')).rootFolders();
  console.log('HTTP', status);
  for (const f of folders) console.log(`  ${f.name}  external_id=${f.id ?? '(none)'}`);
  console.log(`Use the external_id of "${ROOT}" only. "${OUTSIDE}" must NOT be listed (it is the synthetic outside folder).`);
} else if (command === 'verify') {
  console.log(`Creates and deletes only synthetic assets in ${ROOT}/probe and ${OUTSIDE}. Never touches any other path.`);
  if (!run) { console.log('dry run: add --run to execute (asks for admin, runtime and operator keys and secrets)'); process.exit(0); }
  const admin = await credential('temporary admin'), runtime = await credential('runtime'), operator = await credential('operator');
  const result = await verifyIsolation({ admin, runtime, operator });
  for (const r of result.rows) console.log(`${r.result.padEnd(4)}  ${r.name}  [${r.detail}]`);
  console.log(result.ok ? '\nRESULT: PASS. Keys are isolated as intended.' : '\nRESULT: FAIL. Do not use these keys. Leftovers: ' + (result.leftovers.join(', ') || 'none'));
  process.exit(result.ok ? 0 : 1);
} else {
  console.error('commands: folders | verify [--run]'); process.exit(2);
}
