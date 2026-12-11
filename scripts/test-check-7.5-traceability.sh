#!/usr/bin/env bash
# Run from the pinned candidate checkout; synthetic tests are checker fixtures only.
set -eo pipefail
d="${1:-.}"
scratch="$(mktemp -d)"
trap 'rm -f -- "$scratch/backlog.md" "$scratch/notes.ts" "$scratch/package.json" "$scratch/ledger.json" "$scratch/mock-gh.cjs" "$scratch/github-output"; rmdir -- "$scratch"' EXIT
scope="$d/docs/releases/7.4.0-scope.json"; backlog="$d/docs/releases/7.5.0-backlog.md"; search="$d/docs/MADAR-7.5.0-UNIVERSAL-SEARCH.md"; pkg="$d/package.json"; candidate=d4909e5abac143adb29f0c59002bfc4d4920b2d3
f() {
  node --input-type=commonjs - "$scope" "$search" "$candidate" "$1" <<'JS'
const fs = require("node:fs");
const [scope, search, sha, mode] = process.argv.slice(2);
const s = JSON.parse(fs.readFileSync(scope));
const items = {};
const pointers = ['local-log'];
const artifactSha = 'a'.repeat(64);
const loadCase = 'G03-typed-task-search-P0-load';
const scaledBudget = 'routed-pg19-task-launcher-scaled-no-hit-and-writer-budget';
function evidence(q) {
  return {candidate:sha,artifactSha256:artifactSha,caseId:q.id,status:'pass',results:{passed:1,failed:0,skipped:0},
    roles:q.roles,engines:q.engines,devices:q.devices,partners:q.partners,
    runs:(q.pointers??pointers).map(kind=>kind==='workflow'
      ? {kind,ref:'https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/1234'}
      : {kind,ref:'fixture.log',sha256:'f'.repeat(64)})};
}
for (const p of [...s.requiredCaseGroups.flatMap(g=>g.cases), ...s.additional,
  ...[...fs.readFileSync(search,'utf8').matchAll(/^\| (USE-[A-Z0-9]+) \|/gm)].map(x=>({id:x[1],requirements:[{id:x[1]}]}))]) {
  const row = items[p.id] = {status:'accepted',exposure:'internal'};
  if (!p.requirements) {
    row.criteriaApproval = 'fixture-only';
    row.formalizedCriteria = p.draftRequirements ?? [{id:'test-'+p.id}];
  }
  if (p.id === 'USE-G03') row.relatedTo = 'G03';
  row.evidence = (p.requirements ?? row.formalizedCriteria).map(evidence);
}
for (const [id,caseId] of [['F01','reporter-small-phone-task-output-and-note'],
  ['F02','physical-phone-large-file-offline-form-and-low-storage']]) {
  items[id].evidence.push(evidence({id:caseId,devices:['physical-small-phone','android-physical'],pointers}));
  items[id].evidence.push(evidence({id:caseId,devices:['physical-small-phone','iphone-physical'],pointers}));
}
const rehearsalEvidence = (devices=[], extra={}) => [{candidate:sha,artifactSha256:artifactSha,status:'pass',
  results:{passed:1,failed:0,skipped:0},runs:[{kind:'local-log',ref:'fixture-rehearsal.log',sha256:'f'.repeat(64)}],devices,...extra}];
const manifest = {schemaVersion:1,version:'7.5.0',candidate:sha,items,
  postDeploymentRehearsal:{candidate:sha,version:'7.5.0',status:'complete',artifactSha256:artifactSha,
    checks:[
      {id:'android-pwa-offline-sync',status:'accepted',evidence:rehearsalEvidence(['android-physical'],
        {deviceModel:'Fixture Android',browser:'Chrome',testedAt:'2026-12-01T10:00:00Z'})},
      {id:'iphone-pwa-offline-sync',status:'accepted',evidence:rehearsalEvidence(['iphone-physical'],
        {deviceModel:'Fixture iPhone',browser:'Safari',testedAt:'2026-12-01T10:30:00Z'})},
      {id:'multi-station-newsroom-operational-rehearsal',status:'accepted',evidence:rehearsalEvidence([],{
        stations:['fixture-station-a','fixture-station-b'],roles:['editor','supervisor'],
        workflows:['news','tasks','work-log','bulletin','episode'],testedAt:'2026-12-01T11:00:00Z'})},
    ]}};
Object.assign(items.F02,{exposure:'optional',location:'test-screen',activation:'test-mode',noteText:'fixture in test-screen after test-mode'});
if (mode==='missing') delete items.W01;
if (mode==='unknown') items['made-up']=items.W02;
if (mode==='wrong-sha') items.G03.evidence[0].candidate='b'.repeat(40);
if (mode==='no-partner') items.F06.evidence[1].partners=[];
if (mode==='wrong-current-item') items.F02.status='blocked';
if (mode==='optional-condition') delete items.F02.activation;
if (mode==='draft-accepted') delete items.W13.criteriaApproval;
if (mode==='historical') items.F02.exposure='historical-7.4';
if (mode==='previously-advertised') Object.assign(items.F02,{status:'accepted-previously',
  previousCandidate:'b'.repeat(40),previousEvidence:'fixture prior acceptance'});
if (mode==='deferred') Object.assign(items.W02,{status:'deferred',ownerDecision:'fixture only',reason:'fixture only'});
if (mode.startsWith('field-pending')) {
  manifest.postDeploymentRehearsal={candidate:sha,version:'7.5.0',status:'required-after-deployment',checks:[
    {id:'android-pwa-offline-sync',status:'pending'},
    {id:'iphone-pwa-offline-sync',status:'pending'},
    {id:'multi-station-newsroom-operational-rehearsal',status:'pending'},
  ]};
  for (const [id,caseId] of [['F01','reporter-small-phone-task-output-and-note'],
    ['F02','physical-phone-large-file-offline-form-and-low-storage']]) {
    Object.assign(items[id],{status:'pending-after-deployment',pendingRequirements:[caseId],
      ownerDecision:'fixture owner follows post-update rehearsal policy',reason:'fixture only'});
    items[id].exposure='internal'; delete items[id].activation; delete items[id].location; delete items[id].noteText;
    if (mode!=='field-pending-fake-evidence')
      items[id].evidence=items[id].evidence.filter(record=>record.caseId!==caseId);
  }
  if (mode==='field-pending-bad-id') items.F01.pendingRequirements=['G01'];
  if (mode==='field-pending-missing-plan') delete manifest.postDeploymentRehearsal;
  if (mode==='field-pending-missing-tech') items.F01.evidence=[];
}
if (mode==='missing-rehearsal') delete manifest.postDeploymentRehearsal;
if (mode==='field-complete-missing-iphone')
  items.F01.evidence=items.F01.evidence.filter(record=>!record.devices?.includes('iphone-physical'));
if (mode.startsWith('perf-')) {
  const ownerDecision = 'fixture owner approved deferring timing only';
  const reason = 'fixture measurements exceed the timing limits';
  for (const id of [loadCase,'USE-PERF']) Object.assign(items[id],{status:'deferred',ownerDecision,reason});
  manifest.searchPerformanceDeferral = {
    candidate:sha,
    strictRun:'https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/9876',
  };
  const budget = items[loadCase].evidence.find(rec=>rec.caseId===scaledBudget);
  items[loadCase].evidence = items[loadCase].evidence.filter(rec=>rec.caseId!==scaledBudget);
  items[loadCase].evidence.push({...budget,caseId:'routed-pg19-task-launcher-scaled-no-hit-and-save-integrity'});
  items[loadCase].evidence.push(evidence({id:'routed-pg19-task-launcher-production-disabled',engines:['postgresql-19'],pointers}));
  items['USE-PERF'].evidence = [evidence({id:'USE-PERF-non-timing-parity-save-rollover-and-recovery',engines:['postgresql-19'],pointers})];
  if (mode==='perf-missing-g03') items.G03.evidence=[];
  if (mode==='perf-missing-parity') items[loadCase].evidence.shift();
  if (mode==='perf-missing-revoke') items[loadCase].evidence.splice(1,1);
  if (mode==='perf-missing-save') items[loadCase].evidence.splice(2,1);
  if (mode==='perf-missing-production') items[loadCase].evidence.pop();
  if (mode==='perf-missing-recovery') items['USE-PERF'].evidence=[];
  if (mode==='perf-fake-pass') items[loadCase].evidence.push(budget);
  if (mode==='perf-missing-decision') delete items[loadCase].ownerDecision;
  if (mode==='perf-unrelated-deferred') Object.assign(items.G03,{status:'deferred',ownerDecision,reason});
  if (mode==='perf-other-use-deferred') Object.assign(items['USE-ACL'],{status:'deferred',ownerDecision,reason});
  if (mode==='perf-advertised') items[loadCase].exposure='available';
}
if (mode.startsWith('stability-')) {
  delete manifest.items;
  manifest.releaseTrack = 'stabilization';
  const run = id => 'https://github.com/ahmedahmed1223/Madar-NRSC/actions/runs/' + id;
  manifest.stabilization = {
    ownerDecision:'fixture owner approved the staged update', followUpVersion:'7.6.0',
    executionRegister:'https://github.com/ahmedahmed1223/Madar-NRSC/pull/131',
    carriedWork:['broader-hybrid-search','scheduled-ai-usage-export','unaccepted-external-integrations'],
    technicalRuns:{ci:101,database:102,browser:103},
  };
  for (const [key,id] of Object.entries(manifest.stabilization.technicalRuns)) manifest.stabilization.technicalRuns[key]=run(id);
  manifest.searchPerformanceDeferral={candidate:sha,strictRun:run(9876),ownerDecision:'fixture timing only'};
  if (mode!=='stability-fake-field')
    manifest.postDeploymentRehearsal={candidate:sha,version:'7.5.0',status:'required-after-deployment',
      checks:manifest.postDeploymentRehearsal.checks.map(({id})=>({id,status:'pending'}))};
  if (mode==='stability-extra-scope') manifest.stabilization.carriedWork.push('authorization');
}
console.log(JSON.stringify(manifest));
JS
}
# The named Node preload mocks only gh subprocesses and never uses GitHub credentials.
cat >"$scratch/mock-gh.cjs" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const exec = childProcess.execFileSync;
const mode = process.env.G03_FIXTURE_MODE;
const sha = process.env.G03_FIXTURE_SHA;
const sizes = [10000,50000,100000,500000];
const reportPass = size => mode === 'perf-all-pass' || size === 50000 || size === 500000;
const outcome = size => reportPass(size) ? 'success' : 'failure';
const step = size => ({name:'Measure 50 accounts and verify the save budget',status:'completed',conclusion:outcome(size)});
childProcess.execFileSync = function (tool, args, ...options) {
if (tool !== 'gh') return exec(tool,args,...options);
if (args[0] === 'api') {
  const technical = /\/runs\/(101|102|103)(\/jobs\?|$)/.exec(args[1]);
  if (technical) {
    const run = technical[1];
    const workflows = {101:'ci.yml',102:'database-compatibility.yml',103:'browser-suite.yml'};
    if (!technical[2]) return JSON.stringify({path:'.github/workflows/'+workflows[run],head_sha:sha,head_branch:'main',
      event:'push',status:'completed',conclusion:'success'});
    const success = name => ({name,status:'completed',conclusion:'success'});
    const job = (name, steps) => ({...success(name),steps:steps.map(success)});
    const jobs = {
      101:[job('check',['Audit production dependencies','Tests','50-session performance budgets on PostgreSQL']),
        job('container',['Build the production container and test its persistent volume'])],
      102:[job('postgres',['Rehearse PostgreSQL upgrade and recovery from a streamed backup',
        'Verify indexed search parity and committed saves on PostgreSQL 19','Confirm concurrent saves and privileged change boundaries on PostgreSQL 19']),
        job('Academy handover and restore on PostgreSQL 19',['Crash and restart an isolated PostgreSQL 19 queue and worker'])],
      103:[job('browser-shard (1)',['Complete isolated browser file shard','Editor and producer permissions on PostgreSQL 19','WebKit offline work log and reconnect']),
        ...[2,3,4].map(n=>job('browser-shard ('+n+')',['Complete isolated browser file shard']))],
    };
    if (mode==='stability-skip-recovery' && run==='102') jobs[102][1].steps[0].conclusion='skipped';
    return JSON.stringify({jobs:jobs[run]});
  }
  if (args[1] === 'repos/ahmedahmed1223/Madar-NRSC/actions/runs/9876') {
    return JSON.stringify({head_sha:mode==='perf-foreign-run' ? 'b'.repeat(40) : sha,
      head_branch:'main',path:'.github/workflows/search-rehearsal.yml',status:'completed',
      conclusion:mode==='perf-all-pass' ? 'success' : 'failure'});
  } else if (args[1] === 'repos/ahmedahmed1223/Madar-NRSC/actions/runs/9876/jobs?filter=latest&per_page=100') {
    return JSON.stringify({jobs:sizes.map(size=>({name:'PostgreSQL 19 search load ('+size+' tasks)',
      status:'completed',conclusion:outcome(size),steps:[step(size)]}))});
  } else if (args[1] === '--method' && args[2] === 'GET' &&
      args[3] === 'repos/ahmedahmed1223/Madar-NRSC/contents/tests/server/indexedTaskLauncherRehearsal.test.ts' &&
      args.includes('ref='+sha)) {
    return '\n'.repeat(208) + 'expect(rounds).toBe(60);\nexpect(gate).toBe(true);\n';
  } else throw Error('unexpected fixture API');
} else if (args[0] === 'run' && args[1] === 'download' && args[2] === '9876') {
  const base = args[args.indexOf('--dir')+1];
  for (const size of sizes) {
    const directory = path.join(base,'search-load-'+size+'-'+sha);
    fs.mkdirSync(directory,{recursive:true});
    fs.writeFileSync(path.join(directory,'tested-commit.txt'),(mode==='perf-foreign-artifact' && size===10000 ? 'b'.repeat(40) : sha)+'\n');
    const search = {n:3000,p50:200,p95:reportPass(size)?400:510,p99:700};
    const save = {n:60,p50:12,p95:20,p99:28};
    const sample = {search,save,matched:3000,wrong:0,unavailable:0};
    const result = {actors:50,stations:4,tasks:size,control:save,baseline:sample,candidate:{...sample},
      indexPlan:{firstPage:true,cursorPage:true},verifiedSavedRows:181,warmUpMs:1120,measuredMs:30400,
      resources:{node:'v26.13.1',platform:'linux',logicalProcessors:4},gate:reportPass(size)};
    if (size===10000 && ['perf-loss','stability-loss'].includes(mode)) result.verifiedSavedRows=180;
    if (size===10000 && mode==='perf-wrong') result.candidate.wrong=1;
    if (size===10000 && mode==='perf-missing-index') result.indexPlan.cursorPage=false;
    if (size===10000 && mode==='perf-misreported') result.gate=true;
    const finish = reportPass(size)
      ? ' Test Files  1 passed (1)\n      Tests  1 passed (1)\n'
      : '::error file=/home/runner/work/Madar-NRSC/tests/server/indexedTaskLauncherRehearsal.test.ts,' +
        'title=search rehearsal,line='+(mode==='perf-other-failure'?'209':'210')+
        ',column=22::AssertionError: expected false to be true // Object.is equality%0A\n' +
        ' Test Files  1 failed (1)\n      Tests  1 failed (1)\n';
    fs.writeFileSync(path.join(directory,'search-rehearsal.txt'),'Indexed search rehearsal: '+JSON.stringify(result)+'\n'+finish);
  }
  return '';
} else throw Error('unexpected fixture command');
};
require('node:module').syncBuiltinESMExports();
JS
b() {
  case "$1" in
    missing-backlog) sed '/^| `W01` |/d' "$backlog";;
    missing-leaf) sed 's/`scope-revoke-open-read-write-export-sse`/`wrong-leaf`/' "$backlog";;
    *) cat "$backlog";;
  esac
}
v() {
  local mode="$1"
  b "$mode" >"$scratch/backlog.md"
  # Keep the pending-field candidate note-free: unaccepted work is not advertised.
  if [[ "$mode" == field-pending* ]]; then
    cat >"$scratch/notes.ts" <<'EOF'
    version: '7.5.0',
    items: []
    version: '7.4.0',
    items: [{ kind: 'new', text: 'separate historical note' }]
EOF
  else
    # Use two synthetic notes. The fixture must also run after the version bump.
    cat >"$scratch/notes.ts" <<'EOF'
    version: '7.5.0',
    items: [{ kind: 'new', text: 'fixture in test-screen after test-mode' }]
    version: '7.4.0',
    items: [{ kind: 'new', text: 'separate historical note' }]
EOF
  fi
  sed -E 's/"version": "[0-9]+\.[0-9]+\.[0-9]+"/"version": "7.5.0"/' "$pkg" >"$scratch/package.json"
  f "$mode" >"$scratch/ledger.json"
  G03_FIXTURE_MODE="$mode" G03_FIXTURE_SHA="$candidate" \
    node --require "$scratch/mock-gh.cjs" "$d/scripts/check-7.5-traceability.mjs" "$scope" "$scratch/backlog.md" "$search" \
    "$scratch/notes.ts" "$scratch/package.json" "$candidate" "$scratch/ledger.json"
}
check_negative() { local out; out=$(v "$1" 2>&1) && { echo "ERROR succeeded $1"; exit 1; }; grep -F "$2" <<<"$out"; }
check_outputs() {
  f "$1" >"$scratch/ledger.json"
  : >"$scratch/github-output"
  GITHUB_OUTPUT="$scratch/github-output" G03_FIXTURE_MODE="$1" G03_FIXTURE_SHA="$candidate" \
    node --require "$scratch/mock-gh.cjs" "$d/scripts/check-7.5-traceability.mjs" "$scope" "$backlog" "$search" \
    "$scratch/notes.ts" "$scratch/package.json" "$candidate" "$scratch/ledger.json" >/dev/null
  grep -F "final_acceptance=$2" "$scratch/github-output"
  grep -F "deployment_candidate_qualified=$3" "$scratch/github-output"
}
v green | grep -F '"completeScope":true'
check_outputs green true false
check_negative field-complete-missing-iphone 'F01: final acceptance requires exact-candidate iPhone device evidence'
v field-pending | grep -F '"deploymentCandidateQualified":true' | grep -F '"finalAcceptance":false'
check_outputs field-pending false true
check_negative field-pending-bad-id 'only the named physical-device acceptance requirement may be pending after deployment'
check_negative field-pending-fake-evidence 'pending physical-device requirement cannot be represented as passed'
check_negative field-pending-missing-plan 'post-deployment item requires the explicit pending rehearsal plan'
check_negative field-pending-missing-tech 'F01: missing exact-candidate evidence: reporter-mobile-task-output-and-note-simulation'
check_negative missing-rehearsal 'manifest must state whether the physical and newsroom rehearsals are pending after update or complete'
check_negative deferred 'scope: deferred items do not satisfy complete 7.5 acceptance'
check_negative missing 'W01: missing ledger item'
check_negative unknown 'made-up: unknown ledger ID'
check_negative wrong-sha 'G03: missing exact-candidate evidence: scope-revoke-open-read-write-export-sse'
check_negative no-partner 'F06: missing exact-candidate evidence: aq-istanbul-joint-phase-0-1-week-and-retry'
check_negative wrong-current-item 'F02: do not advertise unaccepted or already released work as new'
check_negative optional-condition 'F02: optional note must include the activation condition verbatim'
check_negative draft-accepted 'W13: must formalize and approve criteria first'
check_negative historical 'F02: historical/internal/blocked items must not cite a current release note'
check_negative previously-advertised 'F02: do not advertise unaccepted or already released work as new'
check_negative missing-backlog 'W01: missing backlog row'
check_negative missing-leaf 'G03: missing or altered acceptance-leaf IDs'
v perf-approved | grep -F '"releaseScopeSatisfied":true' | grep -F '"completeScope":false'
check_negative perf-missing-g03 'G03: missing exact-candidate evidence'
check_negative perf-missing-parity 'routed-pg19-task-launcher-authoritative-parity'
check_negative perf-missing-revoke 'routed-pg19-task-launcher-midflight-revoke-and-reopen'
check_negative perf-missing-save 'routed-pg19-task-launcher-scaled-no-hit-and-save-integrity'
check_negative perf-missing-production 'routed-pg19-task-launcher-production-disabled'
check_negative perf-missing-recovery 'USE-PERF-non-timing-parity-save-rollover-and-recovery'
check_negative perf-fake-pass 'cannot claim a deferred timing criterion as passed'
check_negative perf-missing-decision 'deferral needs explicit owner decision and reason'
check_negative perf-unrelated-deferred 'scope: deferred items do not satisfy complete 7.5 acceptance'
check_negative perf-other-use-deferred 'scope: deferred items do not satisfy complete 7.5 acceptance'
check_negative perf-advertised 'do not advertise unaccepted'
check_negative perf-foreign-run 'strict load workflow must match the exact candidate and workflow'
check_negative perf-foreign-artifact 'strict load artifact has the wrong tested commit'
check_negative perf-loss 'strict load lost or misreported required non-timing evidence'
check_negative perf-wrong 'strict load lost or misreported required non-timing evidence'
check_negative perf-missing-index 'strict load lost or misreported required non-timing evidence'
check_negative perf-misreported 'strict load timing result disagrees with the configured thresholds'
check_negative perf-other-failure 'strict load failed outside the timing assertion'
check_negative perf-all-pass 'strict load deferral requires a measured timing failure'
v stability-qualified | grep -F '"deploymentCandidateQualified":true' | grep -F '"finalAcceptance":false'
check_outputs stability-qualified false true
check_negative stability-fake-field 'first update must carry pending physical and two-station rehearsals'
check_negative stability-extra-scope 'approved staged release and limited 7.6 handoff'
check_negative stability-skip-recovery 'missing successful Crash and restart an isolated PostgreSQL 19 queue and worker'
check_negative stability-loss 'lost or misreported required non-timing evidence'
