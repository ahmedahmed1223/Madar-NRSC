import { createHash } from 'node:crypto';
import { addDaysIso, stationTimeZone } from '../shared/dates';
import { CollectionName, SINGLETON_ID } from '../shared/collections';
import { buildAuthContext, type AuthContext } from './auth';
import { canRead } from './policy';
import { reviewRecipient } from './newsApproval';
import type { NewsroomDatabase } from './db';
import { DeptRequest, requestStatusName, requestTypeOf } from '../shared/production';
import { supportTrack } from '../shared/trackSupport';
import { departmentHead, departmentIdOf, departmentsOf, findDepartmentId } from '../shared/departments';
import { onDutyAt } from '../shared/roster';
import { stationWall } from '../shared/stationTime';
import { projectDatabaseRoster } from './rosterProjection';
import { commentLink, TeamComment } from '../shared/comments';
import { approvalStepName, nextApprovalStep, type ApprovalStep } from '../shared/bulletins';
import { evaluatePermission, type RoleDefinition } from '../shared/rbac';
import { localStamp, writeNotification } from './notifications';
import { wantsDelivery, type NotificationCategory, type NotificationPrefs } from '../shared/notifications';
import { resourceKindName, type Booking } from '../shared/planning';
import { stationGroupsOf, stationsOf } from '../shared/stations';
import type { CardNoticeContext } from './cards';
import { chatStickerLabel, isMessageThreadLink, messageEntryPath, parseChannel, type ChatMessage, type Conversation } from '../shared/chat';
import { moduleForLink } from '../shared/moduleAccess';
import { moduleAllowedForUser } from './moduleAccess';
import { taskAssigneeId } from '../shared/assignedWork';
import type { AppNotification } from '../types';
import { isStepOpen, stepStatusName, type ProductionCard } from '../shared/productionCards';
import { storyStatusName } from '../shared/bulletins';

function listData(db: NewsroomDatabase, collection: CollectionName): any[] {
  return db.listCollection(collection).map((r) => r.d);
}

export function suggestTaskResume(db: NewsroomDatabase, completedId: string, now: string) {
  for (const { d: task } of db.listCollection('tasks')) {
    if (task.deletedAt || task.status !== 'BLOCKED' || !Array.isArray(task.dependsOnTaskIds) ||
        !task.dependsOnTaskIds.includes(completedId)) continue;
    const userId = taskAssigneeId(task);
    const user = userId && db.getRow('users', userId)?.d;
    if (!user || user.deletedAt || user.isActive === false || !moduleAllowedForUser(db, 'tasks', userId)) continue;
    const auth = buildAuthContext(db, user, 'resume-suggestion');
    const lookup = (collection: CollectionName, id: string) => db.getRow(collection, id)?.d;
    if (!canRead(auth, 'tasks', task, lookup) || !task.dependsOnTaskIds.every((id: string) => {
      const source = lookup('tasks', id);
      return source && !source.deletedAt && ['COMPLETED', 'DONE'].includes(source.status) && canRead(auth, 'tasks', source, lookup);
    })) continue;
    // Reopening a prerequisite does not create another prompt for this same pause.
    const key = JSON.stringify([task.id, userId, task.statusHistory?.at(-1)?.at]);
    const id = 'resume-' + createHash('sha256').update(key).digest('hex');
    if (db.getRow('notifications', id, true)) continue;
    writeNotification(db, { userId, title: 'اقتراح استئناف العمل', message: 'اكتملت متطلبات المهمة · ' + task.title,
      linkUrl: '/tasks/' + task.id, category: 'assignment', inAppOnly: true }, { id, createdAt: now });
  }
}

export function notifyUser(
  db: NewsroomDatabase,
  userId: string,
  title: string,
  message: string,
  linkUrl: string,
  category: NotificationCategory = 'assignment',
  urgent = false,
  senderId?: string,
  action?: Pick<AppNotification, 'actionKind' | 'actionStepId'>
) {
  const module = moduleForLink(linkUrl);
  if (module && !moduleAllowedForUser(db, module, userId)) return;
  return writeNotification(db, { userId, title, message, linkUrl, category, urgent, type: 'TASK', senderId,
    actionKind: action?.actionKind, actionStepId: action?.actionStepId });
}

