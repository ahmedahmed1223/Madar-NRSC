import React from 'react';
import { Link2, Lock } from 'lucide-react';
import { canOpenWorkTarget, RELATED_ENTITY_LABELS, relatedTaskPath } from '../../services/taskBoard';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import type { EditorialTask, User } from '../../types';

/** Where a task came from: a link to the source record when the colleague may open it, otherwise a read-only badge. */
export const RelatedWorkChip: React.FC<{
  task: EditorialTask;
  currentUser: User;
  bulletinOfStory: (storyId: string) => string | undefined;
  onOpenLink?: (path: string) => void;
}> = ({ task, currentUser, bulletinOfStory, onOpenLink }) => {
if (!task.relatedEntityId || !task.relatedEntityType || task.relatedEntityType === 'GENERAL') return null;
const snap = task.contextSnapshot;
const kind = RELATED_ENTITY_LABELS[snap?.kind || task.relatedEntityType] || 'سجل';
const title = snap?.title || task.relatedEntityTitle || 'بلا عنوان';
const text = `${kind}: ${title}`;
const path = relatedTaskPath(task, bulletinOfStory);
const targetTime = snap?.targetAt && Number.isFinite(Date.parse(snap.targetAt))
  ? new Date(snap.targetAt).toLocaleString(appLocale(), { ...zoneOptions(), dateStyle: 'short', timeStyle: 'short' })
  : snap?.targetAt;
if (!path || !onOpenLink || !canOpenWorkTarget(currentUser, path)) {
  return (
    <div data-testid="work-context-badge" className="max-w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-2xs text-slate-700 space-y-0.5">
      <div className="flex flex-wrap items-center gap-1 font-semibold">
        <Lock className="w-3 h-3 shrink-0 text-slate-500" aria-hidden="true" />
        <span className="truncate">{text}</span>
        {snap?.subtitle && <span className="text-slate-500">· {snap.subtitle}</span>}
        {targetTime && <span className="text-slate-500 tabular-nums">· {targetTime}</span>}
      </div>
      {snap?.excerpt && <p className="text-slate-600 line-clamp-2 font-normal">{snap.excerpt}</p>}
    </div>
  );
}
return (
  <button
    type="button"
    onClick={() => onOpenLink(path)}
    title={`فتح ${text}`}
    className="inline-flex items-center gap-1 max-w-full min-h-8 px-2 py-1 rounded-lg bg-blue-50 text-blue-700 hover:bg-blue-100 text-2xs font-semibold focus-visible:ring-2 focus-visible:ring-blue-500"
  >
    <Link2 className="w-3 h-3 shrink-0" aria-hidden="true" />
    <span className="truncate">{text}</span>
  </button>
);
};
