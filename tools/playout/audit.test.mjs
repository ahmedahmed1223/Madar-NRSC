import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, link, mkdtemp, readFile, readdir, rm, truncate, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import { createAudit } from './audit.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'madar-audit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, current: join(dir, 'current.jsonl'), start: () => createAudit(dir) };
}
const lines = data => String(data).trim().split('\n').map(line => JSON.parse(line));
const archived = async dir => (await readdir(dir)).filter(name => name.endsWith('.jsonl.gz')).sort();
const nameAt = stamp => 'audit-' + stamp + '-' + randomUUID() + '.jsonl';
const day = 86400000;

test('nonblocking events are ordered, timestamped, session-specific and contain no raw payloads or paths', async t => {
  const { current, start } = await fixture(t);
  const audit = start();
  const id = randomUUID();
  const fields = {
    id, ok: true, position: 3.2, outcome: 'ready', title: 'Private story', src: 'C:\\desk\\news.mp4',
    reason: 'C:\\desk\\news.mp4', target: 'user@example.org', requestId: '../../x', source: 'news.mp4',
    session: 'override', at: 'Monday', count: Infinity, error: new Error('private'), state: { secret: true },
  };
  assert.equal(audit.record('take.started', fields), true);
  fields.position = 99;
  assert.equal(audit.record('C:\\private\\bad'), false);
  assert.equal(audit.record('output', { type: 'ndi', muted: false }), true);
  const status = await audit.flush();
  assert.deepEqual([status.sizeMB, status.days, status.archive, status.error, status.queued], [10,30,true,'',0]);
  assert.equal(status.bytes, (await readFile(current)).length);
  const next = start();
  next.record('restart');
  await next.flush();
  const [a,b,c] = lines(await readFile(current));
  assert.deepEqual(a, { at: new Date(a.at).toISOString(), session: status.session, kind: 'take.started', id, ok:true, position:3.2, outcome:'ready' });
  assert.deepEqual(b, { at:b.at, session:status.session, kind:'output', type:'ndi', muted:false });
  assert.notEqual(c.session, a.session);
});

test('rotation is an ordered barrier, gzip archives are complete and only valid settings persist', async t => {
  const { dir, current, start } = await fixture(t);
  const audit = start();
  for (const bad of [{sizeMB:0},{sizeMB:101},{days:0},{days:366},{days:2.5},{archive:'false'},null]) {
    assert.equal((await audit.configure(bad)).error, 'INVALID_CONFIG');
  }
  assert.equal((await audit.configure({sizeMB:1,days:2})).error, '');
  audit.record('before');
  const rotating = audit.rotate();
  audit.record('after');
  await rotating;
  const info = await audit.flush();
  assert.equal(info.archives, 1);
  const zipped = await readFile(join(dir, (await archived(dir))[0]));
  assert.equal(info.archiveBytes,zipped.length);
  assert.deepEqual(lines(gunzipSync(zipped)).map(row => row.kind), ['before']);
  assert.deepEqual(lines(await readFile(current)).map(row => row.kind), ['after']);
  const resumed = start();
  const status = await resumed.info();
  assert.deepEqual([status.sizeMB,status.days,status.archive], [1,2,true]);
  await resumed.configure({archive:false});
  assert.equal((await resumed.rotate()).bytes,0);
  assert.equal((await resumed.rotate()).archives,1);
  assert.equal((await start().info()).archive,false);
});

test('burst logging is bounded, exhibits backpressure and rotates at the byte limit without losing accepted events', async t => {
  const { dir, current, start } = await fixture(t);
  const audit = start();
  await audit.configure({sizeMB:1});
  const id = randomUUID();
  let accepted = 0;
  for (let i=0;i<10000;i++) if (audit.record('take',{id,index:i})) accepted++;
  assert.ok(accepted > 0 && accepted < 10000);
  const first = await audit.flush();
  assert.equal(first.dropped,10000-accepted);
  for (let i = 0; i<8000; i++) {
    if (i % 500 === 0) await audit.flush();
    assert.ok(audit.record('progress',{id,index:i}));
  }
  const done = await audit.flush();
  assert.ok(done.archives >= 1);
  assert.ok(done.bytes <= 1024*1024);
  const log = [];
  for (const name of await archived(dir)) {
    const data = gunzipSync(await readFile(join(dir,name)));
    assert.ok(data.length <= 1024*1024);
    log.push(...lines(data));
  }
  log.push(...lines(await readFile(current)));
  assert.equal(log.length,accepted+8000);
  assert.deepEqual(log.slice(accepted).map(e=>e.index), Array.from({length:8000},(_,i)=>i));
});

