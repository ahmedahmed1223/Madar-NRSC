import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import type { RequestHandler } from 'express';
import { installOrigin } from '../shared/controlOrigin';
import { studioRelease } from '../shared/studioRelease';

// A desktop release can span several web patches. Only the tested, byte-for-byte
// matching release may be rebundled, whether mirrored locally or served by GitHub.
const filename = 'MadarGraphics-OGraf-Windows-x64.zip';
const release = studioRelease + filename;
const digest = 'c78520a82059f49633b6a5a0c4a028e808186d81c4e4ee434575bd5aecbeb7ee';
const size = 163478581;
export const ografPackage = { filename, digest, size } as const;

async function releaseBytes(signal: AbortSignal) {
  const local = await open('dist/downloads/' + filename, 'r').catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (local) {
    try {
      if ((await local.stat()).size !== size) throw Error('size');
      return await local.readFile({ signal });
    } finally { await local.close(); }
  }
  // No incoming headers, cookies, tokens or customer-controlled URLs.
  let response = await fetch(release, { redirect: 'manual', signal });
  if (response.status === 302) {
    await response.body?.cancel();
    const location = new URL(response.headers.get('location') || '');
    if (location.origin !== 'https://release-assets.githubusercontent.com' || location.username || location.password) throw Error('release');
    response = await fetch(location, { redirect: 'error', signal });
  }
  if (response.status !== 200 || Number(response.headers.get('content-length')) !== size || !response.body) {
    await response.body?.cancel();
    throw Error('unavailable');
  }
  const bytes = Buffer.allocUnsafe(size);
  let offset = 0;
  for await (const chunk of response.body) {
    if (offset + chunk.length > size) throw Error('size');
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  if (offset !== size) throw Error('size');
  return bytes;
}

export async function studioInstaller(bytes: Buffer, origin: string, expected = digest) {
  const hint = installOrigin(origin);
  if (createHash('sha256').update(bytes).digest('hex') !== expected) throw Error('integrity');
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(bytes);
  if (!zip.file('MadarGraphics.exe') || !zip.file('OGraf/MadarStudio.exe')) throw Error('layout');
  zip.file('madar-origin.json', hint, { date: new Date('2000-01-01T00:00:00Z') });
  // Reuse the existing compressed entries and stream rather than materializing a second copy.
  return zip.generateNodeStream({ type: 'nodebuffer', compression: 'DEFLATE', streamFiles: true });
}

export function downloadOgrafInstaller(appUrl?: string): RequestHandler {
  let busy = false;
  return async (_req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (!appUrl) return res.status(503).send('اضبط عنوان مدار العام أولًا.');
    if (busy) return res.set('Retry-After', '15').status(429).send('يوجد تنزيل قيد التنفيذ. أعد المحاولة بعد قليل.');
    busy = true;
    const canceled = new AbortController();
    res.on('close', () => canceled.abort());
    try {
      const address = new URL(appUrl).origin;
      installOrigin(address);
      const bytes = await releaseBytes(AbortSignal.any([canceled.signal, AbortSignal.timeout(120_000)]));
      const zip = await studioInstaller(bytes, address);
      if (res.destroyed) return;
      res.attachment(filename).type('application/zip');
      await pipeline(zip, res);
    } catch {
      if (!res.headersSent && !res.destroyed) res.status(503).send('حزمة كنترول OGraf المتوافقة غير متاحة حاليًا. أعد المحاولة لاحقًا.');
      else if (!res.destroyed) res.destroy();
    } finally { busy = false; }
  };
}
