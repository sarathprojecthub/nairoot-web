// Browser journey: the website UI and an "Android" API client talk to each other through the local server and emulators (synthetic members only).
// Requires playwright-core (installed outside the repo) and Chrome; run it from a folder whose node_modules has playwright-core.
// Refuses anything but localhost. Exits non-zero if any step fails.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const BASE = process.env.BASE ?? 'http://localhost:3100';
const AUTH = 'http://127.0.0.1:9099'; const FS = 'http://127.0.0.1:8086';
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!/^http:\/\/localhost:\d+$/.test(BASE)) throw new Error('local server only');
const PASSWORD = 'Passw0rd!x';
let failed = 0;
const step = async (name, run) => { try { await run(); console.log('PASS', name); } catch (e) { failed++; console.log('FAIL', name, '-', String(e.message).slice(0, 400)); } };

async function apiSession(key) {
  const r = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `${key}@example.test`, password: PASSWORD, returnSecureToken: true }) });
  const b = await r.json(); assert.ok(b.idToken); return { uid: b.localId, token: b.idToken };
}
const android = async (session, action, body = {}) => {
  const r = await fetch(`${BASE}/api/member/${action}`, { method: 'POST', headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json', 'X-NairRoot-App': '1.0.0+13' }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const fsGet = async (session, path) => { const r = await fetch(`${FS}/v1/projects/demo-x/databases/(default)/documents/${path}`, { headers: { Authorization: `Bearer ${session.token}` } }); return { status: r.status, data: await r.json().catch(() => ({})) }; };

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const errors = [];
async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`pageerror: ${e.message.slice(0, 200)}`));
  return { ctx, page };
}
async function login(page, key) {
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(5000);
  await page.fill('input[type="email"]', `${key}@example.test`);
  await page.fill('input[type="password"]', PASSWORD);
  await page.click('button[type="submit"]');
  await page.waitForURL(u => !u.pathname.startsWith('/login'), { timeout: 30000 });
  await page.waitForTimeout(2500);
}

const arjun = await apiSession('arjun');
const ananya = await apiSession('ananya');
const { ctx, page } = await newPage();
await step('web member signs in', async () => { await login(page, 'ananya'); assert.ok(!page.url().includes('/login')); });

let introId, convId;
await step('Android member introduces; the web Introductions screen shows it and Accept works', async () => {
  const r = await android(arjun, 'introduce', { recipientId: ananya.uid }); assert.equal(r.status, 200, JSON.stringify(r.data)); introId = r.data.id;
  await page.goto(`${BASE}/introductions`, { waitUntil: 'domcontentloaded', timeout: 90000 }); await page.waitForTimeout(4000);
  await page.getByRole('button', { name: 'Accept', exact: true }).first().click();
  await page.waitForTimeout(4000);
  const intro = await fsGet(arjun, `introductions/${introId}`); assert.equal(intro.status, 200); assert.equal(intro.data.fields.status.stringValue, 'accepted');
});
await step('Android sees the conversation created by the web accept', async () => {
  const r = await fsGet(arjun, `introductions/${introId}`); convId = r.data.fields.conversationId?.stringValue;
  if (!convId) { const list = await fetch(`${FS}/v1/projects/demo-x/databases/(default)/documents/conversations`, { headers: { Authorization: 'Bearer owner' } }).then(x => x.json()); convId = list.documents?.[0]?.name.split('/').pop(); }
  assert.ok(convId, 'conversation id'); const c = await fsGet(arjun, `conversations/${convId}`); assert.equal(c.status, 200);
});
await step('web sends a chat message through the UI; Android reads it', async () => {
  await page.goto(`${BASE}/chats/${convId}`, { waitUntil: 'domcontentloaded', timeout: 90000 }); await page.waitForTimeout(4000);
  await page.getByPlaceholder('Write a message…').fill('Namaskaram from the website');
  await page.getByRole('button', { name: 'Send', exact: true }).click(); await page.waitForTimeout(3500);
  const list = await fetch(`${FS}/v1/projects/demo-x/databases/(default)/documents/conversations/${convId}/messages`, { headers: { Authorization: `Bearer ${arjun.token}` } }).then(x => x.json());
  assert.ok(JSON.stringify(list).includes('Namaskaram from the website'), 'Android can read the web message');
});
await step('Android replies through the API; the open web chat shows it live', async () => {
  const id = 'AndroidReply00000001'; // 20 alphanumerics
  const r = await android(arjun, 'message', { convId, messageId: id, text: 'Reply from the Android app' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await page.getByText('Reply from the Android app').waitFor({ timeout: 15000 });
});
await step('web member requests a copy of their data: stays signed in, still has full access', async () => {
  await page.goto(`${BASE}/profile/account`, { waitUntil: 'domcontentloaded', timeout: 90000 }); await page.waitForTimeout(3500);
  await page.getByRole('button', { name: 'Request a copy of my data' }).click();
  await page.getByRole('button', { name: 'Send request' }).click(); await page.waitForTimeout(3500);
  await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(3500);
  assert.ok(page.url().includes('/profile/account'), `still on the account page, got ${page.url()}`);
  await page.goto(`${BASE}/discover`, { waitUntil: 'domcontentloaded', timeout: 90000 }); await page.waitForTimeout(3500);
  assert.ok(page.url().includes('/discover'), `Discover still open, got ${page.url()}`);
  const d = await android(ananya, 'discover', {}); assert.equal(d.status, 200);
});
await ctx.close(); await browser.close();
if (errors.length) console.log('page errors:', errors.slice(0, 5));
console.log(failed ? `${failed} step(s) failed` : 'all steps passed'); process.exit(failed ? 1 : 0);
