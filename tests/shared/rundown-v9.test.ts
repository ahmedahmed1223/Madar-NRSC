import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { bulletinAsShow, bulletinError, bulletinTiming, storyTiming, type Bulletin, type BulletinStory } from '../../src/shared/bulletins';
import { liveTiming, type OnAirState } from '../../src/shared/onair';
import { programmeSeconds } from '../../src/shared/stationTime';
import { segmentReadiness, type DeptRequest } from '../../src/shared/production';
import { rundownWarning, segmentSignals, storySignals } from '../../src/shared/rundownReadiness';
import { countdownColor, projectedGap, RundownGap } from '../../src/components/onair/RundownGap';
import { RundownSignals } from '../../src/components/rundown/RundownSignals';
import type { Guest, MediaFile, RundownSegment } from '../../src/types';

const bulletin = {
  id: 'edition', title: 'نشرة', kind: 'MAIN', date: '2026-12-21', startTime: '23:59',
  status: 'PLANNING', readingWpm: 120, anchors: ['ليلى'], plannedSeconds: 85,
} as Bulletin;
const text = 'كلمة '.repeat(60);
const report = {
  id: 'a', rank: 1, type: 'PKG', script: text, clipMediaId: 'video', clipSeconds: 40, status: 'APPROVED',
} as BulletinStory;
const phone = { id: 'b', rank: 2, type: 'PHONE', script: '', manualSeconds: 20 } as BulletinStory;
const context = { requests: [] as DeptRequest[], media: [] as MediaFile[], guests: [] as Guest[] };
const asset = { id: 'video', mediaType: 'VIDEO', videoStatus: 'READY' } as MediaFile;

describe('V9-06 bulletin desk and studio clocks', () => {
  it('honours edition pace, absolute seconds across midnight, reorder, new text and float', () => {
    expect(bulletinError(bulletin)).toBeNull();
    expect(bulletinError({ ...bulletin, readingWpm: 0 })).toContain('سرعة');
    expect(bulletinError({ ...bulletin, readingWpm: 120.5 })).toContain('سرعة');
    const plan = bulletinTiming(bulletin, [phone, report], () => 240);
    expect(plan.total).toBe(90);
    expect(plan.overUnder).toBe(5);
    expect(plan.rows.get('a')).toEqual({ front: 86340, back: 86335, duration: 70 });
    expect(bulletinTiming(bulletin, [{ ...phone, rank: 0 }, report]).rows.get('a')?.back).toBe(86355);
    expect(bulletinTiming(bulletin, [{ ...phone, floated: true }, report]).overUnder).toBe(-15);
    expect(bulletinTiming(bulletin, [{ ...phone, killed: true }, { ...report, script: text + text }]).total).toBe(100);
    const show = bulletinAsShow(bulletin, [report, phone]);
    expect(show.rundown.map(s => s.durationSeconds)).toEqual([70, 20]);
    expect(programmeSeconds(show)).toBe(85);
    expect(renderToStaticMarkup(createElement(RundownGap, { episode: show, planned: 85 }))).toContain('+00:05');
  });
  it('keeps blank and malformed durations finite and non-negative', () => {
    for (const seconds of [undefined, -5, NaN, Infinity]) {
      expect(storyTiming({ ...report, script: '<p> </p>', clipSeconds: seconds }).total).toBe(0);
      expect(storyTiming({ ...phone, manualSeconds: seconds }).total).toBe(0);
    }
  });
  it('projects only actual lost seconds and stops at the final recorded elapsed time', () => {
    const show = bulletinAsShow(bulletin, [report, phone]);
    const state = { status: 'LIVE', currentSegmentId: 'b', startedAt: '2026-12-21T23:59:00Z',
      segmentStartedAt: '2026-12-22T00:00:15Z' } as OnAirState;
    const timing = liveTiming(state, show, Date.parse('2026-12-22T00:00:18Z'));
    expect(projectedGap(show.rundown, 85, timing, 'LIVE')).toBe(10);
    expect(projectedGap(show.rundown, 85, timing, 'ENDED')).toBe(-7);
    expect([61, 60, 0, -1].map(countdownColor)).toEqual(['#009966', '#e17100', '#e17100', '#e7000b']);
  });
});

describe('V9-07 four linked readiness indicators', () => {
  it('updates video, graphics, approval and guest states without creating a publication gate', () => {
    expect(storySignals(report, [], context)).toEqual({ text: 'ready', video: 'missing', graphics: 'unused', guest: 'unused' });
    const story = { ...report, newsId: 'n' };
    const graphics = { type: 'GRAPHICS', status: 'OPEN', link: { kind: 'news', newsId: 'n' } } as DeptRequest;
    const linked = { ...context, media: [asset], requests: [graphics], guests: [{ id: 'g' } as Guest] };
    const values = storySignals(story, [], linked);
    expect(values).toEqual({ text: 'ready', video: 'ready', graphics: 'pending', guest: 'unused' });
    const guest = { guestId: 'g', confirmed: true };
    expect(storySignals({ ...phone, remoteGuest: guest }, [], linked).guest).toBe('ready');
    expect(storySignals({ ...phone, remoteGuest: guest }, [], context).guest).toBe('missing');
    expect(storySignals({ ...phone, remoteGuest: { ...guest, confirmed: false } }, [], linked).guest).toBe('pending');
    expect(rundownWarning(values)).toBe('الجرافيك قيد العمل');
    expect(rundownWarning(storySignals(story, [], { ...linked, requests: [{ ...graphics, status: 'DONE' }] }))).toBeUndefined();
    const blocked = storySignals(story, [{ storyId: 'a', code: 'MEDIA_RIGHTS', severity: 'blocker', message: '' }], linked);
    expect(blocked.video).toBe('missing');
    const markup = renderToStaticMarkup(createElement(RundownSignals, { signals: blocked }));
    for (const text of ['النص · جاهز', 'الفيديو · ناقص', 'الجرافيك · قيد العمل', 'الضيف · غير مطلوب']) expect(markup).toContain(text);
  });
  it('uses only the current episode’s requests and waits for an actual finished package', () => {
    const segment = { id: 's', segmentType: 'REPORT', episodeId: 'ep', scriptText: text } as RundownSegment;
    const edit = { type: 'MONTAGE', status: 'ACCEPTED', link: { kind: 'segment', episodeId: 'ep', segmentId: 's' } } as DeptRequest;
    const check = (request: DeptRequest) => {
      const ctx = { ...context, media: [asset], requests: [request] };
      return segmentSignals(segment, segmentReadiness(segment, { id: 'ep' }, ctx), ctx);
    };
    expect(check(edit).video).toBe('pending');
    expect(check({ ...edit, link: { ...edit.link, episodeId: 'other' } }).video).toBe('missing');
    expect(check({ ...edit, status: 'DONE' }).video).toBe('missing');
    expect(check({ ...edit, status: 'DONE', resultMediaId: 'video' }).video).toBe('ready');
  });
});
