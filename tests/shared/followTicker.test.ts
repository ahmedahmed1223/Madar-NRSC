import { describe, expect, it } from 'vitest';
import type { AppNotification, WireItem } from '../../src/types';
import type { AnnouncementRecord } from '../../src/shared/announcements';
import { defaultTickerPreferences, parseTickerPreferences, tickerItems, tickerSourceId } from '../../src/shared/followTicker';

const now = Date.parse('2026-12-14T10:00:00Z');
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const wire = (sourceId: string, minutes: number, fields: Partial<WireItem> = {}): WireItem => ({
  id: sourceId + '-' + minutes, sourceId, sourceName: 'المصدر ' + sourceId, title: 'مادة ' + minutes,
  summary: 'تفاصيل خاصة', categories: [], link: 'https://example.org', fetchedAt: ago(1), publishedAt: ago(minutes), ...fields,
});
const notice = (id: string, linkUrl: string, fields: Partial<AppNotification> = {}): AppNotification => ({
  id, linkUrl, type: 'SYSTEM', title: 'تنبيه ' + id, message: 'تفاصيل خاصة', isRead: false, userId: 'me', createdAt: ago(2), ...fields,
});
const announcement: AnnouncementRecord = {
  id: 'a', title: 'لقاء تحريري', body: 'تفاصيل خاصة', authorId: 'manager', authorName: 'المدير', createdAt: ago(3), isRecipient: true,
};
const input = { userId: 'me', preferences: defaultTickerPreferences, now, items: [], notices: [], wires: [] };