/** Preserve the original snapshot and actual receipt flags. Completing work is not reading a message. */
function resolveActions(db: NewsroomDatabase, link: string, done: (notice: AppNotification) => boolean, outcome: (notice: AppNotification) => string) {
  const resolvedAt = new Date().toISOString();
  for (const row of db.openActionNotices(link)) {
    if (done(row.d)) db.writeRow('notifications', row.id, { ...row.d, resolvedAt, resolution: outcome(row.d) }, row.p, null);
  }
}

export function resolveCardActions(db: NewsroomDatabase, card: ProductionCard) {
  const steps = new Map(card.steps.map(step => [step.id, step]));
  resolveActions(db, `/cards/${card.id}`, notice => {
    const step = steps.get(notice.actionStepId || '');
    if (card.status !== 'OPEN' || !step || !isStepOpen(step)) return true;
    if (notice.actionKind === 'card-review') return step.status !== 'IN_REVIEW' || step.reviewerId !== notice.userId;
    return step.status === 'IN_REVIEW' || (!!step.assigneeId && step.assigneeId !== notice.userId);
  }, notice => card.status !== 'OPEN' ? 'انتهى التكليف' : stepStatusName(steps.get(notice.actionStepId || '')?.status) || 'أزيلت المرحلة');
}

function storyLink(story: { bulletinId: string; id: string }) {
  return `/bulletins/${story.bulletinId}?story=${encodeURIComponent(story.id)}`;
}

export function resolveStoryActions(db: NewsroomDatabase, story: { bulletinId: string; id: string }, outcome = 'أزيلت القصة') {
  resolveActions(db, storyLink(story), () => true, () => outcome);
}

/** Colleagues as card notices need them: station, role, department and what they may do on cards. */
export function cardPeopleContext(db: NewsroomDatabase, settings: any): CardNoticeContext {
  const roles = listData(db, 'roles') as RoleDefinition[];
  const departments = departmentsOf(settings);
  const people = listData(db, 'users')
    .filter((u: any) => u && u.isActive !== false && !u.deletedAt)
    .map((u: any) => ({
      id: u.id,
      stationId: u.stationId,
      managedStationIds: u.managedStationIds,
      managedGroupIds: u.managedGroupIds,
      stationScopeIds: u.stationScopeIds,
      role: u.role,
      departmentId: findDepartmentId(u, departments),
      canManage: evaluatePermission(u, 'cards.manage', roles, departments),
      canWork: evaluatePermission(u, 'cards.work', roles, departments),
    }));
  return { people, stations: stationsOf(settings), groups: stationGroupsOf(settings) };
}

/** A deleted card leaves no unread notices behind: they point at nothing. */
export function settleCardNotifications(db: NewsroomDatabase, cardId: string): void {
  const link = `/cards/${cardId}`;
  for (const row of db.listCollection('notifications')) {
    if (row.d && row.d.linkUrl === link && !row.d.isRead && !row.d.resolvedAt) {
      const change = row.d.actionKind ? { resolvedAt: new Date().toISOString() } : { isRead: true };
      db.writeRow('notifications', row.id, { ...row.d, ...change }, row.p, null);
    }
  }
}

/** Who can give this sign-off (for notifications). */
function approversFor(db: NewsroomDatabase, step: ApprovalStep, bulletin: any): string[] {
  if (step.kind === 'USER') return step.userId ? [step.userId] : [];
  if (step.kind === 'BULLETIN_EDITOR' && bulletin.editorId) return [bulletin.editorId];
  const roles = listData(db, 'roles') as RoleDefinition[];
  return listData(db, 'users')
    .filter((u: any) => u.isActive !== false && !u.deletedAt)
    .filter((u: any) => (step.kind === 'ROLE' ? u.role === step.roleCode : evaluatePermission(u, 'bulletins.approve', roles, departmentsOf(db.getRow('settings', SINGLETON_ID)?.d))))
    .map((u: any) => u.id)
    .slice(0, 20);
}

