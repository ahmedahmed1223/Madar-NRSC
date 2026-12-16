import { stationWall } from './stationTime';

type ScheduledProgrammeEpisode = {
  id: string;
  programId: string;
  status: string;
  broadcastDate?: string;
  startTime?: string;
  deletedAt?: string | null;
};

const inactive = new Set(['CANCELLED', 'ARCHIVED', 'BROADCASTED', 'ON_AIR']);

export function upcomingProgrammeEpisodes<Episode extends ScheduledProgrammeEpisode>(episodes: readonly Episode[], now: number, stationZone?: string): Episode[] {
  const wall = stationWall(now, stationZone);
  const nowKey = `${wall.date}T${wall.clock}`;
  const upcoming: { episode: Episode; slot: string }[] = [];
  for (const episode of episodes) {
    if (episode.deletedAt || inactive.has(episode.status) || !episode.broadcastDate || !episode.startTime) continue;
    const date = new Date(`${episode.broadcastDate}T00:00:00Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== episode.broadcastDate) continue;
    const clock = episode.startTime.padStart(5, '0');
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(clock)) continue;
    const slot = `${episode.broadcastDate}T${clock}:00`;
    if (slot < nowKey) continue;
    upcoming.push({ episode, slot });
  }
  return upcoming.sort((a, b) => a.slot.localeCompare(b.slot) || a.episode.id.localeCompare(b.episode.id)).map(item => item.episode);
}

export function nextProgrammeEpisodes<Episode extends ScheduledProgrammeEpisode>(episodes: readonly Episode[], now: number, stationZone?: string): Map<string, Episode> {
  const next = new Map<string, Episode>();
  for (const episode of upcomingProgrammeEpisodes(episodes, now, stationZone)) {
    if (!next.has(episode.programId)) next.set(episode.programId, episode);
  }
  return next;
}
