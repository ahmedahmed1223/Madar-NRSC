// Only an explicit local --prepare can change pins. No deployment or execution of downloaded code.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = 'integrations/ograf-studio/upstream.json';
const read = file => readFileSync(resolve(root, file), 'utf8');
const pin = JSON.parse(read(manifest));
const version = /^\d+\.\d+\.\d+$/;
const sha = /^[a-f0-9]{40}$/;
const [mode = '--check', ...extra] = process.argv.slice(2);
if (!version.test(pin.version) || !sha.test(pin.commit) || extra.length || !['--check', '--latest', '--prepare'].includes(mode))
  throw Error('Expected --check, --latest or --prepare and a valid OGraf Studio pin.');
const files = [
  'integrations/ograf-studio/Dockerfile', 'integrations/ograf-studio/Worker.Dockerfile',
  'integrations/ograf-studio/prepare.mjs', 'integrations/ograf-studio/worker.mjs',
  'integrations/ograf-studio/stage-worker.sh', 'integrations/ograf-studio/README.md',
  'src/server/graphicsWorkerQueue.ts', '.github/workflows/ograf-certification-smoke.yml',
];
const pins = files.map(file => {
  const content = read(file);
  if (content.split(pin.commit).length !== 2) throw Error('Inconsistent Studio pin in ' + file);
  return { file, content };
});
console.log('OGraf Studio ' + pin.version + ' @ ' + pin.commit + ' · ' + pins.length + ' compatible pins');
if (mode !== '--check') {
  const request = path => JSON.parse(execFileSync('gh', ['api', 'repos/zerodensity/ograf-studio/' + path], {encoding:'utf8'}));
  const latest = request('releases/latest');
  const tag = latest.tag_name;
  if (latest.draft !== false || latest.prerelease !== false || !/^v\d+\.\d+\.\d+$/.test(tag)) throw Error('Expected a stable release');
  const ref = request('git/ref/tags/' + tag).object;
  const target = ref.type === 'tag' && sha.test(ref.sha) ? request('git/tags/' + ref.sha).object : ref;
  if (target.type !== 'commit' || !sha.test(target.sha)) throw Error('Tag has no verifiable commit');
  const next = { version: tag.slice(1), commit: target.sha };
  if (pin.version === next.version) {
    if (pin.commit !== next.commit) throw Error('Release tag moved. Manual review required.');
    console.log('Pinned upstream matches the latest official stable release.');
  } else {
    const delta = next.version.split('.').map((n, i) => Number(n) - Number(pin.version.split('.')[i])).find(n => n !== 0);
    if (!(delta > 0)) throw Error('Refusing a downgrade or ambiguous version');
    if (mode === '--latest') {
      console.error('::error::New OGraf Studio release ' + tag + ' @ ' + next.commit + '. Run --prepare in a review branch and verify the editorial round trip.');
      process.exitCode = 1;
    } else {
      const git = (...args) => execFileSync('git', ['-C', root, ...args], {encoding:'utf8'}).trim();
      const branch = git('branch', '--show-current');
      if (!branch || ['main', 'master', 'stable'].includes(branch) ||
          git('status', '--porcelain', '--', manifest, ...files)) throw Error('Use a review branch with clean pin files');
      for (const {file, content} of pins) writeFileSync(resolve(root, file), content.replace(pin.commit, next.commit));
      writeFileSync(resolve(root, manifest), JSON.stringify(next, null, 2) + '\n');
      console.log('Prepared ' + tag + ' for review only. Validate the adapter, previous projects and certification before release.');
    }
  }
}
