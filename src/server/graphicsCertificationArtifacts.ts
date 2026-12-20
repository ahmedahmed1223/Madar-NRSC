import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';

export const maxPrivateGraphicsPackageBytes = 4 * 1024 * 1024;
export const privateGraphicsRefPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const graphicsCandidateMetaPrefix = 'graphicsStudio.candidates.owner:';
export const privateGraphicsDirectory = 'graphics-certification-private';
const artifactDir = (dataDir: string) => join(dataDir, privateGraphicsDirectory);
function artifactPath(dataDir: string, ref: string) {
  if (!privateGraphicsRefPattern.test(ref)) throw new Error('Invalid graphics artifact reference');
  return join(artifactDir(dataDir), ref + '.zip');
}
async function ensurePrivateStore(dataDir: string) {
  const dir = artifactDir(dataDir);
  await mkdir(dir, { mode: 0o700, recursive: true });
  const info = await lstat(dir);
  if (!info.isDirectory() || (process.platform !== 'win32' && (info.mode & 0o077) !== 0)) {
    throw new Error('Invalid private graphics storage directory');
  }
}

export async function storeGraphicsCertificationArtifact(dataDir: string, ref: string, bytes: Uint8Array) {
  if (bytes.byteLength < 1 || bytes.byteLength > maxPrivateGraphicsPackageBytes) {
    throw new Error('Graphics artifact exceeds pilot file limit');
  }
  const leaf = artifactPath(dataDir, ref);
  await ensurePrivateStore(dataDir);
  const file = await open(leaf, 'wx', 0o600);
  try {
    try { await file.writeFile(bytes); await file.sync(); }
    finally { await file.close(); }
  } catch (error) {
    await unlink(leaf).catch(() => {});
    throw error;
  }
}

export async function readGraphicsCertificationArtifact(dataDir: string, ref: string, size: number, sha256: string) {
  if (!Number.isSafeInteger(size) || size < 1 || size > maxPrivateGraphicsPackageBytes) {
    throw new Error('Invalid graphics artifact size');
  }
  const leaf = artifactPath(dataDir, ref);
  await ensurePrivateStore(dataDir);
  if (!(await lstat(leaf)).isFile()) throw new Error('Invalid graphics archive entry');
  const file = await open(leaf, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size !== size) throw new Error('Graphics archive integrity check failed');
    const bytes = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== size || createHash('sha256').update(bytes).digest('hex') !== sha256) {
      throw new Error('Graphics archive integrity check failed');
    }
    return bytes;
  } finally { await file.close(); }
}

export async function discardUncommittedGraphicsArtifact(dataDir: string, leaseRef: string) {
  await unlink(artifactPath(dataDir, leaseRef));
}
