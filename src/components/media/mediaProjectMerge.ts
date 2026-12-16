import type { MediaProject, MediaProjectClip } from '../../shared/mediaProjects';

export type MontageDraft = Omit<MediaProject, 'updatedAt'> & { shared?: {
  binding: string; revision: string; description: string; editable: boolean; lockedReason?: string;
} };
export type MergeField = 'title' | 'description' | 'clips' | 'order' | `cut:${string}`;
export type MergeChoices = Partial<Record<MergeField, 'local' | 'latest'>>;

const order = (clips: MediaProjectClip[]) => JSON.stringify(clips.map(clip => clip.mediaId));
const range = (clip: MediaProjectClip) => JSON.stringify([clip.startMs, clip.endMs]);
const cuts = (clips: MediaProjectClip[]) => JSON.stringify(clips.map(clip => [clip.mediaId, range(clip)]));

// Mashhad may regenerate clip IDs. An editable project permits each material once.
// Keep each cut atomic so separate edits to its endpoints cannot invert a range.
const indexed = (clips: MediaProjectClip[]) => new Map(clips.map(clip => [clip.mediaId, clip]));

export function reviewMontage(base: MontageDraft, local: MontageDraft, latest: MontageDraft, choices: MergeChoices) {
  if (!base.shared || !local.shared || !latest.shared?.editable || base.shared.revision !== local.shared.revision) return;
  for (const draft of [base, local, latest]) {
    if (draft.id !== latest.id || draft.shared?.binding !== latest.shared.binding ||
      draft.clips.some(c => c.source !== 'archive' || c.binding !== latest.shared?.binding) ||
      new Set(draft.clips.map(c => c.mediaId)).size !== draft.clips.length) return;
  }
  const conflicts: MergeField[] = [];
  function pick<T>(key: MergeField, original: T, ours: T, remote: T, compare: (value: T) => string) {
    if (compare(ours) === compare(original) || compare(ours) === compare(remote)) return remote;
    if (compare(remote) === compare(original)) return ours;
    conflicts.push(key);
    return choices[key] === 'local' ? ours : remote;
  }
  const title = pick('title', base.title, local.title, latest.title, String);
  const description = pick('description', base.shared.description, local.shared.description, latest.shared.description, String);
  const original = indexed(base.clips);
  const ours = indexed(local.clips);
  const theirs = indexed(latest.clips);
  const sameSet = original.size === ours.size && original.size === theirs.size &&
    base.clips.every(c => ours.has(c.mediaId) && theirs.has(c.mediaId));
  const clips = sameSet ? pick('order', base.clips, local.clips, latest.clips, order).map(({ mediaId }) => {
    const remote = theirs.get(mediaId)!;
    const cut = pick(`cut:${mediaId}`, original.get(mediaId)!, ours.get(mediaId)!, remote, range);
    return { ...remote, startMs: cut.startMs, endMs: cut.endMs };
  }) : pick('clips', base.clips, local.clips, latest.clips, cuts);
  return { conflicts, resolved: conflicts.every(key => !!choices[key]),
    draft: { ...latest, title, shared: { ...latest.shared, description }, clips } };
}
