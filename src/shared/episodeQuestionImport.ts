import type { EpisodeStatus } from '../types';

export type EpisodeQuestionImportSelection = { questions: string[]; segmentId?: string; guestId?: string };
export type EpisodeQuestionImportConfirmation = EpisodeQuestionImportSelection & { reviewId: string; baseV: number };
export type EpisodeQuestionImportPreview = {
  episodeId: string;
  scope: { dbId: string; userId: string };
  existingCount: number;
  segmentTitle?: string;
  guestName?: string;
  duplicateQuestions: string[];
  confirmation?: EpisodeQuestionImportConfirmation;
};
export type EpisodeQuestionImportResult = { episodeId: string; version: number; questionIds: string[] };


const editableQuestionStatuses = new Set<EpisodeStatus>([
  'PLANNING', 'IN_PREPARATION', 'PREPARING', 'READY', 'RECORDING', 'RECORDED', 'EDITING',
]);

export const canImportEpisodeQuestions = (status: EpisodeStatus) => editableQuestionStatuses.has(status);
