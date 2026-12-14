import { describe, expect, it } from 'vitest';
import { newsClocks, newsWallInstant, periodLabel } from '../../src/shared/newsTime';
import { configureDateFormat } from '../../src/shared/dateFormat';
import { embargoLabel } from '../../src/shared/newsWorkflow';

describe('publication clock', () => {
  it('resolves a wall time once then presents the same instant at both desks', () => {
    const value = newsWallInstant('2030-01-01T01:15', 'Asia/Riyadh');
    expect(value).toBe('2029-12-31T22:15:00.000Z');
    const clocks = newsClocks(value, 'Asia/Riyadh (GMT+3)', 'both', 'UTC');
    expect(clocks).toHaveLength(2);
    expect(clocks[0]).toMatch(/Asia\/Riyadh.*01:15/);
    expect(clocks[1]).toMatch(/UTC.*22:15/);
    expect(newsClocks(value, 'Asia/Riyadh', 'both', 'Asia/Riyadh')).toHaveLength(1);
    expect(newsClocks(value, 'Asia/Riyadh', 'device', 'UTC')).toEqual([clocks[1]]);
    expect(newsClocks(value, 'Asia/Riyadh', 'station', 'UTC')).toEqual([clocks[0]]);
  });
  it('rejects an impossible local hour and an invalid date', () => {
    expect(newsWallInstant('2030-03-10T02:15', 'America/New_York')).toBe('');
    expect(newsWallInstant('2030-02-30T10:30', 'UTC')).toBe('');
    expect(newsWallInstant('2030-01-01T', 'UTC')).toBe('');
  });
  it('keeps embargo day and time in the same zone', () => {
    try {
      configureDateFormat({ defaultTimezone: 'Asia/Riyadh', dateTime: { timeBasis: 'station' } });
      expect(embargoLabel('2029-12-31T22:15:00.000Z')).toMatch(/2030.*01:15/);
    } finally { configureDateFormat(undefined); }
  });
  it('uses the configured window, including quarters of an hour', () => {
    expect([0.25, 1, 1.5, 2, 4, 24].map(periodLabel)).toEqual(['15 دقيقة', 'ساعة واحدة', '90 دقيقة', 'ساعتان', '4 ساعات', '24 ساعة']);
  });
});
