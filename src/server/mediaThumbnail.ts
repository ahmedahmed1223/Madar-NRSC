import { execFile } from 'node:child_process';
import { lstat } from 'node:fs/promises';

// Force the demuxer from an allowed media type. Never auto-detect playlists or
// pass a client-supplied filename, flags, or network URL to either renderer.
const FORMATS = new Map(Object.entries({
  'image/jpeg': 'jpeg_pipe', 'image/png': 'png_pipe', 'image/webp': 'webp_pipe', 'image/gif': 'gif',
  'video/mp4': 'mov', 'video/quicktime': 'mov', 'video/webm': 'matroska',
  'audio/mp4': 'mov', 'audio/x-m4a': 'mov', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
  'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/aac': 'aac',
}));
export const thumbnailInputLimit = 8 * 1024 * 1024;
const maxOutput = 512 * 1024;
const cache = new Map<string, Buffer>();
let cacheBytes = 0;
const pending = new Map<string, Promise<Buffer | null>>();
const waiting: (() => void)[] = [];
let active = 0;
let bufferedBytes = 0;

// Two decoders per process, even if several desks open a folder together.
async function render(source: string | Buffer, mimeType: string, ffmpeg = 'ffmpeg') {
  const pdf = mimeType === 'application/pdf';
  const format = FORMATS.get(mimeType);
  if ((!format && !pdf) || waiting.length >= 48) return null;
  if (active >= 2) await new Promise<void>(resolve => waiting.push(resolve));
  else active++;
  try {
    const local = typeof source === 'string';
    const audio = mimeType.startsWith('audio/');
    const args = pdf
      ? ['-singlefile', '-f', '1', '-l', '1', '-scale-to', '480', '-jpeg', local ? source : '-']
      : [
        '-nostdin', '-v', 'error', '-threads', '1', '-filter_threads', '1', '-filter_complex_threads', '1',
        '-max_alloc', '67108864', '-protocol_whitelist', local ? 'file' : 'pipe', '-f', format!,
        '-i', local ? source : 'pipe:0',
        ...(audio
          ? ['-filter_complex', '[0:a:0]atrim=end=30,aresample=8000,aformat=channel_layouts=mono,showwavespic=s=480x180:colors=0x40c0cc']
          : ['-map', '0:v:0', '-vf', 'scale=480:360:force_original_aspect_ratio=decrease:force_divisible_by=2']),
        '-frames:v', '1', '-an', '-sn', '-dn', '-threads', '1', '-c:v', 'mjpeg', '-q:v', '4', '-f', 'image2pipe', 'pipe:1',
      ];
    return await new Promise<Buffer | null>((resolve) => {
      const child = execFile(pdf ? 'pdftoppm' : ffmpeg, args, {
        windowsHide: true, timeout: 8000, killSignal: 'SIGKILL', maxBuffer: maxOutput, encoding: 'buffer',
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LANG: 'C' },
      }, (error, stdout) => resolve(!error && stdout.length > 4 && stdout.readUInt16BE(0) === 0xffd8 &&
        stdout.readUInt16BE(stdout.length - 2) === 0xffd9 ? stdout : null));
      child.stdin?.on('error', () => {}).end(local ? undefined : source);
    });
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

export async function thumbnailFromBuffer(input: Buffer, mimeType: string): Promise<Buffer | null> {
  if (!input.length || input.length > thumbnailInputLimit) return null;
  if (bufferedBytes + input.length > 4 * thumbnailInputLimit) return null;
  bufferedBytes += input.length;
  try {
    return await render(input, mimeType);
  } finally {
    bufferedBytes -= input.length;
  }
}

/** Only call after checking access to the current upload. No cache is written into backups. */
export async function thumbnailFromFile(file: string, mimeType: string, ffmpeg?: string): Promise<Buffer | null> {
  const info = await lstat(file, { bigint: true }).catch(() => null);
  if (!info?.isFile() || !info.size || (mimeType === 'application/pdf' && info.size > 64 * 1024 * 1024)) return null;
  const key = JSON.stringify([file, mimeType, String(info.size), String(info.ctimeNs), String(info.mtimeNs)]);
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const job = pending.get(key);
  if (job) return job;
  const task = render(file, mimeType, ffmpeg).then(bytes => {
    if (bytes) {
      cache.set(key, bytes);
      cacheBytes += bytes.length;
      while (cache.size > 1000 || cacheBytes > 24 * 1024 * 1024) {
        const first = cache.keys().next().value!;
        cacheBytes -= cache.get(first)!.length;
        cache.delete(first);
      }
    }
    return bytes;
  }).finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}

/** Provider streams can omit or misreport their length. Stop at the byte budget either way. */
export async function thumbnailFromResponse(response: Response, mimeType?: string) {
  const reader = response.body?.getReader();
  if (!reader) return null;
  let expired = false;
  const timeout = setTimeout(() => { expired = true; void reader.cancel().catch(() => {}); }, 8000);
  const chunks: Buffer[] = [];
  let length = 0;
  try {
    if (!response.ok || Number(response.headers.get('content-length')) > thumbnailInputLimit) return null;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (length + chunk.value.byteLength > thumbnailInputLimit || bufferedBytes + chunk.value.byteLength > 4 * thumbnailInputLimit) return null;
      length += chunk.value.byteLength;
      bufferedBytes += chunk.value.byteLength;
      chunks.push(Buffer.from(chunk.value));
    }
  } finally {
    clearTimeout(timeout);
    bufferedBytes -= length;
    await reader.cancel().catch(() => {});
  }
  if (expired) return null;
  const bytes = Buffer.concat(chunks);
  if (!mimeType && bytes.length > 4 && bytes.length <= maxOutput && bytes.readUInt16BE(0) === 0xffd8
      && bytes.readUInt16BE(bytes.length - 2) === 0xffd9) return bytes;
  return thumbnailFromBuffer(bytes, mimeType || response.headers.get('content-type')?.split(';')[0] || 'image/jpeg');
}
