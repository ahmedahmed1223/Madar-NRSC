import { expect, it } from 'vitest';
import { ACCEPTED_UPLOAD_TYPES, mediaTypeForMime, unsupportedMediaDocument } from '../../src/services/mediaUpload';
import { droppedMedia, isLibraryFileDrop, mediaBatch, pickedMedia } from '../../src/components/media/mediaFileDrop';
import { MEDIA_DRAG_TYPE } from '../../src/components/media/mediaFolderDrop';

const audio = (name: string) => new File(['audio'], name, { type: 'audio/mpeg' });
const fileEntry = (name: string) => ({
  name, isFile: true, file: (done: (file: File) => void) => done(audio(name)),
});
const directory = (name: string, pages: unknown[][]) => ({
  name, isDirectory: true, isFile: false,
  createReader: () => ({ readEntries: (done: (rows: unknown[]) => void) => done(pages.shift() || []) }),
});

it('captures every top-level entry before yielding and drains every batch of descendants', async () => {
  let available = true;
  const top = directory('مجلد', [Array.from({ length: 100 }, (_, n) => fileEntry(n + '.mp3')),
    [directory('تقارير', [[fileEntry('لقاء.mp3')]])]]);
  const transfer = { types: ['Files'], items: [top, fileEntry('ملف.mp3')].map(entry => ({
    kind: 'file', webkitGetAsEntry() { if (!available) throw new Error('expired transfer'); return entry; },
  })) } as unknown as DataTransfer;
  expect(isLibraryFileDrop(transfer)).toBe(true);
  const pending = droppedMedia(transfer);
  available = false;
  const { items, skipped } = await pending;
  expect(items).toHaveLength(102);
  expect(items.at(-2)?.path).toBe('مجلد/تقارير/لقاء.mp3');
  expect(items.at(-1)?.path).toBe('ملف.mp3');
  expect(skipped).toHaveLength(0);
});

it('rejects path traversal and duplicate paths while allowing identical names in sibling folders', () => {
  const file = audio('a.mp3');
  const { items, skipped } = mediaBatch([
    ...['News/a.mp3', 'news/a.mp3', 'Other/a.mp3', '../a.mp3', 'a\\b/a.mp3', '/a.mp3', 'x//a.mp3', '．．/a.mp3'].map(path => ({ file, path })),
    { file: new File(['plain'], 'a.txt', { type: 'text/plain' }), path: 'a.txt' },
    { file: new File([], 'b.mp3', { type: 'audio/mpeg' }), path: 'b.mp3' },
  ]);
  expect(items.map(item => item.path)).toEqual(['News/a.mp3', 'Other/a.mp3']);
  expect(skipped).toHaveLength(8);
  expect(() => pickedMedia([file], true)).toThrow('مسارات');
  expect(isLibraryFileDrop({ types: ['Files', MEDIA_DRAG_TYPE] } as unknown as DataTransfer)).toBe(false);
});

it('offers PDF for individual documents and explains rejected Word files in a mixed library upload', async () => {
  const pdf = new File(['%PDF-1.7'], 'بيان.pdf', { type: 'application/pdf' });
  const doc = new File(['letter'], 'مراسلة.doc', { type: 'application/msword' });
  const unnamedType = new File(['letter'], 'أخرى.DOCX');
  expect(ACCEPTED_UPLOAD_TYPES).toContain(pdf.type);
  expect(ACCEPTED_UPLOAD_TYPES).not.toContain(doc.type);
  expect(mediaTypeForMime(pdf.type)).toBe('DOCUMENT');
  expect(unsupportedMediaDocument(pdf)).toBe('');
  expect(unsupportedMediaDocument(doc)).toBe('الوثائق المدعومة بصيغة PDF فقط.');
  expect(pickedMedia([pdf], false).items).toEqual([{ file: pdf, path: pdf.name }]);
  expect(pickedMedia([doc], false).items).toHaveLength(0);
  const files = [doc, pdf, unnamedType];
  const expected = {
    items: [{ file: pdf, path: pdf.name }],
    skipped: [doc, unnamedType].map(file => ({ name: file.name, reason: 'الوثائق المدعومة بصيغة PDF فقط.' })),
  };
  expect(pickedMedia(files, false)).toEqual(expected);
  expect(await droppedMedia({ files } as unknown as DataTransfer)).toEqual(expected);
});

it('falls back to DataTransfer.files for browsers without items', async () => {
  const file = audio('موجز.mp3');
  expect((await droppedMedia({ files: [file] } as unknown as DataTransfer)).items).toEqual([{ file, path: file.name }]);
});
