import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyStabilizationRuns } from './verify-7.5-stabilization.mjs';

const candidate = 'a'.repeat(40);
const reports = {
  101: {
    path: '.github/workflows/ci.yml',
    jobs: [
      ['check', ['Audit production dependencies', 'Tests', '50-session performance budgets on PostgreSQL']],
      ['container', ['Build the production container and test its persistent volume']],
    ],
  },
  102: {
    path: '.github/workflows/database-compatibility.yml',
    jobs: [
      ['postgres', [
        'Rehearse PostgreSQL upgrade and recovery from a streamed backup',
        'Verify indexed search parity and committed saves on PostgreSQL 19',
        'Confirm concurrent saves and privileged change boundaries on PostgreSQL 19',
      ]],
      ['Academy handover and restore on PostgreSQL 19', ['Crash and restart an isolated PostgreSQL 19 queue and worker']],
    ],
  },
  103: {
    path: '.github/workflows/browser-suite.yml',
    jobs: [
      ['browser-shard (1)', [
        'Complete isolated browser file shard', 'Editor and producer permissions on PostgreSQL 19',
        'WebKit offline work log and reconnect',
      ]],
      ...[2, 3, 4].map(shard => ['browser-shard (' + shard + ')', ['Complete isolated browser file shard']]),
    ],
  },
};
const runs = Object.fromEntries(Object.keys(reports).map((run, index) => [
  ['ci', 'database', 'browser'][index], 'https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/' + run,
]));

function simulatedActions(change) {
  return (run, part) => {
    const report = reports[run];
    const value = part === 'run'
      ? { path: report.path, head_sha: candidate, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success' }
      : { jobs: report.jobs.map(([name, steps]) => ({
        name, status: 'completed', conclusion: 'success',
        steps: steps.map(step => ({ name: step, status: 'completed', conclusion: 'success' })),
      })) };
    change?.(run, part, value);
    return value;
  };
}

test('requires all three technical workflows to pass on the exact main revision', () => {
  assert.doesNotThrow(() => verifyStabilizationRuns(runs, candidate, simulatedActions()));
  for (const patch of [
    { head_sha: 'b'.repeat(40) }, { head_branch: 'another-branch' }, { event: 'pull_request' },
    { conclusion: 'failure' }, { status: 'in_progress' }, { path: reports[101].path },
  ]) {
    const wrongReport = simulatedActions((run, part, value) => {
      if (run === '102' && part === 'run') Object.assign(value, patch);
    });
    assert.throws(() => verifyStabilizationRuns(runs, candidate, wrongReport), /database/);
  }
  assert.throws(() => verifyStabilizationRuns({ ...runs, ci: 'https://example.com/actions/runs/101' }, candidate, simulatedActions()), /ci/);
});

test('a successful workflow cannot conceal a skipped recovery or browser shard', () => {
  const recoverySkipped = simulatedActions((run, part, value) => {
    if (run === '102' && part === 'jobs') value.jobs[1].steps[0].conclusion = 'skipped';
  });
  assert.throws(() => verifyStabilizationRuns(runs, candidate, recoverySkipped), /Crash and restart/);
  const missingShard = simulatedActions((run, part, value) => {
    if (run === '103' && part === 'jobs') value.jobs.pop();
  });
  assert.throws(() => verifyStabilizationRuns(runs, candidate, missingShard), /browser-shard \(4\)/);
});
