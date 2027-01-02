import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { GENERAL_REPORT_REASONS, URGENT_REPORT_OPTIONS } from './reportReasons';

test('the website offers the same report choices as the Android report sheet', () => {
  assert.equal(URGENT_REPORT_OPTIONS.length, 4);
  const android = join(__dirname, '..', '..', '..', 'matrimony-app', 'src', 'components', 'ReportSheet.tsx');
  if (!existsSync(android)) return;
  const source = readFileSync(android, 'utf8');
  for (const { category, label } of URGENT_REPORT_OPTIONS) assert.ok(source.includes(`label: '${label}', category: '${category}'`), `Android differs for ${category}`);
  for (const reason of GENERAL_REPORT_REASONS) assert.ok(source.includes(`'${reason}'`), `Android is missing ${reason}`);
});
