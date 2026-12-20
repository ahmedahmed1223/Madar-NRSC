import JSZip from 'jszip';

const packageLimit = 4 * 1024 * 1024;
const manifestLimit = 24 * 1024;
const posterLimit = 256 * 1024;
const leafManifest = /^[a-z0-9][a-z0-9._-]{0,127}\.ograf\.json$/i;
const leafPoster = /^[a-z0-9][a-z0-9._-]{0,127}\.png$/i;

type EntryStream = {
  on(event: 'data', handler: (chunk: Uint8Array) => void): EntryStream;
  on(event: 'end', handler: () => void): EntryStream;
  on(event: 'error', handler: (error: Error) => void): EntryStream;
  resume(): void;
  pause(): void;
};

async function readEntry(entry: JSZip.JSZipObject, limit: number) {
  if (entry.unsafeOriginalName !== undefined && entry.unsafeOriginalName !== entry.name) throw new Error('Invalid certified file path');
  const stream = (entry as unknown as { internalStream(type: 'uint8array'): EntryStream }).internalStream('uint8array');
  const chunks: Buffer[] = [];
  let size = 0;
  return new Promise<Buffer>((resolve, reject) => {
    stream.on('data', chunk => {
      size += chunk.byteLength;
      if (size > limit) {
        stream.pause();
        reject(new Error('Certified preview exceeds its byte budget'));
      } else chunks.push(Buffer.from(chunk));
    }).on('error', reject).on('end', () => {
      if (size === 0) reject(new Error('Missing preview bytes'));
      else if (size <= limit) resolve(Buffer.concat(chunks, size));
    });
    stream.resume();
  });
}

const allowedChunks: Readonly<Record<string, number>> = Object.freeze({
  IHDR: 13, PLTE: 768, IDAT: posterLimit, IEND: 0, tRNS: 256, sRGB: 1, gAMA: 4, cHRM: 32, pHYs: 9, cICP: 4,
});

function requireStillPng(bytes: Buffer) {
  if (bytes.length < 57 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') throw new Error('Invalid certified still image');
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (!width || width > 1280 || !height || height > 720) throw new Error('Certified preview exceeds its pixel budget');
  let hasImageData = false;
  for (let at = 8; at + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(at);
    const next = at + 12 + length;
    if (next > bytes.length) break;
    const chunk = bytes.toString('ascii', at + 4, at + 8);
    if (!Object.hasOwn(allowedChunks, chunk) || length > allowedChunks[chunk] ||
        chunk === 'IHDR' && at !== 8) throw new Error('Unsupported certified still image chunk');
    if (chunk === 'IDAT') hasImageData = true;
    if (chunk === 'IEND' && length === 0 && hasImageData && next === bytes.length) return;
    at = next;
  }
  throw new Error('Invalid certified still image structure');
}

/** Read only the manifest and its PNG from a previously verified/certified, immutable package. */
export async function readApprovedGrafPoster(packageBytes: Buffer): Promise<Buffer | null> {
  if (!packageBytes.length || packageBytes.length > packageLimit) throw new Error('Invalid certified package size');
  const zip = await JSZip.loadAsync(packageBytes);
  const names = Object.keys(zip.files);
  if (names.length > 256) throw new Error('Too many files in certified package');
  const manifests = names.filter(name => leafManifest.test(name) && !zip.files[name].dir);
  if (manifests.length !== 1) return null;
  const raw = await readEntry(zip.files[manifests[0]], manifestLimit);
  const manifest = JSON.parse(raw.toString('utf8'));
  const name = Array.isArray(manifest?.thumbnails) ? manifest.thumbnails[0]?.file : undefined;
  if (typeof name !== 'string' || !leafPoster.test(name)) return null;
  const file = zip.file(name);
  if (!file) return null;
  const png = await readEntry(file, posterLimit);
  requireStillPng(png);
  return png;
}
