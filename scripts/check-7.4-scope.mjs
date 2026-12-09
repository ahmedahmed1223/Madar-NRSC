#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// Execute from the repository being evaluated. The checklist and package must come from its candidate object.
const scopePath = 'docs/releases/7.4.0-scope.json';
const expectedGroups = { 'G01-G08': 8, 'W01-W14': 14, 'T01-T09': 9,
  'A01-A06': 6, 'C01-C06': 6, 'I01-I09': 9, 'F01-F06': 6, Academy: 1 };
const dimensions = ['roles', 'engines', 'devices', 'partners'];
const pointerKinds = ['workflow', 'artifact', 'local-log'];
const digest = /^[a-f0-9]{64}$/;
const caseToken = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = value => typeof value === 'string' && value.trim() !== '';
const own = (value, key) => object(value) && Object.hasOwn(value, key) ? value[key] : undefined;
const idList = list => Array.isArray(list) && list.length > 0 && list.every(value => typeof value === 'string' && caseToken.test(value))
  && new Set(list).size === list.length;

function git(args) {
  return spawnSync('git', args, { encoding:'utf8', maxBuffer:16*1024*1024 });
}
function readGit(args) {
  const result = git(args);
  if (result.status !== 0) throw new Error('Git failed to read ' + args[0]);
  return result.stdout;
}
function resolveCommit(ref) {
  if (!nonempty(ref)) return null;
  const result = git(['rev-parse','--verify','--end-of-options',ref + '^{commit}']);
  return result.status === 0 ? result.stdout.trim() : null;
}
function ancestor(ref, target) {
  const source = resolveCommit(ref);
  return !!source && git(['merge-base','--is-ancestor',source,target]).status === 0;
}
function candidateJson(head, path) {
  let raw;
  try { raw = readGit(['show',head + ':' + path]); }
  catch { throw new Error('Candidate lacks ' + path); }
  try { return JSON.parse(raw); }
  catch { throw new Error('Candidate has invalid JSON: ' + path); }
}
function exactWorkflow(ref) {
  return /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/actions\/runs\/[1-9]\d*(?:\/(?:jobs?\/[1-9]\d*|artifacts\/[1-9]\d*))?$/.test(ref);
}
function pointerValid(pointer) {
  if (!object(pointer) || !nonempty(pointer.ref) || pointer.ref !== pointer.ref.trim() || !pointerKinds.includes(pointer.kind)) return false;
  if (pointer.kind === 'workflow') return exactWorkflow(pointer.ref);
  if (typeof pointer.sha256 !== 'string' || !digest.test(pointer.sha256) || /^0+$/.test(pointer.sha256)) return false;
  // A content digest records a reference; the gate does not authenticate a remote service or load the evidence itself.
  if (pointer.kind === 'local-log') return /^(?:\.\.?\/|\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.(?:log|json|txt|zip|html)$/.test(pointer.ref);
  try {
    const url = new URL(pointer.ref);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && url.pathname.length > 1 &&
      url.hostname.includes('.') && !/^(?:\d+\.){3}\d+$/.test(url.hostname) &&
      !/(?:^|\.)(?:localhost|example\.(?:com|org|net)|invalid|test|local)$/.test(url.hostname);
  } catch { return false; }
}
function positiveRecord(evidence, head) {
  return object(evidence) && evidence.candidate === head && typeof evidence.caseId === 'string' && caseToken.test(evidence.caseId) &&
    evidence.status === 'pass' && object(evidence.results) && Number.isSafeInteger(evidence.results.passed) &&
    evidence.results.passed > 0 && evidence.results.failed === 0 && evidence.results.skipped === 0 &&
    dimensions.every(key => evidence[key] === undefined || idList(evidence[key])) &&
    Array.isArray(evidence.runs) && evidence.runs.length > 0 && evidence.runs.every(pointerValid);
}
function requirementValid(requirement) {
  return object(requirement) && typeof requirement.id === 'string' && caseToken.test(requirement.id) &&
    Object.keys(requirement).every(key => ['id','pointers',...dimensions].includes(key)) &&
    dimensions.every(key => requirement[key] === undefined || idList(requirement[key])) &&
    idList(requirement.pointers) && requirement.pointers.every(kind => pointerKinds.includes(kind));
}
function covers(record, requirement) {
  return record.caseId === requirement.id &&
    dimensions.every(key => (requirement[key] ?? []).every(value => record[key]?.includes(value))) &&
    requirement.pointers.every(kind => record.runs.some(pointer => pointer.kind === kind));
}
function legacyValid(value, head) {
  return object(value) && value.candidate === head && nonempty(value.caseId) &&
    Array.isArray(value.runs) && value.runs.length > 0 && value.runs.every(nonempty);
}

function main(args) {
  const strict = args.includes('--strict');
  const positionals = args.filter(value=>!value.startsWith('--'));
  const evidenceArgs = args.filter(value=>value.startsWith('--evidence='));
  if (positionals.length > 1 || evidenceArgs.length > 1 ||
      args.some(value=>value.startsWith('--') && value !== '--strict' && !value.startsWith('--evidence=')))
    throw new Error('Usage: node scripts/check-7.4-scope.mjs [commit] [--strict] [--evidence=/path/to/acceptance.json]');
  const candidate = positionals[0] || 'HEAD';
  const head = resolveCommit(candidate);
  if (!head) throw new Error('Candidate commit does not resolve: ' + candidate);
  const scope = candidateJson(head,scopePath);
  if (!object(scope) || scope.version !== '7.4.0' || scope.baselineTag !== 'v7.3.0' ||
      !['shipped','implementations','additional','requiredCaseGroups'].every(key=>Array.isArray(scope[key])))
    throw new Error('Candidate scope is not a Madar 7.4.0 release matrix.');
  let supplied = {};
  if (evidenceArgs.length) {
    try { supplied = JSON.parse(readFileSync(evidenceArgs[0].slice('--evidence='.length),'utf8')); }
    catch { throw new Error('External evidence is unreadable or not valid JSON.'); }
    if (!object(supplied)) throw new Error('External evidence must be a JSON object.');
  }
  const exactBundle = supplied.schemaVersion === 2 && supplied.candidate === head && object(supplied.items);
  const tag = resolveCommit('refs/tags/' + scope.baselineTag);
  const annotated = git(['cat-file','-t','refs/tags/' + scope.baselineTag]);
  const tagMatch = tag === scope.baselineCommit && annotated.status === 0 && annotated.stdout.trim() === 'tag' && ancestor(tag,head);
  const base = tagMatch ? tag : resolveCommit(scope.postBaselineMain);
  if (!base || !ancestor(base,head)) throw new Error('No verified candidate baseline ancestor.');
  const changed = new Set(readGit(['diff','--name-only','-z',base + '...' + head]).split('\0').filter(Boolean));
  const touched = readGit(['log','--format=%B',base + '..' + head]);
  const versionMatches = candidateJson(head,'package.json').version === scope.version;
  const blockers = [];
  console.log(head + ' ← ' + (tagMatch ? scope.baselineTag + ' (' + tag + ')' : base + ' (checkout fallback only)'));
  console.log(changed.size + ' changed paths; package version ' + (versionMatches ? 'matches ' : 'does not match ') + scope.version);
  if (!tagMatch) blockers.push('Exact annotated 7.3.0 tag ancestry was not verified.');
  if (!versionMatches) blockers.push('Candidate package version mismatch.');
  if (!exactBundle) blockers.push('Strict gate needs an external schemaVersion 2 evidence bundle for this exact candidate.');
  if (!scope.shipped.some(item=>item?.pr === 86)) blockers.push('Candidate matrix omits shipped baseline PR #86.');
  if (!scope.implementations.length || !scope.additional.length) blockers.push('Candidate inventory is missing implementation or addition entries.');

  for (const item of scope.shipped) {
    if (!object(item)) throw new Error('Invalid shipped scope item.');
    const yes = ancestor(item.merge,head);
    console.log('#' + item.pr + ' ' + (yes ? 'in main ancestry, do not duplicate' : 'required main ancestry missing'));
    if (!yes) blockers.push('#' + item.pr + ' main ancestry missing');
  }
  function requirementSet(value) {
    return Array.isArray(value) && value.length > 0 && value.every(requirementValid) &&
      new Set(value.map(item=>item.id)).size === value.length;
  }
  function evidence(label, item, requirements, leaf = false) {
    if (leaf && !requirementSet(requirements)) {
      blockers.push(label + ': no candidate-committed requirements');
      return 'acceptance requirements pending';
    }
    if (requirements !== undefined && !requirementSet(requirements)) {
      blockers.push(label + ': invalid candidate-committed requirements');
      return 'invalid acceptance requirements';
    }
    const records = exactBundle ? own(supplied.items,label) : undefined;
    const valid = Array.isArray(records) && records.length > 0 && records.every(record=>positiveRecord(record,head));
    const coverage = valid && (requirements ?? []).every(requirement=>records.some(record=>covers(record,requirement)));
    if (coverage) return 'structured pass attested';
    blockers.push(label + ': no complete exact-head pass covering committed requirements');
    if (legacyValid(own(supplied,label) ?? item?.acceptanceEvidence,head)) return 'legacy reference; inventory only';
    return 'open acceptance';
  }
  for (const item of scope.implementations) {
    if (!object(item) || !Number.isInteger(item.pr) || !nonempty(item.head) || !Array.isArray(item.files))
      throw new Error('Invalid candidate implementation entry.');
    const label = '#' + item.pr;
    console.log(label + ' ' + item.head.slice(0,8) + ': ' + item.workingStatus + '; ancestor=' + ancestor(item.head,head) +
      '; exact PR ID in commit message=' + touched.includes(item.head) + '; relevant touched paths=' +
      item.files.filter(file=>changed.has(file)).length + '/' + item.files.length + '; ' + evidence(label,item,item.requirements));
  }
  for (const item of scope.additional) {
    if (!object(item) || !nonempty(item.id)) throw new Error('Invalid candidate addition entry.');
    console.log(item.id + ': ' + (item.workingStatus || 'gate') + '; ' + evidence(item.id,item,item.requirements));
  }

  const groups = new Map();
  for (const group of scope.requiredCaseGroups) {
    if (!object(group) || !Object.hasOwn(expectedGroups,group.id) || groups.has(group.id))
      throw new Error('Unexpected or duplicate candidate case group.');
    groups.set(group.id,group);
  }
  let leaves = 0;
  for (const [groupId,count] of Object.entries(expectedGroups)) {
    const ids = groupId === 'Academy' ? [groupId] : Array.from({length:count},(_,i)=>groupId[0] + String(i+1).padStart(2,'0'));
    const group = groups.get(groupId);
    if (group?.cases !== undefined && (!Array.isArray(group.cases) ||
        group.cases.some(item=>!object(item) || !ids.includes(item.id)) ||
        new Set(group.cases.map(item=>item.id)).size !== group.cases.length))
      throw new Error('Unexpected or duplicate leaf in ' + groupId);
    const defined = new Map((group?.cases ?? []).map(item=>[item.id,item]));
    for (const id of ids) {
      leaves++;
      const item = defined.get(id);
      console.log(id + ': ' + evidence(id,item,item?.requirements,true));
    }
  }
  console.log('\n' + leaves + ' required leaves; ' + blockers.length + ' gate items need evidence or action.');
  console.log('Structured evidence is an attestation; independently review referenced runs and artifacts. Touched paths are not acceptance.');
  if (strict && blockers.length) {
    console.error(blockers.map(item=>'- ' + item).join('\n'));
    process.exitCode = 1;
  }
}
try { main(process.argv.slice(2)); }
catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 2; }