/** Whoever gives the next sign-off hears when a story waits for them; the writer hears when it comes back. */
export function notifyBulletinStory(db: NewsroomDatabase, before: any, after: any, auth: AuthContext): void {
  const approvalsChanged = (after.approvals?.length || 0) !== (before?.approvals?.length || 0);
  if (before && (after.deletedAt || after.killed || before.bulletinId !== after.bulletinId ||
      before.status !== after.status || approvalsChanged)) resolveStoryActions(db, before,
        after.deletedAt || after.killed ? 'أُخرجت القصة من النشرة' : storyStatusName(after.status));
  if (after.deletedAt || after.killed) return;
  const bulletin = db.getRow('bulletins', String(after.bulletinId))?.d;
  if (!bulletin) return;
  const link = storyLink(after);
  if (after.status === 'READY' && (before?.status !== 'READY' || approvalsChanged || before.killed || before.deletedAt || before.bulletinId !== after.bulletinId)) {
    const next = nextApprovalStep(bulletin, after);
    if (next) {
      const progress = approvalsChanged && after.approvals?.length ? ` (اعتمدها ${auth.user.fullName}، بانتظارك الآن)` : '';
      for (const userId of approversFor(db, next, bulletin)) {
        if (userId === auth.user.id) continue;
        notifyUser(db, userId, `قصة بانتظار اعتمادك: ${after.slug}`, `${bulletin.title} — ${approvalStepName(next, bulletin)}${progress}`, link, 'bulletin', false, auth.user.id, { actionKind: 'story-review', actionStepId: next.id });
      }
    }
  }
  if (before?.status === after.status) return;
  if (after.status === 'DRAFT' && before?.status && after.writerId && after.writerId !== auth.user.id) {
    notifyUser(db, after.writerId, `أُعيدت قصة للتعديل: ${after.slug}`, `${bulletin.title}${after.returnNote ? ` — ${after.returnNote}` : ''}`, link, 'bulletin', false, auth.user.id, { actionKind: 'story-rework' });
  }
  if (after.status === 'APPROVED' && after.writerId && after.writerId !== auth.user.id) {
    notifyUser(db, after.writerId, `اعتُمدت قصتك: ${after.slug}`, bulletin.title, link, 'bulletin');
  }
}

/** People of a private conversation hear about a new message: once per conversation until they read it, and always when it is urgent. */
export function notifyMessage(db: NewsroomDatabase, message: ChatMessage): void {
  const departments = departmentsOf(db.getRow('settings', SINGLETON_ID)?.d);
  const channel = parseChannel(message.channel, departments);
  if (!channel) return;
  const privateChannel = channel.kind === 'dm' || channel.kind === 'group';
  const link = messageEntryPath(message.channel, message.id);
  if (!privateChannel) {
    for (const row of db.listCollection('notificationPrefs')) {
      const prefs = row.d as NotificationPrefs;
      if (prefs.userId === message.userId || (!wantsDelivery(prefs, 'channel-message', 'push') &&
          !wantsDelivery(prefs, 'channel-message', 'email'))) continue;
      const user = db.getRow('users', prefs.userId)?.d;
      const seen = db.getRow('chatReads', prefs.userId)?.d?.seen?.[message.channel];
      if (!user || user.isActive === false || user.deletedAt || seen === undefined ||
          !canRead(buildAuthContext(db, user, ''), 'messages', message)) continue;
      notifyUser(db, prefs.userId, `رسالة في قناة من ${message.userName}`,
        (message.text || chatStickerLabel(message.stickerId) || 'أرسل مرفقاً').slice(0, 200), link, 'channel-message', message.isUrgent === true, message.userId);
    }
    return;
  }
  if (!message.to) return;
  const waiting = new Set(listData(db, 'notifications').filter((n: any) => isMessageThreadLink(n.linkUrl, message.channel) && !n.isRead).map((n: any) => n.userId));
  const group = channel.kind === 'group' ? (db.getRow('conversations', channel.id)?.d as Conversation | undefined)?.name : undefined;
  const body = message.text || chatStickerLabel(message.stickerId) || (message.attachments?.length ? `أرسل ${message.attachments.length === 1 ? 'ملفاً' : 'ملفات'}: ${message.attachments.map((a) => a.name).join('، ')}` : '');
  for (const userId of message.to) {
    if (userId === message.userId || (waiting.has(userId) && !message.isUrgent)) continue;
    notifyUser(db, userId, group ? `${group}: ${message.userName}` : `رسالة من ${message.userName}`, body.slice(0, 200), link, 'message', message.isUrgent === true, message.userId);
  }
}

