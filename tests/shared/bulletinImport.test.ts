import { describe, expect, it } from 'vitest';
import { bulletinImportTiming, mapBulletinSheet, MIDDAY_BULLETIN_MAP, parseBulletinDuration, resolveImportedColleague } from '../../src/shared/bulletinImport';
import { chatReadsError } from '../../src/shared/chat';

describe('daily bulletin import', () => {
  it('maps the supplied layout without interpreting cells as commands', () => {
    const [item] = mapBulletinSheet([
      { row: 3, cells: { A: 'العناوين' } },
      { row: 5, cells: { A: 'المادة', B: 'OOV', C: 'محرر', D: 'مونتير', E: 'https://example.com/clip', I: 'عنوان', J: 'النص' } },
    ], MIDDAY_BULLETIN_MAP, 5);
    expect(item).toMatchObject({ row: 5, values: { slug: 'المادة', format: 'OOV', editor: 'محرر',
      montage: 'مونتير', headline: 'عنوان', script: 'النص' }, issues: [] });
  });

  it('parses only explicitly mapped durations and surfaces non-time data instead of guessing', () => {
    expect(parseBulletinDuration('٠١:١٥')).toBe(75);
    expect(parseBulletinDuration('١:۰۳:١٢')).toBe(3792);
    expect(parseBulletinDuration('62.6')).toBe(63);
    expect(parseBulletinDuration('01:90')).toBeUndefined();
    expect(parseBulletinDuration('9:00:00')).toBeUndefined();
    expect(parseBulletinDuration('')).toBeUndefined();
    const [valid, missing, invalid] = mapBulletinSheet([
      { row: 5, cells: { A: 'الخبر أ', B: 'VO', L: '00:01:15' } },
      { row: 6, cells: { A: 'الخبر ب', B: 'PKG' } },
      { row: 7, cells: { A: 'فاصل', B: 'BRK', L: 'لاحقاً' } },
    ], { ...MIDDAY_BULLETIN_MAP, duration: 'L' }, 5);
    expect(valid.durationSeconds).toBe(75);
    expect(missing.durationSeconds).toBeUndefined();
    expect(invalid.issues).toContain('صيغة المدة غير صالحة؛ سيتم تجاهلها');
  });

  it('asks for an explicit account when two staff members share a given name', () => {
    const people = [{ id: 'a', fullName: 'أحمد الأول' }, { id: 'b', fullName: 'أحمد الثاني' }];
    expect(resolveImportedColleague('أحمد', people)).toBeUndefined();
    expect(resolveImportedColleague('أحمد الثاني', people)).toBe('b');
  });

  it('previews the same clock as the rundown, with manual breaks and missing clips kept separate', () => {
    const rows = [
      { type: 'VO', script: 'نص قصير', durationSeconds: 75 },
      { type: 'PKG', script: '' },
      { type: 'VO', script: '', durationSeconds: 0 },
      { type: 'BREAK', script: '', durationSeconds: 20 },
      { type: 'READER', script: 'قراءة قصيرة', durationSeconds: 50 },
    ] as const;
    expect(bulletinImportTiming(rows)).toEqual({ baseSeconds: 26, videoSeconds: 75, withVideoSeconds: 98, missingVideo: 2 });
    expect(bulletinImportTiming([])).toEqual({ baseSeconds: 0, videoSeconds: 0, withVideoSeconds: 0, missingVideo: 0 });
  });
});

it('validates a custom channel against the request department list', () => {
  const reads = { id: 'staff', userId: 'staff', seen: { 'edit-istanbul': '2026-11-30T09:00:00.000Z' } };
  expect(chatReadsError(reads, 'staff', [{ id: 'edit-istanbul', name: 'التحرير' }])).toBeNull();
  expect(chatReadsError(reads, 'other', [{ id: 'edit-istanbul', name: 'التحرير' }])).not.toBeNull();
  expect(chatReadsError(reads, 'staff', [])).not.toBeNull();
});
