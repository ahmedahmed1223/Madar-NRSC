import { describe, expect, it } from 'vitest';
import { bulletinStoryChoices, bulletinStoryImportChoice, bulletinStoryPresentation, bulletinTypeSettingsError, bulletinTiming, clockOf, headlinesFrom, plainText, rankBetween, readSeconds, storyContentChanged, storyError, storyTiming } from '../../src/shared/bulletins';

const st = (id: string, rank: number, extra: any = {}) => ({ id, bulletinId: 'b', rank, slug: id, type: 'READER', script: '', status: 'DRAFT', createdAt: '', updatedAt: '', ...extra }) as any;

it('resolves an edited abbreviation and translation without changing the type used for timing', () => {
  const current = {
    bulletinStoryCodes: { VO: 'OOV' },
    bulletinStoryKinds: [{ id: 'bsk-spot', base: 'PKG' as const, name: 'تقرير ميداني', code: 'SP' }],
  };
  expect(bulletinTypeSettingsError(current)).toBeNull();
  expect(bulletinStoryPresentation({ type: 'VO' }, current)).toMatchObject({ name: 'صورة بصوت المذيع', code: 'OOV', clip: true });
  expect(bulletinStoryPresentation({ type: 'PKG', storyKindId: 'bsk-spot' }, current))
    .toMatchObject({ name: 'تقرير ميداني', code: 'SP', clip: true });
  const catalog = bulletinStoryChoices(current);
  expect(bulletinStoryImportChoice('sp', catalog)).toEqual({ type: 'PKG', storyKindId: 'bsk-spot' });
  expect(bulletinStoryImportChoice('تقرير ميداني', catalog)).toEqual({ type: 'PKG', storyKindId: 'bsk-spot' });
  expect(bulletinStoryImportChoice('VO', catalog)).toEqual({ type: 'VO' });
  expect(bulletinTypeSettingsError({ ...current, bulletinStoryCodes: { VO: 'SP' } })).toContain('مكرر');
  expect(bulletinTypeSettingsError({ ...current, bulletinStoryCodes: { VO: '<invalid>' } })).toContain('غير صالح');
  expect(bulletinTypeSettingsError({ ...current, bulletinStoryKinds: [{ ...current.bulletinStoryKinds[0], name: 'المادة الميدانية', code: 'SP-1' }] }, current)).toBeNull();
});

it('validates a short presenter note separately from spoken words and director instructions', () => {
  const old = st('legacy', 10, { script: 'أهلاً بكم', directorNotes: 'كاميرا ٢' });
  const annotated = { ...old, presenterNote: 'قف '.repeat(100) };
  expect(storyError(old)).toBeNull();
  expect(storyError(annotated)).toBeNull();
  expect(storyTiming(annotated)).toEqual(storyTiming(old));
  expect(storyContentChanged(old, { ...old, presenterNote: '' })).toBe(false);
  expect(storyContentChanged(old, annotated)).toBe(true);
  expect(storyContentChanged(annotated, { ...annotated, presenterNote: '' })).toBe(true);
  for (const presenterNote of [null, true, ['سطر'], 'أ'.repeat(301), 'أ\nب', 'أ\u0000ب', 'أ\u202eب', '<b>تمهّل</b>']) {
    expect(storyError({ ...old, presenterNote })).toContain('ملاحظة المذيع');
  }
});

