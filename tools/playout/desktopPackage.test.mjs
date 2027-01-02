// Run against the unpacked Windows directory. No executable, device or setup UI is opened.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join,resolve } from 'node:path';
import { readdir,readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../',import.meta.url));
const out = resolve(process.argv[2] || join(root,'artifacts/playout/windows'));
const app = join(out,'resources/app');
const read = path => readFile(join(out,path));
const hash = buffer => createHash('sha256').update(buffer).digest('hex');
const stage = JSON.parse(await readFile(join(app,'package.json'),'utf8'));
assert.equal(stage.main,'main.mjs');
assert.equal(stage.version,JSON.parse(await readFile(join(root,'package.json'),'utf8')).version);
assert.equal((await read('version')).toString().trim(),'45.8.2');
// package.ps1 pins Electron before embedding the existing window/tray icon.
// Pin the resulting executable as well and check every image in the shell group.
const exe = await read('MadarPlayout.exe');
for (const text of ['Madar Playout', 'MadarPlayout.exe'])
  assert.ok(exe.includes(Buffer.from(text + '\0', 'utf16le')), 'Missing Windows version metadata ' + text);
assert.deepEqual(await read('resources/app/assets/playout-help.png'), await readFile(join(root, 'public/studio-help/playout.png')));
const ico = await read('resources/app/playout.ico');
const sizes = [16,20,24,32,40,48,64,128,256];
assert.equal(ico.readUInt16LE(4),sizes.length);
const group = Buffer.alloc(6+14*sizes.length);
ico.copy(group,0,0,6);
for(const [i,size] of sizes.entries()) {
  const entry = 6+16*i;
  const offset = ico.readUInt32LE(entry+12);
  const length = ico.readUInt32LE(entry+8);
  assert.equal(ico[entry] || 256,size);
  assert.equal(ico[entry+1] || 256,size);
  assert.ok(length>0 && offset+length<=ico.length);
  assert.ok(exe.includes(ico.subarray(offset,offset+length)),'Missing embedded Playout icon at '+size+' px');
  ico.copy(group,6+14*i,entry,entry+12);
  group.writeUInt16LE(i+1,6+14*i+12);
}
assert.ok(exe.includes(group),'Missing Playout shell icon group');
assert.equal(hash(exe),'2d13b5b69f591e4bc75f52726c1d058e50074eed2d892a5707ddb3bcf9835c40');
const setup = hash(await read('MadarSetup.exe'));
assert.equal(setup,(await read('resources/app/setup.sha256')).toString().trim());
assert.equal(setup,hash(await readFile(join(root,'artifacts/playout/setup/MadarSetup.exe'))));
assert.equal((await read('tools/MadarInputNDI.exe')).subarray(0,2).toString(),'MZ');
assert.equal((await read('tools/MadarPlayoutNDI.exe')).subarray(0,2).toString(),'MZ');
assert.equal((await read('tools/MadarStudioSync.exe')).subarray(0,2).toString(),'MZ');
for (const [source,dest] of [
  ['node_modules/lucide-react/LICENSE','LICENSE-Lucide.txt'],
  ['node_modules/@fontsource/ibm-plex-sans-arabic/LICENSE','LICENSE-IBM-Plex.txt'],
  ...[400,600].map(weight=>['node_modules/@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-'+weight+'-normal.woff2','ibm-'+weight+'.woff2']),
]) assert.deepEqual(await readFile(join(app,'assets',dest)),await readFile(join(root,source)));
assert.match((await read('LICENSE')).toString(),/Electron/i);
assert.ok((await read('LICENSES.chromium.html')).length>1000000);
assert.match((await read('THIRD-PARTY-NOTICES.txt')).toString(),/Lucide/);
assert.deepEqual(await readdir(join(out,'resources')),['app']);
const paths = await readdir(out,{recursive:true});
assert.ok(!paths.some(path=>/ograf|\.test\.|sample\.disabled|desktopHarness|default_app|\.cs$|ffmpeg\.exe|Processing\.NDI/i.test(path)));
for (const name of ['main.mjs','desktop.mjs','desktopWindow.mjs','automation.mjs','preload.cjs','engine-preload.cjs','madar.mjs','english.mjs','language.mjs','layouts.mjs',
  'avi.mjs','aviSource.mjs','timing.mjs','playlistStorage.mjs','columns.mjs','rangeControls.mjs','trim.mjs','trim.css','audit.mjs',
  'framing.mjs','framing.css','itemNotes.mjs','itemNotes.css','previewWindow.mjs','preview.html','preview.mjs','preview.css',
  'liveInput.mjs','liveInputWeb.mjs','mixTransition.mjs','mixEngine.mjs','mixPanel.mjs','mixPanel.css','mixScene.mjs','mixScenePanel.mjs','mixScene.css','mixAudio.mjs','mixAudioPanel.mjs','mixAudio.css','liveInputPanel.mjs','liveInputPlayer.mjs','liveInput.css',
  'studioSync.mjs','cache.mjs','ffmpeg.mjs','transport.mjs','graphicsLink.mjs','rundown.mjs','index.html','desk.mjs','model.mjs','icons.mjs','desk.css','output.html','output.mjs','output.css','playout.ico'])
  assert.deepEqual(await readFile(join(app,name)),await readFile(join(root,'tools/playout',name)),name);
console.log('PASS desktop package',stage.version,'bundled sources, Electron 45.8.2, third-party notices, local setup SHA256',setup);
