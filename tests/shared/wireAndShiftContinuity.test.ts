import { expect, it } from 'vitest';
import { editorialDefaults, editorialDefaultsError } from '../../src/shared/editorialDefaults';
import { publicWireLink, risingDraft, risingWires } from '../../src/shared/wireClustering';
import { shiftDigest } from '../../src/shared/handoverSuggestion';
import type { EditorialTask, Episode, NewsItem, WireItem } from '../../src/types';
import type { Bulletin } from '../../src/shared/bulletins';

const now = Date.parse('2026-12-01T20:30:00Z');
const wire = (id: string, age: number, updates: Partial<WireItem> = {}): WireItem => ({
  id, sourceId: id, sourceName: 'وكالة ' + id, title: 'افتتاح محطة تنقية المياه شمال المدينة', summary: 'بدء تشغيل المحطة.',
  fetchedAt: new Date(now - age * 60000).toISOString(), publishedAt: new Date(now).toISOString(),
  link: 'https://news.example/' + id, categories: [], ...updates,
});

it('requires three distinct current sources, suppressing mirrors, stale wires and unlinked manual reports', () => {
  const items = [wire('a', 0), wire('b', 6), wire('c', 11), wire('d', 3, { sourceId: 'a' }),
    wire('e', 8, { link: 'https://news.example/b#headline' }), wire('f', 2, { manual: true })];
  expect(risingWires(items, now)).toHaveLength(0);
  const reports = risingWires([...items, wire('g', 10, { flash: true })], now)[0];
  expect(reports.map(w => w.id)).toEqual(['a', 'b', 'g']);
  const draft = risingDraft(reports);
  expect(draft.wire.id).toBe('g');
  expect(draft.wire.summary).toBe('بدء تشغيل المحطة');
  expect(draft.sources).toHaveLength(3);
  expect(draft.sources).toContain('وكالة a · https://news.example/a');
  expect(publicWireLink('javascript:void(0)')).toBeUndefined();
  expect(publicWireLink('https://user:pass@news.example')).toBeUndefined();
  expect(risingWires(items, now, 0)).toHaveLength(0);
  expect(risingWires(items, now, 3, 15)).toHaveLength(1);
});

it('supports inherited, disabled and validated wire thresholds by station', () => {
  const settings = { wireWindowMinutes: 15, editorialByStation: { gaza: { wireSourceMinimum: 0 } } };
  expect(editorialDefaults(settings, 'gaza')).toMatchObject({ wireSourceMinimum: 0, wireWindowMinutes: 15 });
  expect(editorialDefaults(settings, 'other')).toMatchObject({ wireSourceMinimum: 3, wireWindowMinutes: 15 });
  expect(editorialDefaultsError({ wireSourceMinimum: 1 })).toContain('مصدرين');
  expect(editorialDefaultsError({ wireWindowMinutes: 61 })).toContain('دقيقة');
});

it('uses the next 12 station hours across midnight and keeps operational titles out of the shift note', () => {
  const scope = { stationId: 'gaza', departmentId: 'newsroom', userId: 'worker' };
  const news = [
    { id: 'urgent', stationId: 'gaza', status: 'PUBLISHED', isBreaking: true },
    { id: 'expired', stationId: 'gaza', status: 'PUBLISHED', isBreaking: true, breakingUntil: new Date(now).toISOString() },
    { id: 'review', stationId: 'gaza', status: 'UNDER_REVIEW', title: 'private title', deskAssignment: { userId: 'worker' } },
    { id: 'other', stationId: 'another', status: 'UNDER_REVIEW' },
  ] as NewsItem[];
  const tasks = ['TODO', 'DONE'].map(status => ({ id: status, stationId: scope.stationId, status, dueDate: '2026-12-01T17:00:00Z' })) as EditorialTask[];
  const bulletins = [{ id: 'next-bulletin', date: '2026-12-02', startTime: '00:30', status: 'PLANNING' }] as Bulletin[];
  const episodes = ['11:30', '11:31'].map(startTime => ({ id: startTime, stationId: scope.stationId,
    startTime, broadcastDate: '2026-12-02', status: 'READY' })) as Episode[];
  const digest = shiftDigest(scope, now, 'Asia/Riyadh', news, tasks, bulletins, episodes);
  expect(digest.references.map(row => row.id)).toEqual(['urgent', 'review', 'TODO', 'next-bulletin', '11:30']);
  expect(digest.references.some(row => row.offerNews)).toBe(false);
  expect(digest.note).not.toContain('private title');
  expect(digest.note).toContain('نشرات (1) · حلقات (1)');
});
