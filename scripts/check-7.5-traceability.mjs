#!/usr/bin/env node
/* Madar v7.5 companion check for scripts/check-7.4-scope.mjs. Design proof; does not fetch/authenticate evidence.
Usage: node check.mjs <immutable-scope.json> <backlog.md> <search-plan.md> <candidate-whatsNew.ts> <candidate-package.json> <sha> [external-ledger.json]
Use `git show <verified-commit>:<path>` for each input. Pin the 7.4 baseline inventory independently; keep the
ledger external to its candidate, so the manifest can truthfully refer to the exact candidate SHA.
*/
import {readFileSync} from 'node:fs';
const [scopeFile, backlogFile, searchFile, notesFile, packageFile, candidate, ledgerFile] = process.argv.slice(2);
const read = name => readFileSync(name, 'utf8');
const json = name => JSON.parse(read(name));
const nonempty = v => typeof v === 'string' && !!v.trim();
const sha = /^[a-f0-9]{40}$/;
const digest = /^(?!0{64}$)[a-f0-9]{64}$/;
const token = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const dimensions = ['roles','engines','devices','partners'];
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
for (const id of Object.keys(items)) if (!byId.has(id)) problem(id,'unknown ledger ID');
for (const [id,p] of byId) {
  const row = items[id];
  if (!row) { problem(id,'missing ledger item'); continue; }
  if (id==='USE-G03' && row.relatedTo!=='G03') problem(id,'must link to G03 without closing it');
  if (open.has(row.status)) problem(id,'not accepted: '+row.status);
  else if (row.status==='deferred') {
    deferredCount++;
    if (!nonempty(row.ownerDecision) || !nonempty(row.reason)) problem(id,'deferral needs explicit owner decision and reason');
  } else if (!accepted.has(row.status)) problem(id,'unknown status');
  if (accepted.has(row.status)) {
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
    for (const q of req) if (!(row.evidence??[]).some(rec=>covers(rec,q,candidate))) problem(id,'missing exact-candidate evidence: '+q.id);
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
for (const line of releaseLines) if (!matchedNotes.has(line)) problem('release','unmapped current note: '+line);
const completeScope = problems.length === 0 && deferredCount === 0;
console.log(JSON.stringify({ structuralChecksPassed: problems.length === 0, completeScope, deferredCount }));
if (problems.length) console.error(problems.join('\n'));
if (deferredCount) console.error('scope: deferred items do not satisfy complete 7.5 acceptance');
if (!completeScope) process.exit(1);