test('restart repairs a partial final record, finishes interrupted rotation and prunes only owned expired files', async t => {
  const { dir, current, start } = await fixture(t);
  const audit = start();
  audit.record('old');
  await audit.flush();
  await appendFile(current, '{"bad":');
  const raw = join(dir, nameAt(Date.now()-day));
  await writeFile(raw,'{"kind":"recover"}\n');
  await writeFile(raw+'.gz.tmp','unfinished');
  const expired = join(dir, nameAt(Date.now()-32*day)+'.gz');
  await writeFile(expired, 'expired');
  await writeFile(join(dir,'private.gz'),'keep me');
  const resumed = start();
  resumed.record('new');
  const info = await resumed.flush();
  assert.equal(info.error,'');
  assert.deepEqual(lines(await readFile(current)).map(e=>e.kind),['old','new']);
  assert.equal(gunzipSync(await readFile(raw+'.gz')).toString(),'{"kind":"recover"}\n');
  assert.equal(await readFile(join(dir,'private.gz'),'utf8'),'keep me');
  for (const path of [expired,raw,raw+'.gz.tmp']) await assert.rejects(readFile(path), { code:'ENOENT' });
  const oldTime = new Date(Date.now()-4*day);
  await utimes(current,oldTime,oldTime);
  const another = start();
  await another.configure({days:1});
  assert.equal((await another.info()).archives,0);
});

test('archive count and aggregate byte limits are enforced on restart', async t => {
  const { dir, start } = await fixture(t);
  const names = Array.from({length:102}, (_,i)=>join(dir,nameAt(Date.now()-i*1000)+'.gz'));
  await Promise.all(names.map(name=>writeFile(name,'x')));
  const audit = start();
  assert.equal((await audit.info()).archives,100);
  await assert.rejects(readFile(names[100]),{code:'ENOENT'});
  // Sparse files exercise the aggregate cap without compressing real media.
  await truncate(names[0],260*1024*1024);
  await truncate(names[1],260*1024*1024);
  const info = await start().info();
  assert.ok(info.archiveBytes <= 512*1024*1024);
  await assert.rejects(readFile(names[1]),{code:'ENOENT'});
});

test('storage failures never throw to playback, expose no paths and recover on a later write', async t => {
  const { dir, current, start } = await fixture(t);
  const other = join(dir,'sensitive');
  await writeFile(other,'untouched');
  await link(other,current);
  const audit = start();
  audit.record('take');
  const failed = await audit.flush();
  assert.match(failed.error,/^[A-Z_]+$/);
  assert.equal(failed.dropped,1);
  assert.equal(await readFile(other,'utf8'),'untouched');
  assert.equal(JSON.stringify(failed).includes(dir),false);
  await unlink(current);
  audit.record('restored');
  const result = await audit.flush();
  assert.equal(result.error,'');
  assert.equal(lines(await readFile(current))[0].kind,'restored');
});

test('an idle desk rotates at UTC midnight and expires its own logs after 30 days without new events', async t => {
  const { dir, start } = await fixture(t);
  const noon = Math.floor(Date.now()/day) * day + day/2;
  t.mock.timers.enable({apis:['Date','setTimeout'], now:noon});
  const other = 'audit-local-notes.jsonl.gz';
  await writeFile(join(dir,other),'keep');
  const audit = start();
  audit.record('quiet');
  await audit.flush();
  const waitFor = async predicate => {
    for (let i=0; i<1000; i++) {
      if (predicate(await readdir(dir))) return;
      await setImmediate();
    }
    assert.fail('Idle audit maintenance did not run');
  };
  t.mock.timers.tick(day/2);
  await waitFor(names => names.length === 2 && names.every(name=>name.endsWith('.gz')));
  assert.equal((await audit.info()).archives,1);
  t.mock.timers.tick(29.5 * day - 1);
  assert.equal((await audit.info()).archives,1);
  t.mock.timers.tick(1);
  await waitFor(names => names.length === 1 && names[0]===other);
  assert.equal((await audit.info()).archives,0);
});

test('startup purges an expired slow-growing log, preserves other files and reports malformed settings', async t => {
  const { dir, current, start } = await fixture(t);
  const stale = new Date(Date.now()-31*day);
  await writeFile(current,'{"kind":"old"}\n');
  await utimes(current,stale,stale);
  await writeFile(join(dir,'settings.json'),'{');
  await writeFile(join(dir,'playlist.jsonl'),'keep');
  const audit = start();
  const status = await audit.info();
  assert.equal(status.error,'INVALID_CONFIG');
  assert.equal(status.days,30);
  await assert.rejects(readFile(current),{code:'ENOENT'});
  assert.equal(await readFile(join(dir,'playlist.jsonl'),'utf8'),'keep');
  assert.equal((await audit.configure({days:15})).error,'');
});
