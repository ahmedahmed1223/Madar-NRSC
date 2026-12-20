import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { GuestLocalTime } from '../../src/components/episodes/GuestLocalTime';
import { guestClashes } from '../../src/shared/episodePlan';
import { airedGuestAppearances } from '../../src/shared/guestAppearances';
import type { OnAirState } from '../../src/shared/onair';
import type { Episode } from '../../src/types';
import { broadcastSlot, scheduleWarnings, studioConflict } from '../../src/shared/bookingSchedule';
import type { Bulletin } from '../../src/shared/bulletins';
import type { Resource, Booking } from '../../src/shared/planning';

const episode = { id: 'e1', broadcastDate: '2030-01-01', startTime: '23:40', durationMinutes: 40 };
it('warns across midnight and excludes a declined booking and an adjacent show', () => {
  const other = { id: 'e2', programName: 'نصف الليل', broadcastDate: '2030-01-02', startTime: '00:05',
    durationMinutes: 10, guests: [{ guestId: 'guest', bookingStatus: 'CONFIRMED' }] };
  expect(guestClashes(episode, 'guest', [other, { ...other, id: 'e3', startTime: '00:20' },
    { ...other, id: 'e4', guests: [{ guestId: 'guest', bookingStatus: 'DECLINED' }] },
    { ...other, id: 'e5', status: 'CANCELLED' }])).toEqual([other]);
});
it('shows guest day rollover and fractional offset in Arabic alongside station time', () => {
  const html = renderToStaticMarkup(createElement(GuestLocalTime, { show: episode, stationZone: 'Europe/Istanbul', guestZone: 'Asia/Kolkata' }));
  for (const text of ['23:40', '2030-01-02', '02:10', '2:30', 'متقدّم']) expect(html).toContain(text);
  expect(html).not.toContain('Asia/');
});
it('records a technical check and topic only for guests in an aired segment', () => {
  const aired = { ...episode, title: 'الظهور', programName: 'أخبار المساء',
    guests: [{ guestId: 'guest', technicalCheckStatus: 'PASSED' }, { guestId: 'other', technicalCheckStatus: 'FAILED' }],
    rundown: [{ id: 'on-air', title: 'المياه', guestId: 'guest' }, { id: 'skipped', title: 'الطقس', guestId: 'other' }] };
  const state = { status: 'ENDED', startedAt: '2030-01-01T23:40Z', episodeId: aired.id, log: [{ segmentId: 'on-air' }] };
  const appearances = airedGuestAppearances([aired as Episode], [state as OnAirState], 'Europe/Istanbul');
  expect(appearances.size).toBe(1);
  expect(appearances.get('guest')).toMatchObject([{ topics: ['المياه'], connectionQuality: 'PASSED', date: '2030-01-02' }]);
});
it('matches an overnight bulletin by studio and station, deduplicating reporter alerts', () => {
  const slot = broadcastSlot({ id: 'bulletin', title: 'نشرة', date: episode.broadcastDate, startTime: '23:40',
    plannedSeconds: 2400, studioName: 'الاستديو', editorId: 'editor' } as Bulletin, () => 'gaza');
  const resource = { id: 'studio', name: 'الاستديو', kind: 'STUDIO', isActive: true, stationId: 'gaza' } as Resource;
  const booking = { id: 'a', title: 'تغطية', resourceId: 'studio', start: '2030-01-02T00:00:00Z',
    end: '2030-01-02T01:00:00Z', status: 'CONFIRMED', assigneeId: 'rep' } as Booking;
  expect(studioConflict(booking, resource, [slot], 'UTC')).toEqual(slot);
  expect(studioConflict(booking, { ...resource, stationId: 'other' }, [slot], 'UTC')).toBeUndefined();
  const warnings = scheduleWarnings([booking, { ...booking, id: 'b', title: 'نقل مباشر', resourceId: 'live' },
    { ...booking, id: 'c', status: 'CANCELLED' }], [resource, { ...resource, id: 'live', kind: 'LIVE_UNIT' }], [slot],
    new Map([['rep', 'مراسل']]), 'UTC', Date.parse('2030-01-01T20:00:00Z'));
  expect(warnings.map(item => item.title)).toEqual(['الاستديو', 'مراسل']);
});