/** Mentioned colleagues, and the story's author or task/card participants, hear about a new comment. */
export function notifyComment(db: NewsroomDatabase, c: TeamComment, auth: AuthContext): void {
  const recipients = new Map<string, string>();
  c.mentions.forEach((id) => recipients.set(id, `${c.authorName} أشار إليك`));

  let aclCollection: 'tasks' | 'productionCards' | 'news' | null = null;
  let aclTarget: any = null;

  if (c.target.kind === 'news') {
    const parent = db.getRow('news', c.target.id)?.d;
    const authorId = parent?.authorId;
    if (c.fieldUpdate) {
      if (!parent || parent.deletedAt) return;
      aclCollection = 'news';
      aclTarget = parent;
      const editor = parent.deskAssignment?.userId ?? parent.deskReceipt?.userId;
      if (editor) recipients.set(editor, 'تحديث ميداني من ' + c.authorName);
    }
    if (authorId && !recipients.has(authorId)) recipients.set(authorId, `تعليق جديد من ${c.authorName} على خبرك`);
  } else if (c.target.kind === 'task') {
    const task = db.getRow('tasks', c.target.id)?.d;
    if (!task || task.deletedAt) return;
    aclCollection = 'tasks';
    aclTarget = task;
    const assigneeId = taskAssigneeId(task);
    if (assigneeId && !recipients.has(assigneeId)) recipients.set(assigneeId, `تعليق جديد من ${c.authorName} على المهمة`);
    if (task.creatorId && !recipients.has(task.creatorId)) recipients.set(task.creatorId, `تعليق جديد من ${c.authorName} على المهمة`);
  } else if (c.target.kind === 'card') {
    const card = db.getRow('productionCards', c.target.id)?.d;
    if (!card || card.deletedAt) return;
    aclCollection = 'productionCards';
    aclTarget = card;
    if (card.ownerId && !recipients.has(card.ownerId)) recipients.set(card.ownerId, `تعليق جديد من ${c.authorName} على التكليف`);
  }

  recipients.delete(auth.user.id);
  const lookup = (col: CollectionName, id: string) => db.getRow(col, id)?.d;
  const linkUrl = commentLink(c.target);

  for (const [userId, title] of recipients) {
    if (aclCollection && aclTarget) {
      const user = db.getRow('users', userId)?.d;
      if (!user || user.isActive === false || user.deletedAt) continue;
      const recipientAuth = buildAuthContext(db, user, 'comment-notice');
      if (!canRead(recipientAuth, aclCollection, aclTarget, lookup)) continue;
    }
    writeNotification(db, { userId, title, message: `«${c.target.title}»: ${c.text.slice(0, 140)}`, linkUrl, category: 'mention', type: 'SYSTEM' });
  }
}

