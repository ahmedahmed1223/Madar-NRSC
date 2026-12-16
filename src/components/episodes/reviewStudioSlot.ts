import { promptDialog } from '../../services/dialogs';
import { studioConflictsFor, suggestedStudioStart, type SchedulableEpisode } from '../../shared/schedule';
import type { Episode, User } from '../../types';

export async function reviewStudioSlot(candidate: SchedulableEpisode, all: SchedulableEpisode[], user: User): Promise<Episode['studioOverride'] | null> {
  const clashes = studioConflictsFor(candidate, all);
  if (!clashes.length) return undefined;
  const alternative = suggestedStudioStart(candidate, all);
  const reason = await promptDialog({
    message: 'تنبيه تعارض استوديو: الموعد يتداخل مع ' + clashes.map(c => `«${c.title}» (${c.startTime}–${c.endTime})`).join('، ')
      + (alternative ? `\nموعد بديل مقترح: ${alternative.date} · ${alternative.startTime}. ألغِ للعودة إلى تعديل الموعد.` : ''),
    label: 'سبب الاحتفاظ بالموعد المتعارض', required: true, confirmLabel: 'حفظ رغم التعارض',
  });
  if (!reason?.trim()) return null;
  return { reason: reason.trim(), userId: user.id, userName: user.fullName, at: new Date().toISOString(),
    date: candidate.broadcastDate || '', startTime: candidate.startTime || '', studioName: candidate.studioName || '' };
}
