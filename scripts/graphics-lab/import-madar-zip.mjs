import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { parsePackageManifest, syncPackage } from './package.mjs';
import { ografVideoFilename } from '../../src/shared/ografMediaFormat.mjs';

export async function bounded(stream, limit) {
  const chunks = [];
  let bytes = 0;
  try {
    for await (const chunk of stream) {
      bytes += chunk.length;
      if (bytes > limit) throw new Error('Unexpected ZIP entry size');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, bytes);
  } finally { stream.destroy(); }
}

export function readZipEntry(entry, limit) {
  return new Promise((resolve, reject) => {
    const stream = entry.internalStream('nodebuffer');
    const chunks = [];
    let bytes = 0;
    stream.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > limit) {
        stream.pause();
        reject(new Error('Unexpected ZIP entry size'));
        return;
      }
      chunks.push(chunk);
    }).on('end', () => resolve(Buffer.concat(chunks, bytes))).on('error', reject).resume();
  });
}

// Only the fixed media and metadata produced by Madar are extracted. No template code is loaded.
export async function importMadarZip(archive, cache) {
  const maxArchive = 100 * 1024 * 1024 + 128 * 1024;
  const info = await stat(archive);
  if (!info.isFile() || info.size < 1 || info.size > maxArchive) throw new Error('Unexpected ZIP file size');
  const zip = await JSZip.loadAsync(await bounded(createReadStream(archive), maxArchive));
  const entries = Object.keys(zip.files);
  if (entries.length !== 3 || entries.some(name => {
    const entry = zip.files[name];
    return entry.dir || (entry.unsafeOriginalName && entry.unsafeOriginalName !== name);
  })) throw new Error('Unexpected contents in Madar ZIP');

  const manifestEntry = zip.file('package.json');
  const approvalEntry = zip.file('approval.json');
  if (!manifestEntry || !approvalEntry) throw new Error('Unexpected contents: Madar package metadata is missing');
  const manifest = parsePackageManifest((await readZipEntry(manifestEntry, 32 * 1024)).toString('utf8'));
  const metadata = JSON.parse((await readZipEntry(approvalEntry, 16 * 1024)).toString('utf8'));
  if (metadata?.purpose !== 'LOCAL_PREVIEW_ONLY') throw new Error('Unexpected package purpose');
  const filename = ografVideoFilename(manifest.video.mimeType ?? 'video/webm');
  const videoEntry = zip.file(filename);
  if (!videoEntry) throw new Error('Unexpected video filename for the approved format');
  const video = await readZipEntry(videoEntry, manifest.video.bytes);
  if (video.length !== manifest.video.bytes) throw new Error('Video integrity mismatch (size)');

  const stage = await mkdtemp(join(tmpdir(), 'madar-zip-import-'));
  try {
    await writeFile(join(stage, 'package.json'), JSON.stringify(manifest));
    await writeFile(join(stage, filename), video);
    return await syncPackage(stage, cache);
  } finally { await rm(stage, { recursive: true, force: true }); }
}
