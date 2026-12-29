import { assignedWorkOnly } from './assignedWork';
import { episodeAiReviewPending, type AiReviewFields } from './aiHumanReview';
import { nextApprovalStep, PRESENTER_NOTE_MAX, type Bulletin, type BulletinStory } from './bulletins';
import type { Episode } from '../types';

export type ReaderVisibility = AiReviewFields & {
  stationId?: string; ownerStationId?: string; deletedAt?: string | null;
  hidden?: boolean; notApproved?: boolean; killed?: boolean; floated?: boolean;
};

export function prompterAccess(can: (key: string) => boolean, enabled: (module: 'bulletins' | 'programmes') => boolean,
  kind?: 'bulletin' | 'episode') {
  if (assignedWorkOnly(can) || !can('rundown.view')) return false;
  const presenter = can('rundown.presenter_teleprompter');
  return (kind !== 'episode' && enabled('bulletins') && (presenter || can('bulletins.manage') || can('bulletins.approve'))) ||
    (kind !== 'bulletin' && enabled('programmes') && (presenter || can('episodes.edit') || can('rundown.edit')));
}

export const stationMatches = (data: ReaderVisibility, station?: string) =>
  (!data.stationId || data.stationId === station) && (!data.ownerStationId || data.ownerStationId === station);

export function visible(data: ReaderVisibility, station?: string) {
  return stationMatches(data, station) && !data.deletedAt && !data.hidden && !data.killed && !data.floated;
}

export const reviewed = (data: ReaderVisibility) => !data.notApproved && (!data.aiAssisted || !!data.aiReview);

// An unfinished direction stays private through the end of the paragraph copy.
export function narration(text: string) {
  let clean = text;
  if (text.includes('[')) {
    clean = '';
    let depth = 0;
    for (const ch of text) {
      if (ch === '[') {
        if (!depth) clean += ' ';
        depth++;
      } else if (depth && ch === ']') depth--;
      else if (!depth) clean += ch;
    }
  }
  return clean.replace(/[^\S\n]+/gu, ' ').replace(/ *\n */g, '\n').trim();
}

// Only a deliberately authored cue may travel with approved narration.
// Never derive it from a director comment, private notes or bracketed script.
export function presenterCue(value: unknown) {
  if (typeof value !== 'string' || value.length > PRESENTER_NOTE_MAX ||
    /[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value)) return {};
  const presenterNote = narration(value).replace(/\s+/gu, ' ');
  return presenterNote ? { presenterNote } : {};
}

export function approvedStory(b: Bulletin, s: BulletinStory) {
  // Before multi-step approvals, signed copies had no approvals array.
  const signed = s.approvals == null ? !b.approvalSteps?.length :
    Array.isArray(s.approvals) && !nextApprovalStep(b, s);
  return s.status === 'APPROVED' && !!s.approvedById && !!s.approvedAt && signed && reviewed(s);
}

export function approvedEpisode(ep: Episode) {
  return ['READY_FOR_BROADCAST', 'ON_AIR'].includes(ep.status) && !episodeAiReviewPending(ep);
}
