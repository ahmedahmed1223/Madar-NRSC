import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import { MadarClient } from './madarClient.mjs';
import { studioReader } from './studioReader.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const origin = 'https://studio.example';
const date = '2026-12-28';
const kind = 'episode';
const item = { id: 'التجربة', kind, title: 'حلقة', time: '20:30', version: 2 };
const data = Buffer.from(JSON.stringify({ date, timeZone: 'Asia/Hebron', items: [item] }));
const archive = Buffer.from([0, 10, 255, 90, 0, 11]);

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(),'madar-helper-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir,'helper.bytes');
  await writeFile(file,'stub');
  const pin = join(dir,'native.sha256');
  await writeFile(pin,hash('stub'));
  const state = { calls: [], file, killed: 0 };
  const launch = (exe, args, options) => {
    assert.equal(exe, file);
    assert.deepEqual(args,['--studio-read']);
    assert.equal(options.shell,false);
    assert.equal(options.windowsHide,true);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.kill = () => { state.killed++; child.stdout.end(); child.emit('close',null); };
    child.stdin = new Writable({
      write(raw, enc, next) {
        assert.equal(raw.at(-1), 10);
        const input = JSON.parse(raw);
        state.calls.push(input);
        const bytes = input.action === 'catalog' ? data : archive;
        if (!state.wait) {
          const header = state.header ?? { status: 200, size: bytes.length,
            ...(bytes === archive && { sha256: state.bad ? '0'.repeat(64) : hash(bytes) }) };
          const response = Buffer.concat([Buffer.from(JSON.stringify(header) + '\n'), state.bytes ?? bytes]);
          child.stdout.write(response.subarray(0,6));
          child.stdout.write(response.subarray(6,-1));
          child.stdout.end(response.subarray(-1));
          child.emit('close',state.code ?? 0);
        }
        next();
      },
    });
    return child;
  };
  state.client = new MadarClient(studioReader(file, pin, launch));
  state.start = () => state.client.deviceCatalog(origin + '/', date, kind);
  return state;
}

test('device uses pinned hidden reader, only whitelisted requests, no automatic traffic, no logout on server', async t => {
  const s = await setup(t);
  await assert.rejects(s.client.deviceCatalog('http://external.test',date,kind));
  assert.equal(s.calls.length, 0);
  const listing = await s.start();
  assert.deepEqual(s.calls,[{origin,action:'catalog',date,kind}]);
  const key = listing.items[0].key;
  await assert.rejects(s.client.deviceCatalog('https://other.test',date,kind));
  await assert.rejects(s.client.playlist('unknown'));
  assert.equal(s.calls.length,1);
  const chosen = await s.client.playlist(key);
  assert.deepEqual(chosen.bytes,archive);
  assert.equal(chosen.expected,hash(archive));
  assert.deepEqual(s.calls[1],{origin,action:'playlist',date,kind,id:item.id,version:item.version});
  s.bad=true;
  await assert.rejects(s.client.playlist(key),/بصمة/);
  s.bad=false;
  s.header={status:403,size:0}; s.bytes=Buffer.alloc(0);
  await assert.rejects(s.client.playlist(key),/ربط/);
  assert.equal(s.client.signedIn,false);
  await assert.rejects(s.client.playlist(key));
  await s.client.logout();
  assert.equal(s.calls.length,4);
});

test('native pin checked on every read and modified helper never runs', async t => {
  const s = await setup(t);
  const listing = await s.start();
  await writeFile(s.file,'changed');
  await assert.rejects(s.client.playlist(listing.items[0].key),/native/);
  assert.equal(s.calls.length,1);
});

test('reject short, trailing, oversized, malformed and failed helper responses', async t => {
  const s = await setup(t);
  for (const header of [{status:200,size:data.length+1}, {status:200,size:data.length-1},
    {status:200,size:104857601}, {status:200,size:-1}, {status:'200',size:data.length},
    {status:200,size:data.length,padding:'x'.repeat(4096)}, {status:302,size:data.length}]) {
    s.header=header;
    await assert.rejects(s.start());
    assert.equal(s.client.signedIn,false);
  }
  s.header=undefined;
  s.code=1;
  await assert.rejects(s.start());
  assert.equal(s.client.signedIn,false);
});

test('reject overlapping requests and cancel only the pending private helper', async t => {
  const s = await setup(t);
  s.wait=true;
  const pending=s.start();
  while (!s.calls.length) await new Promise(resolve => setTimeout(resolve,5));
  await assert.rejects(s.start());
  await assert.rejects(s.client.catalog(date,kind));
  s.client.cancel();
  await assert.rejects(pending);
  assert.equal(s.killed,1);
  assert.equal(s.calls.length,1);
  assert.equal(s.client.signedIn,false);
});

