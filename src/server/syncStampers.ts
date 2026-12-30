import { approvedOgrafRevisionChanged } from '../shared/ografStory';
import { storyTimelineChanged } from '../shared/newsMediaTimeline';
import { supportTrack } from '../shared/trackSupport';
import {
  CollectionName,
  EDIT_LOCK_TTL_MS,
} from '../shared/collections';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { requestTypeOf, storyCopyOnTransition } from '../shared/production';
import { DEFAULT_DEPARTMENTS, departmentIdOf, type Department } from '../shared/departments';
import type { Station } from '../shared/stations';
import { resolveRequestDesk } from '../shared/requestDestinations';
import {
  approvalStepsOf,
  canActOnStep,
  isApprover,
  nextApprovalStep,
  storyContentChanged,
  storyDeliveryTextChanged,
  type StoryApproval,
} from '../shared/bulletins';
import { localStamp } from './notifications';
import { canReadMessage, canonicalMessageChannel, parseChannel, splitMessageFocus, type ChatMessage, type Conversation } from '../shared/chat';
import { presenterReading } from '../shared/presenterTiming';
import { cardKindName } from '../shared/productionCards';
import type { WorkContextSnapshot } from '../shared/workContext';
import { canRead } from './policy';

const EXCERPT_LIMIT = 280;

