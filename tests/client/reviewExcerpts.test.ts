import { expect, it } from 'vitest';
import { reviewExcerpts } from '../../src/components/archive/reviewExcerpts';

it('retains the selected ranges across pages and excludes withdrawn or rebound sources', async () => {
  const clips = ['first', 'withdrawn', 'third', 'old'].map((id, i) => ({
    id, title: id, startMs: 2350 + i, endMs: 9200 + i, binding: i === 3 ? 'other' : 'current',
  }));
  const seen: string[] = [];
  const result = await reviewExcerpts(clips, 'current', async clip => {
    seen.push(clip.id);
    return { materialId: clip.id, canPlay: clip.id !== 'withdrawn' };
  });
  expect(seen).toEqual(['first', 'withdrawn', 'third']);
  expect(result.allowed).toEqual([clips[0], clips[2]]);
  expect(result.rejected).toEqual([clips[1], clips[3]]);
});
