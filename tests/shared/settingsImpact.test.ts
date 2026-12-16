import { expect, it } from 'vitest';
import { diaryBooking } from '../../src/shared/planning';
import { orderedUpdates, type TeamComment } from '../../src/shared/comments';
import { threadAnchor, type ReviewThread } from '../../src/shared/reviewThreads';
import { relatedIdea, ideaDue } from '../../src/shared/editorialIdeaBank';
import { digitalTerms, prepareDigitalPackage, emptyDigitalPackage } from '../../src/shared/digitalPublishing';

it('compares ideas and returns them once the 24h defer period elapses', () => {
  expect(relatedIdea('أزمة المياه في المدينة', 'ازمة المياه في المدينة اليوم')).toBe(true);
  expect(ideaDue('2026-01-01', Date.parse('2026-01-02'))).toBe(true);
  expect(ideaDue('2026-01-01', Date.parse('2026-01-01T23:59Z'))).toBe(false);
});
it('tracks the two digital copies that use a corrected figure', () => {
  const actor = { id: 'u', now: '2026-01-01', canApprove: false };
  const digitalPackage = { ...emptyDigitalPackage(), x: 'عدد 50', telegram: 'عدد 50', reels: 'عدد' };
  const before = { title: 'عدد 50', digitalPackage };
  const original = prepareDigitalPackage(null, before, actor).value!;
  const changed = prepareDigitalPackage({ ...before, digitalPackage: original }, { ...before, title: 'عدد 60' }, actor).value!;
  const terms = digitalTerms('عدد 60');
  expect(Object.entries(changed.origins!).filter(([, o]) => o.terms.some(t => !terms.has(t))).map(([k]) => k)).toEqual(['x', 'telegram']);
});

it('orders field dispatches by event and drops replays', () => {
  const updates = [3, 2, 1, 2].map(n => ({ id: String(n), fieldUpdate: { eventAt: '2026-01-0' + n } } as TeamComment));
  expect(orderedUpdates(updates).map(u => u.id)).toEqual(['1', '2', '3']);
});
it('does not move a deleted anchor to a duplicate', () => {
  const thread = { baseVersion: '1', quote: 'خبر', contextBefore: 'أول ', contextAfter: '' } as ReviewThread;
  expect(threadAnchor('ثاني خبر', thread, '2')).toBe('ambiguous');
});
import { feedActivity, shiftDates, studioImpact } from '../../src/shared/settingsImpact';

it('distinguishes a repeated feed from a failed connection', () => {
  const data = { checkedAt: '2026-01-02T10:00Z', lastContentAt: '2026-01-01T10:00Z', ok: true };
  expect(feedActivity(data)).toBe('silent');
  expect(feedActivity({ ...data, ok: false })).toBe('offline');
  expect(feedActivity({ ...data, lastContentAt: data.checkedAt })).toBe('online');
});
it('flags hamza variants and only the two remaining bookings', () => {
  const impact = studioImpact('a', 'استديو', [{ id: 'b', name: 'إستديو' }], [1, 2, 3].map(day => ({
    id: String(day), resourceId: 'a', start: '', title: '', status: 'CONFIRMED', createdAt: '', updatedAt: '', end: '2026-01-0' + day,
  })), Date.parse('2026-01-01'));
  expect(impact.similar).toHaveLength(1);
  expect(impact.upcoming).toHaveLength(2);
});
it('shows the same overnight shift in both time zones', () => {
  const text = shiftDates({ date: '2026-01-01', shift: 'NIGHT' }, 'UTC', 'Asia/Riyadh');
  expect(text).toContain('2026-01-01 22:00 – 2026-01-02 06:00');
  expect(text).toContain('2026-01-02 01:00 – 2026-01-02 09:00');
});
it('uses actual diary end and applies setup before start', () => {
  for (const [endTime, minutes] of [['09:45', 45], ['14:00', 300]] as const) {
    const event = { date: '2026-01-01', startTime: '09:00', endTime };
    const booking = diaryBooking(event, 0)!;
    expect((Date.parse(booking.end) - Date.parse(booking.start)) / 60000).toBe(minutes);
    expect(Date.parse(diaryBooking(event, 10)!.start)).toBe(Date.parse(booking.start) - 600000);
  }
});
