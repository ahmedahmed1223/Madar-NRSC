import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import JSZip from 'jszip';
import { loadCachedPackage } from '../../scripts/graphics-lab/package.mjs';
import { importMadarZip } from '../../scripts/graphics-lab/import-madar-zip.mjs';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'Madar ZIP acceptance - '));
  roots.push(root);
  const video = await readFile('scripts/graphics-lab/fixture/video.webm');
  const manifest = JSON.parse(await readFile('scripts/graphics-lab/fixture/package.json', 'utf8'));
  const archive = join(root, 'Madar package.zip');
  const cache = join(root, 'Local cache');
  const save = async (revision: number, adjust?: (zip: JSZip) => void) => {
    const zip = new JSZip();
    zip.file('package.json', JSON.stringify({ ...manifest, revision }));
    zip.file('video.webm', video);
    zip.file('approval.json', JSON.stringify({ purpose: 'LOCAL_PREVIEW_ONLY' }));
    adjust?.(zip);
    await writeFile(archive, await zip.generateAsync({ type: 'nodebuffer' }));
  };
  return { archive, cache, save };
}

it('installs a closed Madar ZIP into the cache and needs no source folder after import', async () => {
  const { archive, cache, save } = await fixture();
  await save(1);
  await expect(importMadarZip(archive, cache)).resolves.toMatchObject({ revision: 1, templateId: 'madar.person.v1' });
  await rm(archive);
  await expect(loadCachedPackage(cache)).resolves.toMatchObject({ revision: 1 });
});

it('keeps the previous revision when ZIP contains unrelated files or a damaged video', async () => {
  const { archive, cache, save } = await fixture();
  await save(1);
  await importMadarZip(archive, cache);
  await save(2, zip => { zip.file('notes.txt', 'unrelated'); });
  await expect(importMadarZip(archive, cache)).rejects.toThrow(/unexpected/i);
  await save(2, zip => { zip.file('video.webm', 'damaged'); });
  await expect(importMadarZip(archive, cache)).rejects.toThrow(/integrity|size/i);
  await expect(loadCachedPackage(cache)).resolves.toMatchObject({ revision: 1 });
});
