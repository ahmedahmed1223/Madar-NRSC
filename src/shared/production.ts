/**
 * Shared production rules: video states, requests between departments and on-air readiness.
 * Used by the browser (UI) and the server (policies), so both always agree.
 */
import { bookingStatusOf, guestKey, isBooked, requestMatchesEpisodeSegment, segmentGuests, segmentQuestions, TALK_SEGMENT_TYPES } from './episodePlan';
import type { Department, DepartmentId } from './departments';
import type { Station } from './stations';
import { resolveRequestDesk } from './requestDestinations';
import { guestFollowUpWarnings } from './guestFollowUp';
import { supportTrack } from './trackSupport';
import { ENTITY_ID_PATTERN } from './collections';
import { MONTAGE_GRAPHIC_TEXT_MAX } from './bulletins';

// ---------------------------------------------------------------------------
// Video workflow
// ---------------------------------------------------------------------------

export const VIDEO_STATUSES = [
  { id: 'RAW', name: 'خام' },
  { id: 'EDITING', name: 'قيد المونتاج' },
  { id: 'READY', name: 'جاهز' },
  { id: 'APPROVED', name: 'معتمد للبث' },
] as const;

export type VideoStatus = (typeof VIDEO_STATUSES)[number]['id'];

export const videoStatusName = (s?: string) => VIDEO_STATUSES.find((v) => v.id === s)?.name || 'خام';
export const isVideoReady = (s?: string) => s === 'READY' || s === 'APPROVED';

// ---------------------------------------------------------------------------
// Requests between departments
// ---------------------------------------------------------------------------

export const REQUEST_TYPES = [
  { id: 'GENERAL', name: 'طلب عام', departmentId: 'production' },
  { id: 'MONTAGE', name: 'مونتاج', departmentId: 'montage' },
  { id: 'GRAPHICS', name: 'جرافيك وشارات', departmentId: 'graphics' },
  { id: 'STUDIO', name: 'تجهيز الاستديو', departmentId: 'studio' },
  { id: 'GUEST', name: 'تنسيق ضيف', departmentId: 'production' },
  { id: 'AUDIO', name: 'الصوت', departmentId: 'audio' },
  { id: 'LIGHTING', name: 'الإضاءة', departmentId: 'lighting' },
  { id: 'ARCHIVE', name: 'مواد من الأرشيف', departmentId: 'archive' },
  { id: 'FIELD', name: 'تغطية ميدانية', departmentId: 'field' },
  { id: 'DIRECTION', name: 'الإخراج', departmentId: 'direction' },
  { id: 'CONTROL', name: 'الكنترول', departmentId: 'control' },
  { id: 'QUALITY', name: 'مراجعة جودة', departmentId: 'quality' },
  { id: 'MONITORING', name: 'رصد ومتابعة', departmentId: 'monitoring' },
  { id: 'REPORT', name: 'إعداد تقرير', departmentId: 'reports' },
  { id: 'SUPPORT_NEWS', name: 'مساندة إعداد الأخبار', departmentId: 'newsroom' },
  { id: 'SUPPORT_PROGRAMMES', name: 'مساندة إعداد البرامج', departmentId: 'production' },
  { id: 'SUPPORT_OPERATIONS', name: 'مساندة العمليات والتكليفات', departmentId: 'production' },
] as const satisfies readonly { id: string; name: string; departmentId: DepartmentId }[];

export type RequestType = (typeof REQUEST_TYPES)[number]['id'];

export const REQUEST_STATUSES = [
  { id: 'OPEN', name: 'جديد' },
  { id: 'ACCEPTED', name: 'قيد التنفيذ' },
  { id: 'DONE', name: 'منجز' },
  { id: 'REJECTED', name: 'مرفوض' },
  { id: 'CANCELLED', name: 'ملغى' },
] as const;

export type RequestStatus = (typeof REQUEST_STATUSES)[number]['id'];

export const requestTypeOf = (id?: string) => REQUEST_TYPES.find((t) => t.id === id);
export const requestStatusName = (s?: string) => REQUEST_STATUSES.find((r) => r.id === s)?.name || s || '';
export const isRequestClosed = (s?: string) => s === 'DONE' || s === 'REJECTED' || s === 'CANCELLED';

