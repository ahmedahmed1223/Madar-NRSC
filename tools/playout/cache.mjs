import { mkdir, rename, stat, statfs, unlink, readdir } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { join, extname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { transcode } from './ffmpeg.mjs';

const formats = new Set(
  'mp4 m4v mov webm mkv ogv mp3 m4a wav aac ogg oga opus flac weba png jpg jpeg webp gif avif bmp mxf mpg mpeg ts mts m2ts avi vob flv m2v wmv dv m2t aiff aif wma ac3'.split(
    ' ',
  ),
);
function extension(response) {
  const ext = extname(response.filename || '')
    .slice(1)
    .toLowerCase();
  if (formats.has(ext)) return ext;
  return {
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'application/mxf': 'mxf',
    'video/quicktime': 'mov',
    'audio/wav': 'wav',
    'audio/mpeg': 'mp3',
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'audio/mp4': 'm4a',
    'image/webp': 'webp',
  }[response.mediaType?.split(';')[0]];
}
const failure = (error) => ({ ok: false, error });
const reserve = 1024 ** 3;
async function free(dir) {
  const { bavail, bsize } = await statfs(dir);
  return bavail * bsize;
}
async function hashOf(path, signal) {
  const hash = createHash('sha256');
  for await (const part of createReadStream(path, { signal })) hash.update(part);
  return hash.digest('hex');
}
export function createCache({ root, link, register, resolve, notify }) {
  const dir = join(root, 'Media');
  const init = mkdir(dir, { recursive: true })
    .then(async () => {
      for (const f of await readdir(dir)) {
        if (!/^[a-f0-9-]{36}\.partial$/.test(f)) continue;
        const tmp = join(dir, f);
        if (Date.now() - (await stat(tmp)).mtimeMs > 86400000) await unlink(tmp).catch(() => {});
      }
      return true;
    })
    .catch(() => false);
  let active;
  async function request(args) {
    if (args?.action === 'cancel') {
      if (active?.id === args.id) active?.ctrl.abort();
      return { ok: true };
    }
    if (args?.action === 'info') {
      if (!(await init)) return failure('تعذّر فتح مجلد الوسائط المحلي.');
      return { ok: true, free: await free(dir) };
    }
    if (active) return failure('انتظر انتهاء تجهيز المادة الحالية.');
    if (typeof args?.id !== 'string' || !['fetch', 'prepare'].includes(args.action)) return failure('طلب غير صالح.');
    const id = args.id,
      ctrl = new AbortController(),
      signal = ctrl.signal;
    // Reserve the task before the first await so an immediate cancel wins.
    active = { id, ctrl };
    const tmp = join(dir, randomUUID() + '.partial');
    let last = 0,
      body;
    const progress = (data) => {
      if (Date.now() - last > 250) {
        last = Date.now();
        notify({ id, ...data });
      }
    };
    try {
      if (!(await init)) return failure('تعذّر فتح مجلد الوسائط المحلي.');
      signal.throwIfAborted();
      let ext, digest;
      const available = (await free(dir)) - reserve;
      signal.throwIfAborted();
      if (available <= 0) return failure('وفّر أكثر من جيجابايت على قرص الاستوديو.');
      if (args.action === 'prepare') {
        const file = await resolve(args.src);
        signal.throwIfAborted();
        const sourceExt = extname(file || '')
          .slice(1)
          .toLowerCase();
        if (!file || !formats.has(sourceExt)) return failure('الملف الأصلي غير متاح.');
        const audio = [
          'mp3',
          'm4a',
          'wav',
          'aac',
          'ogg',
          'oga',
          'opus',
          'flac',
          'weba',
          'aiff',
          'aif',
          'wma',
          'ac3',
        ].includes(sourceExt);
        ext = audio ? 'wav' : 'mp4';
        const check = setInterval(() => {
          free(dir)
            .then((n) => {
              if (n < reserve) ctrl.abort();
            })
            .catch(() => ctrl.abort());
        }, 2000);
        try {
          await transcode(file, tmp, audio, signal, (seconds) => progress({ seconds }));
        } finally {
          clearInterval(check);
        }
        digest = await hashOf(tmp, signal);
      } else {
        const reply = await link('download', args.source);
        if (!reply?.ok) return failure(reply?.error || 'تعذّر جلب المادة من مدار.');
        body = reply.body;
        signal.throwIfAborted();
        ext = extension(reply);
        if (!ext || !formats.has(ext) || !body) return failure('لا يدعم المشغّل هذه الصيغة.');
        if (reply.size > available) return failure('المساحة المحلية غير كافية.');
        const hash = createHash('sha256');
        let loaded = 0;
        // Destroying the Node source also cancels a pending Web reader.read().
        // A bare Web iterator can otherwise remain locked until more bytes arrive.
        const source = typeof body.getReader === 'function' ? Readable.fromWeb(body) : body;
        await pipeline(
          source,
          async function* (stream) {
            for await (const part of stream) {
              loaded += part.byteLength;
              if (loaded > available) throw Error('capacity');
              hash.update(part);
              progress({ loaded, total: reply.size });
              yield part;
            }
          },
          createWriteStream(tmp, { flags: 'wx', mode: 0o600 }),
          { signal },
        );
        if (!loaded || (reply.size != null && loaded !== reply.size))
          return failure('التنزيل ناقص. بقي الملف السابق دون تغيير.');
        digest = hash.digest('hex');
      }
      signal.throwIfAborted();
      const path = join(dir, digest + '.' + ext);
      const existing = await stat(path).catch(() => null);
      if (existing) {
        if (existing.size !== (await stat(tmp)).size || (await hashOf(path, signal)) !== digest)
          return failure('النسخة المحلية تالفة. راجع التخزين قبل التشغيل.');
      } else await rename(tmp, path);
      signal.throwIfAborted();
      const item = await register(path);
      if (!item) return failure('تعذّر تسجيل الملف محليًا.');
      return { ok: true, item, digest };
    } catch {
      return failure(
        signal.aborted
          ? 'توقّف التجهيز. راجع المساحة أو أعد المحاولة.'
          : args.action === 'prepare'
            ? 'تعذّرت التهيئة. افحص FFmpeg والملف من الإعدادات.'
            : 'انقطع جلب الملف. راجع الاتصال ثم أعد التنزيل.',
      );
    } finally {
      if (body && !body.locked) await body.cancel?.().catch(() => {});
      await unlink(tmp).catch(() => {});
      active = undefined;
    }
  }
  return { request, stop: () => active?.ctrl.abort() };
}
