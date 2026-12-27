import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import JSZip from 'jszip';
import { z } from 'zod';
import { nativeFields, nativeFormat, nativeTemplate } from '../../src/server/graphicsBuiltinCertification';
import { boundStaticOgrafSchema, ografEditorialFieldsSchema, ografEditorialValuesMatch, projectOgrafEditorialFields } from '../../src/shared/ografEditorialFields';
import { ografInstanceSchema, ografTimingError } from '../../src/shared/ografInstances';
import { bounded, readZipEntry } from './import-madar-zip.mjs';
import { demoFiles } from './trusted-demo.mjs';

const MiB = 1024 * 1024;
const maxBundle = 110 * MiB;
const maxDesign = 32 * MiB;
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const text = new TextDecoder('utf-8', { fatal: true });
const parse = (bytes: Buffer) => JSON.parse(text.decode(bytes));
const reference = boundStaticOgrafSchema.shape.reference;
const design = reference.extend({ file: z.string().regex(/^designs\/[a-f0-9]{64}\.zip$/) });
const nativeManifest = reference.extend({
  format: z.literal(nativeFormat), sourceSha256: z.string().regex(/^[a-f0-9]{64}$/), editorialFields: ografEditorialFieldsSchema,
});
const primary = boundStaticOgrafSchema.omit({ mode: true }).extend({
  id: z.literal('primary'), startMs: z.int().min(0).max(86400000).optional(), durationMs: z.int().min(1).max(86400000).optional(),
}).refine(cue => cue.startMs == null ? cue.durationMs == null : !!cue.durationMs && cue.startMs + cue.durationMs <= 86400000);
const rundown = z.strictObject({
  schemaVersion: z.literal(1), purpose: z.literal('REHEARSAL_ONLY'),
  designs: z.array(design).min(1).max(256),
  rundown: z.array(z.strictObject({
    storyId: z.string().min(1).max(256).regex(/^[^\u0000-\u001f\u007f]+$/),
    cues: z.array(z.union([primary, ografInstanceSchema.extend({ hidden: z.literal(false) })])).min(1).max(51),
  })).min(1).max(5000),
});
const key = (ref: z.infer<typeof reference>) => ref.candidateId + ':' + ref.revision;

async function localFile(file: string, limit: number) {
  if (!isAbsolute(file) || /^[\\/]{2}/.test(file)) throw Error('Use an absolute local file path');
  const resolved = await realpath(file);
  if (resolved.startsWith('\\\\')) throw Error('Expected a local file');
  const info = await stat(resolved);
  if (!info.isFile() || !info.size || info.size > limit) throw Error('Unexpected file size');
  return bounded(createReadStream(resolved), limit);
}

export async function readPlayer(path: string) {
  const bytes = await localFile(path, MiB);
  if (sha256(bytes) !== demoFiles['ograf-player.js']) throw Error('Unexpected OGraf player SHA-256');
  return bytes;
}

export async function readBundleFile(path: string, expected: string) {
  return readRehearsal(await localFile(path, maxBundle), expected);
}

// The Studio and Madar writers emit ordinary single-disk ZIPs with no comment.
// Check entry count before inflation and detect names that JSZip merged or normalized.
async function entries(bytes: Buffer, maxFiles: number) {
  const end = bytes.length - 22;
  if (end < 0 || bytes.readUInt32LE(end) !== 0x06054b50 || bytes.readUInt32LE(end + 4) ||
      bytes.readUInt16LE(end + 20)) throw Error('Unsupported archive');
  const count = bytes.readUInt16LE(end + 10);
  if (!count || count > maxFiles || bytes.readUInt16LE(end + 8) !== count || bytes.readUInt32LE(end + 12) > count * 1024 ||
      bytes.readUInt32LE(end + 12) + bytes.readUInt32LE(end + 16) !== end) throw Error('Unexpected directory size');
  const zip = await JSZip.loadAsync(bytes);
  const files = Object.values(zip.files);
  if (files.length !== count || files.some(file => file.name.length > 256 ||
    (!file.dir && file.unsafeOriginalName !== file.name))) throw Error('Unexpected or duplicate ZIP path');
  return zip;
}

const mime = new Map(Object.entries({
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  mp4: 'video/mp4', webm: 'video/webm', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
}));
const manifestName = /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*\.ograf\.json$/;
const resource = /^(?:(?:assets|fonts)\/(?:[a-zA-Z0-9_-]+\/)*)?[a-zA-Z0-9_-][a-zA-Z0-9._-]*\.([a-z0-9]+)$/i;
const manifestSchema = z.object({
  name: z.string().trim().min(1).max(256), main: z.literal('main.js'), supportsRealTime: z.literal(true),
  stepCount: z.int().min(1).max(1000).default(1),
  renderRequirements: z.array(z.object({
    accessToPublicInternet: z.union([z.literal(false), z.object({ exact: z.literal(false) })]).optional(),
  })).optional(),
  thumbnails: z.array(z.object({ file: z.string() })).optional(),
  schema: z.object({ type: z.literal('object'), properties: z.record(z.string(), z.unknown()) }).passthrough().optional(),
});