export interface RequestLink {
  kind: 'news' | 'segment' | 'episode';
  newsId?: string;
  episodeId?: string;
  segmentId?: string;
  title: string;
}

export interface DeptRequest {
  /** Only the explicitly sent text is copied into details. Saving the story alone never changes it. */
  storyCopy?: { bulletinId: string; storyId: string; revision: number; acknowledgedRevision?: number };
  /** Originating assignment. Viewing it still requires its own permissions. */
  supportCardId?: string;
  messageOrigin?: import('./messageActions').MessageActionOrigin;
  id: string;
  type: RequestType;
  departmentId: DepartmentId;
  /** Receiving station; omitted on legacy requests. */
  stationId?: string;
  reviewAccepted?: boolean;
  reviewedAt?: string;
  reviewedById?: string;
  reviewNote?: string;
  title: string;
  details?: string;
  priority: 'NORMAL' | 'URGENT';
  status: RequestStatus;
  requesterId: string;
  requesterName: string;
  requesterDepartmentId?: string;
  assigneeId?: string;
  assigneeName?: string;
  /** Sent to one named colleague in the department rather than to whoever is on duty. */
  addressedToId?: string;
  addressedToName?: string;
  link?: RequestLink;
  /** e.g. lower-third lines for the graphics desk. */
  lines?: string[];
  /** Media produced for the request (e.g. the edited package). */
  resultMediaId?: string;
  /** Source files and their non-destructive edit marks, for montage. */
  sourceMediaIds?: string[];
  resolution?: string;
  dueAt?: string;
  proposedDueAt?: string | null;
  proposedById?: string;
  createdAt: string;
  updatedAt: string;
  history?: { status: RequestStatus; byId: string; byName: string; at: string; note?: string; redirectedFromId?: string;
    reviewRound?: number; mediaId?: string; atSeconds?: number }[];
  deletedAt?: string | null;
}

interface Actor {
  id: string;
  departmentId: string;
  /** Holds requests.manage (desk chiefs and management). */
  canManage: boolean;
  handlesSupport?: boolean;
  handlesRequest?: boolean;
  routesSupport?: boolean;
  departments?: readonly Department[];
  stations?: readonly Station[];
}

const CONTENT_FIELDS = ['title', 'details', 'priority', 'dueAt', 'lines', 'link', 'sourceMediaIds'] as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function activeStoryRequest(request: DeptRequest, storyId: string, type: RequestType) {
  return !request.deletedAt && request.type === type && request.storyCopy?.storyId === storyId &&
    (!isRequestClosed(request.status) || (request.status === 'DONE' && !request.reviewAccepted));
}

/** Taking the job confirms the displayed revision. A release must not confirm it for the next operator. */
export function storyCopyOnTransition(before: DeptRequest, after: DeptRequest) {
  if (!after.storyCopy) return after.storyCopy;
  if (before.status === 'OPEN' && after.status === 'ACCEPTED') {
    return { ...after.storyCopy, acknowledgedRevision: after.storyCopy.revision };
  }
  if (before.status === 'ACCEPTED' && after.status === 'OPEN') {
    return { ...after.storyCopy, acknowledgedRevision: undefined };
  }
  return after.storyCopy;
}

