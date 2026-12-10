export interface EpisodeTimingMediaReference {
  assetId: string;
  assetV: number;
}

export type EpisodeTimingMediaProposal = EpisodeTimingMediaReference & {
  source: 'MEDIA_DURATION';
  seconds: number;
  assetTitle: string;
};

export interface EpisodeTimingReview {
  episodeId: string;
  scope: { userId: string; dbId: string };
  baseV: number;
  lockV: number;
  slotMinutes?: number;
  rows: Array<{
    segmentId: string;
    title: string;
    durationSeconds: number | null;
    proposal?: { seconds: number; source: 'SCRIPT_READING' | 'REPORT_TARGET' } | EpisodeTimingMediaProposal;
  }>;
}
