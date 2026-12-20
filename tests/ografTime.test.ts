import { describe, expect, it } from 'vitest';
import { parseOgrafTimeMs } from '../src/shared/ografTime';

describe('OGraf time entry', () => {
  it.each(['04:30', '4:30', '270', '٠٤:٣٠', '۰۴:۳۰'])('%s denotes exactly 270 seconds', value => {
    expect(parseOgrafTimeMs(value)).toBe(270000);
  });
  it.each([['0', 0], [' 00:02.4 ', 2400], ['2.045', 2045], ['٢٫٠٤٥', 2045], ['59:59.999', 3599999]])('normalizes %s to exact milliseconds', (value, ms) => {
    expect(parseOgrafTimeMs(value)).toBe(ms);
  });
  it.each(['', '2:', '1:2', '3:60', '1:00:15', '2..3', '-1', '+1', '1e3', '2.0001', 'Infinity', '999999999999999999999:00'])('does not guess invalid time %s', value => {
    expect(parseOgrafTimeMs(value)).toBeNull();
  });
});