describe('internal follow ticker', () => {
  it('restores only supported settings and keeps defaults independent of invalid storage', () => {
    expect(defaultTickerPreferences).toEqual({
      enabled: true, breaking: true, focus: true, notices: true, automations: true, sources: true, limit: 5, seconds: 8, mutedSources: [],
    });
    expect(parseTickerPreferences(null)).toEqual(defaultTickerPreferences);
    const focuses = [{ id: 'f1', title: 'تغطية' }];
    expect(tickerItems({ ...input, focuses, preferences: parseTickerPreferences({ sources: false }) }))
      .toMatchObject([{ kind: 'focus', link: '/work-focus/f1', text: 'تغطية' }]);
    expect(tickerItems({ ...input, focuses, preferences: parseTickerPreferences({ focus: false }) })).toEqual([]);
    expect(parseTickerPreferences({ seconds: '8', limit: 0, notices: 'false', mutedSources: [1, 'a', '', 'a', null, 'b'] }))
      .toEqual({ ...defaultTickerPreferences, mutedSources: ['a', 'b'] });
    for (const [limit, seconds] of [[1, 4], [3, 8], [5, 15], [10, 30]]) {
      expect(parseTickerPreferences({ limit, seconds, enabled: false })).toMatchObject({ limit, seconds, enabled: false });
    }
  });

  it('puts breaking news first and groups the newest distinct items per source using internal links', () => {
    const manual = wire('manual', 2, { manual: true, medium: 'SOCIAL', observedSourceId: 'A' });
    const wires = [wire('A', 15), wire('B', 9), wire('A', 12), wire('A', 7), manual,
      wire('C', 1), wire('D', 1, { deletedAt: ago(1) }), wire('A', 7), { ...wire('E', 1), archivedAt: ago(1) }];
    const preferences = { ...defaultTickerPreferences, mutedSources: ['C'], limit: 3 };
    expect(tickerSourceId(manual)).toBe('A');
    const result = tickerItems({ ...input, wires, preferences, items: [{ id: 'urgent', newsId: 'n1', title: 'عاجل اليوم' }] });
    expect(result.map(e => [e.link, e.position, e.count])).toEqual([
      ['/news/n1', 1, 1], ['/wires/manual-2', 1, 3], ['/wires/A-7', 2, 3], ['/wires/A-12', 3, 3], ['/wires/B-9', 1, 1],
    ]);
    expect(result[1]).toMatchObject({ kind: 'source', label: manual.sourceName, text: manual.title });
    expect(wires[0].id).toBe('A-15');
    expect(JSON.stringify(result)).not.toMatch(/https:|تفاصيل خاصة/);
  });

  it('only uses unread, addressed announcement, automation and media notices with safe local links', () => {
    const notices = [notice('announcement-one', '/announcements'), notice('follow-wire', '/wires/w1', { createdAt: ago(1) }),
      notice('arrival', '/media/storage/store1'), notice('follow-external', 'https://example.org'), notice('follow-fake', '//example.org'),
      notice('follow-invalid', '/wires/../messages'), notice('follow-read', '/news/n', { isRead: true }),
      notice('follow-other', '/news/n', { userId: 'other' }), notice('chat', '/messages/dm'),
      notice('follow-complete', '/tasks/done', { resolvedAt: ago(1) }),
      notice('follow-future', '/wires/w1', { createdAt: ago(-1) }), { ...notice('follow-archived', '/news/n'), archivedAt: ago(1) }];
    const result = tickerItems({ ...input, notices });
    expect(result.map(e => e.link).sort()).toEqual(['/announcements', '/media/storage/store1', '/wires/w1']);
    expect(result.find(e => e.kind === 'automation')?.text).toBe('تنبيه follow-wire');
    expect(JSON.stringify(result)).not.toContain('تفاصيل خاصة');
    expect(tickerItems({ ...input, notices, preferences: { ...defaultTickerPreferences, notices: false } })).toMatchObject([{ kind: 'automation' }]);
    expect(tickerItems({ ...input, notices, preferences: { ...defaultTickerPreferences, automations: false } })).toHaveLength(2);
  });

  it('mutes linked observations with their channel and falls back to arrival time without a publication date', () => {
    const wires = [
      wire('linked', 2), wire('manual', 1, { manual: true, observedSourceId: 'linked' }),
      wire('desk', 3), wire('desk', 9, { publishedAt: '', fetchedAt: ago(1) }),
      wire('manual', 5, { manual: true, observedSourceId: null }),
    ];
    const preferences = { ...defaultTickerPreferences, mutedSources: ['linked'], limit: 1 };
    expect(tickerItems({ ...input, wires, preferences }).map(e => e.link)).toEqual(['/wires/desk-9', '/wires/manual-5']);
  });

  it('uses only active, unacknowledged recipient records when the announcement list is supplied', () => {
    const notices = [notice('announcement-old', '/announcements')];
    const announcements = [announcement, { ...announcement, id: 'seen', acknowledgedAt: ago(1) },
      { ...announcement, id: 'expired', expiresAt: ago(0) }, { ...announcement, id: 'retired', archivedAt: ago(1) },
      { ...announcement, id: 'outside', isRecipient: false }, { ...announcement, id: 'own', authorId: 'me', isRecipient: undefined }];
    const result = tickerItems({ ...input, notices, announcements });
    expect(result).toMatchObject([{ kind: 'notice', link: '/announcements/' + announcement.id, text: announcement.title }]);
    expect(JSON.stringify(result)).not.toContain(announcement.body);
    expect(tickerItems({ ...input, notices, announcements: [] })).toEqual([]);
  });

  it('honors visibility switches and never emits personal data without a current user', () => {
    const data = { ...input, items: [{ id: 'n', title: 'خبر' }], announcements: [announcement],
      notices: [notice('follow-one', '/news/n')], wires: [wire('source', 1)] };
    expect(tickerItems({ ...data, userId: '' })).toEqual([]);
    expect(tickerItems({ ...data, preferences: { ...defaultTickerPreferences, enabled: false } })).toEqual([]);
    expect(tickerItems({ ...data, preferences: { ...defaultTickerPreferences, breaking: false, sources: false } })
      .map(entry => entry.kind).sort()).toEqual(['automation', 'notice']);
  });
});
