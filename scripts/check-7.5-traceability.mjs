#!/usr/bin/env node
/* Madar v7.5 companion check for scripts/check-7.4-scope.mjs. Ordinary proof is structural. A scoped timing deferral also verifies the strict GitHub run and artifacts.
Usage: node check.mjs <immutable-scope.json> <backlog.md> <search-plan.md> <candidate-whatsNew.ts> <candidate-package.json> <sha> [external-ledger.json]
Use `git show <verified-commit>:<path>` for each input. Pin the 7.4 baseline inventory independently; keep the
ledger external to its candidate, so the manifest can truthfully refer to the exact candidate SHA.
*/
import {execFileSync} from 'node:child_process';
import {appendFileSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {verifyStabilizationRuns} from './verify-7.5-stabilization.mjs';
const [scopeFile, backlogFile, searchFile, notesFile, packageFile, candidate, ledgerFile] = process.argv.slice(2);
const read = name => readFileSync(name, 'utf8');
const json = name => JSON.parse(read(name));
const nonempty = v => typeof v === 'string' && !!v.trim();
const sha = /^[a-f0-9]{40}$/;
const digest = /^(?!0{64}$)[a-f0-9]{64}$/;
const token = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const dimensions = ['roles','engines','devices','partners'];
const searchLoad = 'G03-typed-task-search-P0-load';
const searchPerformance = 'USE-PERF';
const timingBudget = 'routed-pg19-task-launcher-scaled-no-hit-and-writer-budget';
const fixtureSizes = [10000, 50000, 100000, 500000];
const repo = 'ahmedahmed1223/Madar-NRSC';
const searchWorkflow = '.github/workflows/search-rehearsal.yml';
const searchTest = 'tests/server/indexedTaskLauncherRehearsal.test.ts';
const postDeploymentRequirements = new Map([
  ['F01','reporter-small-phone-task-output-and-note'],
  ['F02','physical-phone-large-file-offline-form-and-low-storage'],
]);
const postDeploymentChecks = [
  'android-pwa-offline-sync',
  'iphone-pwa-offline-sync',
  'multi-station-newsroom-operational-rehearsal',
];
const strictRunRef = /^https:\/\/github\.com\/ahmedahmed1223\/Madar-NRSC\/actions\/runs\/([1-9]\d*)$/;

if (!sha.test(candidate ?? '')) throw Error('Exact candidate commit SHA required');
const scope = json(scopeFile);
const pinned = [...scope.requiredCaseGroups.flatMap(g => g.cases), ...scope.additional];
const byId = new Map(pinned.map(x => [x.id,x]));
const problems = [];
const problem = (id, m) => problems.push(id + ': ' + m);
if (scope.version !== '7.4.0' || pinned.length !== 142 || byId.size !== 142) problem('scope','unexpected inherited 7.4 inventory');
const allLeaves = pinned.flatMap(p => (p.requirements ?? p.draftRequirements ?? []).map(q=>q.id));
if (allLeaves.length !== 132 || new Set(allLeaves).size !== 132) problem('scope','unexpected inherited acceptance-leaf inventory');
const rows = new Map();
for (const line of read(backlogFile).split('\n')) {
  const m = /^\| \x60([^\x60]+)\x60 \|[^|]*\|([^|]+)\|/.exec(line);
  if (!m) continue;
  if (rows.has(m[1])) problem(m[1],'duplicate backlog row');
  rows.set(m[1],[...m[2].matchAll(/\x60([^\x60]+)\x60/g)].map(t=>t[1]));
}
for (const item of pinned) {
  if (!rows.has(item.id)) problem(item.id,'missing backlog row');
  if (JSON.stringify((rows.get(item.id) ?? []).sort()) !== JSON.stringify((item.requirements ?? item.draftRequirements ?? []).map(q=>q.id).sort()))
    problem(item.id,'missing or altered acceptance-leaf IDs');
}
for (const id of rows.keys()) if (!byId.has(id)) problem(id,'unknown backlog row');
const use = [...read(searchFile).matchAll(/^\| (USE-[A-Z0-9]+) \|/gm)].map(m=>m[1]);
if (use.length !== 10 || new Set(use).size !== 10 || !use.includes('USE-G03')) problem('search','expected ten distinct USE clauses including USE-G03');
for (const id of use) byId.set(id,{id,requirements:[{id}]});
const version = json(packageFile).version;
const notes = read(notesFile);
const entries = [...notes.matchAll(/^\s+version:\s*'(\d+\.\d+\.\d+)',\s*$/gm)];
const releaseLines = matchup(entries[0], entries[1]);
function matchup(first, second) {
  return first ? [...notes.slice(first.index,second?.index).matchAll(/\{\s*kind:\s*'(new|improved|fixed)',\s*text:\s*'((?:\\.|[^'\\])*)'\s*\}/g)].map(m=>m[2]) : [];
}
const archived = new Set();
for (let i=0; i<entries.length; i++) if (entries[i][1].startsWith('7.4.')) for (const line of matchup(entries[i],entries[i+1])) archived.add(line);
const informal = pinned.filter(p=>!p.requirements&&!p.draftRequirements);
console.log(JSON.stringify({candidate,version,inherited:142,defined:128,draft:4,informal:informal.length,searchRequirements:10,
  uniqueCapabilities:byId.size-1,acceptanceLanes:byId.size,currentProductNotes:releaseLines.length},null,2));
if (version !== '7.5.0' || entries[0]?.[1] !== version) problem('release','7.5.0 package and first «ما الجديد» entry must agree');
if (!ledgerFile) {
  problem('ledger','no external manifest supplied; no item may be accepted');
  console.error(problems.join('\n'));
  process.exit(1);
}
const ledger = json(ledgerFile);
if (ledger.candidate!==candidate || ledger.version!==version || ledger.schemaVersion!==1) problem('ledger','wrong schema, candidate SHA, or version');
const items = ledger.items ?? {};
let deferredCount=0;
let postDeploymentCount=0;
const matchedNotes = new Set();
const accepted = new Set(['accepted','accepted-previously']);
const open = new Set(['open','partial','unverified','blocked']);
const validRun = p => p.kind==='workflow' ?
  /^https:\/\/github\.com\/ahmedahmed1223\/Madar-NRSC\/actions\/runs\/[1-9]\d*(?:\/(?:job|artifacts)\/[1-9]\d*)?$/.test(p.ref) :
  ['artifact','local-log'].includes(p.kind) && nonempty(p.ref) && digest.test(p.sha256 ?? '');
function covers(record,q,head) {
  return record.candidate===head && record.caseId===q.id && record.status==='pass' &&
    Number.isSafeInteger(record.results?.passed) && record.results.passed>0 && record.results.failed===0 && record.results.skipped===0 &&
    (record.runs??[]).length>0 && record.runs.every(validRun) &&
    (q.pointers??[]).every(kind=>record.runs.some(p=>p.kind===kind)) &&
    dimensions.every(k=>(q[k]??[]).every(v=>record[k]?.includes(v)));
}
const requestedPerformanceDeferral = [searchLoad, searchPerformance].some(id => items[id]?.status === 'deferred');
const performanceDeferral = ledger.searchPerformanceDeferral;
const runId = strictRunRef.exec(performanceDeferral?.strictRun ?? '')?.[1];
if (ledger.releaseTrack !== 'stabilization' && (requestedPerformanceDeferral || performanceDeferral !== undefined)) {
  if (![searchLoad, searchPerformance].every(id => items[id]?.status === 'deferred'))
    problem('search-performance','both linked timing criteria must be marked deferred');
  if (performanceDeferral?.candidate !== candidate || !runId)
    problem('search-performance','deferral needs an exact-candidate strict load workflow link');
  if (items[searchLoad]?.ownerDecision !== items[searchPerformance]?.ownerDecision)
    problem('search-performance','linked timing criteria must cite the same owner decision');
}

function needsEvidence(id, row, requirement) {
  if (!(row.evidence??[]).some(record=>covers(record,requirement,candidate)))
    problem(id,'missing exact-candidate evidence: '+requirement.id);
}

const rehearsal = ledger.postDeploymentRehearsal;
const rehearsalMode = rehearsal?.status;
if (rehearsal === undefined)
  problem('post-deployment','manifest must state whether the physical and newsroom rehearsals are pending after update or complete');
if (rehearsalMode !== undefined) {
  if (rehearsal.candidate !== candidate || rehearsal.version !== version)
    problem('post-deployment','rehearsal must identify the exact candidate SHA and version');
  if (!['required-after-deployment','complete'].includes(rehearsalMode))
    problem('post-deployment','unknown rehearsal state');
  if (rehearsalMode === 'complete' && !digest.test(rehearsal.artifactSha256 ?? ''))
    problem('post-deployment','completed rehearsal must pin the exact updated container artifact SHA-256');
  const checks = Array.isArray(rehearsal.checks) ? rehearsal.checks : [];
  if (checks.length !== postDeploymentChecks.length ||
      postDeploymentChecks.some(id=>checks.filter(check=>check.id===id).length!==1))
    problem('post-deployment','must contain the exact Android, iPhone, and multi-station rehearsal checks');
  for (const check of checks) {
    if (rehearsalMode === 'required-after-deployment') {
      if (check.status !== 'pending' || check.evidence !== undefined)
        problem('post-deployment','pending rehearsals must not contain fabricated result evidence');
    } else if (check.status !== 'accepted' || !Array.isArray(check.evidence) || !check.evidence.length ||
        !check.evidence.every(record=>record.candidate===candidate &&
          record.artifactSha256===rehearsal.artifactSha256 && record.status==='pass' &&
          Number.isSafeInteger(record.results?.passed) && record.results.passed>0 &&
          record.results.failed===0 && record.results.skipped===0 &&
          Array.isArray(record.runs) && record.runs.length>0 && record.runs.every(validRun))) {
      problem('post-deployment','completed rehearsal requires exact-candidate evidence with passing results');
    }
  }
  if (rehearsalMode === 'complete') {
    const requiredDevice = new Map([['android-pwa-offline-sync','android-physical'],['iphone-pwa-offline-sync','iphone-physical']]);
    for (const [id,device] of requiredDevice) {
      const check = checks.find(value=>value.id===id);
      if (!check?.evidence?.some(record=>record.devices?.includes(device) &&
          nonempty(record.deviceModel) && nonempty(record.browser) && nonempty(record.testedAt)))
        problem('post-deployment','physical '+device+' proof needs device, browser, and test-time details');
    }
  }
}

function checkTimingDeferral(id, row, scopeItem) {
  const waived = id === searchLoad ? timingBudget : searchPerformance;
  if ((row.evidence??[]).some(record=>record.caseId===waived && record.candidate===candidate && record.status==='pass'))
    problem(id,'cannot claim a deferred timing criterion as passed');
  if (id === searchLoad) {
    const budget = scopeItem.requirements.find(requirement=>requirement.id===timingBudget);
    for (const requirement of scopeItem.requirements)
      if (requirement.id !== timingBudget) needsEvidence(id,row,requirement);
    needsEvidence(id,row,{...budget,id:'routed-pg19-task-launcher-scaled-no-hit-and-save-integrity'});
    needsEvidence(id,row,{id:'routed-pg19-task-launcher-production-disabled',engines:['postgresql-19'],pointers:['local-log']});
  } else {
    needsEvidence(id,row,{id:'USE-PERF-non-timing-parity-save-rollover-and-recovery',
      engines:['postgresql-19'],pointers:['local-log']});
  }
}

function gh(args) {
  return execFileSync('gh', args, {encoding:'utf8',timeout:60_000,stdio:['ignore','pipe','pipe']});
}

function validLatency(sample, count) {
  return sample?.n === count &&
    [sample.p50,sample.p95,sample.p99].every(value=>Number.isFinite(value) && value >= 0) &&
    sample.p50 <= sample.p95 && sample.p95 <= sample.p99;
}
function exactTrial(trial) {
  return trial?.matched === 3000 && trial.wrong === 0 && trial.unavailable === 0 &&
    validLatency(trial.search,3000) && validLatency(trial.save,60) && trial.save.p95 > 0;
}

function verifyStrictLoad(run, { allowAllPassed = false, mainOnly = false } = {}) {
  const fail = message => { throw Error(message); };
  let metadata, jobs, testLines;
  try {
    metadata = JSON.parse(gh(['api','repos/'+repo+'/actions/runs/'+run]));
    jobs = JSON.parse(gh(['api','repos/'+repo+'/actions/runs/'+run+'/jobs?filter=latest&per_page=100'])).jobs;
  } catch { fail('could not read strict load workflow and jobs from GitHub'); }
  if (metadata?.head_sha !== candidate || metadata.path !== searchWorkflow || metadata.status !== 'completed')
    fail('strict load workflow must match the exact candidate and workflow');
  if (mainOnly && !['main', 'v7.5.0'].includes(metadata.head_branch))
    fail('strict load workflow must run on main or the pinned release tag');
  if (!Array.isArray(jobs) || jobs.length !== fixtureSizes.length)
    fail('strict load workflow must contain the four matrix jobs');
  const scratch = mkdtempSync(join(tmpdir(),'madar-75-search-load-'));
  try {
    try {
      gh(['run','download',run,'--repo',repo,'--pattern','search-load-*-'+candidate,'--dir',scratch]);
    } catch { fail('could not download strict load artifacts from GitHub'); }
    const failedSizes = [];
    for (const size of fixtureSizes) {
      const found = jobs.filter(job=>job.name === 'PostgreSQL 19 search load ('+size+' tasks)');
      if (found.length !== 1 || found[0].status !== 'completed')
        fail('missing or unfinished strict load job for '+size);
      const directory = join(scratch,'search-load-'+size+'-'+candidate);
      if (read(join(directory,'tested-commit.txt')).trim() !== candidate)
        fail('strict load artifact has the wrong tested commit for '+size);
      const log = read(join(directory,'search-rehearsal.txt')).replace(/\x1b\[[0-9;]*[A-Za-z]/g,'');
      const reports = [...log.matchAll(/^[ \t]*Indexed search rehearsal:[ \t]*(\{[^\r\n]*\})[ \t]*$/gm)];
      if (reports.length !== 1) fail('strict load artifact must contain one measured report for '+size);
      const result = JSON.parse(reports[0][1]);
      if (result?.tasks !== size || result.actors !== 50 || result.stations !== 4 || result.verifiedSavedRows !== 181 ||
          !exactTrial(result.baseline) || !exactTrial(result.candidate) ||
          !validLatency(result.control,60) || result.control.p95 <= 0 ||
          result.indexPlan?.firstPage !== true || result.indexPlan.cursorPage !== true ||
          !Number.isSafeInteger(result.warmUpMs) || result.warmUpMs < 0 ||
          !Number.isSafeInteger(result.measuredMs) || result.measuredMs <= 0 ||
          result.resources?.platform !== 'linux' || !nonempty(result.resources.node) ||
          !Number.isSafeInteger(result.resources.logicalProcessors) || result.resources.logicalProcessors < 1)
        fail('strict load lost or misreported required non-timing evidence for '+size);
      const passed = result.candidate.search.p95 < 500 && result.candidate.search.p99 < 1000 &&
        result.candidate.save.p95 / result.control.p95 <= 1.1;
      const outcome = passed ? 'success' : 'failure';
      const measure = found[0].steps?.find(step=>step.name === 'Measure 50 accounts and verify the save budget');
      if (result.gate !== passed || found[0].conclusion !== outcome ||
          measure?.status !== 'completed' || measure.conclusion !== outcome)
        fail('strict load timing result disagrees with the configured thresholds for '+size);
      if (passed) {
        if (!/^[ \t]*Tests[ \t]+1 passed \(1\)[ \t]*$/m.test(log))
          fail('strict load artifact has no passing test result for '+size);
        continue;
      }
      // The measurements are printed before rollover, revocation and fallback
      // assertions. Only a failure at the final timing assertion can be deferred.
      const annotation = log.match(/^::error file=[^,\r\n]*\/tests\/server\/indexedTaskLauncherRehearsal\.test\.ts,[^\r\n]+,line=(\d+),column=\d+::AssertionError: expected false to be true\b/m);
      const frame = /^[ \t]*AssertionError: expected false to be true\b/m.test(log) &&
        log.match(/^[ \t]*❯[ \t]+tests\/server\/indexedTaskLauncherRehearsal\.test\.ts:(\d+):\d+[ \t]*$/m);
      const location = Number((annotation || frame)?.[1]);
      if (!testLines) {
        try {
          // GitHub's archived reporter may include only an annotation, not
          // the displayed source frame. Check its line against the exact head.
          testLines = gh(['api','--method','GET','repos/'+repo+'/contents/'+searchTest,
            '-H','Accept: application/vnd.github.raw+json','-f','ref='+candidate]).split(/\r?\n/);
        } catch { fail('could not verify the timing assertion at the candidate source'); }
      }
      if (testLines[location-1]?.trim() !== 'expect(gate).toBe(true);' ||
          !/^[ \t]*Test Files[ \t]+1 failed \(1\)[ \t]*$/m.test(log) ||
          !/^[ \t]*Tests[ \t]+1 failed \(1\)[ \t]*$/m.test(log))
        fail('strict load failed outside the timing assertion for '+size);
      failedSizes.push(size);
    }
    if (!failedSizes.length && !allowAllPassed) fail('strict load deferral requires a measured timing failure');
    if (metadata.conclusion !== (failedSizes.length ? 'failure' : 'success'))
      fail('strict load workflow conclusion must match its measured cases');
    return {runId:run,failedSizes};
  } finally {
    rmSync(scratch,{recursive:true,force:true});
  }
}

if (ledger.releaseTrack === 'stabilization') {
  const carriedWork = ['broader-hybrid-search', 'scheduled-ai-usage-export', 'unaccepted-external-integrations'];
  const handoff = ledger.stabilization;
  if (!nonempty(handoff?.ownerDecision) ||
      handoff.executionRegister !== 'https://github.com/ahmedahmed1223/Madar-NRSC/pull/131' ||
      handoff.followUpVersion !== '7.6.0' ||
      JSON.stringify(handoff.carriedWork) !== JSON.stringify(carriedWork))
    problem('stabilization','expected the approved staged release and limited 7.6 handoff');
  if (rehearsalMode !== 'required-after-deployment')
    problem('stabilization','the first update must carry pending physical and two-station rehearsals');
  if (performanceDeferral?.candidate !== candidate || !runId || !nonempty(performanceDeferral.ownerDecision))
    problem('search-performance','requires exact-candidate search evidence and the approval limited to timing');
  if (Object.keys(items).length)
    problem('stabilization','per-feature acceptance belongs to the full manifest and the execution register');
  if (!releaseLines.length || new Set(releaseLines).size !== releaseLines.length || releaseLines.some(line=>archived.has(line)))
    problem('release','stabilization notes must describe distinct changes from 7.4');

  let strictLoad;
  if (!problems.length) {
    try {
      verifyStabilizationRuns(handoff.technicalRuns, candidate, (id, part) => JSON.parse(gh([
        'api', 'repos/'+repo+'/actions/runs/'+id+(part==='jobs' ? '/jobs?filter=latest&per_page=100' : ''),
      ])));
      strictLoad = verifyStrictLoad(runId, { allowAllPassed: true, mainOnly: true });
    } catch (error) { problem('stabilization',error.message); }
  }
  const qualified = problems.length === 0;
  console.log(JSON.stringify({ releaseTrack:'stabilization', deploymentCandidateQualified:qualified,
    finalAcceptance:false, completeScope:false, strictLoad, carriedWork, postDeploymentChecks }));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT,
    'release_track=stabilization\n'+'deployment_candidate_qualified='+qualified+'\nfinal_acceptance=false\n');
  if (!qualified) console.error(problems.join('\n'));
  process.exit(qualified ? 0 : 1);
}

for (const id of Object.keys(items)) if (!byId.has(id)) problem(id,'unknown ledger ID');
for (const [id,p] of byId) {
  const row = items[id];
  if (!row) { problem(id,'missing ledger item'); continue; }
  if (id==='USE-G03' && row.relatedTo!=='G03') problem(id,'must link to G03 without closing it');
  if (open.has(row.status)) problem(id,'not accepted: '+row.status);
  else if (row.status==='pending-after-deployment') {
    postDeploymentCount++;
    const allowedRequirement = postDeploymentRequirements.get(id);
    const pending = row.pendingRequirements;
    if (!allowedRequirement || JSON.stringify(pending) !== JSON.stringify([allowedRequirement]))
      problem(id,'only the named physical-device acceptance requirement may be pending after deployment');
    if (rehearsalMode !== 'required-after-deployment')
      problem(id,'post-deployment item requires the explicit pending rehearsal plan');
    if (!nonempty(row.ownerDecision) || !nonempty(row.reason))
      problem(id,'post-deployment deferral needs the owner decision and reason');
    const req = p.requirements ?? p.draftRequirements ?? [];
    for (const requirement of req) {
      if (requirement.id === allowedRequirement) {
        if ((row.evidence??[]).some(record=>record.caseId===requirement.id && record.candidate===candidate))
          problem(id,'pending physical-device requirement cannot be represented as passed');
      } else needsEvidence(id,row,requirement);
    }
  }
  else if (row.status==='deferred') {
    deferredCount++;
    if (!nonempty(row.ownerDecision) || !nonempty(row.reason)) problem(id,'deferral needs explicit owner decision and reason');
    if (id === searchLoad || id === searchPerformance) checkTimingDeferral(id,row,p);
  } else if (!accepted.has(row.status)) problem(id,'unknown status');
  if (accepted.has(row.status)) {
    if (row.pendingRequirements !== undefined)
      problem(id,'accepted item must clear its pending post-deployment requirements');
    let req = p.requirements;
    if (!req) {
      const formal = row.formalizedCriteria ?? [];
      if (!nonempty(row.criteriaApproval) || !formal.length || !formal.every(q=>token.test(q.id))
          || new Set(formal.map(q=>q.id)).size!==formal.length ||
          (p.draftRequirements??[]).some(q=>!formal.some(v=>v.id===q.id))) {
        problem(id,'must formalize and approve criteria first');
      }
      req = [...(p.draftRequirements??[]), ...formal.filter(q=>!(p.draftRequirements??[]).some(d=>d.id===q.id))];
    }
    // Previously accepted items still need proof they are retained on current candidate.
    if (row.status==='accepted-previously' && (!sha.test(row.previousCandidate??'') || !nonempty(row.previousEvidence)))
      problem(id,'missing pinned previous acceptance reference');
    for (const q of req) needsEvidence(id,row,q);
  }
  const exposure = row.exposure;
  if (!['available','optional','historical-7.4','not-shown','internal'].includes(exposure)) problem(id,'missing/unknown exposure');
  if (['available','optional'].includes(exposure)) {
    if (row.status!=='accepted') problem(id,'do not advertise unaccepted or already released work as new');
    if (exposure==='optional' && (!nonempty(row.activation) || !row.noteText?.includes(row.activation)))
      problem(id,'optional note must include the activation condition verbatim');
    if (!nonempty(row.location) || !row.noteText?.includes(row.location)) problem(id,'note must state the in-app location');
    if (!releaseLines.includes(row.noteText)) problem(id,'exact product note missing from current release');
    if (archived.has(row.noteText)) problem(id,'historical note copied as a new change');
    matchedNotes.add(row.noteText);
  } else if (row.noteText) problem(id,'historical/internal/blocked items must not cite a current release note');
}
const pendingFieldItems = ['F01','F02'].filter(id=>items[id]?.status==='pending-after-deployment');
if (rehearsalMode === 'required-after-deployment' &&
    JSON.stringify(pendingFieldItems) !== JSON.stringify(['F01','F02']))
  problem('post-deployment','both named physical-phone acceptance requirements must remain pending together');
if (rehearsalMode === 'complete') {
  const deviceEvidence = (id, requirementId, platform) => (items[id]?.evidence??[]).some(record=>
    record.candidate===candidate && record.caseId===requirementId && record.status==='pass' &&
    record.artifactSha256===rehearsal.artifactSha256 &&
    record.devices?.includes('physical-small-phone') && record.devices?.includes(platform) &&
    Number.isSafeInteger(record.results?.passed) && record.results.passed>0 &&
    record.results.failed===0 && record.results.skipped===0 &&
    Array.isArray(record.runs) && record.runs.length>0 && record.runs.every(validRun));
  if (!deviceEvidence('F01','reporter-small-phone-task-output-and-note','android-physical'))
    problem('F01','final acceptance requires exact-candidate Android device evidence');
  if (!deviceEvidence('F01','reporter-small-phone-task-output-and-note','iphone-physical'))
    problem('F01','final acceptance requires exact-candidate iPhone device evidence');
  if (!deviceEvidence('F02','physical-phone-large-file-offline-form-and-low-storage','android-physical'))
    problem('F02','final acceptance requires exact-candidate Android offline/low-storage evidence');
  if (!deviceEvidence('F02','physical-phone-large-file-offline-form-and-low-storage','iphone-physical'))
    problem('F02','final acceptance requires exact-candidate iPhone offline/low-storage evidence');
  const live = (rehearsal.checks??[]).find(check=>check.id==='multi-station-newsroom-operational-rehearsal');
  if (!live?.evidence?.some(record=>Array.isArray(record.stations) && new Set(record.stations).size>=2 &&
      Array.isArray(record.roles) && ['editor','supervisor'].every(role=>record.roles.includes(role)) &&
      Array.isArray(record.workflows) && ['news','tasks','work-log','bulletin','episode'].every(workflow=>record.workflows.includes(workflow)) &&
      nonempty(record.testedAt)))
    problem('post-deployment','final acceptance requires a two-station live newsroom rehearsal with editor and supervisor workflows');
}
for (const line of releaseLines) if (!matchedNotes.has(line)) problem('release','unmapped current note: '+line);
let strictLoad;
if (requestedPerformanceDeferral && !problems.length && deferredCount === 2) {
  try { strictLoad = verifyStrictLoad(runId); }
  catch (error) { problem('search-performance',error.message); }
}
const performanceDeferredCount = strictLoad ? 2 : 0;
const completeScope = problems.length === 0 && deferredCount === 0 && postDeploymentCount === 0 &&
  (!rehearsal || rehearsalMode === 'complete');
const releaseScopeSatisfied = problems.length === 0 && deferredCount === performanceDeferredCount && postDeploymentCount === 0 &&
  (!rehearsal || rehearsalMode === 'complete');
const deploymentCandidateQualified = problems.length === 0 && deferredCount === performanceDeferredCount &&
  postDeploymentCount > 0 && rehearsalMode === 'required-after-deployment';
const outcome = { structuralChecksPassed: problems.length === 0, completeScope, releaseScopeSatisfied,
  deploymentCandidateQualified, finalAcceptance: releaseScopeSatisfied,
  postDeploymentCount, postDeploymentChecks: postDeploymentChecks, deferredCount, performanceDeferredCount, strictLoad };
console.log(JSON.stringify(outcome));
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT,
  `deployment_candidate_qualified=${deploymentCandidateQualified}\nfinal_acceptance=${releaseScopeSatisfied}\n`);
if (problems.length) console.error(problems.join('\n'));
if (deferredCount > performanceDeferredCount) console.error('scope: deferred items do not satisfy complete 7.5 acceptance');
if (strictLoad) console.log('scope: recorded owner timing deferral; strict load failures retained for '+strictLoad.failedSizes.join(', '));
if (deploymentCandidateQualified) console.log('scope: technical checks passed; artifact is eligible only as a deployment candidate, not final acceptance');
if (!releaseScopeSatisfied && !deploymentCandidateQualified) process.exit(1);
