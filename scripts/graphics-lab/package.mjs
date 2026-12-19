import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ografVideoFilename, ografVideoMime } from '../../src/shared/ografMediaFormat.mjs';
import { defaultTemplates } from './templates/catalog.mjs';
export { activeCaption } from './caption.mjs';

const maxVideo = 100 * 1024 * 1024;
const validRevision = revision => Number.isSafeInteger(revision) && revision > 0;

async function readManifest(folder) {
  const path = join(folder, 'package.json');
  if ((await stat(path)).size > 32 * 1024) throw new Error('invalid manifest size');
  return parsePackageManifest(await readFile(path, 'utf8'));
}

export function parsePackageManifest(json) {
  const { schemaVersion, revision, video, cues, templateId } = JSON.parse(json);
  if (schemaVersion !== 1 || !validRevision(revision) || !/^[0-9a-f]{64}$/.test(video?.sha256) ||
      !Number.isSafeInteger(video?.bytes) || video.bytes <= 0 || video.bytes > maxVideo ||
      !Array.isArray(cues) || cues.length > 32) throw new Error('invalid manifest');
  const mime = video.mimeType === undefined ? 'video/webm' : ografVideoMime(video.mimeType);
  if (!mime) throw new Error('unsupported video format');
  if (templateId !== undefined && !defaultTemplates.some(template => template.id === templateId)) {
    throw new Error('invalid template id');
  }
  let previousEnd = 0;
  const captions = cues.map(cue => {
    const { inMs, outMs, title, subtitle } = cue ?? {};
    if (!Number.isSafeInteger(inMs) || !Number.isSafeInteger(outMs) || inMs < previousEnd || outMs <= inMs ||
        typeof title !== 'string' || !title.trim() || title.length > 26 ||
        typeof subtitle !== 'string' || !subtitle.trim() || subtitle.length > 17) throw new Error('invalid cue');
    previousEnd = outMs;
    return { inMs, outMs, title, subtitle };
  });
  return { schemaVersion, revision, video: { sha256: video.sha256, bytes: video.bytes, ...(mime === 'video/mp4' ? { mimeType: mime } : {}) }, cues: captions, ...(templateId === undefined ? {} : { templateId }) };
}

export async function loadCachedPackage(cache, requestedRevision) {
  let revision = requestedRevision;
  if (revision === undefined) {
    const names = await readdir(cache).catch(e => { if (e.code !== 'ENOENT') throw e; return []; });
    revision = names.filter(name => /^[1-9]\d*$/.test(name)).map(Number).filter(validRevision).reduce((max, value) => Math.max(max, value), 0);
    if (!revision) return null;
  }
  if (!validRevision(revision)) throw new Error('invalid revision');
  const manifest = await readManifest(join(cache, String(revision)));
  if (manifest.revision !== revision) throw new Error('cached revision mismatch');
  return manifest;
}

export async function syncPackage(source, cache) {
  const manifest = await readManifest(source);
  const latest = await loadCachedPackage(cache);
  if (latest && manifest.revision < latest.revision) throw new Error('stale revision');

  const finalFolder = join(cache, String(manifest.revision));
  function requireSameRevision(existing) {
    if (JSON.stringify(existing) !== JSON.stringify(manifest)) throw new Error('revision conflict');
  }
  const hasRevision = latest?.revision === manifest.revision;
  if (hasRevision) {
    requireSameRevision(latest);
    return latest;
  }

  const filename = ografVideoFilename(manifest.video.mimeType ?? 'video/webm');
  const sourceVideo = join(source, filename);
  if ((await stat(sourceVideo)).size !== manifest.video.bytes) throw new Error('video integrity mismatch (size)');
  const videoBytes = await readFile(sourceVideo);
  if (videoBytes.length !== manifest.video.bytes ||
      createHash('sha256').update(videoBytes).digest('hex') !== manifest.video.sha256) {
    throw new Error('video integrity mismatch (content)');
  }
  await mkdir(cache, { recursive: true });
  const staging = await mkdtemp(join(cache, '.incoming-'));
  try {
    await writeFile(join(staging, filename), videoBytes);
    await writeFile(join(staging, 'package.json'), JSON.stringify(manifest));
    try {
      await rename(staging, finalFolder);
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code)) throw error;
      requireSameRevision(await loadCachedPackage(cache, manifest.revision));
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return manifest;
}
