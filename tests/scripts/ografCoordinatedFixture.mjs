// node --import tsx tests/scripts/ografCoordinatedFixture.mjs <studio> <destination.ograf.zip> [--transports]
// Studio 0.50.0 @218385a1, after installing its dependencies and building
// packages/ograf-runtime. Generate locally and keep Studio's license files.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { mock } from 'node:test';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';

export async function newsPackage(studio, { transports = false } = {}) {
  const load = path => import(pathToFileURL(join(studio, path)).href);
  const upstream = new URL('../../integrations/ograf-studio/upstream.json', import.meta.url);
  const { version } = JSON.parse(await readFile(upstream, 'utf8'));
  assert.equal(JSON.parse(await readFile(join(studio, 'package.json'), 'utf8')).version, version);
  const { createTransitionLogicNewsExample } = await load('apps/editor/src/examples/transitionLogicNews.ts');
  const { componentLibraryFromTemplates } = await load('apps/editor/src/state/componentSetLibrary.ts');
  const { resolveProjectSetTemplate } = await load('apps/editor/src/state/projectSet.ts');
  const { buildCoordinatedExportArtifactsWithRuntime } = await load('packages/codegen/src/buildCoordinatedExportArtifacts.ts');
  const { getExportProfile } = await load('packages/codegen/src/exportProfiles.ts');
  const { createFieldDefinition, normalizeClockTimerSettings } = await load('packages/scene-model/src/index.ts');
  const { generateExportZip } = await load('apps/editor/src/state/exportZip.ts');
  const runtime = await readFile(join(studio, 'packages/ograf-runtime/dist/graphic-runtime.js'), 'utf8');
  // Deterministic authoring IDs only during synchronous scene construction.
  // Runtime, generated actions, slot defaults and controller are unmodified.
  let serial = 0;
  const ids = mock.method(globalThis.crypto, 'randomUUID', () =>
    '00000000-0000-4000-8000-' + String(++serial).padStart(12, '0'));
  let exported;
  try {
    const set = createTransitionLogicNewsExample(1_700_000_000_000);
    const input = {
      id: set.id, name: set.name, definition: set.transitionLogic,
      templates: set.templates.map(({ id, name }) => ({
        id, name, project: resolveProjectSetTemplate(set, id),
      })),
      componentAssets: componentLibraryFromTemplates(set),
    };
    if (transports) {
      const clock = input.componentAssets.find(asset => asset.id === 'news-clock-asset')
        .layers.find(layer => layer.id === 'news-clock');
      clock.element.clock = normalizeClockTimerSettings({ mode: 'count-up', autoStart: false });
      const ticker = input.templates.find(item => item.id === 'news-template-ticker').project.compositions[0];
      const hold = createFieldDefinition('number', {
        id: 'hold', key: 'holdSeconds', defaultValue: 0.25, exposeToOgraf: false,
      });
      ticker.dataFields.push(hold);
      for (const layer of ticker.layers.filter(item => item.id.startsWith('ticker-crawl-'))) {
        layer.loop.timing = {
          groupId: 'Headlines', holdFieldId: hold.id, holdRanges: [{ startFrame: 0, endFrame: 10 }],
        };
      }
    }
    exported = buildCoordinatedExportArtifactsWithRuntime(input, runtime, getExportProfile('realtime'));
  } finally {
    ids.mock.restore();
  }
  assert.ok(exported.valid, exported.errors.join('\n'));
  const { manifest, manifestFileName, mainJs, resources } = exported;
  const { catalog } = manifest.v_ografDiscovery;
  assert.deepEqual(catalog.slots.map(slot => slot.stateIds), [['name', 'headline', 'breaking'], ['ticker']]);
  const zip = new JSZip();
  const options = { date: new Date('2023-11-14T22:13:20Z'), createFolders: false };
  zip.file(manifestFileName, JSON.stringify(manifest, null, 2), options);
  zip.file('main.js', mainJs, options);
  for (const file of resources) zip.file(file.path, file.data, { ...options, base64: file.base64 });
  const bytes = Buffer.from(await (await generateExportZip(zip)).arrayBuffer());
  return { bytes, hash: createHash('sha256').update(bytes).digest('hex'), manifest, manifestFileName };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (!process.argv[2] || !process.argv[3]?.endsWith('.ograf.zip')) throw Error('Pass studio and destination.ograf.zip');
  const { bytes, hash } = await newsPackage(resolve(process.argv[2]), { transports: process.argv[4] === '--transports' });
  const target = resolve(process.argv[3]);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes, { flag: 'wx' });
  console.log(hash, target);
}
