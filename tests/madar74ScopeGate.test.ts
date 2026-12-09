import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const script = fileURLToPath(new URL('../scripts/check-7.4-scope.mjs', import.meta.url));
const groups = { G: 8, W: 14, T: 9, A: 6, C: 6, I: 9, F: 6 };
const requirement = { id:'workspace-scope', roles:['editor','viewer'], engines:['postgresql'], devices:['chromium-hosted'], partners:['synthetic-peer'], pointers:['workflow'] };
type Dim = 'roles' | 'engines' | 'devices' | 'partners';
type Requirement = {id:string;pointers:string[]} & Partial<Record<Dim,string[]>>;
type CaseGroup = {id:string;cases?:{id:string;requirements:Requirement[]}[]};
type Pointer = {kind:string;ref:string;sha256?:string};
type Observation = {candidate:string;caseId:string;status:string;results:{passed:number;failed:number;skipped:number};
  runs:Pointer[]} & Partial<Record<Dim,string[]>>;
type Evidence = {schemaVersion:number;candidate:string;items:Record<string,Observation[]>};
type Additional = {id:string;workingStatus?:string;acceptanceEvidence?:unknown;requirements?:Requirement[]};
type Fixture = {scope:{requiredCaseGroups:CaseGroup[]};scopePath:string;sha:string;evidence:Evidence;
  git:(...args:string[])=>string;run:(supplied?:unknown,strict?:boolean,candidate?:string)=>{code:number|null;out:string;errors:string}};
function rows(): CaseGroup[] {
  return [...Object.entries(groups).map(([prefix,end])=>{
    const code = (n:number)=>prefix + String(n).padStart(2,'0');
    return {id:code(1)+'-'+code(end),cases:Array.from({length:end},(_,n)=>({id:code(n+1),requirements:[requirement]}))};
  }), {id:'Academy', cases:[{id:'Academy',requirements:[requirement]}]}];
}

function fixture(fn:(state:Fixture)=>void, additional:Additional[] = []) {
  const path = mkdtempSync(resolve(tmpdir(),'madar-scope-gate-'));
  function git(...args:string[]) {
    const result = spawnSync('git',args,{cwd:path,encoding:'utf8'});
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  }
  try {
    git('init','-q');
    git('config','user.name','Fixture'); git('config','user.email','fixture@example.invalid');
    git('commit','--allow-empty','-qm','Synthetic 7.3.0');
    const base = git('rev-parse','HEAD');
    git('tag','-a','v7.3.0','-m','Synthetic release baseline');
    git('commit','--allow-empty','-qm','Synthetic baseline shipped requirement 86');
    const main = git('rev-parse','HEAD');
    mkdirSync(resolve(path,'docs/releases'),{recursive:true});
    const scopePath = resolve(path,'docs/releases/7.4.0-scope.json');
    const evidencePath = resolve(path,'evidence.json');
    const scope = { version:'7.4.0',baselineTag:'v7.3.0',baselineCommit:base,postBaselineMain:main,
      shipped:[{pr:86,merge:main}],implementations:[{pr:88,head:main,workingStatus:'fixture',files:['package.json']}],
      additional:[{id:'extra-review'},...additional],requiredCaseGroups:rows() };
    writeFileSync(scopePath,JSON.stringify(scope));
    writeFileSync(resolve(path,'package.json'),JSON.stringify({version:'7.4.0'}));
    git('add','.'); git('commit','-qm','Synthetic release candidate');
    const sha = git('rev-parse','HEAD');
    const makeRecord = (caseId = requirement.id):Observation => ({candidate:sha, caseId, status:'pass',
      results:{passed:2,failed:0,skipped:0}, roles:['editor','viewer'],engines:['postgresql'],
      devices:['chromium-hosted'],partners:['synthetic-peer'],
      runs:[{kind:'workflow',ref:'https://github.com/fixture/example/actions/runs/4238/job/42'}]});
    const evidence:Evidence = {schemaVersion:2,candidate:sha,items:Object.fromEntries([
      ['#88',[makeRecord('pr-88')]],['extra-review',[makeRecord('extra-review')]],
      ...scope.requiredCaseGroups.flatMap(group=>(group.cases ?? []).map(({id})=>[id,[makeRecord()]])),
    ])};
    function run(supplied:unknown = evidence, strict = true, candidate = sha) {
      writeFileSync(evidencePath,JSON.stringify(supplied));
      const out = spawnSync(process.execPath,[script,candidate,...(strict ? ['--strict'] : []),'--evidence='+evidencePath],{cwd:path,encoding:'utf8'});
      return { code:out.status,out:out.stdout,errors:out.stderr };
    }
    fn({scope,scopePath,evidence,sha,git,run});
  } finally { rmSync(path,{recursive:true,force:true}); }
}