describe('bulletin timing', () => {
  it('reads Arabic copy at about 130 words a minute, ignoring bracketed directions', () => {
    const words = Array(130).fill('كلمة').join(' ');
    expect(readSeconds(words)).toBe(61);
    expect(readSeconds('[كاميرا 2] مرحبا')).toBe(3);
    for (const speed of [undefined, 135]) {
      expect(readSeconds('[الكاميرا [٢] تنبيه داخلي] [توجيه لم يغلق', speed)).toBe(0);
      expect(readSeconds('أهلًا [خاص [بالكنترول] فقط] بكم [تكملة', speed)).toBe(readSeconds('أهلًا بكم', speed));
    }
    expect(readSeconds('')).toBe(0);
  });

  it('adds clip time for video stories and manual time for live links', () => {
    expect(storyTiming({ type: 'PKG', script: '', clipSeconds: 120 } as any).total).toBe(120);
    expect(storyTiming({ type: 'READER', script: '', clipSeconds: 120 } as any).total).toBe(0);
    expect(storyTiming({ type: 'LIVE', script: '', manualSeconds: 90 } as any).total).toBe(90);
  });

  it('runs VO narration over the clip, retaining the longer clock and both component times', () => {
    const voice = st('vo', 1, { type: 'VO', script: 'كلمة '.repeat(20), clipSeconds: 15 });
    expect(storyTiming(voice, 120)).toMatchObject({ read: 10, clip: 15, clipOffset: 0, total: 15 });
    expect(storyTiming(voice, 60)).toMatchObject({ read: 20, clip: 15, clipOffset: 0, total: 20 });
    expect(storyTiming({ ...voice, clipSeconds: undefined }, 120).total).toBe(10);
    expect(storyTiming({ ...voice, script: '' }, 120).total).toBe(15);
    for (const type of ['PKG', 'SOT', 'VOSOT', 'SPORT']) {
      expect(storyTiming({ ...voice, type }, 120)).toMatchObject({ read: 10, clip: 15, clipOffset: 10, total: 25 });
    }
    expect(storyTiming({ ...voice, type: 'LIVE', manualSeconds: 12 }, 120).total).toBe(22);
  });

  it('keeps a 70-second four-VO bulletin on its hard out at the edition reading speed', () => {
    const stories = [15, 20, 20, 15].map((clipSeconds, i) => st(String(i), i, {
      type: 'VO', status: 'APPROVED', clipSeconds, script: 'كلمة '.repeat([33, 40, 43, 26][i]),
    }));
    const plan = { startTime: '15:00', plannedSeconds: 70, readingWpm: 145 };
    expect(stories.map(s => storyTiming(s, plan.readingWpm).read)).toEqual([14, 17, 18, 11]);
    const timing = bulletinTiming(plan, stories, () => 60);
    expect(timing.total).toBe(70);
    expect(timing.overUnder).toBe(0);
    expect([...timing.rows.values()].map(row => row.front - timing.start)).toEqual([0, 15, 35, 55]);
    expect([...timing.rows.values()].every(row => row.front === row.back)).toBe(true);
  });

  it('gives front and back times against the hard out, skipping floated and killed stories', () => {
    const stories = [
      st('a', 1000, { type: 'BREAK', manualSeconds: 60 }),
      st('b', 2000, { type: 'LIVE', manualSeconds: 120 }),
      st('c', 3000, { type: 'LIVE', manualSeconds: 600, floated: true }),
      st('d', 1500, { type: 'BREAK', manualSeconds: 30, killed: true }),
    ];
    const t = bulletinTiming({ startTime: '20:00', plannedSeconds: 300 }, stories);
    expect(t.total).toBe(180);
    expect(t.overUnder).toBe(-120);
    expect(clockOf(t.rows.get('a')!.front)).toBe('20:00:00');
    expect(clockOf(t.rows.get('b')!.front)).toBe('20:01:00');
    // Back time: when the story must start to finish exactly at 20:05.
    expect(clockOf(t.rows.get('b')!.back)).toBe('20:03:00');
    expect(clockOf(t.rows.get('a')!.back)).toBe('20:02:00');
    expect(t.rows.has('c')).toBe(false);
  });

  it('ranks between neighbours and builds headlines from the top stories', () => {
    expect(rankBetween(1000, 2000)).toBe(1500);
    expect(rankBetween(undefined, 1000)).toBe(0);
    expect(rankBetween(3000)).toBe(4000);
    const h = headlinesFrom([st('x', 1, { script: 'الخبر الأول. تفاصيل' }), st('y', 2, { type: 'BREAK' }), st('z', 3, { slug: 'بلا نص' })]);
    expect(h).toBe('• الخبر الأول\n• بلا نص');
    expect(plainText('<p>سطر</p><p>آخر &amp; ثالث</p>')).toBe('سطر\nآخر & ثالث');
  });
});
