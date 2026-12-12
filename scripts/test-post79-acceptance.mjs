import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, matrix } from './check-post79-acceptance.mjs';

test('links every original requirement and keeps the G03 search link separate from the capability count', () => {
  const rows = check(matrix);
  assert.equal(rows.length, 161);
  assert.equal(new Set(rows.map(row => row.capability)).size, 160);
  assert.equal(rows.find(row => row.id === 'USE-G03').capability, 'G03');
  assert.equal(rows.filter(row => row.draft).flatMap(row => row.requirements).length, 4);
  assert.equal(rows.flatMap(row => row.requirements).length, 132);
  assert.equal(rows.find(row => row.id === 'W14').release, null);
  assert.equal(rows.find(row => row.id === 'AW09').release, 'v7.9.0');
});

for (const [name, pattern, value, problem] of [
  ['missing item', /^\| `AW09` .*$/m, '', /missing ID AW09/],
  ['duplicate', '`AW09`', '`AW08`', /duplicate ID AW08/],
  ['unexpected item', '`AW09`', '`AW10`', /unknown ID/],
  ['unknown baseline', '| 7.9 |', '| 7.8 |', /baseline/],
  ['unlinked evidence', '48973825158', '1', /missing run/],
  ['missing test', 'e2e/save-feedback.spec.ts)', 'e2e/no-such-test.spec.ts)', /missing test/],
  ['technical sign-off', '| جزئي |', '| مقبول |', /technical status/],
  ['field sign-off', '| معلّق |', '| مقبول |', /field status/],
  ['blank blocker', /\| [^|\n]+ \|\r?\n(?=\| `AW09`)/, '| |\n', /missing blocker/],
]) {
  test('rejects ' + name, () => {
    const changed = matrix.replace(pattern, value);
    assert.notEqual(changed, matrix, 'mutation must affect the fixture');
    assert.throws(() => check(changed), problem);
  });
}