test('uses candidate matrix and validates a complete exact-SHA case bundle, ignoring a dirty checkout',()=>{
  fixture(({scopePath,run})=>{
    writeFileSync(scopePath,'this uncommitted manifest is deliberately invalid');
    expect(run()).toMatchObject({code:0,out:expect.stringContaining('59 required leaves'),errors:''});
  });
});

test('strict rejects skipped, malformed references, wrong SHA, missing role, and unresolved leaf outcome',()=>{
  fixture(({run,evidence})=>{
    delete evidence.items.W03;
    evidence.items.A03[0].results.skipped = 1;
    evidence.items.F02[0].runs = [{kind:'workflow',ref:'placeholder'}];
    evidence.items.C03[0].candidate = 'a'.repeat(40);
    evidence.items.G03[0].roles = ['editor'];
    evidence.items.I09[0].runs = [{kind:'local-log',ref:'report.log',sha256:'a'.repeat(64)}];
    const result = run();
    expect(result.code).toBe(1);
    for (const id of ['W03','A03','F02','C03','G03','I09']) expect(result.errors).toContain(id + ':');
  });
});

test('keeps flat PR evidence as non-strict inventory only and will not accept one range pointer for all leaves',()=>{
  fixture(({run,sha})=>{
    const old = {'#88':{candidate:sha,caseId:'pr-88',runs:['historical reference']},'W01-W14':{candidate:sha,caseId:'range',runs:['whole range']}};
    expect(run(old,false)).toMatchObject({code:0,out:expect.stringContaining('legacy reference; inventory only')});
    expect(run(old)).toMatchObject({code:1,errors:expect.stringContaining('W14:')});
  });
});

test('blocks a candidate that deletes its leaf criteria despite an older complete checkout scope',()=>{
  fixture(({scope,scopePath,git,run,evidence})=>{
    delete scope.requiredCaseGroups[0].cases;
    writeFileSync(scopePath,JSON.stringify(scope));
    git('add','docs/releases/7.4.0-scope.json'); git('commit','-qm','Incomplete scope');
    const candidate = git('rev-parse','HEAD');
    evidence.candidate = candidate;
    for (const records of Object.values(evidence.items)) for (const row of records) row.candidate = candidate;
    const result = run(evidence,true,candidate);
    expect(result).toMatchObject({code:1,errors:expect.stringContaining('G01: no candidate-committed requirements')});
  });
});


