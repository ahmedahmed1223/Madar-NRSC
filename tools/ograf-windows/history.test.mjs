import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openHistory } from './history.mjs';
import { openPlaylistRows } from './playlistRows.mjs';
import { frameBytes, latestFrame } from './frames.mjs';

test('PGM monitor samples straight RGBA once per frame without an extra full-sized copy or a queued write', () => {
  let flush, writes = 0, copies = 0;
  const pump = latestFrame({
    on() {}, end() {},
    write(bytes, done) { writes++; flush = done; assert.equal(bytes.length, frameBytes); },
  }, () => {});
  const bitmap = Buffer.alloc(frameBytes);
  bitmap.set([32, 16, 64, 128, 0], (1920 * 2 + 2) * 4);
  const image = { getSize: () => ({ width: 1920, height: 1080 }), toBitmap() { copies++; return bitmap; } };
  assert.equal(pump.monitor(-1), null);
  pump.paint(image);
  pump.tick();
  pump.tick();
  assert.equal(writes, 1);
  assert.equal(pump.monitor(-1), null);
  flush();
  const result = pump.monitor(-1);
  assert.equal(result.pixels.length, 384 * 216 * 4);
  assert.deepEqual([...result.pixels.subarray(0, 8)], [128, 32, 64, 128, 0, 0, 0, 0]);
  assert.deepEqual(pump.monitor(result.version), { version: result.version });
  assert.equal(copies, 1);
  pump.stop();
  assert.equal(pump.monitor(result.version), null);
});

