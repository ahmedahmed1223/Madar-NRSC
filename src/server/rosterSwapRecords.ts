import type { NewsroomDatabase } from './db';
import type { RosterSwapRequest } from '../shared/rosterCenter';
export const ROSTER_SWAPS_KEY='roster:center:swaps:v1';
export function readRosterSwaps(db:NewsroomDatabase):RosterSwapRequest[]{
  return JSON.parse(db.getMeta(ROSTER_SWAPS_KEY)??'[]');
}
