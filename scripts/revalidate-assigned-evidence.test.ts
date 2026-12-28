import assert from 'node:assert/strict';
import test from 'node:test';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { assignedEvidence } from '../src/lib/server/adminEvidence';

function fixture(overrides: Record<string, Record<string, unknown>> = {}) {
  const records: Record<string, Record<string, unknown>> = {
    'admins/moderator': { active: true, permissions: { viewReports: true, manageProfiles: true, viewMessages: true } },
    'reports/case1': { status: 'pending', reportedUid: 'subject' },
    'moderationCaseAssignments/case1': { assignedUid: 'moderator', active: true, expiresAt: Date.now() + 60_000 },
    ...overrides,
  };
  const db = { doc: (id: string) => id } as unknown as Firestore;
  const tx = { getAll: async (...paths: string[]) => paths.map(path => ({
    exists: Object.hasOwn(records, path),
    data: () => records[path],
    get: (field: string) => field.split('.').reduce<unknown>((value, key) =>
      value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined, records[path]),
  })) } as unknown as Transaction;
  return { db, tx };
}

const actor = { uid: 'moderator', authTime: 100 };

test('assigned evidence requires an active matching assignment, open report and unexpired case', async () => {
  const allowed = fixture();
  assert.ok(await assignedEvidence(allowed.db, allowed.tx, actor, 'case1', 'manageProfiles'));
  const deniedCases: Array<Record<string, Record<string, unknown>>> = [
    { 'moderationCaseAssignments/case1': { assignedUid: 'another-reviewer', active: true, expiresAt: Date.now() + 60_000 } },
    { 'moderationCaseAssignments/case1': { assignedUid: 'moderator', active: true, expiresAt: Date.now() - 1 } },
    { 'reports/case1': { status: 'closed', reportedUid: 'subject' } },
  ];
  for (const overrides of deniedCases) {
    const denied = fixture(overrides);
    assert.equal(await assignedEvidence(denied.db, denied.tx, actor, 'case1', 'manageProfiles'), null);
  }
});

test('locked operator and stale operator session lose assigned evidence access', async () => {
  const allowed = fixture();
  assert.ok(await assignedEvidence(allowed.db, allowed.tx, actor, 'case1', 'viewMessages'));
  const deniedCases: Array<Record<string, Record<string, unknown>>> = [
    { 'accountDeletionLocks/moderator': { source: 'synthetic-test' } },
    { 'admins/moderator': { active: true, minAuthTime: 101, permissions: { viewReports: true, viewMessages: true } } },
  ];
  for (const overrides of deniedCases) {
    const denied = fixture(overrides);
    assert.equal(await assignedEvidence(denied.db, denied.tx, actor, 'case1', 'viewMessages'), null);
  }
});
