#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const scope = JSON.parse(readFileSync(new URL('../docs/releases/7.4.0-scope.json', import.meta.url), 'utf8'));
const arg = process.argv.slice(2);
const strict = arg.includes('--strict');
const candidate = arg.find(value => !value.startsWith('--')) || 'HEAD';
const evidenceArg = arg.find(value => value.startsWith('--evidence='));
const suppliedEvidence = evidenceArg ? JSON.parse(readFileSync(evidenceArg.slice('--evidence='.length), 'utf8')) : {};

function git(args) {
  return spawnSync('git', args, { encoding: 'utf8' });
}
function commit(ref) {
  const result = git(['rev-parse', '--verify', `${ref}^{commit}`]);
  return result.status === 0 ? result.stdout.trim() : null;
}
function isAncestor(ref, target) {
  return !!commit(ref) && git(['merge-base', '--is-ancestor', ref, target]).status === 0;
}
const head = commit(candidate);
if (!head) {
  console.error('Candidate commit does not resolve:', candidate);
  process.exit(2);
}
const tag = commit(scope.baselineTag);
const tagMatch = tag === scope.baselineCommit && isAncestor(tag, head);
const base = tagMatch ? tag : scope.postBaselineMain;
if (!isAncestor(base, head)) {
  console.error('Neither the verified 7.3.0 tag nor the expected upstream snapshot is an ancestor.');
  process.exit(2);
}
const changed = new Set(
  git(['diff', '--name-only', '-z', `${base}...${head}`]).stdout.split('\0').filter(Boolean),
);
const touched = git(['log', '--format=%B', `${base}..${head}`]).stdout;
const versionBlob = git(['show', `${head}:package.json`]);
const versionMatches = versionBlob.status === 0 && JSON.parse(versionBlob.stdout).version === scope.version;

console.log(`${head} ← ${tagMatch ? scope.baselineTag + ' (' + tag + ')' : base + ' (checkout fallback only)'}`);
console.log(`${changed.size} changed paths; package version ${versionMatches ? 'matches' : 'does not match'} ${scope.version}`);
const blockers = [];
if (!tagMatch) blockers.push('Exact annotated 7.3.0 tag ancestry was not verified; strict release gate needs a complete checkout.');
if (!versionMatches) blockers.push('Candidate package version mismatch.');

for (const item of scope.shipped) {
  const yes = isAncestor(item.merge, head);
  console.log(`#${item.pr} ${yes ? 'in main ancestry, do not duplicate' : 'required baseline cherry-pick is missing'}`);
  if (!yes) blockers.push(`#${item.pr} main ancestry missing`);
}
function verifyEvidence(label, item) {
  const evidence = suppliedEvidence[label] || item.acceptanceEvidence;
  const traceable = !!evidence && evidence.candidate === head && typeof evidence.caseId === 'string' && evidence.caseId.length > 0
    && Array.isArray(evidence.runs) && evidence.runs.length > 0 && evidence.runs.every(run => typeof run === 'string' && run.length > 0);
  if (!traceable) blockers.push(`${label}: no recorded acceptance on this exact candidate head`);
  return traceable ? 'acceptance references recorded' : 'open acceptance';
}
for (const item of scope.implementations) {
  const upstreamAncestor = isAncestor(item.head, head);
  const marked = touched.includes(item.head);
  const pathsTouched = item.files.filter(file => changed.has(file)).length;
  const label = `#${item.pr}`;
  console.log(`${label} ${item.head.slice(0, 8)}: ${item.workingStatus}; ancestor=${upstreamAncestor}; exact PR ID in commit message=${marked}; relevant touched paths=${pathsTouched}/${item.files.length}; ${verifyEvidence(label, item)}`);
}
for (const item of [...scope.additional, ...scope.requiredCaseGroups]) {
  console.log(`${item.id}: ${item.workingStatus || 'gate'}; ${verifyEvidence(item.id, item)}`);
}
console.log(`\n${blockers.length} gate items need evidence or action. Shared touched paths alone are not equivalent implementation.`);
if (strict && blockers.length) {
  console.error(blockers.map(item => '- ' + item).join('\n'));
  process.exitCode = 1;
}