// A fake vault keeps payloads in memory. The packaged Windows test exercises real safeStorage.
function vault() {
  const memory = new Map();
  return {
    isAsyncEncryptionAvailable: async () => true,
    async encryptStringAsync(value) { const token = randomUUID(); memory.set(token, value); return Buffer.from(token); },
    async decryptStringAsync(bytes) { return { result: memory.get(bytes.toString()) }; },
  };
}
const digest = 'a'.repeat(64);
const other = 'b'.repeat(64);
const entry = (name, id=randomUUID()) => ({ id, values: [name] });
const makeTable = (cue=0) => ({ cue, selected: 1, rows: [entry('الأصل'),entry('اسم محلي')] });
const localRows = async t => {
  const folder=await mkdtemp(join(tmpdir(),'Madar-playlist-rows-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const vaultForUser=vault();
  const open=(digests=[digest],storage=vaultForUser)=>openPlaylistRows(folder,digests,storage,{
    playlists:digests.map((_,i)=>({first:i*2,count:2})),
    cues:digests.flatMap(()=>[{file:'native'},{file:'studio'}]),
    designs:{native:{fields:['name']},studio:{catalog:{states:[
      {slotId:'strap',id:'name',fields:['name']},{slotId:'strap',id:'city',fields:['place']},
    ]}}},
  });
  return {open,folder,vaultForUser,file:join(folder,digest+'.bin')};
};

test('row drafts survive a restart, playlist reorder and isolated reopen, never replay commands',async t=>{
  const {open,file}=await localRows(t);
  const session=await open([digest,other]);
  const table=makeTable();
  const second=makeTable();
  second.rows[1].values[0]='مستقل';
  const name={...makeTable(1),slotId:'strap',stateId:'name'};
  const city={...makeTable(1),slotId:'strap',stateId:'city'};
  const writes=[session.save(0,{...table,playing:true,action:'play'}),session.save(1,second),
    session.save(0,name),session.save(0,city)];
  assert.equal(session.dirty(),true);
  assert.equal(await session.flush(),true);
  assert.deepEqual(await Promise.all(writes),[true,true,true,true]);
  assert.equal(session.dirty(),false);
  assert.equal((await readFile(file)).includes(Buffer.from('اسم محلي')),false);
  const reversed=await open([other,digest]);
  assert.deepEqual(reversed.read().map(row=>row.tables),[[second],[table,name,city]]);
  assert.deepEqual((await open()).read()[0].tables,[table,name,city]);
  assert.deepEqual((await open(['c'.repeat(64)])).read()[0].tables,[]);
  const deleted={cue:0,selected:0,rows:[table.rows[0]]};
  assert.ok(await reversed.save(1,deleted));
  assert.deepEqual((await open()).read()[0].tables,[name,city,deleted]);
});

test('flush includes an edit that arrived while the previous version was encrypting',async t=>{
  const {open,vaultForUser}=await localRows(t);
  const start=Promise.withResolvers(),finish=Promise.withResolvers();
  let count=0;
  const session=await open([digest],{...vaultForUser,async encryptStringAsync(value){
    count++;
    if(count===1){start.resolve();await finish.promise;}
    return vaultForUser.encryptStringAsync(value);
  }});
  const table=makeTable();
  const first=session.save(0,table);
  const close=session.flush();
  await start.promise;
  table.rows[1].values[0]='آخر تصحيح';
  const latest=session.save(0,table);
  finish.resolve();
  assert.deepEqual(await Promise.all([first,latest,close]),[true,true,true]);
  assert.equal(count,2);
  assert.deepEqual((await open()).read()[0].tables,[table]);
});

test('failed write retains previous encrypted file and retry commits the latest edits only',async t=>{
  const {open,file,vaultForUser}=await localRows(t);
  const before=makeTable();
  assert.equal(await (await open()).save(0,before),true);
  const bytes=await readFile(file);
  const after=makeTable();
  let breakWrite=true;
  const session=await open([digest],{...vaultForUser,async encryptStringAsync(value){
    if (breakWrite) throw Error('device unavailable');
    return vaultForUser.encryptStringAsync(value);
  }});
  const failed=session.save(0,after);
  assert.equal(await session.flush(),false);
  assert.equal(await failed,false);
  assert.equal(session.dirty(),true);
  assert.deepEqual(await readFile(file),bytes);
  breakWrite=false;
  assert.equal(await session.flush(),true);
  assert.deepEqual((await open()).read()[0].tables,[after]);
});

test('corrupt files, a wrong profile or a mismatched bundle cannot overwrite saved rows',async t=>{
  const {open,file,folder}=await localRows(t);
  assert.ok(await (await open()).save(0,makeTable()));
  const original=await readFile(file);
  await writeFile(join(folder,other+'.bin'),original);
  for (const session of [await open([digest],vault()),await open([other]),await open([digest],{
    isAsyncEncryptionAvailable:async()=>false,
  })]) {
    assert.equal(session.read()[0].ok,false);
    assert.equal(await session.save(0,makeTable()),false);
    assert.equal(await session.flush(),false);
  }
  assert.deepEqual(await readFile(file),original);
  await writeFile(file,'not a valid file');
  assert.equal(await (await open()).save(0,makeTable()),false);
  assert.equal(await readFile(file,'utf8'),'not a valid file');
});

test('cannot address another playlist or persist rows with an invalid cue, state, index or shape',async t=>{
  const {open}=await localRows(t);
  const session=await open();
  assert.equal(session.save(-1,makeTable()),false);
  assert.equal(session.save(1,makeTable()),false);
  const row=entry('تجريبي');
  for (const invalid of [makeTable(-1),makeTable(2),makeTable(1),{...makeTable(),selected:2},
    {...makeTable(1),slotId:'strap',stateId:'unknown'},{...makeTable(),rows:[row,row]},
    {...makeTable(),rows:[row,{id:randomUUID(),values:['a','b']}]},
    {...makeTable(),rows:Array.from({length:101},()=>entry('زاد'))}]) {
    assert.equal(await session.save(0,invalid),false);
  }
  assert.deepEqual(session.read()[0].tables,[]);
});
const event = { action: 'update', index: 1, layer: 2, step: 0, identity: 'fixture', values: { headline: 'تحرير محلي' } };

test('bounded encrypted history is scoped to the verified bundle and labels old sessions', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'Madar-history-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'history.bin');
  const storage = vault();
  const journal = await openHistory(file, storage);
  const session = journal.session(digest);
  for (let index = 0; index < 53; index++) assert.equal(await session.record({ ...event, index }), true);
  assert.equal(session.read().events[0].previous, false);
  assert.equal((await readFile(file)).includes(Buffer.from('تحرير محلي')), false);
  const restarted = await openHistory(file, storage);
  const events = restarted.session(digest).read().events;
  assert.equal(events.length, 50);
  assert.equal(events[0].previous, true);
  assert.equal(events[0].index, 52);
  assert.equal(events.at(-1).index, 3);
  assert.deepEqual(events[0].values, event.values);
  assert.deepEqual(restarted.session('b'.repeat(64)).read().events, []);
  assert.equal((await openHistory(file, vault())).session(digest).read().ok, false);
  await writeFile(file, 'broken');
  assert.equal((await openHistory(file, storage)).session(digest).read().ok, false);
});

test('no plaintext fallback when account protection is unavailable', async () => {
  const session = (await openHistory('', { isAsyncEncryptionAvailable: async () => false })).session(digest);
  assert.equal(await session.record(event), false);
  assert.deepEqual(session.read(), { ok: false, events: [] });
});
