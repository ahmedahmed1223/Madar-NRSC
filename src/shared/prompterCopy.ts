import { assignedWorkOnly } from './assignedWork';
import { episodeAiReviewPending, type AiReviewFields } from './aiHumanReview';
import { nextApprovalStep, type Bulletin, type BulletinStory } from './bulletins';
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

export function approvedStory(b: Bulletin, s: BulletinStory) {
  // Before multi-step approvals, signed copies had no approvals array.
  const signed = s.approvals == null ? !b.approvalSteps?.length :
    Array.isArray(s.approvals) && !nextApprovalStep(b, s);
  return s.status === 'APPROVED' && !!s.approvedById && !!s.approvedAt && signed && reviewed(s);
}

export function approvedEpisode(ep: Episode) {
  return ['READY_FOR_BROADCAST', 'ON_AIR'].includes(ep.status) && !episodeAiReviewPending(ep);
}
