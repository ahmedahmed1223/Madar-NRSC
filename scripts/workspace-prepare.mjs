import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { releaseProfile, verifySource } from './workspace-evidence.mjs';
import { planCores, verifyCapacity } from './workspace-cores.mjs';

const command=(name,args,cwd='.')=>execFileSync(name,args,{cwd,encoding:'utf8'}).trim();
const git=(...args)=>command('git',args);
const digest=data=>createHash('sha256').update(data).digest('hex');
const versionAt=ref=>JSON.parse(git('show',ref+':package.json')).version;
const sha=process.env.CANDIDATE_SHA;
assert.match(sha,/^[0-9a-f]{40}$/);
const version=versionAt(sha);
const release=process.env.RELEASE_MODE==='true';
const pin=releaseProfile(version);
const tree=git('rev-parse',sha+'^{tree}');
const identity={version,commit:git('rev-parse',sha+'^{commit}'),tree,baseline:pin.baseline,baselineTree:git('rev-parse',pin.baseline+'^{tree}'),controller:git('rev-parse','HEAD')};
if (release) {
  assert.equal(git('rev-parse','refs/tags/v'+version+'^{commit}'),sha);
  assert.equal(git('rev-parse','refs/tags/v'+pin.version+'^{commit}'),pin.baseline);
} else assert.equal(identity.controller,sha);
verifySource(identity,sha,release?process.env.EXPECTED_VERSION:version,release?process.env.EXPECTED_TREE:tree,release);
assert.equal(versionAt(pin.baseline),pin.version);
assert.equal(process.version,'v26.13.1');
const base=join(process.env.RUNNER_TEMP,'madar-workspace-baseline');
const candidate=join(process.env.RUNNER_TEMP,'madar-workspace-candidate');
git('worktree','add','--detach',base,pin.baseline);
git('worktree','add','--detach',candidate,sha);
const cpus=command('python3',['-c','import os;print(",".join(map(str,sorted(os.sched_getaffinity(0)))))']).split(',');
const cpu=command('lscpu',['-p=CPU,CORE,SOCKET']);
const host={node:process.version,kernel:command('uname',['-srmo']),cpu,model:readFileSync('/proc/cpuinfo','utf8').match(/^model name\s+: (.*)$/m)?.[1],image:process.env.ImageVersion,allowed:cpus,...planCores(cpu,cpus)};
const fixtureFiles=['tests/e2e/server.mjs','tests/e2e/helpers.ts','scripts/bench-workspace-ab.ts','scripts/workspace-ab-schedule.ts','scripts/workspace-report-ready.ts','scripts/test-workspace-report-servers.ts','scripts/test-workspace-report-ready.ts','package-lock.json'];
const evidence='test-results/performance';
host.slot=Number(process.env.WORKSPACE_BLOCK);
host.arch=process.arch;
host.platform=process.platform;
host.model ||= command('lscpu', ['-J']);
if(host.slot) verifyCapacity(host);
host.run=process.env.GITHUB_RUN_ID+'-'+process.env.GITHUB_RUN_ATTEMPT;
fixtureFiles.push('scripts/workspace-filter-ready.ts','scripts/test-workspace-filter-ready.ts','scripts/workspace-blocks.mjs','scripts/workspace-evidence.mjs');
fixtureFiles.push('scripts/workspace-cores.mjs','scripts/workspace-prepare.mjs','scripts/run-workspace-gate.sh');
mkdirSync(evidence,{recursive:true});
writeFileSync(join(evidence,'identity.json'),JSON.stringify(identity));
writeFileSync(join(evidence,'host.json'),JSON.stringify({...host,fingerprint:digest(JSON.stringify(host)),fixture:Object.fromEntries(fixtureFiles.map(f=>[f,digest(readFileSync(f))])),servers:[base,candidate].map(d=>digest(readFileSync(join(d,'tests/e2e/server.mjs'))))},null,2));
for(const [key,value] of Object.entries({BASE_DIR:base,CANDIDATE_DIR:candidate,CANDIDATE_VERSION:version,CANDIDATE_TREE:tree,MADAR_BENCH_BASELINE_VERSION:pin.version,MADAR_BENCH_BASELINE_SHA:pin.baseline,SERVER_CPU:host.serverCpu,BROWSER_CPUS:host.browserCpus})) {
  appendFileSync(process.env.GITHUB_ENV,key+'='+value+'\n');
}
