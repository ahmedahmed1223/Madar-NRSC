import { ENTITY_ID_PATTERN } from '../shared/collections';

type Scope = { userId: string; dbId: string };
type Wire = {
  success?: boolean;
  scope?: Scope;
  rows?: { c?: string; id?: string; deleted?: boolean; d?: Record<string, unknown> }[];
};
export type EpisodeResumeSummary = { title: string; programName?: string; broadcastDate?: string; status?: string };
const validId = (id: unknown): id is string => typeof id === 'string' && id !== '.' && id !== '..' && ENTITY_ID_PATTERN.test(id);

export function episodeResumeKey(userId: string, dbId: string | null, stationId?: string): string | null {
  return userId && dbId ? 'madar:episodes:resume:v1:' + JSON.stringify([userId, dbId, stationId ?? null]) : null;
}
export function readSavedEpisode(key: string | null): string | null {
  try {
    const id = key ? localStorage.getItem(key) : null;
    return validId(id) ? id : null;
  } catch { return null; }
}
export function saveEpisodeReference(key: string | null, id: string | null): boolean {
  if (!key || (id !== null && !validId(id))) return false;
  try {
    if (id === null) localStorage.removeItem(key);
    else localStorage.setItem(key, id);
    return true;
  } catch { return false; }
}

export function scopedEpisodeSummary(wire: Wire | null, scope: Scope, id: string): EpisodeResumeSummary | null {
  if (!validId(id) || !wire?.success || wire.scope?.userId !== scope.userId || wire.scope.dbId !== scope.dbId ||
      !Array.isArray(wire.rows) || wire.rows.length !== 1) return null;
  const [row] = wire.rows;
  const record = row?.d;
  if (row?.c !== 'episodes' || row.id !== id || row.deleted || record?.id !== id || record.deletedAt ||
      typeof record.title !== 'string' || !record.title.trim()) return null;
  const { title, programName, broadcastDate, status } = record;
  return { title, ...(typeof programName === 'string' ? { programName } : {}),
    ...(typeof broadcastDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(broadcastDate) ? { broadcastDate } : {}),
    ...(typeof status === 'string' ? { status } : {}) };
}
