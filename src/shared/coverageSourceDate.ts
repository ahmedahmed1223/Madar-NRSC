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
