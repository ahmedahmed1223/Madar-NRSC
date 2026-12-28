import { build } from 'esbuild';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoFiles } from '../../scripts/graphics-lab/trusted-demo.mjs';
import { buildNativeFrame } from '../../scripts/graphics-lab/rehearsalFrameBuild.mjs';

if (process.argv.length !== 4) throw Error('Provide an extracted Windows runtime directory and a pinned Studio checkout.');
const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');
const lab = join(repo, 'scripts/graphics-lab');
const runtime = resolve(process.argv[2]);
const studio = resolve(process.argv[3]);
const dest = join(runtime, 'resources/app');
const { version } = JSON.parse(await readFile(join(repo, 'package.json'), 'utf8'));
if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) throw Error('Invalid Madar release version.');
const pin = JSON.parse(await readFile(join(repo, 'integrations/ograf-studio/upstream.json'), 'utf8'));
const digest = data => createHash('sha256').update(data).digest('hex');
const player = await readFile(join(studio, 'packages/ograf-web-player/ograf-player.js'));
if (digest(player) !== demoFiles['ograf-player.js']) throw Error('Verify the pinned Studio web player before packaging.');
await mkdir(dest, { recursive: true });
await copyFile(join(repo, 'tools/graphics-control/MadarGraphics.ico'), join(dest, 'MadarGraphics.ico'));
await writeFile(join(dest, 'ograf-player.js'), player);
await writeFile(join(dest, 'package.json'), JSON.stringify({ name: 'madar-ograf', main: 'main.mjs', version }));
await writeFile(join(dest, 'native.sha256'), digest(await readFile(join(runtime, '../MadarGraphics.exe'))));
await writeFile(join(dest, 'NOTICE.txt'), [
  'OGraf Studio web player ' + pin.version + ' (unmodified JavaScript source, AGPL-3.0-only).',
  'https://github.com/zerodensity/ograf-studio/tree/' + pin.commit + '/packages/ograf-web-player',
  'https://github.com/ahmedahmed1223/Madar-NRSC/tree/v' + version + '/tools/ograf-windows',
  'See LICENSE-OGraf, LICENSE-Fonts and licenses/ for the bundled dependencies.',
].join('\n'));
await copyFile(join(studio, 'LICENSE'), join(dest, 'LICENSE-OGraf'));
const fonts = join(repo, 'node_modules/@fontsource/ibm-plex-sans-arabic');
await copyFile(join(fonts, 'LICENSE'), join(dest, 'LICENSE-Fonts'));
for (const weight of [400, 700]) {
  await copyFile(join(fonts, 'files/ibm-plex-sans-arabic-arabic-' + weight + '-normal.woff2'), join(dest, 'ibm-plex-arabic-' + weight + '.woff2'));
}
for (const name of ['main.mjs', 'preload.cjs', 'layout.cjs', 'frames.mjs', 'history.mjs', 'playlistRows.mjs', 'playlistLayers.mjs', 'madarClient.mjs', 'studioReader.mjs', 'output.cjs', 'home.html', 'home.js', 'home.css']) {
  await copyFile(join(here, name), join(dest, name));
}
for (const name of ['rehearsal.html', 'rehearsal.mjs', 'operatorStates.mjs', 'operatorTable.mjs', 'layout.mjs', 'rehearsal.css', 'preview.css', 'rehearsalFrame.mjs',
  'rehearsalFrame.css', 'rehearsalOutput.html', 'rehearsalChannel.mjs', 'rehearsalOutput.mjs', 'rehearsalStage.mjs']) {
  await copyFile(join(lab, name), join(dest, name));
}
const result = await build({
  entryPoints: [join(lab, 'rehearsal.ts')], platform: 'node', target: 'node22', format: 'esm',
  bundle: true, metafile: true, outfile: join(dest, 'rehearsal-runtime.mjs'),
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
const nativeResult = await buildNativeFrame();
await writeFile(join(dest, 'rehearsalFrameNative.mjs'), nativeResult.outputFiles[0].contents);
await mkdir(join(dest, 'licenses'), { recursive: true });
const modules = new Set([...Object.keys(result.metafile.inputs), ...Object.keys(nativeResult.metafile.inputs)]
  .filter(name => name.includes('node_modules/'))
  .map(name => name.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/)[1]));
for (const path of modules) {
  const name = path.slice(path.indexOf('node_modules/') + 'node_modules/'.length).replaceAll('/', '-');
  let copied = false;
  for (const file of ['LICENSE', 'LICENSE.markdown', 'LICENSE.md', 'LICENSE.txt', 'LICENSE-MIT', 'LICENSE-MIT.txt', 'COPYING']) {
    try {
      await copyFile(resolve(path, file), join(dest, 'licenses', name + '.txt'));
      copied = true;
      break;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  if (!copied) {
    const readme = await readFile(resolve(path, 'README.md'), 'utf8');
    const license = readme.match(/^##? License\s+[\s\S]+/im)?.[0];
    if (!license || !/Copyright/i.test(license)) throw Error('Missing license for ' + name);
    await writeFile(join(dest, 'licenses', name + '.txt'), license);
  }
}
