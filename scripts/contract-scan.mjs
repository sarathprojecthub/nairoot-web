// Finds every memberRequest('<action>', JSON.stringify({ ...keys })) call in a source tree, so both repos can check call sites against
// contracts/member-api.v1.json. The same file lives in both repos (the contract sync test compares them).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export function sourceFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) out.push(path);
  }
  return out;
}

function topLevelKeys(body) {
  const keys = [];
  let depth = 0, token = '';
  const flush = () => { const t = token.trim(); token = ''; if (!t || t.startsWith('...')) return; const m = t.match(/^([A-Za-z_]\w*)\s*(?::|$)/); if (m) keys.push(m[1]); };
  for (const ch of body) {
    if ('({['.includes(ch)) depth++;
    if (')}]'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) flush(); else token += ch;
  }
  flush();
  return keys;
}

export function findCalls(text) {
  const calls = [];
  const pattern = /memberRequest(?:<[^(]*?>)?\(\s*'([a-z-]+)'/g;
  for (let match; (match = pattern.exec(text));) {
    const rest = text.slice(pattern.lastIndex, pattern.lastIndex + 600);
    const open = rest.match(/^\s*,\s*JSON\.stringify\(\{/);
    let keys = null;
    if (open) {
      let depth = 1, body = '';
      for (let i = open[0].length; i < rest.length && depth > 0; i++) {
        if (rest[i] === '{') depth++;
        if (rest[i] === '}') depth--;
        if (depth > 0) body += rest[i];
      }
      keys = topLevelKeys(body);
    }
    calls.push({ action: match[1], keys });
  }
  return calls;
}

export function scanTree(dir) {
  return sourceFiles(dir).flatMap(file => findCalls(readFileSync(file, 'utf8')).map(call => ({ ...call, file })));
}
