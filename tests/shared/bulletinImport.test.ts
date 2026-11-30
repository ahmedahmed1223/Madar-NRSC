import { describe, expect, it } from 'vitest';
import { mapBulletinSheet, MIDDAY_BULLETIN_MAP, resolveImportedColleague } from '../../src/shared/bulletinImport';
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

  it('asks for an explicit account when two staff members share a given name', () => {
    const people = [{ id: 'a', fullName: 'أحمد الأول' }, { id: 'b', fullName: 'أحمد الثاني' }];
    expect(resolveImportedColleague('أحمد', people)).toBeUndefined();
    expect(resolveImportedColleague('أحمد الثاني', people)).toBe('b');
  });
});

it('validates a custom channel against the request department list', () => {
  const reads = { id: 'staff', userId: 'staff', seen: { 'edit-istanbul': '2026-11-30T09:00:00.000Z' } };
  expect(chatReadsError(reads, 'staff', [{ id: 'edit-istanbul', name: 'التحرير' }])).toBeNull();
  expect(chatReadsError(reads, 'other', [{ id: 'edit-istanbul', name: 'التحرير' }])).not.toBeNull();
  expect(chatReadsError(reads, 'staff', [])).not.toBeNull();
});
