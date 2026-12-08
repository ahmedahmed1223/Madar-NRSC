import { describe, expect, it } from 'vitest';
import { bookingsOnDay } from '../../src/shared/planning';
import type { Booking } from '../../src/shared/planning';
import { bookingDaySlots, bookingDayWindow, compareBookingStarts } from '../../src/shared/bookingDay';

const booking = (id: string, start: string, end: string): Booking => ({
  id, start, end, status: 'CONFIRMED', resourceId: 'studio-fixture', title: id, createdAt: start, updatedAt: start,
});

describe('resource calendar follows its explicit time basis', () => {
  it('includes both days of an overnight booking but excludes an exact end at the next station midnight', () => {
    const zone = 'Asia/Gaza';
    const overnight = booking('spans-midnight', '2030-01-02T23:30:00+02:00', '2030-01-03T00:30:00+02:00');
    const endsAtMidnight = booking('ends-at-midnight', '2030-01-02T23:15:00+02:00', '2030-01-03T00:00:00+02:00');
    expect(bookingDayWindow('2030-01-03', zone)).toEqual({ start: Date.parse('2030-01-02T22:00:00Z'), end: Date.parse('2030-01-03T22:00:00Z') });
    expect(bookingsOnDay([overnight, endsAtMidnight], '2030-01-02', zone).map(b => b.id)).toEqual(['spans-midnight', 'ends-at-midnight']);
    expect(bookingsOnDay([overnight, endsAtMidnight], '2030-01-03', zone).map(b => b.id)).toEqual(['spans-midnight']);
    expect(bookingsOnDay([overnight], '2030-01-03', 'America/Los_Angeles')).toEqual([]);
  });

  it('orders mixed offset strings by their instants, not their hour text', () => {
    const first = booking('first', '2030-01-02T10:00:00+03:00', '2030-01-02T10:30:00+03:00');
    const next = booking('later', '2030-01-02T08:30:00Z', '2030-01-02T09:30:00Z');
    expect([next, first].sort(compareBookingStarts).map(b => b.id)).toEqual(['first', 'later']);
  });

  it('starts at the first actual local minute when a zone skips midnight', () => {
    const zone = 'America/Sao_Paulo';
    const window = bookingDayWindow('2018-11-04', zone);
    expect(new Date(window.start).toISOString()).toBe('2018-11-04T03:00:00.000Z');
    const slots = bookingDaySlots(window, zone);
    expect(slots[0]?.clock).toBe('01:00');
    expect(slots).toHaveLength(23);
  });

  it('renders actual 23/25-hour windows and distinguishes both copies of a repeated local hour', () => {
    const zone = 'America/New_York';
    const spring = bookingDaySlots(bookingDayWindow('2030-03-10', zone), zone);
    const fall = bookingDaySlots(bookingDayWindow('2030-11-03', zone), zone);
    expect(spring).toHaveLength(23);
    expect(spring.some(slot => slot.clock === '02:00')).toBe(false);
    expect(fall).toHaveLength(25);
    expect(fall.filter(slot => slot.clock === '01:00').map(({ start, offset }) =>
      [new Date(start).toISOString(), offset])).toEqual([
      ['2030-11-03T05:00:00.000Z', 'UTC−04:00'],
      ['2030-11-03T06:00:00.000Z', 'UTC−05:00'],
    ]);
  });
});
