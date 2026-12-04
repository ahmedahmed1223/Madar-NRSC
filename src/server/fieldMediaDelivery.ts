import { taskAssigneeId } from '../shared/assignedWork';
import { buildAuthContext, type AuthContext } from './auth';
import type { SyncMutationContext } from './syncMutation';
import { notifyUser } from './syncNotifications';
import type { EditorialTask, MediaAsset, NewsItem, User } from '../types';

type Context = Pick<SyncMutationContext, 'db' | 'visible'>;

export function fieldMediaTarget(context: Context, auth: AuthContext, media: MediaAsset) {
  const id = media.relatedEntityId;
  const collection = media.relatedEntityType === 'NEWS' ? 'news' : media.relatedEntityType === 'TASK' ? 'tasks' : undefined;
  if (typeof id !== 'string' || !collection) return undefined;
  const row = context.db.getRow(collection, id);
  if (!row?.d || row.deleted || row.d.deletedAt || !context.visible(auth, row)) return undefined;
  return { collection, row };
}

export function notifyFieldMedia(context: Context, sender: AuthContext, media: MediaAsset) {
  const target = fieldMediaTarget(context, sender, media);
  if (!target) return;
  const work = target.row.d;
  const story = work as NewsItem;
  const task = work as EditorialTask;
  const recipients = new Set<string | undefined>(target.collection === 'news'
    ? [story.authorId, story.editorId, story.reviewClaim?.userId]
    : [task.creatorId ?? task.createdById, taskAssigneeId(task)]);
  const mediaRow = context.db.getRow('media', media.id);
  if (!mediaRow) return;
  for (const userId of recipients) {
    if (!userId || userId === sender.user.id) continue;
    const user = context.db.getRow('users', userId)?.d as User | undefined;
    if (!user || user.isActive === false || user.deletedAt) continue;
    const recipient = buildAuthContext(context.db, user, 'field-media-recipient');
    if (!context.visible(recipient, target.row) || !context.visible(recipient, mediaRow)) continue;
    notifyUser(context.db, userId, 'وصل ملف من الرفع الميداني', (media.title ?? media.fileName) + ' · ' + work.title,
      '/media/' + media.id, 'assignment', false, sender.user.id);
  }
}