function plainExcerpt(raw: unknown, max = EXCERPT_LIMIT): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const cleaned = raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return undefined;
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max - 1).trimEnd()}…`;
}

function combineDateAndTime(date: unknown, time: unknown): string | undefined {
  if (typeof date !== 'string' || !date) return undefined;
  if (date.includes('T')) return date;
  if (typeof time === 'string' && /^\d{2}:\d{2}/.test(time) && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return `${date}T${time.length === 5 ? `${time}:00` : time}`;
  }
  return date;
}

function buildContextSnapshot(db: NewsroomDatabase, kind: string, targetId: string, auth: AuthContext, fallbackTitle?: string): WorkContextSnapshot | undefined {
  if (!targetId) return undefined;
  const lookup = (collection: CollectionName, id: string) => db.getRow(collection, id)?.d;
  const readableRow = (collection: CollectionName, id: string) => {
    const row = db.getRow(collection, id)?.d;
    if (!row || row.deletedAt || !canRead(auth, collection, row, lookup)) return undefined;
    return row;
  };
  switch (kind) {
    case 'NEWS': {
      const row = readableRow('news', targetId);
      if (!row) return undefined;
      return {
        kind: 'NEWS',
        id: targetId,
        title: String(row.title || row.shortTitle || 'خبر'),
        subtitle: [row.categoryName, row.locationName].filter(Boolean).join(' · ') || undefined,
        targetAt: row.scheduledDate || row.publishDate || row.eventDate || undefined,
        excerpt: plainExcerpt(row.summary || row.content),
      };
    }
    case 'EPISODE': {
      const row = readableRow('episodes', targetId);
      if (!row) return undefined;
      return {
        kind: 'EPISODE',
        id: targetId,
        title: String(row.title || 'حلقة'),
        subtitle: [row.programName, row.studioName].filter(Boolean).join(' · ') || undefined,
        targetAt: combineDateAndTime(row.broadcastDate, row.startTime),
        excerpt: plainExcerpt(row.description || row.introScript),
      };
    }
    case 'PROGRAM': {
      const row = readableRow('programs', targetId);
      if (!row) return undefined;
      return {
        kind: 'PROGRAM',
        id: targetId,
        title: String(row.name || 'برنامج'),
        subtitle: [row.typeName, row.studioName].filter(Boolean).join(' · ') || undefined,
        excerpt: plainExcerpt(row.description),
      };
    }
    case 'BULLETIN': {
      const row = readableRow('bulletins', targetId);
      if (!row) return undefined;
      return {
        kind: 'BULLETIN',
        id: targetId,
        title: String(row.title || 'نشرة'),
        subtitle: [row.date, row.startTime, row.studioName].filter(Boolean).join(' · ') || undefined,
        targetAt: combineDateAndTime(row.date, row.startTime),
        excerpt: plainExcerpt(row.notes),
      };
    }
    case 'BULLETIN_STORY': {
      const row = readableRow('bulletinStories', targetId);
      if (!row) return undefined;
      const bul = row.bulletinId ? db.getRow('bulletins', String(row.bulletinId))?.d : undefined;
      return {
        kind: 'BULLETIN_STORY',
        id: targetId,
        title: String(row.slug || 'قصة في نشرة'),
        subtitle: bul ? [bul.title, bul.date, bul.startTime].filter(Boolean).join(' · ') || undefined : undefined,
        targetAt: bul ? combineDateAndTime(bul.date, bul.startTime) : undefined,
        excerpt: plainExcerpt(row.script || row.directorNotes),
      };
    }
    case 'DIARY': {
      const row = readableRow('diary', targetId);
      if (!row) return undefined;
      return {
        kind: 'DIARY',
        id: targetId,
        title: String(row.title || 'حدث تغطية'),
        subtitle: [row.location, row.date, row.startTime].filter(Boolean).join(' · ') || undefined,
        targetAt: combineDateAndTime(row.date, row.startTime),
        excerpt: plainExcerpt(row.notes),
      };
    }
    case 'BOOKING': {
      const row = readableRow('bookings', targetId);
      if (!row) return undefined;
      const resource = row.resourceId ? db.getRow('resources', String(row.resourceId))?.d : undefined;
      return {
        kind: 'BOOKING',
        id: targetId,
        title: String(row.title || 'حجز مورد'),
        subtitle: [resource?.name, resource?.location].filter(Boolean).join(' · ') || undefined,
        targetAt: row.start || undefined,
        excerpt: plainExcerpt(row.notes),
      };
    }
    case 'REQUEST': {
      const row = readableRow('requests', targetId);
      if (!row) return undefined;
      return {
        kind: 'REQUEST',
        id: targetId,
        title: String(row.title || 'طلب قسم'),
        subtitle: [requestTypeOf(row.type)?.name, row.requesterName].filter(Boolean).join(' · ') || undefined,
        targetAt: row.dueAt || undefined,
        excerpt: plainExcerpt(row.details),
      };
    }
    case 'CARD': {
      const row = readableRow('productionCards', targetId);
      if (!row) return undefined;
      return {
        kind: 'CARD',
        id: targetId,
        title: String(row.title || 'تكليف'),
        subtitle: [cardKindName(row.kind, db.getRow('settings', 'singleton')?.d?.cardKinds), row.ownerName].filter(Boolean).join(' · ') || undefined,
        targetAt: row.dueAt || row.airAt || undefined,
        excerpt: plainExcerpt(row.brief),
      };
    }
    case 'MESSAGE': {
      const parsed = splitMessageFocus(targetId);
      const msgId = parsed.messageId || targetId;
      const row = readableRow('messages', msgId);
      if (!row || row.removedAt || !canReadMessage(row, auth.user.id)) return undefined;
      return {
        kind: 'MESSAGE',
        id: targetId,
        title: String(fallbackTitle || row.userName || 'رسالة'),
        subtitle: row.userName ? String(row.userName) : undefined,
        targetAt: row.timestamp || undefined,
        excerpt: plainExcerpt(row.text),
      };
    }
    default:
      return undefined;
  }
}

export function stampTaskContextSnapshot(db: NewsroomDatabase, before: any, after: any, auth: AuthContext) {
  const { contextSnapshot: _clientForged, ...rest } = after;
  const kind = after.relatedEntityType;
  const targetId = typeof after.relatedEntityId === 'string' ? after.relatedEntityId : '';
  if (!kind || kind === 'GENERAL' || !targetId) return rest;
  const fresh = buildContextSnapshot(db, kind, targetId, auth, after.relatedEntityTitle);
  const unchangedLink = before?.relatedEntityType === kind && before?.relatedEntityId === targetId;
  const snapshot = fresh ?? (unchangedLink ? before?.contextSnapshot : undefined);
  return snapshot ? { ...rest, relatedEntityTitle: fresh?.title || rest.relatedEntityTitle, contextSnapshot: snapshot } : rest;
}

export function stampCardContextSnapshot(db: NewsroomDatabase, before: any, after: any, auth: AuthContext) {
  const { contextSnapshot: _clientForged, ...rest } = after;
  const target = after.target;
  if (!target?.kind || typeof target.id !== 'string' || !target.id) return rest;
  const kindMap: Record<string, string> = { news: 'NEWS', episode: 'EPISODE', bulletin: 'BULLETIN' };
  const mappedKind = kindMap[target.kind];
  if (!mappedKind) return rest;
  const fresh = buildContextSnapshot(db, mappedKind, target.id, auth);
  const unchangedLink = before?.target?.kind === target.kind && before?.target?.id === target.id;
  const snapshot = fresh ?? (unchangedLink ? before?.contextSnapshot : undefined);
  return snapshot ? { ...rest, contextSnapshot: snapshot } : rest;
}

/** Thrown inside a write transaction to reject one op (the transaction rolls back). */
export class SyncReject extends Error {
  constructor(public code: 'FORBIDDEN' | 'INVALID', message: string) {
    super(message);
  }
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Requester, department, history and assignee of a request are decided by the server. */
export function stampRequest(before: any, after: any, auth: AuthContext, departments: readonly Department[] = DEFAULT_DEPARTMENTS, stations: readonly Station[] = []) {
  const now = new Date().toISOString();
  const by = { byId: auth.user.id, byName: auth.user.fullName, at: now };
  if (!before) {
    const type = requestTypeOf(after.type);
    const stationId = after.stationId || auth.user.stationId;
    const { assigneeId: _a, assigneeName: _n, resultMediaId: _r, proposedById: _proposer, proposedDueAt: _proposal, ...rest } = after;
    return {
      ...rest,
      status: 'OPEN',
      reviewAccepted: false, reviewedAt: undefined, reviewedById: undefined, reviewNote: undefined,
      priority: after.priority === 'URGENT' ? 'URGENT' : 'NORMAL',
      departmentId: type ? resolveRequestDesk(type, stationId, departments, stations, after.departmentId) : after.departmentId,
      stationId,
      requesterId: auth.user.id,
      requesterName: auth.user.fullName,
      requesterDepartmentId: departmentIdOf(auth.user, departments),
      createdAt: now,
      updatedAt: now,
      history: [{ status: 'OPEN', ...by }],
    };
  }
  const next: any = {
    ...after,
    requesterId: before.requesterId,
    requesterName: before.requesterName,
    requesterDepartmentId: before.requesterDepartmentId,
    departmentId: before.departmentId,
    createdAt: before.createdAt,
    updatedAt: now,
    history: before.history || [],
    assigneeId: before.assigneeId,
    assigneeName: before.assigneeName,
    addressedToId: before.addressedToId,
    addressedToName: before.addressedToName,
    proposedById: before.proposedById,
  };
  if (before.storyCopy && Number.isSafeInteger(after.storyCopy?.revision)) {
    next.storyCopy = storyCopyOnTransition(before, after);
    const revision = next.storyCopy.revision;
    if (revision !== before.storyCopy.revision) {
      next.history = [...next.history, { status: after.status, ...by, note: 'أرسل نسخة النص رقم ' + revision }];
    } else if (before.status === after.status && next.storyCopy.acknowledgedRevision !== before.storyCopy.acknowledgedRevision) {
      next.history = [...next.history, { status: after.status, ...by, note: 'أكّد استلام نسخة النص رقم ' + revision }];
    }
  }
  next.reviewAccepted = after.status === 'DONE' ? after.reviewAccepted === true : false;
  next.reviewedAt = before.reviewedAt; next.reviewedById = before.reviewedById;
  const priorRounds = next.history.reduce((max: number, record: { reviewRound?: number }) => Math.max(max, record.reviewRound || 0), before.status === 'DONE' ? 1 : 0);
  if (next.reviewAccepted && !before.reviewAccepted) {
    next.reviewedAt = now; next.reviewedById = auth.user.id;
    next.history = [...next.history, { status: after.status, ...by, note: after.reviewNote?.trim() || 'قُبل التسليم',
      reviewRound: Math.max(1, priorRounds), mediaId: before.resultMediaId }];
  }
  if (after.status !== 'DONE') { next.reviewedAt = undefined; next.reviewedById = undefined; }
  if (!supportTrack(after.type) && after.addressedToId !== before.addressedToId) {
    next.addressedToId = after.addressedToId || undefined;
    next.addressedToName = undefined;
    next.assigneeId = undefined; next.assigneeName = undefined;
    next.history = [...next.history, { status: after.status, ...by, note: 'أُعيد توجيه الطلب', redirectedFromId: before.addressedToId }];
  }
  if (after.proposedDueAt !== before.proposedDueAt) {
    next.proposedById = after.proposedDueAt ? auth.user.id : undefined;
    const note = after.proposedDueAt ? `اقتُرح موعد بديل: ${localStamp(after.proposedDueAt)}` : after.dueAt !== before.dueAt ? 'اعتُمد الموعد البديل' : 'رُفض الموعد البديل';
    next.history = [...next.history, { status: after.status, ...by, note }];
  }
  if (['DONE', 'REJECTED', 'CANCELLED'].includes(after.status) || (after.dueAt !== before.dueAt && after.proposedDueAt)) {
    next.proposedDueAt = undefined;
    next.proposedById = undefined;
  }
  if (after.status !== before.status) {
    const delivered = after.status === 'DONE';
    const returned = before.status === 'DONE' && after.status === 'ACCEPTED';
    const cue = returned && typeof after.reviewNote === 'string' && /^\[(\d{1,6})\]/.exec(after.reviewNote);
    next.history = [...next.history, { status: after.status, ...by, note: after.status === 'REJECTED' ? after.resolution : before.status === 'DONE' ? after.reviewNote : undefined,
      ...((delivered || returned) && { reviewRound: delivered ? priorRounds + 1 : priorRounds, mediaId: delivered ? after.resultMediaId : before.resultMediaId }),
      ...(cue && { atSeconds: Number(cue[1]) }) }];
    if (after.status === 'ACCEPTED' && before.status === 'OPEN') {
      next.assigneeId = auth.user.id;
      next.assigneeName = auth.user.fullName;
    }
    if (after.status === 'OPEN') {
      next.assigneeId = undefined;
      next.assigneeName = undefined;
    }
    if ((after.status === 'DONE' || after.status === 'REJECTED') && !next.assigneeId) {
      next.assigneeId = auth.user.id;
      next.assigneeName = auth.user.fullName;
    }
  }
  return next;
}

/** Live timings use server time so every screen counts down from the same moment. */
export function stampOnAir(before: any, after: any, auth: AuthContext, episode: any) {
  const now = new Date().toISOString();
  const startEntry = (segmentId: string) => {
    const segment = (episode?.rundown || []).find((s: any) => s.id === segmentId);
    return { segmentId, title: segment?.title || '', startedAt: now, operatorName: auth.user.fullName,
      reading: presenterReading(segment, episode?.presenterName) };
  };
  const base = {
    id: after.id,
    episodeId: after.episodeId,
    episodeTitle: episode?.title || '',
    programName: episode?.programName || '',
    status: after.status,
    currentSegmentId: after.currentSegmentId,
    operatorId: auth.user.id,
    operatorName: auth.user.fullName,
    ...(before?.correctionRequests?.length ? { correctionRequests: before.correctionRequests } : {}),
  };
  const starting = !before || (before.status === 'ENDED' && after.status === 'LIVE');
  if (starting) {
    return { ...base, startedAt: now, segmentStartedAt: now, log: [startEntry(after.currentSegmentId)] };
  }
  const log = [...(before.log || [])];
  const closeLast = () => {
    if (log.length && !log[log.length - 1].endedAt) log[log.length - 1] = { ...log[log.length - 1], endedAt: now };
  };
  let segmentStartedAt = before.segmentStartedAt;
  if (before.status === 'LIVE' && after.status === 'LIVE' && after.currentSegmentId !== before.currentSegmentId) {
    closeLast();
    log.push(startEntry(after.currentSegmentId));
    segmentStartedAt = now;
  }
  let endedAt = before.endedAt;
  if (before.status === 'LIVE' && after.status === 'ENDED') {
    closeLast();
    endedAt = now;
  }
  return { ...base, startedAt: before.startedAt, segmentStartedAt, endedAt, log };
}

/**
 * Server-owned story fields: the writer, and the approval. Editing the copy of an approved
 * story sends it back for approval unless the approver made the edit.
 */
export function stampBulletinStory(before: any, after: any, auth: AuthContext, bulletin: any) {
  const now = new Date().toISOString();
  const actor = { id: auth.user.id, canApprove: auth.can('bulletins.approve'), canEdit: auth.can('bulletins.edit'), role: auth.user.role };
  const steps = approvalStepsOf(bulletin);
  // Sign-offs are the server's record: the client never sets them directly.
  let approvals: StoryApproval[] = [...(before?.approvals || [])].filter((a: StoryApproval) => steps.some((s) => s.id === a.stepId));
  let status: string = before ? after.status : after.status === 'APPROVED' ? 'DRAFT' : after.status || 'DRAFT';

  // Presenter notes, montage copy, approved graphics and rough cuts require fresh review for all editors.
  if (storyDeliveryTextChanged(before, after) || storyTimelineChanged(before, after) || approvedOgrafRevisionChanged(before, after) || (before && (before.newsUpdatedAt !== after.newsUpdatedAt ||
      (after.aiAssisted && (!before.aiAssisted || before.newsId !== after.newsId)) ||
      (storyContentChanged(before, after) && (after.aiAssisted || !isApprover(bulletin, actor, before)))))) {
    approvals = [];
    if (status === 'APPROVED') status = 'READY';
  }
  if (status === 'DRAFT' || (before?.status === 'APPROVED' && status === 'READY')) approvals = [];

  // Editing an editorial flag alone must never sign a newly added approval step.
  const flagChange = before?.editorialFlagId !== after.editorialFlagId;
  if (status === 'APPROVED' && (before?.status !== 'APPROVED' || (!flagChange && nextApprovalStep(bulletin, { approvals })))) {
    const next = nextApprovalStep(bulletin, { approvals });
    if (next && canActOnStep(next, bulletin, actor)) {
      approvals = [...approvals, { stepId: next.id, byId: auth.user.id, byName: auth.user.fullName, at: now }];
      // More sign-offs to come: the story waits (ready) for the next approver.
      if (nextApprovalStep(bulletin, { approvals })) status = 'READY';
    }
    // Otherwise it stays «APPROVED» here so the policy refuses it, naming the pending step.
  }

  const next: any = {
    ...after,
    status,
    approvals,
    writerId: before?.writerId ?? auth.user.id,
    writerName: before?.writerName ?? auth.user.fullName,
    createdAt: before?.createdAt ?? now,
    updatedAt: now,
    approvedById: before?.approvedById,
    approvedByName: before?.approvedByName,
    approvedAt: before?.approvedAt,
  };
  if (status === 'APPROVED' && before?.status !== 'APPROVED') {
    next.approvedById = auth.user.id;
    next.approvedByName = auth.user.fullName;
    next.approvedAt = now;
  }
  if (status !== 'APPROVED') {
    next.approvedById = undefined;
    next.approvedByName = undefined;
    next.approvedAt = undefined;
  }
  // Review metadata belongs to the decision. A writer may withdraw their own copy
  // without a review, but may not rewrite the reviewer's instructions when editing.
  const selfRewrite = before?.status === 'READY' && before.writerId === auth.user.id &&
    storyContentChanged(before, after) && !after.returnNote;
  const returned = before && before.status !== 'DRAFT' && status === 'DRAFT' && !after.deletedAt && !selfRewrite &&
    (before.writerId !== auth.user.id || isApprover(bulletin, actor));
  const note = typeof after.returnNote === 'string' ? after.returnNote.trim() : '';
  if (returned && (!note || note.length > 2000)) throw new SyncReject('INVALID', 'اكتب سبب إعادة القصة للتعديل في ٢٠٠٠ حرف على الأكثر');
  const previousReturn = status === 'DRAFT' && before?.status === 'DRAFT' ? before : undefined;
  next.returnNote = returned || (!before && status === 'DRAFT' && note && note.length <= 2000) ? note : previousReturn?.returnNote;
  next.returnedById = returned ? auth.user.id : previousReturn?.returnedById;
  next.returnedByName = returned ? auth.user.fullName : previousReturn?.returnedByName;
  next.returnedAt = returned ? now : previousReturn?.returnedAt;
  next.remoteGuest = after.remoteGuest
    ? {
        guestId: after.remoteGuest.guestId,
        confirmed: after.remoteGuest.confirmed,
        confirmedAt: after.remoteGuest.confirmed
          ? before?.remoteGuest?.confirmed && before.remoteGuest.guestId === after.remoteGuest.guestId
            ? before.remoteGuest.confirmedAt || now
            : now
          : undefined,
        check: after.remoteGuest.confirmed && before?.remoteGuest?.confirmed && before.remoteGuest.guestId === after.remoteGuest.guestId ? before.remoteGuest.check : undefined,
      }
    : undefined;
  return next;
}

export function stampCue(before: any, after: any, auth: AuthContext) {
  const now = new Date().toISOString();
  if (!before) {
    return {
      ...after,
      message: String(after.message || '').trim(),
      level: ['info', 'standby', 'urgent'].includes(after.level) ? after.level : 'info',
      fromId: auth.user.id,
      fromName: auth.user.fullName,
      createdAt: now,
      acks: [],
    };
  }
  const acks = [...(before.acks || [])];
  if (!acks.some((a: any) => a.userId === auth.user.id)) acks.push({ userId: auth.user.id, userName: auth.user.fullName, at: now });
  return { ...before, acks };
}

/** Server-authoritative fields: clients cannot forge who did what, from where, or when. */
export function stamp(collection: CollectionName, data: any, auth: AuthContext, ip: string | undefined) {
  const now = new Date().toISOString();
  if (collection === 'auditLogs') {
    return {
      ...data,
      userId: auth.user.id,
      userName: auth.user.fullName,
      userRole: auth.user.role,
      ipAddress: ip ?? 'unknown',
      timestamp: now,
    };
  }
  if (collection === 'messages') {
    return { ...data, userId: auth.user.id, userName: auth.user.fullName, userRole: auth.user.role, userAvatar: auth.user.avatarUrl, timestamp: now };
  }
  if (collection === 'editLocks') {
    return {
      id: data.id,
      collection: data.collection,
      entityId: data.entityId,
      userId: auth.user.id,
      userName: auth.user.fullName,
      acquiredAt: now,
      expiresAt: new Date(Date.now() + EDIT_LOCK_TTL_MS).toISOString(),
    };
  }
  if (collection === 'broadcastState') {
    return data.liveLock
      ? { ...data, lockedById: auth.user.id, lockedByName: auth.user.fullName, lockedAt: now }
      : { liveLock: false };
  }
  if (collection === 'activityLogs') {
    return {
      ...data,
      userId: auth.user.id,
      userName: auth.user.fullName,
      userRole: auth.user.role,
      userAvatar: auth.user.avatarUrl,
      // Historical membership comes only from the authenticated account at the time of the operation.
      stationId: auth.user.stationId,
      departmentId: auth.user.departmentId,
      timestamp: now,
    };
  }
  return data;
}

/**
 * What the server decides about a message: who may read a private one (the two people of a
 * direct conversation, or the group's members at this moment) and the facts of each attached
 * file, which must be an upload of the sender.
 */
export function stampMessage(db: NewsroomDatabase, message: any, auth: AuthContext): ChatMessage {
  const channel = parseChannel(message.channel)!;
  if (message.replyToMessageId !== undefined) {
    const parent = db.getRow('messages', message.replyToMessageId)?.d;
    if (!parent || parent.deletedAt || parent.removedAt ||
        canonicalMessageChannel(parent.channel) !== canonicalMessageChannel(message.channel) ||
        !canRead(auth, 'messages', parent, (collection, id) => db.getRow(collection, id)?.d)) {
      throw new SyncReject('INVALID', 'تعذّر العثور على الرسالة الأصلية في هذه المحادثة');
    }
  }
  const to =
    channel.kind === 'dm'
      ? channel.userIds
      : channel.kind === 'group'
        ? (db.getRow('conversations', channel.id)?.d as Conversation | undefined)?.memberIds
        : undefined;
  const attachments = ((message.attachments as { id: string }[] | undefined) || []).map(({ id }) => {
    const upload = db.getUpload(id);
    if (!upload || upload.uploadedBy !== auth.user.id) throw new SyncReject('INVALID', 'المرفق غير موجود أو ليس من رفعك');
    return { id, name: upload.originalName, mimeType: upload.mimeType, size: upload.sizeBytes };
  });
  const { attachments: _a, to: _t, reactions: _r, editedAt: _e, removedAt: _d, ref, ...rest } = message;
  return {
    ...rest,
    text: String(message.text).trim(),
    isUrgent: message.isUrgent === true || undefined,
    ...(attachments.length ? { attachments } : {}),
    ...(ref ? { ref: { kind: ref.kind, id: ref.id, title: String(ref.title).trim() } } : {}),
    ...(to ? { to: [...to] } : {}),
  };
}