function storyCopyError(before: DeptRequest | null, after: DeptRequest, actor: Actor): string | null {
  const prior = before?.storyCopy, copy = after.storyCopy;
  if (!copy || !['MONTAGE', 'GRAPHICS'].includes(after.type) || !after.stationId ||
      (after.addressedToId !== undefined && (typeof after.addressedToId !== 'string' || !ENTITY_ID_PATTERN.test(after.addressedToId))) ||
      ![copy.bulletinId, copy.storyId].every(id => typeof id === 'string' && ENTITY_ID_PATTERN.test(id)) ||
      Object.keys(copy).some(key => !['bulletinId', 'storyId', 'revision', 'acknowledgedRevision'].includes(key)) ||
      !Number.isSafeInteger(copy.revision) || copy.revision < 1 ||
      (copy.acknowledgedRevision !== undefined && copy.acknowledgedRevision !== copy.revision) ||
      typeof after.details !== 'string' || !after.details.trim() || after.details.length > MONTAGE_GRAPHIC_TEXT_MAX ||
      after.link || after.lines || after.sourceMediaIds || after.messageOrigin || after.supportCardId ||
      (after.resolution !== undefined && typeof after.resolution !== 'string')) {
    return 'تحقّق من نص القصة وبيانات نسخته';
  }
  if (!before) return copy.revision === 1 && copy.acknowledgedRevision === undefined && !after.resolution ? null : 'تبدأ نسخة النص بالرقم 1 دون استلام';
  if (!prior || prior.storyId !== copy.storyId || prior.bulletinId !== copy.bulletinId ||
      before.addressedToId !== after.addressedToId || before.title !== after.title) return 'لا يمكن تغيير مصدر طلب القصة أو وجهته';
  if (before.details !== after.details) {
    if (actor.id !== before.requesterId || isRequestClosed(before.status) || before.status !== after.status ||
        copy.revision !== prior.revision + 1 || copy.acknowledgedRevision !== undefined) {
      return 'يرسل صاحب الطلب النسخة التالية من القصة قبل التسليم';
    }
  } else if (prior.revision !== copy.revision) return 'تغيّرت نسخة النص. افتح آخر نسخة للطلب';
  else if (copy.acknowledgedRevision !== prior.acknowledgedRevision &&
      !(before.status === 'OPEN' && after.status === 'ACCEPTED') &&
      !(before.status === 'ACCEPTED' && after.status === 'OPEN')) {
    if (before.status !== 'ACCEPTED' || after.status !== 'ACCEPTED' || actor.id !== before.assigneeId ||
        actor.handlesRequest !== true || copy.acknowledgedRevision !== copy.revision) return 'تأكيد النص المحدّث للمنفّذ الحالي قبل التسليم';
  }
  if (before.status === 'DONE' && before.reviewAccepted && after.status === 'DONE' && !after.reviewAccepted) {
    return 'أعد فتح الطلب للمراجعة قبل تعديل تسليم مقبول';
  }
  if (!same(after.resultMediaId, before.resultMediaId) && !(before.status === 'ACCEPTED' && after.status === 'DONE')) {
    return 'أرفق نتيجة التنفيذ عند تسليم أحدث نسخة فقط';
  }
  if (after.status === 'DONE' && before.status !== 'DONE' &&
      (before.status !== 'ACCEPTED' || actor.id !== before.assigneeId || prior.acknowledgedRevision !== prior.revision || after.reviewAccepted)) {
    return 'استلم الطلب وأكّد قراءة أحدث نسخة للنص قبل التسليم';
  }
  return null;
}

/**
 * Who may move a request between states. Returns an error message, or null when allowed.
 * Handlers are members of the target department; requesters may edit or cancel their own requests.
 */
