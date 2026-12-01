import type { EditorialTask } from '../types';
import type { CardKind, CardLink } from '../shared/productionCards';

export interface TaskPromotionDraft {
  sourceTaskId: string;
  title: string;
  brief?: string;
  dueAt?: string;
  priority?: 'NORMAL' | 'URGENT';
  kind?: CardKind;
  links?: CardLink[];
}

const pendingPromotions = new Map<string, TaskPromotionDraft>();

/** Builds a CardFormPage draft from an editorial task for 1-click promotion to a multi-step assignment. */
export function buildPromotionDraftFromTask(
  task: Pick<EditorialTask, 'id' | 'title' | 'description' | 'deliveryNote' | 'dueDate' | 'priority' | 'deliverables'>,
  preferredKind: CardKind = 'OPERATIONS',
): TaskPromotionDraft {
  const briefParts = [task.description?.trim(), task.deliveryNote?.trim()].filter(Boolean);
  const links: CardLink[] = (task.deliverables || [])
    .filter((d) => !!d.url)
    .map((d) => ({ label: d.name || d.url, url: d.url }));

  return {
    sourceTaskId: task.id,
    title: task.title,
    brief: briefParts.length > 0 ? briefParts.join('\n\n') : undefined,
    dueAt: task.dueDate,
    priority: task.priority === 'URGENT' || task.priority === 'CRITICAL' ? 'URGENT' : 'NORMAL',
    kind: preferredKind,
    links: links.length > 0 ? links : undefined,
  };
}

export function queueTaskPromotion(userId: string, draft: TaskPromotionDraft): void {
  if (!userId || !draft.sourceTaskId) return;
  pendingPromotions.set(userId, draft);
}

export function takeTaskPromotion(userId: string): TaskPromotionDraft | undefined {
  const draft = pendingPromotions.get(userId);
  pendingPromotions.delete(userId);
  return draft;
}
