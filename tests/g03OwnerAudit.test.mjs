import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
const row=(id,deleted,data)=>({type:'task',id,deleted,data:JSON.stringify(data)});
function pack(rows){
  const framed=rows.map(r=>JSON.stringify(r)+'\n').join('');
  const sha256=createHash('sha256').update(framed).digest('hex');
  return [JSON.stringify({type:'header',format:'madar-g03-task-audit-v1',rowCount:rows.length}),framed.trimEnd(),JSON.stringify({type:'trailer',rowCount:rows.length,sha256}),''].join('\n');
}
const run=input=>spawnSync(process.execPath,['tools/g03-owner-audit.mjs'],{input,encoding:'utf8'});
test('complete framed input records exact counts without eligible status or exporting private values',()=>{
  const secret='PRIVATE-EMPLOYEE';
  const rows=[
    row(secret+'-1',0,{assigneeId:secret}),
    row(secret+'-2',0,{assignedToId:secret}),
    row(secret+'-3',0,{assigneeId:false,assignedToId:secret,deletedAt:0}),
    row(secret+'-4',0,{assigneeId:[secret],assignedToId:secret}),
    row(secret+'-5',0,{assigneeId:secret,assignedToId:'private-other'}),
    row(secret+'-6',0,{assigneeId:secret,deletedAt:'date'}),
    row(secret+'-7',1,{assigneeId:secret}),
    row(secret+'-8',0,{assigneeId:secret,deletedAt:false}),
    row(secret+'-9',0,{assigneeId:'',assignedToId:secret,deletedAt:''}),
  ];
  const a=run(pack(rows)); const b=run(pack(rows));
  assert.equal(a.status,0);assert.equal(a.stdout,b.stdout);
  assert.doesNotMatch(a.stdout+/ /.source+a.stderr,/PRIVATE-EMPLOYEE|private-other|ready|eligible/);
  assert.deepEqual(JSON.parse(a.stdout),{status:'framed-audit-only',counts:{rows:9,relationalTombstones:1,softTrash:1,live:7,canonicalOwner:3,aliasOwner:3,unassigned:0,invalidOwner:1,conflictingAlias:1,existingIndexSkipsLive:4}});
});
test('partial, tampered, out-of-order, invalid payload, and oversized exports never give counts',()=>{
  const valid=pack([row('secret',0,{assigneeId:'hidden'})]);
  const cases=[valid.replace(/\{[^\n]*"trailer"[^\n]*\}\n/,''),
    valid.replace('hidden','altered'),
    pack([row('second',0,{}),row('first',0,{})]),
    pack([{...row('secret',0,{}),data:'not-json'}]),
    pack([row('secret',0,{summary:'x'.repeat(1024*1024)})]),
  ];
  for(const input of cases){
    const r=run(input);
    assert.equal(r.status,2);assert.deepEqual(JSON.parse(r.stdout),{status:'incomplete'});
    assert.doesNotMatch(r.stdout+r.stderr,/secret|hidden|altered/);
  }
});