export function requestChangeError(before: DeptRequest | null, after: DeptRequest, actor: Actor): string | null {
  const type = requestTypeOf(after.type);
  if (!type) return 'نوع الطلب غير معروف';
  const track = supportTrack(after.type);
  if (track && (!after.supportCardId || !after.addressedToId)) return 'اختر التكليف الأصلي ومدير إعداد المسار المطلوب';
  if (!track && after.supportCardId) return 'ربط التكليف مخصص لطلب مساندة المسار';
  if (!before && after.type !== 'GENERAL') {
    const desk = actor.departments
      ? resolveRequestDesk(type, after.stationId, actor.departments, actor.stations ?? [], after.departmentId)
      : type.departmentId;
    if (!desk || after.departmentId !== desk) return 'القسم لا يطابق نوع الطلب ومحطة التنفيذ';
  }
  if (typeof after.title !== 'string' || !after.title.trim() || after.title.trim().length > 200) return 'عنوان الطلب مطلوب';
  if (!REQUEST_STATUSES.some((s) => s.id === after.status)) return 'حالة الطلب غير معروفة';
  if (after.sourceMediaIds !== undefined && ((!track && after.type !== 'MONTAGE') || !Array.isArray(after.sourceMediaIds) ||
      after.sourceMediaIds.length > 25 || new Set(after.sourceMediaIds).size !== after.sourceMediaIds.length ||
      after.sourceMediaIds.some(id => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(id)))) return 'ملفات المصدر للطلب غير صالحة';

  if (after.details != null && (typeof after.details !== 'string' || after.details.length > 8000)) return 'تفاصيل الطلب بحد أقصى 8000 حرف';
  if (after.dueAt && (typeof after.dueAt !== 'string' || !Number.isFinite(Date.parse(after.dueAt)))) return 'موعد التسليم غير صالح';
  if (before?.storyCopy || after.storyCopy !== undefined) {
    const error = storyCopyError(before, after, actor);
    if (error) return error;
  }
  if (!before) return after.status === 'OPEN' && !after.proposedDueAt ? null : 'الطلب الجديد يبدأ بحالة «جديد» ويمكن اقتراح موعد بديل بعد إرساله';

  const isRequester = before.requesterId === actor.id;
  if ((after.reviewAccepted || false) !== (before.reviewAccepted || false) && !(['DONE', 'ACCEPTED'].includes(after.status) && (isRequester || actor.canManage))) return 'قبول التسليم لصاحب الطلب أو مسؤول القسم بعد الإنجاز';
  if (after.reviewNote !== before.reviewNote && (!(isRequester || actor.canManage) || !['DONE', 'ACCEPTED'].includes(after.status))) return 'ملاحظة المراجعة لصاحب الطلب أو مسؤول القسم';
  if (after.reviewNote != null && (typeof after.reviewNote !== 'string' || after.reviewNote.length > 1000)) return 'ملاحظة المراجعة بحد أقصى 1000 حرف';
  const isHandler = track ? actor.handlesSupport === true : actor.handlesRequest ?? (actor.departmentId === before.departmentId || actor.canManage);
  if (!track && !same(after.addressedToId, before.addressedToId) && !(actor.canManage || (isRequester && before.status === 'OPEN' && after.status === 'OPEN'))) return 'إعادة إسناد الطلب لمسؤول القسم أو لصاحبه قبل الاستلام';
  if (!track && !same(after.stationId, before.stationId)) return 'لا يمكن تغيير محطة الطلب بعد إرساله';
  if (!track && after.departmentId !== before.departmentId) return 'لا يمكن تغيير القسم بعد إرسال الطلب';
  if (track) {
    if (!isHandler && !isRequester) return 'إدارة طلب المساندة لطالبه أو للمستلم المخوّل';
    if (after.supportCardId !== before.supportCardId) return 'لا يمكن تغيير التكليف الأصلي';
    if (after.addressedToId !== before.addressedToId && (!actor.routesSupport || !isHandler || before.status !== 'OPEN' || after.status !== 'OPEN')) return 'إعادة التوجيه لمدير المسار قبل استلام الطلب';
    if (after.status === 'DONE' && before.status === 'OPEN') return 'استلم طلب المساندة أولاً';
    if (!same(after.resolution, before.resolution) && !isHandler) return 'نتيجة المساندة يسجلها المنفّذ';
  }
  if (before.type !== after.type || before.requesterId !== after.requesterId) return 'لا يمكن تغيير نوع الطلب أو صاحبه';

  if (!same(before.proposedDueAt, after.proposedDueAt)) {
    if (isRequestClosed(before.status) || before.status !== after.status) return 'يُناقش الموعد البديل عندما يكون الطلب مفتوحًا';
    if (after.proposedDueAt) {
      const proposed = typeof after.proposedDueAt === 'string' ? Date.parse(after.proposedDueAt) : NaN;
      if (!isHandler || isRequester) return 'القسم المنفذ هو من يقترح الموعد البديل';
      if (!Number.isFinite(proposed) || proposed <= Date.now() || proposed === Date.parse(before.dueAt || '') || !same(after.dueAt, before.dueAt)) return 'اختر موعدًا بديلًا صالحًا في المستقبل';
    } else if (!isRequester || (!same(after.dueAt, before.dueAt) && !same(after.dueAt, before.proposedDueAt))) {
      return 'صاحب الطلب يوافق على الموعد المقترح أو يرفضه';
    }
  }

  if (before.status !== after.status) {
    const from = before.status;
    const to = after.status;
    const ok =
      (to === 'ACCEPTED' && from === 'OPEN' && isHandler && (!before.addressedToId || before.addressedToId === actor.id || actor.canManage)) ||
      (to === 'OPEN' && from === 'ACCEPTED' && (isHandler || isRequester)) ||
      (to === 'DONE' && (from === 'OPEN' || from === 'ACCEPTED') && isHandler) ||
      (to === 'REJECTED' && (from === 'OPEN' || from === 'ACCEPTED') && isHandler) ||
      (to === 'CANCELLED' && !isRequestClosed(from) && (isRequester || actor.canManage)) ||
      (to === 'ACCEPTED' && from === 'DONE' && (isRequester || actor.canManage));
    if (!ok) return 'لا يمكنك نقل الطلب إلى هذه الحالة';
    if (to === 'REJECTED' && !(after.resolution || '').trim()) return 'اذكر سبب الرفض';
  }

  const contentChanged = CONTENT_FIELDS.some((k) => !same((before as any)[k], (after as any)[k]));
  if (contentChanged && !(isRequester || actor.canManage)) return 'تعديل تفاصيل الطلب لصاحبه فقط';
  if (contentChanged && isRequestClosed(before.status)) return 'لا يمكن تعديل طلب مغلق';
  const resultChanged = !same(before.resultMediaId, after.resultMediaId) || !same(before.resolution, after.resolution);
  if (resultChanged && !isHandler) return 'نتيجة الطلب يسجلها القسم المنفذ';
  return null;
}

