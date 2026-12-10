import { assistantSourceInstant } from './assistantSourceTime';
import { handoverDate } from './shiftHandovers';

export interface CoverageNewsDate {
  value: string;
  precision: 'day' | 'instant';
}

export function recordedNewsDate(value: unknown): CoverageNewsDate | undefined {
  if (handoverDate(value)) return { value, precision: 'day' };
  const instant = assistantSourceInstant(value);
  if (instant) return { value: instant, precision: 'instant' };
}

/** An RSS item without a usable publication time may store its retrieval time in both fields. */
export function recordedWireDates(wire: { publishedAt?: unknown; fetchedAt?: unknown; manual?: unknown }) {
  const recorded = recordedNewsDate(wire.publishedAt);
  const retrievedAt = recordedNewsDate(wire.fetchedAt);
  const dateKind = wire.manual === true ? 'observed' : 'published';
  const date = dateKind === 'published' && recorded?.value === retrievedAt?.value ? undefined : recorded;
  return { date, dateKind, retrievedAt } as const;
}