/** Tells the right people about a request: the target department's on-duty staff, or the requester. */
export function notifyRequest(db: NewsroomDatabase, before: any, after: DeptRequest, auth: AuthContext): void {
  const settings = db.getRow('settings', SINGLETON_ID)?.d;
  const departments = departmentsOf(settings);
  const type = requestTypeOf(after.type);
  const recipients = new Set<string>();
  const allowed = new Map<string, boolean>();
  const mayNotify = (id: string) => {
    if (!allowed.has(id)) {
      const user = db.getRow('users', id)?.d;
      allowed.set(id, !!user && id !== auth.user.id && user.isActive !== false && !user.deletedAt &&
        canRead(buildAuthContext(db, user, 'request-notice'), 'requests', after, (collection, key) => db.getRow(collection, key)?.d));
    }
    return allowed.get(id);
  };
  let title = '';
  const revisionTitle = before && after.storyCopy && before.storyCopy?.revision !== after.storyCopy.revision
    ? 'نسخة نص محدّثة رقم ' + after.storyCopy.revision + ' لطلب ' + type?.name : '';
  const recipient = after.assigneeId || after.addressedToId;
  if (revisionTitle && recipient) {
    recipients.add(recipient);
    title = revisionTitle;
  } else if (!before && after.addressedToId) {
    recipients.add(after.addressedToId);
    title = `${after.priority === 'URGENT' ? 'عاجل — ' : ''}تكليف ${type?.name || ''} باسمك`;
  } else if (before && before.addressedToId !== after.addressedToId && after.addressedToId) {
    recipients.add(after.addressedToId);
    recipients.add(after.requesterId);
    title = `أُعيد توجيه الطلب إلى ${after.addressedToName}`;
  } else if (!before || revisionTitle) {
    const atDestination = (id: string) => { const member = db.getRow('users', id)?.d; return !after.stationId || !member?.stationId || member.stationId === after.stationId; };
    const now = Date.now();
    const zone = stationTimeZone(settings?.defaultTimezone) || 'UTC';
    const today = stationWall(now, zone).date;
    const users = listData(db, 'users');
    const roster = projectDatabaseRoster(db, addDaysIso(today, -1), today, users);
    // A stale shift for a disabled or ineligible user must not silence the whole desk.
    const onDuty = onDutyAt(roster, now, after.departmentId, zone).map(entry => entry.userId).filter(id => atDestination(id) && mayNotify(id));
    const members = users.filter((u: any) => u.isActive !== false && departmentIdOf(u, departments) === after.departmentId && atDestination(u.id))
      .map((u: any) => u.id);
    (onDuty.length ? onDuty : members).forEach((id) => recipients.add(id));
    // The head of the department (or of the department above it) always hears about new requests.
    const head = departmentHead(after.departmentId, departments);
    if (head && db.getRow('users', head)?.d?.isActive !== false) recipients.add(head);
    title = revisionTitle || `${after.priority === 'URGENT' ? 'عاجل — ' : ''}طلب ${type?.name || ''} جديد`;
  } else if (before.status !== after.status) {
    recipients.add(after.requesterId);
    if ((after.status === 'CANCELLED' || (before.status === 'DONE' && after.status === 'ACCEPTED')) && after.assigneeId) recipients.add(after.assigneeId);
    title = `طلب ${type?.name || ''}: ${requestStatusName(after.status)}`;
  } else if (after.storyCopy && after.storyCopy.acknowledgedRevision !== before.storyCopy?.acknowledgedRevision) {
    recipients.add(after.requesterId);
    title = 'أكّد المنفّذ استلام نسخة النص رقم ' + after.storyCopy.revision;
  } else if (after.reviewAccepted && !before.reviewAccepted) {
    if (after.assigneeId) recipients.add(after.assigneeId);
    title = 'قُبل تسليم الطلب';
  } else if ((before.proposedDueAt || null) !== (after.proposedDueAt || null)) {
    if (after.proposedDueAt) {
      recipients.add(after.requesterId);
      title = 'اقتراح موعد بديل لتسليم الطلب';
    } else if (before.proposedById) {
      recipients.add(before.proposedById);
      title = after.dueAt === before.proposedDueAt ? 'اعتُمد الموعد البديل للطلب' : 'أُغلق اقتراح الموعد البديل';
    }
  } else {
    return;
  }
  recipients.delete(auth.user.id);
  for (const userId of recipients) {
    if (!mayNotify(userId)) continue;
    writeNotification(db, {
      userId,
      title,
      message: `${after.title} — ${after.requesterName}${after.link?.title ? ` (${after.link.title})` : ''}`,
      linkUrl: `/requests/${encodeURIComponent(after.id)}`,
      senderId: auth.user.id,
      category: after.addressedToId && !before ? 'assignment' : 'request',
      urgent: after.priority === 'URGENT',
      type: 'TASK',
    });
  }
}

