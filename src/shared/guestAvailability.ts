import type { Guest } from '../types';
import { stationWall } from './stationTime';

/** Daily local availability, including a window spanning midnight. Missing hours are unknown. */
export function availableGuest(guest: Pick<Guest, 'languages' | 'timeZone' | 'availableFrom' | 'availableUntil'>, language: string, instant?: number) {
  if (language && !String(guest.languages || '').split(/[,،;]/).some(entry => entry.trim().toLowerCase() === language.trim().toLowerCase())) return false;
  if (instant === undefined) return true;
  const { timeZone, availableFrom, availableUntil } = guest;
  if (!Number.isFinite(instant) || !timeZone || !availableFrom || !availableUntil) return false;
  try {
    const clock = stationWall(instant, timeZone).clock.slice(0, 5);
    return availableFrom < availableUntil ? availableFrom <= clock && clock < availableUntil
      : availableFrom > availableUntil && (availableFrom <= clock || clock < availableUntil);
  } catch { return false; }
}
