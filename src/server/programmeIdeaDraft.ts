import type { IdeaText, ProgrammeIdeaTarget } from '../shared/editorialIdeaBank';
import { newId } from '../shared/ids';
import type { Episode, Program } from '../types';
import type { AuthContext } from './auth';
import { BusinessWriteError } from './postgres/businessCommands';
import type { SyncService } from './sync';

type DraftSeed = { stationId: string | null; idea: IdeaText; programme: ProgrammeIdeaTarget; program: Program };

/** Creates an unscheduled episode through the same writer and policy as the episodes screen. */
export function createProgrammeIdeaDraft({ sync, auth, ip }: { sync: SyncService; auth: AuthContext; ip?: string }, seed: DraftSeed) {
  const { stationId, programme, program, idea } = seed;
  const id = newId('ep');
  const now = new Date().toISOString();
  const durationMinutes = Number.isInteger(program.durationMinutes) && program.durationMinutes >= 1 && program.durationMinutes <= 480
    ? program.durationMinutes : 0;
  const episode: Episode = {
    id, stationId: stationId ?? undefined, programId: program.id, programName: program.name,
    seasonNumber: programme.seasonNumber, episodeNumber: programme.episodeNumber, title: idea.title,
    description: [idea.angle, 'سبب اختيار الفكرة: ' + idea.reason].join('\n'),
    brief: { idea: idea.title, angle: idea.angle },
    status: 'PLANNING', recordingDate: '', broadcastDate: '', startTime: '', endTime: '', durationMinutes, studioName: '',
    introScript: '', topics: [], guests: [], questions: [], rundown: [], linkedNewsIds: [], attachments: [],
    createdAt: now, updatedAt: now,
  };
  const result = sync.apply(auth, [{ c: 'episodes', id, op: 'upsert', d: episode }], ip, false)[0];
  if (result.ok === false) throw new BusinessWriteError(result.code === 'FORBIDDEN' ? 403 : 409, result.message);
  return { draftId: id, createdAt: now, programme };
}
