import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createPlaylistStorage, canRecover } from './playlistStorage.mjs';
import { freshState } from './model.mjs';

async function fixture(t) {
  const data = await mkdtemp(join(tmpdir(),'madar-backups-'));
  t.after(() => rm(data, {recursive:true, force:true}));
  const folder = join(data,'Custom folder');
  await mkdir(folder);
  const storage = {
    encryptString: text => Buffer.from('sealed:' + Buffer.from(text).toString('base64')),
    decryptString: bytes => {
      if (!bytes.toString().startsWith('sealed:')) throw Error('Wrong profile');
      return Buffer.from(bytes.toString().slice(7),'base64').toString();
    },
  };
  return {data, folder, primary:join(data,'playout-v1.json'), open:()=>createPlaylistStorage({data,storage})};
}
const list = title => {
  const state = freshState();
  state.lists[0].title = title;
  return state;
};
test('rolling recovery retains five snapshots, opaque source paths and the atomic library',async t=>{
  const {data,open} = await fixture(t);
  const store = await open();
  const audio = join(data,'studio.wav');
  await writeFile(audio,'synthetic');
  const [item] = await store.library.add([audio]);
  const states = Array.from({length:7}, (_,i)=>list('خبر '+i));
  for (const state of states) state.lists[0].rows = [item];
  assert.deepEqual(await Promise.all(states.map(state=>store.library.save(state))), states.map(()=>true));
  const backups = store.status().backups;
  assert.equal(backups.length,5);
  assert.ok(!JSON.stringify(store.status()).includes(audio));
  const reopened = await open();
  assert.deepEqual(await reopened.library.load(), states[6]);
  await reopened.recover(backups[4].id);
  const recovered = await open();
  assert.deepEqual(await recovered.library.load(), states[2]);
  assert.equal(await recovered.library.checkedPath(item.src),await realpath(audio));
});
test('custom destination is additional, encrypted, persistent and never required to save locally',async t=>{
  const {data, folder, open} = await fixture(t);
  const store = await open(), first=list('Private rundown');
  await store.library.save(first);
  await store.select(folder);
  await store.flush();
  const names=await readdir(folder);
  assert.equal(names.length,1);
  const external = join(folder,names[0]);
  assert.ok(!(await readFile(external,'utf8')).includes('Private rundown'));
  const reopened=await open();
  assert.equal(reopened.status().folder,'Custom folder');
  await rename(folder,join(data,'Away'));
  const second=list('Saved offline');
  assert.equal(await reopened.library.save(second),true);
  await reopened.flush();
  assert.equal(reopened.status().fallback,true);
  assert.deepEqual(await (await open()).library.load(),second);
  await rename(join(data,'Away'),folder);
  await reopened.recover('external');
  assert.deepEqual(await (await open()).library.load(),first);
  const restored = await open();
  await restored.select(null);
  assert.equal((await open()).status().folder,'');
});
test('damaged startup and a failed save preserve the previous file until explicit validated recovery',async t=>{
  const {primary,open} = await fixture(t);
  const store=await open(), state=list('recover');
  await store.library.save(state);
  const id=store.status().backups[0].id;
  const original=await readFile(primary);
  assert.equal(await store.library.save({version:1}),false);
  assert.deepEqual(await readFile(primary),original);
  await writeFile(primary,'broken');
  const damaged=await open();
  assert.equal(damaged.library.readError,true);
  assert.equal(await damaged.library.save(list('discard')),false);
  await assert.rejects(damaged.recover('../arbitrary'));
  assert.equal(await readFile(primary,'utf8'),'broken');
  await damaged.recover(id);
  assert.deepEqual(await (await open()).library.load(),state);
});
test('restore guard refuses output, cue, live or armed contexts',()=>{
  const idle={state:'idle', cueState:'empty'};
  assert.equal(canRecover(idle,false,'off'),true);
  for (const change of [{currentId:'x'}, {state:'playing'}, {state:'offline'}, {cueId:'x'}, {taking:true},
      {graphicsLinked:true}, {mix:{bedSrc:'audio'}}, {mix:{overlay:{visible:true}}}])
    assert.equal(canRecover({...idle,...change},false,'off'),false);
  assert.equal(canRecover(idle,true,'off'),false);
  assert.equal(canRecover(idle,false,'sending'),false);
  assert.equal(canRecover(idle,undefined,'off'),false);
  assert.equal(canRecover(idle,false,undefined),false);
  assert.equal(canRecover(undefined,false,'off'),false);
});
test('recheck the idle state after recovery confirmation and reject rotated or damaged copies',async t=>{
  const {data,primary,open}=await fixture(t);
  const store=await open();
  await store.library.save(list('original'));
  const id=store.status().backups[0].id;
  await store.library.save(list('newer'));
  const current=await readFile(primary);
  let checks=0;
  await assert.rejects(store.recover(id,()=>++checks===1),/idle/);
  assert.deepEqual(await readFile(primary),current);
  await writeFile(join(data,'playout-backups',id),'corrupt');
  await assert.rejects(store.recover(id));
  assert.deepEqual(await readFile(primary),current);
  for(let i=0;i<4;i++) await store.library.save(list('More '+i));
  await assert.rejects(store.recover(id));
});
