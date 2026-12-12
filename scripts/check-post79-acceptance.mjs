import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = path => readFileSync(resolve(root, path), 'utf8');
export const matrix = read('docs/releases/post-7.9-acceptance.md');

// The tag and the later merge have different CI results, despite the same package version.
const baselines = new Map([
  ['بحث 02ec3ad2', {
    release: null, commit: '02ec3ad2eac4489e1e7bd85a24649db219ba2ee5',
    runs: { performance: 48995560099 },
  }],
  ['دفعة c9bab74b', {
    release: null, commit: 'c9bab74be55248953195dcab2d5cdc5d5846e693', runs: {},
  }],
  ['استعادة 179', {
    release: null,
    commit: '2fc57c6df0fed424550ad335d04fd1400b39e7f3',
    runs: {}, // Local browser evidence only. Never infer CI from an earlier head.
  }],
  ['متابعة 179', {
    release: null,
    commit: 'b8fdda71523c16787695294f4d39e506d71f0a33',
    runs: { ci: 48986708804, database: 48986708979, browser: 48986709555 },
  }],
  ['تجميع 177', {
    release: null,
    commit: 'c25d47dcfa374615d888f209d946ca21a74a84a7',
    runs: { ci: 48984639974, database: 48984639975, browser: 48984639996, search: 48984639950 },
  }],
  ['قياس 167', {
    release: null,
    commit: '28c0866b7aed2505311c7b1bbeda80d78a9c58df',
    runs: { search: 48981204209 },
  }],
  ['7.9', {
    release: 'v7.9.0',
    commit: 'e2c081e513a18ba246e1c0d8cacf2b31f22d9d35',
    runs: { ci: 48963423271, database: 48963423226, browser: 48963423243, candidate: 48966505891 },
  }],
  ['بعده', {
    release: null,
    commit: '1499868a4f5f887ad36c5a74c0dd136677a6fb5a',
    runs: { ci: 48973825158, database: 48973825060, browser: 48973825106 },
  }],
]);

function inventory() {
  const scope = JSON.parse(read('docs/releases/7.4.0-scope.json'));
  const original = [...scope.requiredCaseGroups.flatMap(group => group.cases), ...scope.additional];
  const backlog = read('docs/releases/7.5.0-backlog.md');
  const leaves = new Set();
  const items = new Map();
  const add = (id, source, requirements = [], draft = false) => {
    assert(!items.has(id), 'duplicate source ID ' + id);
    items.set(id, { id, source, requirements, draft });
  };
  assert.equal(original.length, 142);
  for (const item of original) {
    const ids = (item.requirements ?? item.draftRequirements ?? []).map(req => req.id);
    for (const id of ids) {
      assert(!leaves.has(id), 'duplicate requirement ' + id);
      leaves.add(id);
    }
    const line = backlog.split('\n').filter(row => row.startsWith('| `' + item.id + '` |'));
    assert.equal(line.length, 1, 'invalid backlog entry ' + item.id);
    const listed = [...line[0].split('|')[3].matchAll(/`([^`]+)`/g)].map(match => match[1]);
    assert.deepEqual(listed.sort(), ids.sort(), 'wrong requirement mapping ' + item.id);
    add(item.id, '7.4', ids, Boolean(item.draftRequirements));
  }
  assert.equal(leaves.size, 132);
  const search = read('docs/MADAR-7.5.0-UNIVERSAL-SEARCH.md');
  const use = [...search.matchAll(/^\| (USE-[A-Z0-9]+) \|/gm)].map(match => match[1]);
  assert.equal(use.length, 10);
  assert(use.includes('USE-G03') && items.has('G03'));
  for (const id of use) add(id, 'USE');

  // The workspace plan repeats the same IDs in its later progress report.
  const plan = read('docs/superpowers/plans/2026-12-11-madar-ai-workspace-78.md');
  const aw = [...plan.matchAll(/^\| (AW\d+) \| P\d \|/gm)].map(match => match[1]);
  assert.deepEqual(aw, Array.from({ length: 9 }, (_, i) => 'AW0' + (i + 1)));
  for (const id of aw) add(id, 'AW');
  return items;
}

const expected = inventory();

export function check(document) {
  for (const { commit, runs } of baselines.values()) {
    const line = document.split('\n').find(line => line.includes('`' + commit + '`'));
    assert(line, 'missing baseline ' + commit);
    for (const run of Object.values(runs)) {
      assert(line.includes('(https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/' + run + ')'),
        'missing run ' + run);
    }
  }
  const rows = [];
  const seen = new Set();
  for (const line of document.split('\n')) {
    if (!line.startsWith('|') || line.startsWith('| المعرّف |') || line.startsWith('| --- |')) continue;
    const cells = line.split('|').map(s => s.trim());
    assert.equal(cells.length, 9, 'malformed row ' + line);
    const [, rawId, implementation, technical, field, base, evidence, remaining] = cells;
    const id = /^`([^`]+)`$/.exec(rawId)?.[1];
    assert(expected.has(id), 'unknown ID ' + rawId);
    assert(!seen.has(id), 'duplicate ID ' + id);
    seen.add(id);
    assert.match(implementation, /^(موجود|تجريبي|جزئي|مفتوح) — \S.+$/, 'implementation ' + id);
    assert(['جزئي', 'قياس معلّق', 'فجوة'].includes(technical), 'technical status ' + id);
    assert(['معلّق', 'غير موثّق'].includes(field), 'field status ' + id);
    assert(baselines.has(base), 'baseline ' + id);
    assert(remaining.length >= 10, 'missing blocker ' + id);

    const tests = evidence.split('، ').map(link => {
      const path = /^\[[^\]]+\]\(\.\.\/\.\.\/(tests\/[\w/-]+\.(?:test|spec)\.tsx?)\)$/.exec(link)?.[1];
      assert(path && statSync(resolve(root, path), { throwIfNoEntry: false })?.isFile(), 'missing test ' + id + ' ' + link);
      return path;
    });
    assert.equal(tests.length, new Set(tests).size, 'duplicate test ' + id);
    rows.push({
      ...expected.get(id), capability: id === 'USE-G03' ? 'G03' : id,
      implementation, technical, field, ...baselines.get(base), tests, remaining,
    });
  }
  for (const id of expected.keys()) assert(seen.has(id), 'missing ID ' + id);
  return rows;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rows = check(matrix);
  const capabilities = new Set(rows.map(row => row.capability)).size;
  const requirements = rows.flatMap(row => row.requirements).length;
  if (process.argv.includes('--json')) console.log(JSON.stringify(rows, null, 2));
  else console.log(`Acceptance inventory: ${rows.length} IDs, ${capabilities} capabilities, ${requirements} inherited requirements. Structure only.`);
}
