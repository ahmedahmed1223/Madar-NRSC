const workflows = {
  ci: ['ci.yml', {
    check: ['Audit production dependencies', 'Tests', '50-session performance budgets on PostgreSQL'],
    container: ['Build the production container and test its persistent volume'],
  }],
  database: ['database-compatibility.yml', {
    postgres: [
      'Rehearse PostgreSQL upgrade and recovery from a streamed backup',
      'Verify indexed search parity and committed saves on PostgreSQL 19',
      'Confirm concurrent saves and privileged change boundaries on PostgreSQL 19',
    ],
    'Academy handover and restore on PostgreSQL 19': ['Crash and restart an isolated PostgreSQL 19 queue and worker'],
  }],
  browser: ['browser-suite.yml', {
    'browser-shard (1)': [
      'Complete isolated browser file shard',
      'Editor and producer permissions on PostgreSQL 19',
      'WebKit offline work log and reconnect',
    ],
    'browser-shard (2)': ['Complete isolated browser file shard'],
    'browser-shard (3)': ['Complete isolated browser file shard'],
    'browser-shard (4)': ['Complete isolated browser file shard'],
  }],
};

const runLink = /^https:\/\/github\.com\/ahmedahmed1223\/Madar-NRSC\/actions\/runs\/([1-9]\d*)$/;
const succeeded = result => result?.status === 'completed' && result.conclusion === 'success';

export function verifyStabilizationRuns(runs, candidate, readActions) {
  for (const [name, [workflow, jobs]] of Object.entries(workflows)) {
    const id = runLink.exec(runs?.[name] ?? '')?.[1];
    if (!id) throw Error(name + ': expected a workflow run in the Madar repository');
    const run = readActions(id, 'run');
    if (run.head_sha !== candidate || run.head_branch !== 'main' || run.event !== 'push' ||
        run.path !== '.github/workflows/' + workflow || !succeeded(run))
      throw Error(name + ': workflow must have passed on the exact main revision');
    const report = readActions(id, 'jobs');
    for (const [job, steps] of Object.entries(jobs)) {
      const matching = report.jobs.filter(entry => entry.name === job);
      if (matching.length !== 1 || !succeeded(matching[0])) throw Error(name + ': missing successful ' + job);
      for (const step of steps) {
        const matches = matching[0].steps.filter(entry => entry.name === step);
        if (matches.length !== 1 || !succeeded(matches[0])) throw Error(name + ': missing successful ' + step);
      }
    }
  }
}