async function loadDesign(bytes: Buffer, remaining: number) {
  const zip = await entries(bytes, 512);
  // The native format is data-only. Never treat a malformed native package
  // as an executable template, even if it also contains an OGraf manifest.
  const pin = zip.file('manifest.json');
  const source = zip.file('template.json');
  if (pin || source) {
    if (!pin || !source || Object.keys(zip.files).length !== 2) throw Error('Unexpected native package files');
    const header = await readZipEntry(pin, Math.min(remaining, 32 * 1024)) as Buffer;
    const manifest = nativeManifest.parse(parse(header));
    const raw = await readZipEntry(source, Math.min(remaining - header.length, MiB)) as Buffer;
    if (sha256(raw) !== manifest.sourceSha256) throw Error('Native template SHA-256 mismatch');
    const document = nativeTemplate(text.decode(raw));
    const fields = document && nativeFields(document);
    if (!document || !fields || !isDeepStrictEqual(fields, manifest.editorialFields)) throw Error('Invalid native template or fields');
    return { kind: 'madar' as const, name: document.name, fields, stepCount: 1, document,
      identity: key(manifest), size: raw.length + header.length };
  }
  const manifests = zip.file(manifestName);
  if (manifests.length !== 1 || !zip.file('main.js')) throw Error('Expected one OGraf manifest and module');
  const files = new Map<string, { bytes: Buffer; mime: string }>();
  const limit = Math.min(remaining, 64 * MiB);
  let size = 0;
  for (const file of Object.values(zip.files)) {
    if (file.dir && /^(assets|fonts)\/([a-zA-Z0-9_-]+\/)*$/.test(file.name)) continue;
    const manifest = file.name === manifests[0].name;
    const type = manifest ? 'application/json' : file.name === 'main.js' ? 'text/javascript'
      : mime.get(resource.exec(file.name)?.[1].toLowerCase());
    if (file.dir || !type) throw Error('Unsupported OGraf resource');
    const data = await readZipEntry(file, Math.min(limit - size, manifest ? 256 * 1024 : maxDesign)) as Buffer;
    if (!data.length) throw Error('Empty OGraf resource');
    size += data.length;
    files.set(file.name, { bytes: data, mime: type });
  }
  const { schema, name, stepCount, thumbnails } = manifestSchema.parse(parse(files.get(manifests[0].name)!.bytes));
  if (thumbnails?.some(({ file }) => !files.get(file)?.mime.startsWith('image/'))) throw Error('Missing thumbnail');
  // The official News Lower Third sample also has an optional read-only theme flag.
  // Keep its default in the player, never expose it as an editable text field.
  if (schema) {
    for (const [field, value] of Object.entries(schema.properties)) {
      if (value && typeof value === 'object' && 'type' in value && value.type === 'boolean' &&
          'default' in value && typeof value.default === 'boolean') delete schema.properties[field];
    }
  }
  const fields = projectOgrafEditorialFields(schema);
  if (!fields) throw Error('Unsupported OGraf fields');
  return { kind: 'ograf' as const, name, fields, stepCount, manifest: manifests[0].name, files, size };
}

// Verify the entire exported file against an out-of-band pin BEFORE trusting its own hashes.
// Nothing is written to disk, imported as code on the server, or exposed before all checks pass.
export async function readRehearsal(bytes: Buffer, expected: string) {
  if (!bytes.length || bytes.length > maxBundle || !/^[a-f0-9]{64}$/i.test(expected) ||
      sha256(bytes) !== expected.toLowerCase()) throw Error('Madar rehearsal SHA-256 mismatch');
  const zip = await entries(bytes, 257);
  const index = zip.file('rundown.json');
  if (!index) throw Error('Missing Madar rundown');
  const data = rundown.parse(parse(await readZipEntry(index, 12 * MiB) as Buffer));
  const packages = new Map<string, Awaited<ReturnType<typeof loadDesign>>>();
  const refs = new Map<string, string>();
  let remaining = 160 * MiB;
  let archiveBytes = 96 * MiB;
  for (const item of data.designs) {
    if (refs.has(key(item))) throw Error('Duplicate design');
    refs.set(key(item), item.file);
    let pkg = packages.get(item.file);
    if (!pkg) {
      const entry = zip.file(item.file);
      if (!entry) throw Error('Missing design');
      const raw = await readZipEntry(entry, Math.min(archiveBytes, maxDesign)) as Buffer;
      archiveBytes -= raw.length;
      if (item.file !== 'designs/' + sha256(raw) + '.zip') throw Error('Design SHA-256 mismatch');
      pkg = await loadDesign(raw, remaining);
      remaining -= pkg.size;
      packages.set(item.file, pkg);
    }
    if (pkg.kind === 'madar' && pkg.identity !== key(item)) throw Error('Native design identity mismatch');
  }
  if (Object.keys(zip.files).length !== packages.size + 1) throw Error('Unexpected rehearsal files');
  const used = new Set<string>();
  const stories = new Set<string>();
  const cues = data.rundown.flatMap(({ storyId, cues }) => {
    if (stories.has(storyId) || new Set(cues.map(c => c.id)).size !== cues.length) throw Error('Duplicate story or cue');
    stories.add(storyId);
    const main = cues.find(item => item.id === 'primary');
    const items = cues.filter(item => 'layer' in item);
    if (items.length > 50 || ografTimingError(items, undefined, main?.startMs == null ? null :
      { mode: 'timed', inMs: main.startMs, outMs: main.startMs + main.durationMs! })) throw Error('Invalid cue timing');
    return cues.map(cue => {
      const id = key(cue.reference);
      const file = refs.get(id);
      if (!file || !ografEditorialValuesMatch({ mode: 'static', values: cue.values }, packages.get(file)!.fields, true)) {
        throw Error('Invalid cue reference or values');
      }
      used.add(id);
      return { storyId, id: cue.id, file, kind: packages.get(file)!.kind,
        layer: 'layer' in cue ? cue.layer : 0, revision: cue.reference.revision,
        startMs: cue.startMs, durationMs: cue.durationMs, values: cue.values };
    });
  });
  if (used.size !== refs.size) throw Error('Unused design');
  return { packages, cues };
}
