import { ENTITY_ID_PATTERN } from './collections';
import type { AppNotification } from '../types';

type Notice = Pick<AppNotification, 'linkUrl' | 'type' | 'urgent' | 'actionKind'>;

/** The inbox's stored copy is not proof that the recipient can still read the task. */
export function taskNoticeSnapshot(notice: Notice) {
  let screen: string | undefined;
  try {
    const path = /^\/([^/?#]+)(?:[/?#]|$)/.exec(notice.linkUrl || '');
    screen = path ? decodeURIComponent(path[1]).toLowerCase() : undefined;
  } catch { /* Malformed assignment targets receive the generic presentation. */ }
  const taskNotice = screen === 'tasks' ||
    (!screen && (notice.type === 'TASK' || notice.type === 'TASK_ASSIGNED'));
  return taskNotice ? {
    title: notice.actionKind === 'task-completed' ? 'تم اعتماد إنجاز مهمتك' : notice.urgent ? 'إشعار مهمة عاجل' : 'إشعار مهمة',
    message: 'تُعرض تفاصيل المهمة بعد التحقق من صلاحية الاطلاع.',
  } : undefined;
}

/** Narrow, exact resource route: not the list, another collection, or an ambiguous path. */
export function taskNoticeTarget(path: string | null) {
  const match = path && /^\/tasks\/([^/?#]+)$/.exec(path);
  if (!match) return null;
  try {
    const id = decodeURIComponent(match[1]);
    return id !== '.' && id !== '..' && ENTITY_ID_PATTERN.test(id) ? id : null;
  } catch { return null; }
}