test('requires distinct routed PG19 authorization, revocation, and mixed-load evidence for G03 P0',()=>{
  const id = 'G03-typed-task-search-P0-load';
  const path = new URL('../docs/releases/7.4.0-scope.json', import.meta.url);
  const shippingScope = JSON.parse(readFileSync(path,'utf8')) as {additional:Additional[]};
  const gate = shippingScope.additional.find(row=>row.id === id)!;
  expect(gate).toMatchObject({workingStatus:'open',acceptanceEvidence:null});
  fixture(({run,evidence,sha})=>{
    const roles = ['assigned-worker','department-supervisor'];
    const record = (caseId:string):Observation => ({
      candidate:sha, caseId, status:'pass', roles, engines:['postgresql-19'],
      results:{passed:1,failed:0,skipped:0},
      runs:[{kind:'local-log',ref:'g03-routed-pg19.log',sha256:'b'.repeat(64)}],
    });
    const complete = [
      record('routed-pg19-task-launcher-authoritative-parity'),
      {...record('routed-pg19-task-launcher-midflight-revoke-and-reopen'),devices:['browser-simulated']},
      record('routed-pg19-task-launcher-scaled-no-hit-and-writer-budget'),
    ];
    const shellOnly = {...complete[2], caseId:'unmounted-pg19-assigned-candidate'};
    for (const incomplete of [
      [record('generic-pass')],
      [...complete.slice(0,2),shellOnly],
      [...complete.slice(0,2),{...complete[2],roles:['assigned-worker']}],
      [...complete.slice(0,2),{...complete[2],engines:['sqlite']}],
      [...complete.slice(0,2),{...complete[2],candidate:'a'.repeat(40)}],
      [...complete.slice(0,2),{...complete[2],results:{passed:1,failed:0,skipped:1}}],
    ]) {
      evidence.items[id] = incomplete;
      expect(run()).toMatchObject({code:1,errors:expect.stringContaining(id + ':')});
    }
    evidence.items[id] = complete;
    expect(run()).toMatchObject({code:0,out:expect.stringContaining(id + ': open; structured pass attested'),errors:''});
  },[gate]);
});

test('keeps Istanbul gates open when only local F06 simulations pass',()=>{
  const path = new URL('../docs/releases/7.4.0-scope.json', import.meta.url);
  const shippingScope = JSON.parse(readFileSync(path,'utf8')) as {requiredCaseGroups:CaseGroup[]};
  const requirements = shippingScope.requiredCaseGroups.find(group=>group.id === 'F01-F06')?.cases?.find(row=>row.id === 'F06')?.requirements ?? [];
  expect(requirements.map(row=>row.id)).toEqual([
    'signed-versioned-api-webhook-dedup-forgery-and-approval',
    'aq-istanbul-joint-phase-0-1-week-and-retry',
    'aq-istanbul-authorized-management-total-and-xlsx-parity',
    'aq-istanbul-phase-2-cursor-update-and-cancel-within-five-minutes',
    'aq-istanbul-phase-3-status-gates-and-clear-refusal',
  ]);
  fixture(({run,git,scope,scopePath,evidence})=>{
    const field = scope.requiredCaseGroups.find(group=>group.id === 'F01-F06')?.cases?.find(row=>row.id === 'F06');
    if (!field) throw new Error('Missing F06 fixture');
    field.requirements = requirements;
    writeFileSync(scopePath,JSON.stringify(scope));
    git('add','docs/releases/7.4.0-scope.json'); git('commit','-qm','Scope with Istanbul requirements');
    const candidate = git('rev-parse','HEAD');
    evidence.candidate = candidate;
    for (const records of Object.values(evidence.items)) for (const row of records) row.candidate = candidate;
    const record = (caseId:string):Observation => ({
      candidate, caseId, status:'pass', results:{passed:1,failed:0,skipped:0},
      partners:['aq-istanbul-training'],
      runs:[{kind:'artifact',ref:'https://github.com/example/fixture/actions/runs/42/artifacts/9',sha256:'d'.repeat(64)}],
    });
    const generic = {...record(requirements[0].id),runs:[{kind:'local-log',ref:'generic-f06.log',sha256:'e'.repeat(64)}]};
    const joint = requirements.slice(1).map(row=>record(row.id));
    for (const incomplete of [
      [generic],
      [generic,...joint.slice(0,-1)],
      [generic,...joint.map(row=>({...row,partners:['synthetic-peer']}))],
      [generic,...joint.map(row=>({...row,runs:generic.runs}))],
    ]) {
      evidence.items.F06 = incomplete;
      expect(run(evidence,true,candidate)).toMatchObject({code:1,errors:expect.stringContaining('F06:')});
    }
    evidence.items.F06 = [generic,...joint];
    expect(run(evidence,true,candidate)).toMatchObject({code:0,out:expect.stringContaining('F06: structured pass attested'),errors:''});
  });
});
