import { afterEach, describe, expect, it, vi } from 'vitest';
import { appLocale, configureDateFormat, displayZoneName, formatDay, formatReadingTime, getDateSettings, resolvedCalendar, sanitizeDateSettings, zoneOptions } from '../../src/shared/dateFormat';
import { addDaysIso, arabicDate, fromLocalInputValue, localDateString, toLocalInputValue } from '../../src/shared/dates';

const riyadhUnified = { defaultTimezone: 'Asia/Riyadh (GMT+3)', dateTime: { timeBasis: 'station' } };

afterEach(() => configureDateFormat(null));

describe('station-wide date and time', () => {
  it('MDR-021 adapts archive timestamps to the selected station and its digits at display time', () => {
    const instant = '2026-12-18T22:30:00Z';
    configureDateFormat({ defaultTimezone: 'Asia/Gaza', dateTime: { timeBasis: 'station', dateStyle: 'numeric' } });
    expect(displayZoneName('Asia/Gaza')).toBe('غزة');
    expect(formatReadingTime(instant).replace(/\u200f/g, '')).toBe('19/12/2026 · 00:30');
    configureDateFormat({ defaultTimezone: 'UTC', dateTime: { timeBasis: 'station', digits: 'arab' } });
    expect(formatReadingTime(instant)).toContain('١٨ ديسمبر ٢٠٢٦');
    expect(formatReadingTime('invalid')).toBe('—');
  });
  it('unified station time: fields are read and shown in the station zone on any device', () => {
    configureDateFormat(riyadhUnified);
    expect(fromLocalInputValue('2026-09-27T10:30')).toBe('2026-09-27T07:30:00.000Z');
    expect(toLocalInputValue('2026-09-27T07:30:00.000Z')).toBe('2026-09-27T10:30');
    // 22:00 UTC is already the next day in Riyadh.
    expect(localDateString(new Date('2026-09-27T22:00:00Z'))).toBe('2026-09-28');
    expect(zoneOptions()).toEqual({ timeZone: 'Asia/Riyadh' });
  });

  it('device time stays the default', () => {
    configureDateFormat({ defaultTimezone: 'Asia/Riyadh' });
    expect(zoneOptions()).toEqual({});
    expect(getDateSettings().calendar).toBe('gregory');
  });

  it('follows the default Intl calendar without importing the device time format or digits', () => {
    configureDateFormat({ dateTime: { calendar: 'system' } });
    const calendar = Intl.DateTimeFormat().resolvedOptions().calendar;
    expect(resolvedCalendar(getDateSettings())).toBe(calendar);
    expect(appLocale()).toBe(`ar-EG-u-ca-${calendar}-hc-h23-nu-latn`);
    expect(zoneOptions()).toEqual({});
  });

  it('resolves the system calendar locally while keeping the station language, digits, clock and saved choice', () => {
    const device = new Intl.DateTimeFormat('th-TH').resolvedOptions();
    const options = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue(device);
    try {
      const settings = { ...riyadhUnified, dateTime: { timeBasis: 'station', calendar: 'system', digits: 'arab', hourCycle: 'h12' } };
      configureDateFormat(JSON.parse(JSON.stringify(settings)));
      expect(getDateSettings().calendar).toBe('system');
      expect(resolvedCalendar(getDateSettings())).toBe('buddhist');
      expect(appLocale()).toBe('ar-EG-u-ca-buddhist-hc-h12-nu-arab');
      expect(formatDay('2026-09-27')).toMatch(/٢٥٦٩/);
      expect(zoneOptions()).toEqual({ timeZone: 'Asia/Riyadh' });
      const instant = '2026-09-27T22:00:00.000Z';
      expect(localDateString(new Date(instant))).toBe('2026-09-28');
      expect(toLocalInputValue(instant)).toBe('2026-09-28T01:00');
      expect(fromLocalInputValue('2026-09-28T01:00')).toBe(instant);
      for (const calendar of ['gregory', 'islamic-umalqura', 'system']) {
        configureDateFormat({ ...settings, dateTime: { ...settings.dateTime, calendar } });
        expect(resolvedCalendar(getDateSettings())).toBe(calendar === 'system' ? 'buddhist' : calendar);
        expect(getDateSettings().calendar).toBe(calendar);
      }
    } finally {
      options.mockRestore();
    }
  });

  it('digits, calendar and clock follow the settings', () => {
    configureDateFormat({ dateTime: { digits: 'arab', calendar: 'islamic-umalqura', hourCycle: 'h12' } });
    expect(appLocale()).toBe('ar-EG-u-ca-islamic-umalqura-hc-h12-nu-arab');
    expect(arabicDate('2026-09-27')).toMatch(/[٠-٩]/);
    expect(arabicDate('2026-09-27')).toMatch(/هـ/);
    configureDateFormat({ dateTime: { dateStyle: 'numeric' } });
    expect(formatDay('2026-09-07').replace(/\u200f/g, '')).toBe('07/09/2026');
  });

  it('a plain day never moves, whatever the zone', () => {
    configureDateFormat(riyadhUnified);
    expect(arabicDate('2026-09-27')).toBe('27 سبتمبر 2026');
    expect(addDaysIso('2026-09-30', 2)).toBe('2026-10-02');
    expect(addDaysIso('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('ignores unknown values', () => {
    expect(sanitizeDateSettings({ digits: 'roman', timeBasis: 'moon', clockSeconds: 'yes', calendar: 'unlisted' })).toEqual(sanitizeDateSettings(null));
  });
});
