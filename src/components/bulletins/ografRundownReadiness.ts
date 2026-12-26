import { approvalStepName, byRank, nextApprovalStep, type Bulletin, type BulletinStory } from '../../shared/bulletins';
import { ografTimingError, type OgrafInstance } from '../../shared/ografInstances';
import { sameApprovedOgrafReference } from '../../shared/ografStory';
import type { fetchControlRundown } from '../../services/ografControlDownloads';

export type RundownGraphics = Pick<BulletinStory, 'approvedOgraf' | 'approvedOgrafUsage' | 'ografInstances'>;
export type RundownCue = Omit<OgrafInstance, 'hidden' | 'layer'> & { hidden?: boolean; layer?: number };

export function storyCues(source: RundownGraphics): RundownCue[] {
  const { approvedOgraf, approvedOgrafUsage: usage, ografInstances = [] } = source;
  if (!approvedOgraf) return ografInstances;
  return [{ id: 'primary', reference: approvedOgraf, values: usage?.values ?? [],
    ...(usage?.mode === 'timed' && { startMs: usage.inMs, durationMs: usage.outMs - usage.inMs }) }, ...ografInstances];
}

// Mirrors the editorial part of verifiedRundown. Package and media checks stay on the server.
export function storyGraphicsStatus(bulletin: Bulletin, story: BulletinStory) {
  if (story.deletedAt || (story.bulletinId && story.bulletinId !== bulletin.id)) {
    return { state: 'excluded', reason: 'القصة غير متاحة في النشرة' } as const;
  }
  if (story.killed || story.floated) {
    return { state: 'excluded', reason: story.killed ? 'القصة مستبعدة' : 'القصة عائمة' } as const;
  }
  if (story.status === 'DRAFT') return { state: 'pending', reason: 'القصة مسوّدة' } as const;
  const step = nextApprovalStep(bulletin, story);
  if (step) return { state: 'pending', reason: 'بانتظار اعتماد ' + approvalStepName(step, bulletin) } as const;
  if (story.status !== 'APPROVED' || !story.approvedAt || !story.approvedById) {
    return { state: 'pending', reason: 'لم يكتمل توثيق اعتماد القصة' } as const;
  }
  return { state: 'eligible', reason: '' } as const;
}

export function selectOgrafStories(bulletin: Bulletin, stories: BulletinStory[]) {
  return stories.filter(story => (story.approvedOgraf || story.ografInstances?.some(item => !item.hidden)) &&
    storyGraphicsStatus(bulletin, story).state === 'eligible').sort(byRank);
}

// Never silently remove an approved story to make a conflicting rundown exportable.
export function rundownTimingIssue(approved: BulletinStory[]) {
  for (const story of approved) {
    const timing = ografTimingError(story.ografInstances ?? [], story.clipSeconds || story.manualSeconds,
      story.approvedOgraf ? story.approvedOgrafUsage : null);
    if (timing) return 'راجع توقيت قصة «' + (story.slug || story.id) + '». ' + timing;
  }
}

export function rundownBreakdown(bulletin: Bulletin, stories: BulletinStory[]) {
  const counts = { eligible: 0, pending: 0, excluded: 0, hidden: 0 };
  const omissions: { story: BulletinStory; reason: string; cues: RundownCue[] }[] = [];
  for (const story of stories) {
    if (story.deletedAt || (story.bulletinId && story.bulletinId !== bulletin.id)) continue;
    const cues = storyCues(story);
    if (!cues.length) continue;
    const { state, reason } = storyGraphicsStatus(bulletin, story);
    const omitted = cues.filter(cue => {
      counts[cue.hidden ? 'hidden' : state]++;
      return cue.hidden || state !== 'eligible';
    });
    if (omitted.length) omissions.push({ story, reason, cues: omitted });
  }
  return { counts, omissions };
}

// A matching story version alone cannot establish that individual cues are in the expected order.
export function checkedPreview(data: Awaited<ReturnType<typeof fetchControlRundown>>, approved: BulletinStory[]) {
  const stale = 'تغيّر ترتيب الجرافيك أو محتواه. حدّث النشرة ثم أعد التحقق.';
  if (!/^[a-f0-9]{64}$/.test(data.snapshot) || data.rundown.length !== approved.length) throw new Error(stale);
  return data.rundown.map((row, i) => {
    const story = approved[i];
    const expected = storyCues(story).filter(cue => !cue.hidden);
    if (row.storyId !== story.id || !Array.isArray(row.cues) || row.cues.length !== expected.length) throw new Error(stale);
    const cues = row.cues.map((raw, index) => {
      const cue = raw as RundownCue;
      const local = expected[index];
      if (!cue || cue.id !== local.id || cue.hidden != null || cue.layer !== local.layer ||
          !sameApprovedOgrafReference(cue.reference, local.reference) ||
          cue.startMs !== local.startMs || cue.durationMs !== local.durationMs ||
          !Array.isArray(cue.values) || cue.values.length !== local.values.length ||
          cue.values.some((value, j) => value?.key !== local.values[j].key || value.text !== local.values[j].text)) {
        throw new Error(stale);
      }
      return cue;
    });
    return { storyId: story.id, slug: typeof row.slug === 'string' ? row.slug : story.slug, cues };
  });
}
