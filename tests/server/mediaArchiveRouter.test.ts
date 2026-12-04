import { describe, expect, it } from 'vitest';
import { clipRange } from '../../src/server/mediaArchiveRouter';

describe('archive attachment range', () => {
  it('preserves an optional integer millisecond range', () => {
    expect(clipRange(null, null)).toEqual({ startMs: null, endMs: null });
    expect(clipRange(0, 12500)).toEqual({ startMs: 0, endMs: 12500 });
    expect(clipRange(3000, null)).toEqual({ startMs: 3000, endMs: null });
  });
  it('rejects reversed, negative, fractional, and string values', () => {
    for (const [start, end] of [[2000, 1000], [-1, null], [0, 0], [0.2, 2], ['0', 2], [null, Infinity]]) {
      expect(clipRange(start, end)).toBeNull();
    }
  });
});
