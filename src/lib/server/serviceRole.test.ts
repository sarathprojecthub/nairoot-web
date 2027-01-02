import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathAllowed, serviceRole, surfaceOf, type ServiceRole } from './serviceRole';

const prod = { NODE_ENV: 'production' };

test('production defaults to the website role and never to everything', () => {
  assert.equal(serviceRole(prod), 'site');
  assert.equal(serviceRole({ ...prod, SERVICE_ROLE: 'all' }), 'site');
  assert.equal(serviceRole({ ...prod, SERVICE_ROLE: 'nonsense' }), 'site');
  assert.equal(serviceRole({ ...prod, SERVICE_ROLE: 'member' }), 'member');
  assert.equal(serviceRole({ ...prod, SERVICE_ROLE: 'admin' }), 'admin');
  assert.equal(serviceRole({ NODE_ENV: 'development' }), 'all');
  assert.equal(serviceRole({ ...prod, APP_ENV: 'staging' }), 'all');
});

const admin = ['/admin', '/admin/users/abc', '/admin/reports', '/api/admin/read', '/api/admin/users/u1/status', '/api/admin/reports/r1/review'];
const dev = ['/dev', '/dev/admin', '/api/dev'];
const member = ['/api/member/discover', '/api/member/photo', '/api/member-photo/abc'];
const pages = ['/', '/discover', '/profile', '/chats', '/introductions', '/terms', '/privacy', '/onboarding', '/delete-account', '/support'];

function sweep(role: ServiceRole, expected: { admin: boolean; dev: boolean; member: boolean; pages: boolean; login: boolean }) {
  for (const p of admin) assert.equal(pathAllowed(role, p), expected.admin, `${role} ${p}`);
  for (const p of dev) assert.equal(pathAllowed(role, p), expected.dev, `${role} ${p}`);
  for (const p of member) assert.equal(pathAllowed(role, p), expected.member, `${role} ${p}`);
  for (const p of pages) assert.equal(pathAllowed(role, p), expected.pages, `${role} ${p}`);
  assert.equal(pathAllowed(role, '/login'), expected.login);
  assert.equal(pathAllowed(role, '/api/health'), true);
}
test('site (public website): no admin, no dev, no member API', () => sweep('site', { admin: false, dev: false, member: false, pages: true, login: true }));
test('member (public API): nothing but the member API and health', () => sweep('member', { admin: false, dev: false, member: true, pages: false, login: false }));
test('admin (private service): admin console, its API and sign-in only', () => sweep('admin', { admin: true, dev: false, member: false, pages: false, login: true }));
test('all (development only)', () => sweep('all', { admin: true, dev: true, member: true, pages: true, login: true }));

test('encoded, doubled, cased and traversal variants cannot reach admin or dev from a public role', () => {
  const tricks = ['/%61dmin', '/%41dmin/users', '/Admin', '/ADMIN/users', '//admin', '/admin/', '/%2561dmin', '/api/%61dmin/read', '/API/ADMIN/read', '/x/../admin', '/%2e%2e/admin',
    '/dev/', '/%64ev/admin', '/api//dev', '/admin%2fusers', '/\\admin', '/admin\\users', '/api/dev%00', '/admin%00'];
  for (const role of ['site', 'member'] as const) for (const trick of tricks) assert.equal(pathAllowed(role, trick), false, `${role} ${trick}`);
  for (const trick of ['/%2561dmin', '/x/../discover', '/%zz']) assert.equal(pathAllowed('site', trick), false, trick);
  assert.equal(surfaceOf('/api/member-photo/x'), 'member');
});

test('every route directory in the source tree is classified, so a new admin or dev route cannot slip onto a public role', () => {
  const root = join(__dirname, '..', '..', 'app');
  const top = readdirSync(root).filter(name => statSync(join(root, name)).isDirectory() && !name.startsWith('('));
  for (const name of top) {
    const surface = surfaceOf('/' + name);
    if (name === 'admin') assert.equal(surface, 'admin');
    if (name === 'dev') assert.equal(surface, 'dev');
  }
  const api = readdirSync(join(root, 'api'));
  assert.deepEqual(api.sort(), ['admin', 'dev', 'health', 'member', 'member-photo'], 'new API route groups must be assigned to a role in serviceRole.ts');
});
