import type { MediaProject, MediaProjectClip } from '../../shared/mediaProjects';

export type MontageDraft = Omit<MediaProject, 'updatedAt'> & { shared?: {
  binding: string; revision: string; description: string; editable: boolean; lockedReason?: string;
} };
export type MergeField = 'title' | 'description' | 'clips';
export type MergeChoices = Partial<Record<MergeField, 'local' | 'latest'>>;

const order = (clips: MediaProjectClip[]) => JSON.stringify(clips.map(clip => clip.mediaId));
const range = (clip: MediaProjectClip) => JSON.stringify([clip.startMs, clip.endMs]);
const cuts = (clips: MediaProjectClip[]) => JSON.stringify(clips.map(clip => [clip.mediaId, range(clip)]));

// Mashhad may regenerate clip IDs. An editable project permits each material once.
// Keep each cut atomic so separate edits to its endpoints cannot invert a range.
function combineCuts(base: MediaProjectClip[], local: MediaProjectClip[], latest: MediaProjectClip[]) {
  if (order(base) !== order(local) || order(base) !== order(latest)) return;
  const merged = [];
  for (const [i, remote] of latest.entries()) {
    const ours = local[i];
    if (range(ours) === range(base[i]) || range(ours) === range(remote)) merged.push(remote);
    else if (range(remote) === range(base[i])) merged.push({ ...remote, startMs: ours.startMs, endMs: ours.endMs });
    else return;
  }
  return merged;
}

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
  const clips = combineCuts(base.clips, local.clips, latest.clips) ??
    pick('clips', base.clips, local.clips, latest.clips, cuts);
  return { conflicts, resolved: conflicts.every(key => !!choices[key]),
    draft: { ...latest, title, shared: { ...latest.shared, description }, clips } };
}
