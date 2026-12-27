import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { expect, it } from 'vitest';
import { buildRundownBundle } from '../../src/services/ografRundownBundle';
import { certifyNativeTemplate } from '../../src/server/graphicsBuiltinCertification';
import { readRehearsal, readPlayer } from '../../scripts/graphics-lab/rehearsalBundle';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const ref = { candidateId: randomUUID(), revision: 2 };
const field = { title: 'اسم الضيف', type: 'string', minLength: 1, maxLength: 8 };
const manifest = { main: 'main.js', name: 'ضيف', supportsRealTime: true, stepCount: 1,
  schema: { type: 'object', properties: { guest: field }, required: ['guest'] } };

const nativeRef = { candidateId: randomUUID(), revision: 6 };
async function mixedBundle(change?: (pkg: JSZip, manifest: any, doc: any) => void, nativeOnly = false) {
  const document = { schemaVersion: 1, name: 'تعريف الضيف', aspectRatio: '16:9', layers: [
    { id: 'strap', kind: 'shape', x: 40, y: 750, width: 1800, height: 200, color: '#123456', startMs: 0, endMs: 9000 },
    { id: 'guest', kind: 'text', field: 'name', fieldLabel: 'اسم الضيف', fieldMax: 32,
      x: 110, y: 780, width: 1600, height: 100, value: 'ضيف', direction: 'rtl', alignment: 'right',
      color: '#ffffff', fontSize: 50, entrance: 'fade', entranceMs: 320, startMs: 0, endMs: 9000 },
  ] };
  const source = JSON.stringify(document);
  const { packageBytes } = await certifyNativeTemplate({ id: nativeRef.candidateId, revision: nativeRef.revision,
    source, sha256: sha256(Buffer.from(source)) });
  const pkg = await JSZip.loadAsync(packageBytes);
  const pin = JSON.parse(await pkg.file('manifest.json')!.async('string'));
  change?.(pkg, pin, document);
  pkg.file('manifest.json', JSON.stringify(pin));
  pkg.file('template.json', JSON.stringify(document));
  const native = await pkg.generateAsync({ type: 'nodebuffer' });
  const external = await new JSZip().file('guest.ograf.json', JSON.stringify(manifest))
    .file('main.js', 'throw Error("no module on the server")').generateAsync({ type: 'nodebuffer' });
  const stories = [{
    id: 'news', approvedOgraf: nativeRef, approvedOgrafUsage: { mode: 'static', values: [{ key: 'name', text: 'مريم' }] },
    ografInstances: [
      ...nativeOnly ? [] : [{ id: randomUUID(), layer: 3, hidden: false, reference: ref,
        values: [{ key: 'guest', text: 'سارة' }], startMs: 250, durationMs: 1200 }],
      { id: randomUUID(), layer: 8, hidden: false, reference: nativeRef,
        values: [{ key: 'name', text: 'خالد' }], startMs: 500, durationMs: 1000 },
    ],
  }];
  const bytes = await buildRundownBundle(stories as any, new AbortController().signal, async ref => {
    const data = ref.candidateId === nativeRef.candidateId ? native : external;
    return { hash: sha256(data), bytes: Uint8Array.from(data).buffer };
  });
  return Buffer.from(bytes);
}

it('retains mixed and native-only appearances, identities, timing, layers and editable fields', async () => {
  const bytes = await mixedBundle();
  const { cues, packages } = await readRehearsal(bytes, sha256(bytes));
  expect(packages.size).toBe(2);
  expect(cues).toMatchObject([
    { id: 'primary', kind: 'madar', layer: 0, revision: 6, values: [{ key: 'name', text: 'مريم' }] },
    { kind: 'ograf', layer: 3, revision: 2, startMs: 250, durationMs: 1200, values: [{ key: 'guest', text: 'سارة' }] },
    { kind: 'madar', layer: 8, revision: 6, startMs: 500, durationMs: 1000, values: [{ key: 'name', text: 'خالد' }] },
  ]);
  expect(cues[0].file).toBe(cues[2].file);
  expect(packages.get(cues[0].file)).toMatchObject({ name: 'تعريف الضيف', stepCount: 1,
    fields: [{ key: 'name', label: 'اسم الضيف', maxLength: 32, required: true }] });
  const native = await mixedBundle(undefined, true);
  expect((await readRehearsal(native, sha256(native))).cues.map(c => c.kind)).toEqual(['madar', 'madar']);
});

it.each<[string, (zip: JSZip, pin: any, doc: any) => void]>([
  ['wrong candidate', (_, pin) => { pin.candidateId = randomUUID(); }],
  ['wrong revision', (_, pin) => { pin.revision--; }],
  ['wrong format', (_, pin) => { pin.format = 'other'; }],
  ['forged source hash', (_, pin) => { pin.sourceSha256 = 'a'.repeat(64); }],
  ['forged field contract', (_, pin) => { pin.editorialFields[0].required = false; }],
  ['extra script', zip => { zip.file('main.js', 'alert(1)'); }],
  ['unresolved media', (_, pin, doc) => {
    doc.layers[0].kind = 'image';
    delete doc.layers[0].color;
    doc.layers[0].mediaId = 'opaque';
    pin.sourceSha256 = sha256(Buffer.from(JSON.stringify(doc)));
  }],
])('refuses the whole mixed rehearsal on a native %s even under a new package hash', async (_, change) => {
  const bytes = await mixedBundle(change);
  await expect(readRehearsal(bytes, sha256(bytes))).rejects.toThrow();
});

it('does not let a second reference reuse another certified native revision', async () => {
  const zip = await JSZip.loadAsync(await mixedBundle());
  const data = JSON.parse(await zip.file('rundown.json')!.async('string'));
  data.designs.push({ ...data.designs[0], revision: 7 });
  data.rundown[0].cues[2].reference.revision = 7;
  zip.file('rundown.json', JSON.stringify(data));
  const bytes = await zip.generateAsync({ type: 'nodebuffer' });
  await expect(readRehearsal(bytes, sha256(bytes))).rejects.toThrow();
});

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
