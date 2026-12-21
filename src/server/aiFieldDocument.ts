import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { BusinessWriteError } from './postgres/businessCommands';

const invalid = () => new BusinessWriteError(400, 'الملف فارغ أو تالف أو لا يطابق الصيغة المحددة. استخدم UTF-8 للملفات النصية.');
const binaryTypes = ['pdf', 'jpg', 'jpeg', 'png'];
const formats = ['txt', 'md', 'csv', ...binaryTypes];
const pngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const pngTail = Buffer.from('0000000049454e44ae426082', 'hex');
const maxPixels = 20_000_000;

function checkImageDimensions(width: number, height: number) {
  if (!width || !height || width * height > maxPixels || Math.max(width, height) > 12000) throw invalid();
}

function validateJPEG(data: Buffer) {
  if (data.readUInt16BE(0) !== 0xffd8 || data.readUInt16BE(data.length - 2) !== 0xffd9) throw invalid();
  for (let i = 2; i + 10 < data.length;) {
    if (data[i++] !== 255) throw invalid();
    const marker = data[i++];
    const len = data.readUInt16BE(i);
    if (len < 2 || i + len >= data.length) throw invalid();
    if (marker === 0xc0 || marker === 0xc2) {
      if (len < 11) throw invalid();
      return checkImageDimensions(data.readUInt16BE(i + 5), data.readUInt16BE(i + 3));
    }
    i += len;
  }
  throw invalid();
}

/** No filename, user path, MIME hint or browser-supplied text is passed to a decoder. */
export function validateDocument(data: Buffer, extension: string, maxBytes: number) {
  if (!Buffer.isBuffer(data) || !data.length) throw invalid();
  if (data.length > maxBytes) throw new BusinessWriteError(413, 'تجاوز المرفق الحد المسموح به في المحطة.');
  if (!formats.includes(extension)) throw new BusinessWriteError(415, 'صيغة غير مدعومة. اختر TXT أو MD أو CSV أو PDF أو JPEG أو PNG.');
  if (binaryTypes.includes(extension)) {
    if (data.length < 40) throw invalid();
    if (extension === 'pdf') {
      if (!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(data.subarray(0, 12).toString('latin1')) ||
          !/startxref\s+\d+\s+%%EOF\s*$/.test(data.subarray(-1024).toString('latin1'))) throw invalid();
    } else if (extension === 'png') {
      if (!data.subarray(0, 16).equals(pngHeader) || !data.subarray(-12).equals(pngTail)) throw invalid();
      checkImageDimensions(data.readUInt32BE(16), data.readUInt32BE(20));
    } else validateJPEG(data);
    return undefined;
  }
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { throw invalid(); }
  if (!text.trim() || /[\u0000-\u0008\u000b-\u000c\u000e-\u001f\u007f-\u009f]/u.test(text) ||
    /^\s*(?:%PDF-|<\?xml|<svg\b|<!doctype html|<html\b)/iu.test(text)) throw invalid();
  return text;
}

/** Optional Debian deployment only. No host fallback. No network, credentials or writable host mount. */
export function isolatedDecoderAvailable(enabled: boolean) {
  return enabled && process.platform === 'linux' && !!process.getuid?.() &&
    ['/usr/bin/bwrap', '/usr/bin/prlimit', '/usr/bin/pdftotext', '/usr/bin/tesseract', '/usr/share/tesseract-ocr'].every(path => existsSync(path));
}

export function decodeIsolated(data: Buffer, extension: string, enabled: boolean) {
  if (!isolatedDecoderAvailable(enabled)) throw new BusinessWriteError(503, 'لم تُفعّل قراءة الصور وPDF المعزولة على الخادم.');
  const pdf = extension === 'pdf';
  const command = pdf ? '/usr/bin/pdftotext' : '/usr/bin/tesseract';
  const args = ['--unshare-all', '--die-with-parent', '--new-session', '--cap-drop', 'ALL',
    '--ro-bind', '/usr/lib', '/usr/lib', '--ro-bind-try', '/usr/lib64', '/usr/lib64',
    '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
    '--ro-bind', command, command, '--ro-bind', '/usr/bin/prlimit', '/usr/bin/prlimit',
    ...(pdf ? [] : ['--ro-bind', '/usr/share/tesseract-ocr', '/usr/share/tesseract-ocr']),
    '--dev', '/dev', '--tmpfs', '/tmp', '--chdir', '/tmp',
    '--', '/usr/bin/prlimit', '--as=536870912', '--cpu=12', '--fsize=0', '--nofile=64', '--', command,
    ...(pdf ? ['-enc', 'UTF-8', '-nopgbrk', '-', '-'] : ['stdin', 'stdout', '-l', 'ara+eng'])];
  return new Promise<string>((resolve, reject) => {
    const child = execFile('/usr/bin/bwrap', args, {
      env: { LANG: 'C.UTF-8', OMP_THREAD_LIMIT: '1' }, timeout: 16_000, killSignal: 'SIGKILL', maxBuffer: 1_048_576,
    }, (err, stdout) => {
      if (err || !stdout.trim()) reject(new BusinessWriteError(422, 'تعذّر استخراج نص من الملف في البيئة المعزولة. جرّب وثيقة أصغر أو نصًا قابلًا للنسخ.'));
      else resolve(stdout);
    });
    child.stdin?.on('error', () => child.kill('SIGKILL'));
    child.stdin?.end(data);
  });
}

/** Plain source lines only, avoiding generated facts, HTML and unbounded responses. */
export function documentExcerpt(text: string) {
  const limit = 12000;
  const lines = text.slice(0, limit).replace(/[\u202a-\u202e\u2066-\u2069]/gu, '').split(/\r\n?|\n/gu);
  const excerpt = lines.slice(0, 300).map((line, i) => ({ number: i + 1, text: line.trim() })).filter(line => line.text);
  if (!excerpt.length) throw invalid();
  return { lines: excerpt, truncated: text.length > limit || lines.length > 300 };
}