/** The writer hears when an editor sends a story back, approves, publishes or rejects it. */
export function notifyNewsWorkflow(db: NewsroomDatabase, before: any, after: any, auth: AuthContext): void {
  // A quality pass reaches the approvers: the story is ready for their decision.
  const passes = (logs: any[] | undefined) => (logs || []).filter((l: any) => l?.action === 'QUALITY_PASSED').length;
  if (before && passes(after.workflowLogs) > passes(before.workflowLogs) && after.status === 'UNDER_REVIEW') {
    const roles = auth.roles;
    for (const row of db.listCollection('users')) {
      const u = row.d;
      if (!u || u.id === auth.user.id || u.isActive === false || u.deletedAt || !evaluatePermission(u, 'news.approve', roles, departmentsOf(db.getRow('settings', SINGLETON_ID)?.d))) continue;
      if (!reviewRecipient(db, u, after)?.can('news.approve')) continue;
      writeNotification(db, {
        userId: u.id,
        title: `اجتاز التدقيق وينتظر الاعتماد — ${auth.user.fullName}`,
        message: `«${after.title}»`,
        linkUrl: `/news/${after.id}`,
        category: 'news',
      });
    }
  }
  const correction = after.revisionFollowup;
  if (correction && before?.revisionFollowup && before.revisionFollowup.at === correction.at) {
    const completed = correction.completedAt && !before.revisionFollowup.completedAt;
    const received = correction.receivedAt && !before.revisionFollowup.receivedAt;
    if ((completed || received) && correction.requestedById !== auth.user.id &&
        reviewRecipient(db, db.getRow('users', correction.requestedById)?.d, after)) {
      writeNotification(db, { userId: correction.requestedById, category: 'news',
        title: (completed ? 'أُنجز التصحيح وأُعيد الخبر للمراجعة' : 'استُلم طلب التصحيح') + ' — ' + auth.user.fullName,
        message: after.title, linkUrl: '/news/' + encodeURIComponent(after.id) });
    }
  }
  const recipientId = after.status === 'NEEDS_REVISION' && correction ? correction.userId : after.authorId;
  if (!before || before.status === after.status || !recipientId || recipientId === auth.user.id ||
      !reviewRecipient(db, db.getRow('users', recipientId)?.d, after)) return;
  const note = [...(after.workflowLogs || [])].reverse().find((l: any) => l.toStatus === after.status)?.comment;
  const titles: Record<string, string> = {
    NEEDS_REVISION: 'أُعيد خبرك للتعديل',
    APPROVED: before.status === 'SCHEDULED' ? 'أُلغيت جدولة خبرك' : 'اعتُمد خبرك',
    PUBLISHED: 'نُشر خبرك',
    SCHEDULED: 'جُدول نشر خبرك',
    REJECTED: 'رُفض خبرك',
  };
  const title = titles[after.status];
  if (!title) return;
  writeNotification(db, {
    userId: recipientId,
    title: `${title} — ${auth.user.fullName}`,
    message: `«${after.title}»${note ? `: ${String(note).slice(0, 200)}` : ''}`,
    linkUrl: `/news/${after.id}`,
    category: 'news',
    type: after.status === 'NEEDS_REVISION' || after.status === 'REJECTED' ? 'NEWS_REJECTED' : 'NEWS_APPROVED',
  });
}

/** Newly assigned colleagues hear about a diary entry; everyone assigned hears when its time moves. */
export function notifyDiary(db: NewsroomDatabase, before: any, after: any, auth: AuthContext): void {
  const prev = new Set<string>(before?.assigneeIds || []);
  const moved = before && (before.date !== after.date || before.startTime !== after.startTime);
  for (const userId of after.assigneeIds || []) {
    if (userId === auth.user.id) continue;
    const isNew = !prev.has(userId);
    if (!isNew && !moved) continue;
    writeNotification(db, {
      userId,
      title: isNew ? `تكليف بتغطية: ${after.title}` : `تغيّر موعد: ${after.title}`,
      message: `${after.date}${after.startTime ? ` ${after.startTime}` : ''}${after.location ? ` — ${after.location}` : ''} (${auth.user.fullName})`,
      linkUrl: `/diary/${after.id}`,
      category: 'diary',
      urgent: after.priority === 'HIGH',
    });
  }
}

/** The person using a booked resource hears about it (unless they booked it themselves). */
export function notifyBooking(db: NewsroomDatabase, before: any, after: Booking, auth: AuthContext): void {
  const who = after.assigneeId;
  if (!who || who === auth.user.id) return;
  const changed = !before || before.assigneeId !== who || before.start !== after.start || before.end !== after.end || before.status !== after.status;
  if (!changed) return;
  const resource = db.getRow('resources', after.resourceId)?.d;
  if (resource?.stationId) {
    const recipient = db.getRow('users', who)?.d;
    if (!recipient || recipient.isActive === false || recipient.deletedAt ||
        !canRead(buildAuthContext(db, recipient, 'booking-notice'), 'bookings', after, (c, id) => db.getRow(c, id)?.d)) return;
  }
  const when = `${localStamp(after.start)}–${localStamp(after.end, false)}`;
  writeNotification(db, {
    userId: who,
    title: after.status === 'CANCELLED' ? `أُلغي حجز: ${resource?.name || ''}` : `${before ? 'تعديل حجز' : 'حجز باسمك'}: ${resource?.name || resourceKindName(resource?.kind)}`,
    message: `${after.title} — ${when} (${auth.user.fullName})`,
    linkUrl: `/bookings/${after.id}`,
    category: 'booking',
  });
}
