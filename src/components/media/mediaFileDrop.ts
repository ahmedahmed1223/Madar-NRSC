import { mediaFolderNameError, mediaFolderNameKey } from '../../shared/mediaFolders';
import { ACCEPTED_UPLOAD_TYPES, unsupportedMediaDocument } from '../../services/mediaUpload';
import { MEDIA_DRAG_TYPE } from './mediaFolderDrop';

export interface LibraryFile { file: File; path: string }
export interface LibraryBatch { items: LibraryFile[]; skipped: { name: string; reason: string }[] }

export function isLibraryFileDrop(data: DataTransfer) {
  return data.types.includes('Files') && !data.types.includes(MEDIA_DRAG_TYPE);
}

export function mediaBatch(candidates: LibraryFile[]): LibraryBatch {
  const items: LibraryFile[] = [];
  const skipped: LibraryBatch['skipped'] = [];
  const seen = new Set<string>();
  for (const item of candidates) {
    const { file, path } = item;
    const parts = path.split('/');
    const name = parts.pop();
    const key = mediaFolderNameKey(path);
    const reason = name !== file.name || !name || path.length > 1024 ||
      /[\\/:\p{Cc}]/u.test(mediaFolderNameKey(name)) || ['.', '..'].includes(mediaFolderNameKey(name)) ||
      parts.some(part => mediaFolderNameError(part)) ? 'مسار غير صالح'
      : !file.size ? 'ملف فارغ'
        : !ACCEPTED_UPLOAD_TYPES.includes(file.type) ? unsupportedMediaDocument(file) || 'نوع غير مدعوم'
          : seen.has(key) ? 'مسار مكرر' : '';
    if (reason) skipped.push({ name: path, reason });
    else {
      seen.add(key);
      items.push(item);
    }
  }
  return { items, skipped };
}

export function pickedMedia(files: File[], folder: boolean): LibraryBatch {
  if (folder && files.some(file => !file.webkitRelativePath?.includes('/'))) {
    throw new Error('لم يوفّر المتصفح مسارات المجلدات. جرّب سحب المجلد إلى المكتبة.');
  }
  return mediaBatch(files.map(file => ({ file, path: file.webkitRelativePath || file.name })));
}

async function walk(entry: FileSystemEntry, prefix: string, result: LibraryFile[]): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File>((ok, fail) => (entry as FileSystemFileEntry).file(ok, fail));
    result.push({ file, path: prefix + file.name });
    return;
  }
  if (!entry.isDirectory || mediaFolderNameError(entry.name)) throw new Error('اسم المجلد غير صالح. غيّر اسمه وأعد المحاولة.');
  const directory = prefix + entry.name + '/';
  if (directory.length > 1024) throw new Error('مسار المجلد طويل جدًا. اختر مجلدًا فرعيًا.');
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  // Chromium returns at most 100 children at a time. Only an empty page is final.
  for (;;) {
    const children = await new Promise<FileSystemEntry[]>((ok, fail) => reader.readEntries(ok, fail));
    if (!children.length) return;
    for (const child of children) await walk(child, directory, result);
  }
}

export async function droppedMedia(data: DataTransfer): Promise<LibraryBatch> {
  // Browsers revoke access to drag items once the synchronous drop handler returns.
  const items = Array.from(data.items || []).filter(item => item.kind === 'file').map(item =>
    item.webkitGetAsEntry?.() ?? item.getAsFile());
  if (!items.length) return pickedMedia(Array.from(data.files), false);
  const result: LibraryFile[] = [];
  for (const entry of items) {
    if (!entry) throw new Error('تعذّرت قراءة الملفات المسحوبة. استخدم زر اختيار المجلد.');
    if ('isFile' in entry) await walk(entry, '', result);
    else result.push({ file: entry, path: entry.webkitRelativePath || entry.name });
  }
  return mediaBatch(result);
}
