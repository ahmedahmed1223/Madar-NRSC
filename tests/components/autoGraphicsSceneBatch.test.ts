import { expect, it } from 'vitest';
import { editScenes, sceneMatches } from '../../src/components/autoGraphics/sceneBatch';
import { sample, timeline, type Shot } from '../../src/components/autoGraphics/project';

const shots: Shot[] = timeline(sample).map(({ shot }) => shot);

it('searches Arabic scene text, captions, labels and credits without altering the supplied text', () => {
  const shot: Shot = { ...shots[0], heading: 'إعْــلان ١٢', caption: 'من القدس', text: 'صوت المدينة' };
  expect(sceneMatches(shot, 'اعلان 12')).toBe(true);
  expect(sceneMatches(shot, '  القدس ')).toBe(true);
  expect(sceneMatches(shot, 'الافتتاح')).toBe(true);
  expect(sceneMatches(shot, 'عَمّان')).toBe(false);
  expect(sceneMatches({ ...shot, kind: 'map', markers: [{ x: .5, y: .3, label: 'أريحا' }] }, 'اريحا')).toBe(true);
  expect(shot.heading).toBe('إعْــلان ١٢');
});

it('moves non-adjacent scenes as a group in timeline order and leaves all source content intact', () => {
  const moved = editScenes(shots, [2, 0], { type: 'end' });
  expect(moved.shots.map(s => s.kind)).toEqual(['bars', 'intro', 'result']);
  expect(moved).toMatchObject({ duration: 15, time: 9 });
  expect(editScenes(shots, [2, 0], { type: 'start' }).shots.map(s => s.kind)).toEqual(['intro', 'result', 'bars']);
  expect(shots.map(s => s.kind)).toEqual(['intro', 'bars', 'result']);
});

it('duplicates after the last checked item, preserves source photos and captions, and retimes exactly', () => {
  const image = { jpeg: '/9j/AQ==', credit: 'دائرة الإعلام' };
  const photo: Shot = { kind: 'photo', heading: '', text: 'الحي', caption: 'الحي القديم', seconds: 4,
    photo: { image, x: .5, y: .5, motion: 'still', position: 'top' } };
  expect(sceneMatches(photo, 'الاعلام')).toBe(true);
  const result = editScenes([photo, ...shots], [2, 0], { type: 'duplicate' });
  expect(result.shots.map(s => s.kind)).toEqual(['photo', 'intro', 'bars', 'photo', 'bars', 'result']);
  expect(result.shots[3]).not.toBe(photo);
  expect(result.shots[3].photo?.image).toBe(image);
  expect(result.shots[3].caption).toBe('الحي القديم');
  expect(result).toMatchObject({ duration: 30, time: 17 });
  const retimed = editScenes(result.shots, [3, 4], { type: 'duration', seconds: 3 });
  expect(retimed).toMatchObject({ duration: 25, time: 16.5 });
  expect(retimed.shots.map(s => s.seconds)).toEqual([4, 4, 7, 3, 3, 4]);
  expect(editScenes(retimed.shots, [3, 4], { type: 'delete' }).shots).toEqual([photo, ...shots]);
});

it('rejects stale selections, partial seconds, removal of all scenes, and edits exceeding project limits', () => {
  for (const invalid of [[], [3], [-1], [1, 1], [.5]]) {
    expect(() => editScenes(shots, invalid, { type: 'delete' })).toThrow();
  }
  expect(() => editScenes(shots, [0, 1, 2], { type: 'delete' })).toThrow();
  expect(() => editScenes(shots, [0, 1], { type: 'delete' })).toThrow();
  expect(() => editScenes(shots, [1], { type: 'duration', seconds: 1.5 })).toThrow();
  expect(() => editScenes(shots, [1], { type: 'duration', seconds: 89 })).toThrow();
  const full = Array.from({ length: 24 }, () => ({ ...shots[0], seconds: 1 }));
  expect(() => editScenes(full, [1], { type: 'duplicate' })).toThrow();
});