// ---------------------------------------------------------------------------
// On-air readiness
// ---------------------------------------------------------------------------

export type ReadinessState = 'ready' | 'pending' | 'missing';

export interface ReadinessItem {
  key: string;
  label: string;
  departmentId: DepartmentId;
  state: ReadinessState;
  detail: string;
}

interface ReadinessContext {
  requests: DeptRequest[];
  media: { id: string; mediaType?: string; videoStatus?: string; title?: string; fileName?: string; deletedAt?: string | null; rights?: MediaRights | null }[];
  timeZone?: string;
}

/** Segment types that are played out as a package and therefore need an edited video. */
export const VIDEO_SEGMENT_TYPES = new Set(['REPORT']);

export function segmentReadiness(segment: any, episode: any, ctx: ReadinessContext): ReadinessItem[] {
  if (!segment || segment.segmentType === 'BREAK') return [];
  const items: ReadinessItem[] = [];

  const requests = ctx.requests.filter(request => !request.deletedAt && requestMatchesEpisodeSegment(request.link, episode?.id, segment.id));
  const rightsBlocker = firstMediaRightsBlocker(segmentMediaIds(segment, episode?.id, ctx.media, requests), ctx.media,
    new Date(), plannedMediaAirAt(episode?.broadcastDate, episode?.startTime, ctx.timeZone, segment.startTimeOffset));
  if (rightsBlocker) items.push({ key: 'media-rights', label: 'حقوق البث', departmentId: 'montage', state: 'missing', detail: rightsBlocker });

  const hasText = !!((segment.scriptText || segment.script || '').trim() || segment.newsId);
  items.push({
    key: 'text',
    label: 'النص',
    departmentId: 'newsroom',
    state: hasText ? 'ready' : 'missing',
    detail: hasText ? 'النص جاهز' : 'لا يوجد نص للفقرة',
  });

  if (VIDEO_SEGMENT_TYPES.has(segment.segmentType)) {
    // Attached videos plus packages delivered through a finished montage request for this segment.
    const delivered = requests
      .filter((r) => r.type === 'MONTAGE' && r.status === 'DONE' && r.resultMediaId)
      .map((r) => r.resultMediaId as string);
    const videos = [...new Set([...(segment.mediaIds || []), ...delivered])]
      .map((id: string) => ctx.media.find((m) => m.id === id))
      .filter((m) => m && !m.deletedAt && m.mediaType === 'VIDEO');
    const ready = videos.some((v: any) => isVideoReady(v.videoStatus)) || !!segment.videoAssetUrl;
    items.push({
      key: 'video',
      label: 'الفيديو',
      departmentId: 'montage',
      state: ready ? 'ready' : videos.length ? 'pending' : 'missing',
      detail: ready ? 'الفيديو جاهز' : videos.length ? `الفيديو ${videoStatusName(videos[0].videoStatus)}` : 'لم يُرفق فيديو',
    });
  }

  const guests = segmentGuests(segment);
  if (guests.length) {
    const booked = (episode?.guests || []) as any[];
    const states = guests.map((sg) => {
      const g = booked.find((x) => guestKey(x) === sg.guestId);
      return { name: sg.guestName, status: g ? bookingStatusOf(g) : 'CANDIDATE' };
    });
    const declined = states.filter((x) => x.status === 'DECLINED');
    const waiting = states.filter((x) => !isBooked(x.status) && x.status !== 'DECLINED');
    const arrived = states.every((x) => x.status === 'ARRIVED');
    items.push({
      key: 'guest',
      label: guests.length > 1 ? 'الضيوف' : 'الضيف',
      departmentId: 'production',
      state: declined.length ? 'missing' : waiting.length ? 'pending' : 'ready',
      detail: declined.length
        ? `${declined.map((x) => x.name).join('، ')} اعتذر — يلزم بديل`
        : waiting.length
        ? `لم يُؤكد: ${waiting.map((x) => x.name).join('، ')}`
        : arrived
        ? guests.length > 1 ? 'الضيوف وصلوا' : 'الضيف وصل'
        : guests.length > 1 ? 'الضيوف مؤكدون' : 'الضيف مؤكد',
    });
  }

  if (TALK_SEGMENT_TYPES.has(segment.segmentType) && guests.length) {
    const main = segmentQuestions(episode, segment).filter(q => (q.kind || 'MAIN') === 'MAIN');
    const needsReassignment = main.some(q => q.guestId && !guests.some(guest => guest.guestId === q.guestId));
    const count = main.filter(q => q.questionText?.trim()).length;
    items.push({
      key: 'questions',
      label: 'الأسئلة',
      departmentId: 'production',
      state: needsReassignment ? 'pending' : count ? 'ready' : 'missing',
      detail: needsReassignment ? 'راجع الأسئلة الموجهة إلى ضيف لم يعد في الفقرة' : count ? `${count} سؤال أساسي` : 'لا أسئلة محضّرة للحوار',
    });
  }

  // Requests raised for this segment: every department involved must have finished.
  const open = new Map<string, DeptRequest[]>();
  for (const r of requests) {
    if (r.status === 'CANCELLED' || r.status === 'REJECTED') continue;
    const list = open.get(r.departmentId) || [];
    list.push(r);
    open.set(r.departmentId, list);
  }
  for (const [departmentId, list] of open) {
    const pending = list.filter((r) => r.status !== 'DONE');
    const type = requestTypeOf(list[0].type);
    items.push({
      key: `req:${departmentId}`,
      label: type?.name || departmentId,
      departmentId: departmentId as DepartmentId,
      state: pending.length ? 'pending' : 'ready',
      detail: pending.length ? `${pending.length} طلب قيد التنفيذ` : 'الطلبات منجزة',
    });
  }
  return items;
}

export function episodeReadiness(episode: any, ctx: ReadinessContext) {
  const segments = (episode?.rundown || []).filter((s: any) => s.segmentType !== 'BREAK');
  const blockers: { key: string; segmentId: string; segmentTitle: string; label: string; detail: string; departmentId: DepartmentId }[] = [];
  let readySegments = 0;
  for (const seg of segments) {
    const items = segmentReadiness(seg, episode, ctx);
    const notReady = items.filter((i) => i.state !== 'ready');
    if (!notReady.length) readySegments++;
    notReady.forEach((i) => blockers.push({ key: i.key, segmentId: seg.id, segmentTitle: seg.title, label: i.label, detail: i.detail, departmentId: i.departmentId }));
  }
  const warnings = (episode?.guests || []).flatMap((g: any) => guestFollowUpWarnings(g).map(detail => ({ guestId: guestKey(g), guestName: g.guestName, detail })));
  return { total: segments.length, readySegments, blockers, warnings, ready: segments.length > 0 && blockers.length === 0 };
}
import { firstMediaRightsBlocker, plannedMediaAirAt, segmentMediaIds, type MediaRights } from './mediaEditorial';
