import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { expect, it } from 'vitest';
import { buildRundownBundle } from '../../src/services/ografRundownBundle';
import { readRehearsal, readPlayer } from '../../scripts/graphics-lab/rehearsalBundle';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const ref = { candidateId: randomUUID(), revision: 2 };
const field = { title: 'اسم الضيف', type: 'string', minLength: 1, maxLength: 8 };
const manifest = { main: 'main.js', name: 'ضيف', supportsRealTime: true, stepCount: 1,
  schema: { type: 'object', properties: { guest: field }, required: ['guest'] } };

async function bundle(changeDesign?: (zip: JSZip) => void, changeBundle?: (zip: JSZip, data: any) => void) {
  const design = new JSZip().file('guest.ograf.json', JSON.stringify(manifest))
    .file('main.js', 'throw Error("must never execute on server")').file('assets/photo.png', 'image');
  changeDesign?.(design);
  const bytes = await design.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const stories = [{ id: 'news', approvedOgraf: ref,
    approvedOgrafUsage: { mode: 'static', values: [{ key: 'guest', text: 'سارة' }] },
    ografInstances: [{ id: randomUUID(), layer: 3, hidden: false, reference: ref,
      values: [{ key: 'guest', text: 'أمل' }], startMs: 1500, durationMs: 500 }] }];
  const original = await buildRundownBundle(stories as any, new AbortController().signal,
    async () => ({ bytes: new Uint8Array(bytes).buffer, hash: sha256(bytes) }));
  if (!changeBundle) return Buffer.from(original);
  const outer = await JSZip.loadAsync(original);
  const data = JSON.parse(await outer.file('rundown.json')!.async('string'));
  changeBundle(outer, data);
  outer.file('rundown.json', JSON.stringify(data));
  return outer.generateAsync({ type: 'nodebuffer' });
}

it('reads a real Madar export in rundown order without executing modules or merging appearances', async () => {
  const bytes = await bundle();
  const { cues, packages } = await readRehearsal(bytes, sha256(bytes).toUpperCase());
  expect(packages.size).toBe(1);
  expect(cues).toMatchObject([
    { storyId: 'news', layer: 0, values: [{ key: 'guest', text: 'سارة' }] },
    { storyId: 'news', layer: 3, values: [{ key: 'guest', text: 'أمل' }], startMs: 1500, durationMs: 500 },
  ]);
});

it('requires a separate fingerprint even for an internally consistent bundle and refuses a substituted player', async () => {
  const bytes = await bundle();
  for (const hash of ['', '0'.repeat(64), sha256(bytes).slice(1)]) {
    await expect(readRehearsal(bytes, hash)).rejects.toThrow(/SHA-256/);
  }
  const dir = await mkdtemp(join(tmpdir(), 'madar-player-'));
  try {
    const path = join(dir, 'ograf-player.js');
    await writeFile(path, 'export function mountOGrafGraphic() {}');
    await expect(readPlayer(path)).rejects.toThrow(/player/i);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it.each<[string, (zip: JSZip, data: any) => void]>([
  ['changed package', (zip, data) => { zip.file(data.designs[0].file, 'replacement'); }],
  ['missing package', (zip, data) => { zip.remove(data.designs[0].file); }],
  ['wrong revision', (_, data) => { data.rundown[0].cues[1].reference.revision++; }],
  ['unsafe purpose', (_, data) => { data.purpose = 'LIVE'; }],
  ['hidden cue', (_, data) => { data.rundown[0].cues[1].hidden = true; }],
  ['unknown key', (_, data) => { data.rundown[0].cues[0].values[0].key = 'another'; }],
  ['oversize text', (_, data) => { data.rundown[0].cues[0].values[0].text = '123456789'; }],
  ['second design for one reference', (_, data) => { data.designs.push(data.designs[0]); }],
  ['extra file', zip => { zip.file('index.html', '<script></script>'); }],
])('refuses %s before exposing any cues', async (_, change) => {
  const bytes = await bundle(undefined, change);
  await expect(readRehearsal(bytes, sha256(bytes))).rejects.toThrow();
});

it.each<[string, (zip: JSZip) => void]>([
  ['second module', zip => { zip.file('assets/another.js', 'unexpected'); }],
  ['missing module', zip => { zip.remove('main.js'); }],
  ['oversize manifest', zip => { zip.file('guest.ograf.json', JSON.stringify(manifest) + ' '.repeat(1024 * 1024)); }],
  ['traversal', zip => { zip.file('../logo.png', 'image', { createFolders: false }); }],
  ['extra manifest', zip => { zip.file('second.ograf.json', JSON.stringify(manifest)); }],
  ['remote module', zip => { zip.file('guest.ograf.json', JSON.stringify({ ...manifest, main: 'https://example.invalid/main.js' })); }],
  ['not real time', zip => { zip.file('guest.ograf.json', JSON.stringify({ ...manifest, supportsRealTime: false })); }],
  ['needs internet', zip => { zip.file('guest.ograf.json', JSON.stringify({ ...manifest,
    renderRequirements: [{ accessToPublicInternet: { exact: true } }] })); }],
])('rejects a template with %s', async (_, change) => {
  const bytes = await bundle(change);
  await expect(readRehearsal(bytes, sha256(bytes))).rejects.toThrow();
});
