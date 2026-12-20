export const IDEA_BANK_DOMAINS = ['news', 'programmes'] as const;
export const IDEA_BANK_ENTRY_LIMIT = 100;

export type IdeaBankDomain = (typeof IDEA_BANK_DOMAINS)[number];
export type IdeaVisibility = 'private' | 'team';
export type IdeaStatus = 'candidate' | 'accepted' | 'rejected' | 'deferred';

export interface IdeaText {
  title: string;
  angle: string;
  reason: string;
  knowledge?: import('./editorialKnowledge').EditorialKnowledge;
}

export interface IdeaBankScope {
  userId: string;
  dbId: string;
  stationId: string | null;
  departmentId: string | null;
}

export interface EditorialIdea extends IdeaText {
  id: string;
  domain: IdeaBankDomain;
  version: number;
  ownerId: string;
  visibility: IdeaVisibility;
  status: IdeaStatus;
  createdAt: string;
  updatedAt: string;
  team?: { stationId: string; departmentId: string };
  decision?: { by: string; at: string };
  source?: { wireId: string; path: string; title: string; name: string; version: number; reviewedVersion: number };
  converted: boolean;
  draft?: { id: string; path: string };
  canEdit: boolean;
  canShare: boolean;
  canUnshare: boolean;
  canDecide: boolean;
  canConvert: boolean;
}

export type IdeaBankList = { scope: IdeaBankScope; canCreate: boolean; ideas: EditorialIdea[] };
export type IdeaBankRead = { scope: IdeaBankScope; idea: EditorialIdea };
export type IdeaBankWrite = { idea: EditorialIdea };

export interface ProgrammeIdeaTarget {
  programId: string;
  programVersion: number;
  seasonNumber: number;
  episodeNumber: number;
}

type IdeaVersion = { scope: IdeaBankScope; ideaId: string; version: number };
export type IdeaBankAction =
  | ({ action: 'create'; scope: IdeaBankScope; requestId: string; source?: { wireId: string; version: number } } & IdeaText)
  | ({ action: 'edit'; sourceVersion?: number } & IdeaVersion & IdeaText)
  | ({ action: 'visibility'; visibility: IdeaVisibility } & IdeaVersion)
  | ({ action: 'decide'; decision: 'accept' | 'reject' | 'defer' } & IdeaVersion)
  | ({ action: 'convert'; confirmed?: true; programme?: ProgrammeIdeaTarget } & IdeaVersion);
export function relatedIdea(left: string, right: string) {
  const words = (text: string) => new Set(text.toLowerCase().replace(/[أإآ]/g, 'ا').match(/[\p{L}\p{N}]+/gu) || []);
  const a = words(left);
  const b = words(right);
  return !!a.size && [...a].filter(w => b.has(w)).length >= Math.max(a.size, b.size) * 0.6;
}
export function ideaDue(at: string | undefined, now = Date.now()) {
  return !!at && Date.parse(at) + 86400000 <= now;
}
