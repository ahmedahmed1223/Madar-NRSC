import { expect, it } from 'vitest';
import { nextProgrammeEpisodes, upcomingProgrammeEpisodes } from '../../src/shared/productionPreflight';
import { suggestedStudioStart, findStudioClashes, type AirSlot } from '../../src/shared/schedule';
import { availableGuest } from '../../src/shared/guestAvailability';

it('chooses the next scheduled episode per programme in station time', () => {
  const now = Date.parse('2026-11-21T15:00:00Z');
  const episode = (id: string, startTime: string, extra: Record<string, unknown> = {}) => ({ id, programId: 'program', status: 'IN_PREPARATION', broadcastDate: '2026-11-21', startTime, ...extra });
  const episodes = [episode('past', '16:00'), episode('cancelled', '17:05', { status: 'CANCELLED' }), episode('finished', '17:10', { status: 'BROADCASTED' }), episode('later', '18:00'), episode('next', '17:30'), episode('other', '17:10', { programId: 'other' }), episode('invalid', '99:00')];
  const upcoming = nextProgrammeEpisodes(episodes, now, 'Asia/Hebron');
  expect(upcoming.get('program')?.id).toBe('next');
  expect(upcoming.get('other')?.id).toBe('other');
  expect(upcomingProgrammeEpisodes([...episodes, episode('unknown', '')], now, 'Asia/Riyadh').map(e => e.id)).toEqual(['later']);
});

it('finds five missing setup minutes and skips an alternative too close to the next programme', () => {
  const slot = (id: string, startTime: string, endTime: string) => ({
    id, broadcastDate: '2026-11-21', studioName: 'A', startTime, endTime,
  } as AirSlot);
  const slots = [slot('first', '08:00', '09:00'), slot('second', '09:10', '09:40'), slot('third', '09:55', '10:15')];
  expect(findStudioClashes(slots)).toHaveLength(0);
  expect(findStudioClashes(slots, 15)).toMatchObject([{ setupShortfall: 5, overlapMinutes: 0 }]);
  expect(suggestedStudioStart(slots[1], slots, 15)?.startTime).toBe('10:30');
});

it('matches guest language and overnight availability in guest time without hiding legacy entries by default', () => {
  const guest = { languages: 'العربية، English', availableFrom: '22:00', availableUntil: '02:00', timeZone: 'Asia/Riyadh' };
  const instant = Date.parse('2026-11-21T22:00Z');
  expect(availableGuest(guest, 'english', instant)).toBe(true);
  expect(availableGuest(guest, 'العربية', instant + 3600000)).toBe(false);
  expect(availableGuest(guest, 'الفرنسية', instant)).toBe(false);
  expect(availableGuest({}, '', instant)).toBe(false);
  expect(availableGuest({}, '')).toBe(true);
});

it('finds an advisory studio slot of the same duration after consecutive clashes', () => {
  const slot = (id: string, startTime: string, endTime: string, extra: Record<string, unknown> = {}) => ({ id, broadcastDate: '2026-11-21', studioName: 'Studio A', startTime, endTime, ...extra });
  const candidate = slot('candidate', '23:25', '00:05');
  const others = [slot('late', '23:20', '23:45'), slot('night', '23:45', '00:15'), slot('other-studio', '00:05', '02:00', { broadcastDate: '2026-11-22', studioName: 'Studio B' })];
  expect(suggestedStudioStart(candidate, others)).toEqual({ date: '2026-11-22', startTime: '00:15' });
  expect(suggestedStudioStart(candidate, [])).toBeNull();
});
