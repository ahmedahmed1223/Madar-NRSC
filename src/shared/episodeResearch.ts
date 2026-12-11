import type { CoverageNewsDate } from './coverageSourceDate';

export const EPISODE_RESEARCH_REFERENCE_LIMIT = 12;
export const EPISODE_RESEARCH_TOPIC_LIMIT = 12;

export type EpisodeResearchSource =
  | { kind: 'wire'; id: string; title: string; path: string; name: string; date?: CoverageNewsDate;
    dateKind: 'published' | 'observed'; retrievedAt?: CoverageNewsDate }
  | { kind: 'catalog'; name: string };

export interface EpisodeResearchArticle {
  id: string;
  title: string;
  path: string;
  eventDate?: CoverageNewsDate;
  publicationDate?: CoverageNewsDate;
  source?: EpisodeResearchSource;
}

export interface EpisodeResearchEpisode {
  id: string;
  title: string;
  path: string;
  broadcastDate: CoverageNewsDate;
}

export type EpisodeResearchGap =
  | { kind: 'missing-brief' | 'no-visible-news' }
  | { kind: 'missing-event-date' | 'missing-publication-date' | 'missing-source-record'; articleIds: string[] }
  | { kind: 'topic-without-visible-news'; topicIds: string[] };

export interface EpisodeResearch {
  scope: { userId: string; dbId: string };
  episode: { id: string; title: string; path: string; version: number; brief?: { idea?: string; angle?: string } };
  topics: { id: string; title: string; articleIds: string[] }[];
  articles: EpisodeResearchArticle[];
  previousEpisodes: EpisodeResearchEpisode[];
  episodeHistoryUnavailable?: boolean;
  gaps: EpisodeResearchGap[];
  newsAccess: boolean;
  archive: 'separate-rights-check';
}
