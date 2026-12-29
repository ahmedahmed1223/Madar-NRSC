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
assert.equal(hash(await read('MadarPlayout.exe')),'6c5e608d5ad6aabc47d95d1ff1769187f511c8d25a3c825ea8c06f47a2063391');
const setup = hash(await read('MadarSetup.exe'));
assert.equal(setup,(await read('resources/app/setup.sha256')).toString().trim());
assert.equal(setup,hash(await readFile(join(root,'artifacts/playout/setup/MadarSetup.exe'))));
assert.equal((await read('tools/MadarPlayoutNDI.exe')).subarray(0,2).toString(),'MZ');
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
for (const name of ['main.mjs','desktop.mjs','desktopWindow.mjs','automation.mjs','preload.cjs','engine-preload.cjs','madar.mjs',
  'cache.mjs','ffmpeg.mjs','transport.mjs','index.html','desk.mjs','model.mjs','icons.mjs','desk.css','output.html','output.mjs','output.css','playout.ico'])
  assert.deepEqual(await readFile(join(app,name)),await readFile(join(root,'tools/playout',name)),name);
console.log('PASS desktop package',stage.version,'bundled sources, Electron 45.8.2, third-party notices, local setup SHA256',setup);
