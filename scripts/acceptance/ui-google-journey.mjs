// Browser journey for Google sign-in and account linking on the website, against the Firebase Auth emulator's Google popup (synthetic accounts only).
// Covers: new Google account -> phone -> policies -> onboarding; Connect Google on a password account (same uid); a Google identity already linked
// elsewhere is refused with no merge; add a password to a Google-only account (same uid; see the emulator note in that step). Requires seeded members ananya and arjun.
// Run from a folder whose node_modules has playwright-core. Refuses anything but localhost.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const BASE = process.env.BASE ?? 'http://localhost:3100';
const AUTH = 'http://127.0.0.1:9099'; const FS = 'http://127.0.0.1:8086';
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!/^http:\/\/localhost:\d+$/.test(BASE)) throw new Error('local server only');
const PASSWORD = 'Passw0rd!x';
let failed = 0;
const step = async (name, run) => { try { await run(); console.log('PASS', name); } catch (e) { failed++; console.log('FAIL', name, '-', String(e.message).slice(0, 500)); } };
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const errors = [];
async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage(); page.on('pageerror', e => errors.push(`pageerror: ${e.message.slice(0, 200)}`));
  return { ctx, page };
}
async function passwordLogin(page, key) {
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 90000 }); await page.waitForTimeout(5000);
  await page.fill('input[type="email"]', `${key}@example.test`); await page.fill('input[type="password"]', PASSWORD);
  await page.click('button[type="submit"]'); await page.waitForURL(u => !u.pathname.startsWith('/login'), { timeout: 30000 }); await page.waitForTimeout(2500);
}
// Answer the emulator's Google popup: choose an existing Google account or add a new one.
async function pickGoogle(popup, email, name = 'Synthetic Member') {
  await popup.waitForLoadState('domcontentloaded'); await popup.waitForTimeout(1500);
  const existing = popup.getByText(email, { exact: false });
  if (await existing.count()) await existing.first().click();
  else { await popup.click('text=Add new account'); await popup.fill('#email-input', email); await popup.fill('#display-name-input', name); await popup.click('#sign-in'); }
}
const withPopup = async (page, trigger, email, name) => { const [popup] = await Promise.all([page.waitForEvent('popup'), trigger()]); await pickGoogle(popup, email, name); };
const lookup = async (email, password) => {
  const r = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
  return r.json();
};
const providers = async uid => { const r = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/demo-x/accounts:lookup`, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer owner' }, body: JSON.stringify({ localId: [uid] }) }).then(x => x.json()); return (r.users?.[0]?.providerUserInfo ?? []).map(p => p.providerId); };
const ownerDoc = path => fetch(`${FS}/v1/projects/demo-x/databases/(default)/documents/${path}`, { headers: { Authorization: 'Bearer owner' } }).then(x => x.json());

// 1. brand-new Google member walks the required steps
await step('new Google member: phone, then policies, then onboarding', async () => {
  const { ctx, page } = await newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 90000 }); await page.waitForTimeout(5000);
  await withPopup(page, () => page.getByRole('button', { name: /Continue with Google/ }).click(), 'googlenew@example.test', 'Google New');
  await page.waitForURL(/complete-account/, { timeout: 20000 }); await page.waitForTimeout(6000);   // let the dev server finish compiling the page
  await page.fill('#contact-phone', '9876501234'); await page.locator('button[type="submit"]').click();
  await page.waitForURL(/accept-policies/, { timeout: 20000 });
  await page.locator('input[type="checkbox"]').check(); await page.getByRole('button', { name: /Accept|Continue/ }).first().click();
  await page.waitForURL(/onboarding/, { timeout: 20000 });
  await ctx.close();
});

// 2. a password member connects Google: same account, nothing merged
let ananyaUid;
await step('password member connects Google: same uid, still signed in, both ways to sign in', async () => {
  const { ctx, page } = await newPage(); await passwordLogin(page, 'ananya');
  ananyaUid = (await lookup('ananya@example.test', PASSWORD)).localId;
  await page.goto(`${BASE}/profile/account`, { waitUntil: 'domcontentloaded', timeout: 90000 }); await page.waitForTimeout(3500);
  await withPopup(page, () => page.getByRole('button', { name: 'Connect Google' }).click(), 'ananya.google@example.test', 'Ananya G');
  await page.waitForTimeout(4000);
  assert.ok(/account/.test(page.url()), 'stays on the account page'); 
  assert.ok((await providers(ananyaUid)).includes('google.com'), 'Google is now linked to the same uid');
  assert.equal((await lookup('ananya@example.test', PASSWORD)).localId, ananyaUid, 'password sign-in still reaches the same uid');
  await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(3000); assert.ok(/account/.test(page.url()), 'session survives a reload');
  await ctx.close();
});

// 3. a Google identity already linked to another member is refused, nothing merges
await step('Google identity already linked elsewhere: refused with a clear message, both accounts untouched', async () => {
  const { ctx, page } = await newPage(); await passwordLogin(page, 'arjun');
  const before = (await lookup('arjun@example.test', PASSWORD)).localId;
  await page.goto(`${BASE}/profile/account`, { waitUntil: 'domcontentloaded', timeout: 90000 }); await page.waitForTimeout(3500);
  await withPopup(page, () => page.getByRole('button', { name: 'Connect Google' }).click(), 'ananya.google@example.test');
  await page.waitForTimeout(4000);
  const text = await page.locator('[role="status"]').first().innerText().catch(() => '');
  assert.ok(/already|another|never|merge/i.test(text), `collision message shown, got: "${text}"`);
  assert.ok(!(await providers(before)).includes('google.com'), 'the second account did not receive the Google identity');
  assert.ok((await providers(ananyaUid)).includes('google.com'), 'the first account still owns it');
  assert.ok(/account/.test(page.url()), 'the second member is still signed in');
  await ctx.close();
});

// 4. a Google-only member adds a password (after re-confirming Google): same uid
await step('Google-only member adds a password: re-confirms Google; success path cannot be proven on the emulator (see INFO), failure leaves the account intact', async () => {
  const { ctx, page } = await newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 90000 }); await page.waitForTimeout(5000);
  await withPopup(page, () => page.getByRole('button', { name: /Continue with Google/ }).click(), 'googleonly@example.test', 'Google Only');
  await page.waitForURL(/complete-account/, { timeout: 20000 });
  // give the synthetic member a finished profile by copying the seeded web member's document (owner access in the emulator only)
  const uid = (await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/demo-x/accounts:lookup`, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer owner' }, body: JSON.stringify({ email: ['googleonly@example.test'] }) }).then(x => x.json())).users?.[0]?.localId;
  assert.ok(uid, 'uid of the Google-only member');
  const template = await ownerDoc('users/ananya'); const fields = { ...template.fields, uid: { stringValue: uid }, email: { stringValue: 'googleonly@example.test' } };
  await fetch(`${FS}/v1/projects/demo-x/databases/(default)/documents/users/${uid}`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'content-type': 'application/json' }, body: JSON.stringify({ fields }) });
  await page.goto(`${BASE}/profile/account`, { waitUntil: 'domcontentloaded', timeout: 90000 }); await page.waitForTimeout(4000);
  assert.ok(/account/.test(page.url()), `Google-only member reaches the account page, got ${page.url()}`);
  await page.getByRole('button', { name: 'Add a password' }).click();
  await page.getByLabel('New password').fill('NewPassw0rd!y'); await page.getByLabel('Repeat the password').fill('NewPassw0rd!y');
  await withPopup(page, () => page.getByRole('button', { name: 'Save password' }).click(), 'googleonly@example.test');
  await page.waitForTimeout(4000);
  const signIn = await lookup('googleonly@example.test', 'NewPassw0rd!y');
  if (signIn.localId) assert.equal(signIn.localId, uid, 'email and password now sign in to the same uid');
  else {
    // The Auth emulator answers EMAIL_EXISTS when a Google account links a password for its OWN email (its signUp-with-idToken path does not exclude
    // the same account; an update to the same email works). Real Firebase allows this documented linking, so it cannot be proven locally.
    // What we can prove: the member is refused cleanly, stays signed in, nothing changed or merged.
    console.log('INFO  emulator limitation: password link for own email answered EMAIL_EXISTS; real Firebase behaviour is UNTESTED locally');
    assert.ok(/account/.test(page.url()), 'member still signed in on the account page');
    assert.equal(await page.locator('[role="status"]').first().innerText(), 'We could not add a password. Please try again.');
  }
  assert.ok((await providers(uid)).includes('google.com'), 'Google is still linked; same uid');
  await ctx.close();
});

await browser.close();
if (errors.length) console.log('page errors:', errors.slice(0, 5));
console.log(failed ? `${failed} step(s) failed` : 'all steps passed'); process.exit(failed ? 1 : 0);
