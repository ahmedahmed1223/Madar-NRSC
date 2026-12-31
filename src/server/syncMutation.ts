import { rosterMutationRestIssue } from './rosterRest';
import { recordHrAffiliationChange } from './hrPeople';
import { checkNewsGraphics } from './newsGraphics';
import { checkMediaTimeline } from './newsMediaTimeline';
import { BOOKING_CONFLICT_MESSAGE } from '../shared/planning';
import { cardAccountScopeKey } from './accountStationScope';
import { PULLABLE_NEWS } from '../shared/newsRundown';
import { coverageRecordAccess } from './coverageAccess';
import { taskNoticeSnapshot } from '../shared/taskNotificationTarget';
import { checkEpisodeGraphics } from './episodeGraphics';
import { checkBulletinOgrafUsage } from './bulletinOgrafUsage';
import { checkEpisodeNewsLinks } from './episodeNewsLinks';
import { checkEpisodeKnowledgeLinks, checkKnowledgeLinks } from './editorialIdeaBank';
import { sanitizeChatInbox } from '../shared/chatInbox';
import { chatReadsError, discardUnchangedLegacyChatReads } from '../shared/chat';
import { recordWorkLogCompletion } from './workLogCompletions';
import { canOpenScreen } from '../shared/screens';
import { findUserRole } from '../shared/rbac';
import { canonicalTaskPayload } from '../shared/canonicalTask';
import { canonicalMediaAsset, canonicalNewsItem } from '../shared/mediaCompatibility';
import { APPEND_ONLY_COLLECTIONS, COLLECTIONS, CollectionName, HISTORY_COLLECTIONS, LOCKABLE_COLLECTIONS, MERGE_COLLECTIONS, MERGE_HISTORY_KEEP, isLockActive, lockIdFor, parseEditLockId, ENTITY_ID_PATTERN, EntityRow, SINGLETON_ID, SyncOp, SyncOpResult, isCollectionName, isPrivateRecord } from '../shared/collections';
import { changeBus } from './changeBus';
import { buildAuthContext, type AuthContext } from './auth';
import { enqueueBlockedTaskAutomation, taskHasPublishedBlockedAutomation } from './taskAutomationRuntimeWorker';
import type { NewsroomDatabase, RowPosition } from './db';
import { canRead, POLICIES, stationBindingVisible, WriteKind } from './policy';
import { canonicalLegacyRosterCopy } from '../shared/roster';
import { airRecoveryWait, recoveryReasonError, type AirControlAction } from '../shared/onair';
import { mediaUploadIsTrashed, removeUnreferencedMediaUpload, uploadIdFromMedia } from './uploads';
import { preparePersonalTask } from '../shared/personalTasks';
import { sanitizeWorkSections } from '../shared/workContext';
import { sanitizeDashboardPreferences } from '../shared/dashboardPreferences';
import { isPersonalSyncOp, preparePersonalMutation } from './personalSyncMutation';
import { stampTaskTimeline, TASK_HISTORY_REASON_LIMIT } from '../shared/taskTimeline';
import { normalizeTaskStatus, stampTaskWorkflow } from '../shared/taskWorkflow';
import { captureBroadcastPlan } from './broadcastArchive';
import { stampBulletinMediaReview } from './bulletinMediaReview';
import { reconcileBulletinStory } from './bulletinStoryVersions';
import { cueBulletinExclusion } from './bulletinLiveExclusions';
import { notifyBulletinSourceCorrections } from './bulletinSourceCorrectionNotices';
import { stampGuestBookingTimes } from '../shared/coverageOverlap';
import { updateWorkReminders } from './workReminders';
import { assignedWorkOnly, taskAssigneeId } from '../shared/assignedWork';
import { departmentsOf } from '../shared/departments';
import { requestRecipientMatches } from '../shared/requestDestinations';
import { checkStoryCopyRequest } from './storyCopyRequest';
import { supportTrack } from '../shared/trackSupport';
import { sameApprovedOgrafReference } from '../shared/ografStory';
import { approvedOgrafReferenceSchema, canAttachApprovedOgraf, isArchivedOgraf } from './graphicsStudioDraftsRouter';
import { findShow } from '../shared/bulletins';
import { isUpcomingStory } from '../shared/bulletinAirProgress';
import { bookingScheduleConflict, showBookingConflict } from './bookingSchedule';
import { alertCoverageFollowers } from './coverageFollowUp';
import { alertForNewsKeywords } from './notifications';
import { applyDeskHandoff, sameFieldDispatch } from './newsDesk';
import { sameFieldUpdate } from '../shared/comments';
import { stampEditorialReview } from './newsApproval';
import { revokeDeliveryApproval, syncDeliveryApproval } from './newsDeliveryApproval';
import { privilegedTotpChangeError } from './privilegedTotp';
import { mergeCardChanges, recordStepWeights, stepTypesOf } from '../shared/productionCards';
import { handoverDepartmentDecisions } from './settingsWorkImpact';
import { cardPartialBase, restoreHiddenCardMedia, verifyCardPartialReplay } from './cardPartialReplay';
import { publishMessageWorkAttachments, readableActionMessage } from './messageActions';
import { messageActionOrigin } from '../shared/messageActions';
import { recordOneTimeMediaUse } from './mediaUsage';
import { fieldMediaTarget, notifyFieldMedia } from './fieldMediaDelivery';
import { newAutoTranscriptionJob } from './autoMediaTranscription';
import { archiveRemovedStations, managedScopeError, stationGroupsOf, stationsArchiveOf, stationsOf } from '../shared/stations';
import { stampWorkflowPublication } from '../shared/workflowPublication';
import { cardNotices, stampCard } from './cards';
import { removeUnreferencedWorkUpload, stampWorkDeliverables, workUploadIdsFromEntity } from './workDeliverables';
import { prepareDigitalPackage } from '../shared/digitalPublishing';
import { moduleForRecord, MODULE_UNAVAILABLE } from '../shared/moduleAccess';
import { moduleAllowed, moduleAllowsRecord } from './moduleAccess';
import { canPurgeTrashCollection, isTaskTrashCollection, isTrashCollection } from '../shared/trash';
import { canRestoreTrashRecord, hasTrashDependents, trashScope } from './trash';
import { recordAuditEntry } from './businessAudit';
import { auditHumanReview, enforceAiReview, enforceEpisodeAiReview, prepareAiReview, requirePolicySupervisor } from './aiHumanReview';
import { AI_REVIEW_REQUIRED, episodeAiReviewPending } from '../shared/aiHumanReview';
import { SyncReject, isPlainObject, stampRequest, stampOnAir, stampBulletinStory, stampCue, stamp, stampMessage, stampTaskContextSnapshot, stampCardContextSnapshot } from './syncStampers';
import { enrollReceiptEscalation } from './receiptEscalation';
import { rehearseCanonicalTaskAuditReceipt } from './taskAutomationCanonicalReceipt';
import { rehearseCanonicalTaskOutbox } from './taskAutomationCanonicalProducerRehearsal';
import { checkNewsStationWrite, isNewsStationBindingRehearsal, persistNewsStationBinding, prepareNewsStationCreate } from './newsStationBindingRehearsal';
import { checkProductionStationWrite, isProductionStationBindingRehearsal, persistProductionStationBinding, prepareProductionStationCreate } from './productionStationBindingRehearsal';
import { notifyUser, suggestTaskResume, cardPeopleContext, settleCardNotifications, resolveCardActions, resolveStoryActions, notifyBulletinStory, notifyMessage, notifyComment, notifyRequest, notifyNewsWorkflow, notifyDiary, notifyBooking } from './syncNotifications';

const PRODUCTION_READ_BOUND = new Set<CollectionName>(['programs', 'episodes', 'bulletins', 'bulletinStories', 'onAir', 'offlineAirSessions', 'rosterPlans']);
const ACCOUNT_STATION_READ_BOUND = new Set<CollectionName>(['users', 'tasks', 'productionCards', 'requests']);
const SUPPORT_WRITES = new Set<CollectionName>(['users', 'tasks', 'productionCards', 'requests', 'comments', 'notifications', 'notificationPrefs', 'personalNotes', 'personalTasks', 'workspacePrefs']);
export const MAX_ENTITY_BYTES = 512 * 1024;

export interface SyncMutationContext {
  db: NewsroomDatabase;
  dataDir: string;
  autoMedia?: { video: boolean };
  taskBlockedLedger?: boolean;
  graphicsStudioDrafts?: boolean;
  lookup: (collection: CollectionName, id: string) => any;
  listData: (collection: CollectionName) => any[];
  visible: (auth: AuthContext, row: EntityRow, includeTaskTrash?: boolean) => boolean;
  readableRow: (auth: AuthContext, row: EntityRow) => EntityRow;
  validateUser: (id: string, user: any) => string | null;
  auditLifecycle: (collection: CollectionName, before: any, after: any, auth: AuthContext, ip?: string) => void;
  auditAdministration: (collection: CollectionName, before: any, after: any, auth: AuthContext, ip?: string) => void;
}

/** One authorized write transaction. Reads, projections and SSE stay in SyncService. */
export function applySyncMutation(context: SyncMutationContext, auth: AuthContext, op: SyncOp, ip?: string, mode?: 'restore' | 'purge' | 'handover'): SyncOpResult {
    // Only internal commands set the mode; it is never taken from a client sync operation.
    const restore = mode === 'restore', purgeTrash = mode === 'purge', suppressTaskNotices = mode === 'handover';
    if (!isPlainObject(op) || !isCollectionName(op.c) || !['upsert', 'delete'].includes(op.op)) {
      return { ok: false, code: 'INVALID', message: 'عملية مزامنة غير صالحة' };
    }
    const collection = op.c;
    if (collection === 'editorialIdeas') return { ok: false, code: 'FORBIDDEN', message: 'استخدم مسار بنك الأفكار المخصص' };
    if (collection === 'newsCorrections') return { ok: false, code: 'FORBIDDEN', message: 'سجل التصحيحات يكتب من الخادم فقط' };
    const id = COLLECTIONS[collection].kind === 'singleton' ? SINGLETON_ID : op.id;
    if (typeof id !== 'string' || !ENTITY_ID_PATTERN.test(id)) {
      return { ok: false, code: 'INVALID', message: 'معرّف غير صالح' };
    }

    try {
      return context.db.transaction(() => {
        if (!restore && !purgeTrash && isPersonalSyncOp(op)) {
          const prepared = preparePersonalMutation(context.db, auth, op, MAX_ENTITY_BYTES);
          if ('result' in prepared) return prepared.result.ok
            ? { ok: true, row: context.readableRow(auth, prepared.result.row) }
            : prepared.result;
          const { data, position, deleted } = prepared.mutation;
          const row = deleted ? context.db.deleteRow(op.c, op.id, auth.user.id)!
            : context.db.writeRow(op.c, op.id, data, position, auth.user.id);
          return { ok: true, row: context.readableRow(auth, row) };
        }
        if (assignedWorkOnly(auth.can) && !SUPPORT_WRITES.has(collection)) {
          return { ok: false, code: 'FORBIDDEN', message: 'يقتصر هذا الحساب على العمل المسند له' } as SyncOpResult;
        }
        if (collection === 'editLocks' || LOCKABLE_COLLECTIONS.has(collection)) {
          context.db.serializeEditLock(collection === 'editLocks' ? id : lockIdFor(collection, id));
        }
        const current = context.db.getRow(collection, id);
        if (collection === 'editLocks') {
          const target = parseEditLockId(id);
          const row = target && context.db.getRow(target.collection, target.entityId);
          if (!row || row.d?.deletedAt || !context.visible(auth, row)) {
            return { ok: false, code: 'FORBIDDEN', message: 'سجل التحرير غير متاح لك' };
          }
          if (op.op === 'delete' && current?.d?.revokedAt) {
            return { ok: true, row: context.readableRow(auth, current) };
          }
          if (op.op === 'delete' && current && op.baseV !== current.v) {
            return { ok: false, code: 'CONFLICT', message: 'تغيّر قفل التحرير قبل رفعه', current };
          }
        }
        if (collection === 'shiftHandovers' || collection === 'handoverReceipts') return { ok: false, code: 'FORBIDDEN', message: 'استخدم مسار تسليم الوردية المخصص' } as SyncOpResult;
        const before = current?.d ?? null;
        // Confidential administrative requests use their online lifecycle only.
        // Reject before generic conflict handling can return the current private payload.
        if (collection === 'requests' && (before?.adminReview !== undefined || (op.d as any)?.adminReview !== undefined)) {
          return { ok: false, code: 'FORBIDDEN', message: 'استخدم مسار الطلبات الإدارية الخاص' } as SyncOpResult;
        }
        let cardWriteOp: SyncOp | undefined;
        if (!restore && collection === 'productionCards' && !auth.can('media.view') && op.op === 'upsert' && op.d && typeof op.d === 'object') {
          const attachedIds = Array.isArray(before?.mediaIds) ? before.mediaIds : [];
          const suppliedIds = (op.d as any).mediaIds;
          if (suppliedIds !== undefined && (!Array.isArray(suppliedIds) || suppliedIds.length !== attachedIds.length ||
              [...suppliedIds].sort().some((value, index) => value !== [...attachedIds].sort()[index]))) {
            throw new SyncReject('FORBIDDEN', 'لا تملك صلاحية تغيير مرفقات مكتبة الوسائط في هذا التكليف');
          }
          const submittedLog = Array.isArray((op.d as any).log) ? (op.d as any).log : [];
          const previousLogCount = Array.isArray(before?.log) ? before.log.length : 0;
          for (const entry of submittedLog.slice(previousLogCount)) {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
            if (Array.isArray(entry.mediaIds) && entry.mediaIds.length) {
              throw new SyncReject('FORBIDDEN', 'لا تملك صلاحية إرفاق مواد المكتبة بهذا التسليم');
            }
            const rangeMediaId = entry.partial?.range?.mediaId;
            if (typeof rangeMediaId === 'string' && context.db.getRow('media', rangeMediaId, true)) {
              throw new SyncReject('FORBIDDEN', 'لا تملك صلاحية ربط نطاق زمني بمادة من مكتبة الوسائط');
            }
          }
          cardWriteOp = restoreHiddenCardMedia(cardPartialBase(context.db, op, current), op);
        }
        const rehearseNewsStation = collection === 'news' && isNewsStationBindingRehearsal(context.db);
        if (rehearseNewsStation) checkNewsStationWrite(context.db, auth, id, before);
        const rehearseProductionStation = isProductionStationBindingRehearsal(context.db, collection);
        if (rehearseProductionStation) checkProductionStationWrite(context.db, auth, collection, id, before);
        if (collection === 'notifications' && !current && op.op === 'upsert' &&
            ((typeof op.baseV === 'number' && op.baseV > 0) || context.db.getRow(collection, id, true))) {
          return { ok: false, code: 'NOT_FOUND', message: 'لم يعد التنبيه متاحاً' } as SyncOpResult;
        }
        const taskTrash = isTaskTrashCollection(collection);
        const folderTrash = collection === 'mediaFolders';
        if ((collection === 'media' || folderTrash) && before?.deletedAt && !restore && op.op === 'upsert') {
          return { ok: false, code: 'FORBIDDEN', message: 'استعد المادة من سلة المحذوفات قبل تعديلها' } as SyncOpResult;
        }
        if (restore || purgeTrash) {
          if (!isTrashCollection(collection) || (purgeTrash && (auth.user.role !== 'SUPER_ADMIN' || op.op !== 'delete' || !canPurgeTrashCollection(collection))) ||
              !trashScope(auth).includes(collection)) {
            return { ok: false, code: 'FORBIDDEN', message: 'لا تملك صلاحية هذه العملية في سلة المحذوفات' } as SyncOpResult;
          }
          if (!current || !before?.deletedAt || !canRestoreTrashRecord(auth, collection, before, context.lookup, context.listData)) {
            return { ok: false, code: 'NOT_FOUND', message: 'السجل غير موجود في سلة المحذوفات' } as SyncOpResult;
          }
          if (current.v !== op.baseV) {
            return { ok: false, code: 'CONFLICT', message: 'تغيّر السجل، حدّث سلة المحذوفات ثم حاول مجدداً' } as SyncOpResult;
          }
          if (purgeTrash) {
            const settings = context.lookup('settings', SINGLETON_ID);
            if (![before.stationId, before.ownerStationId].every(station => stationBindingVisible(auth, station, settings))) {
              return { ok: false, code: 'FORBIDDEN', message: 'هذا السجل خارج نطاق إشرافك' } as SyncOpResult;
            }
            if (hasTrashDependents(context.db, collection, id)) {
              return { ok: false, code: 'CONFLICT', message: 'لا يمكن حذف السجل نهائيًا ما دامت سجلات أخرى مرتبطة به.' } as SyncOpResult;
            }
          } else op = { ...op, d: { ...before, deletedAt: null } };
        } else if (!taskTrash && !folderTrash && isTrashCollection(collection) && before?.deletedAt && op.op === 'delete') {
          return { ok: false, code: 'FORBIDDEN', message: 'استخدم الحذف النهائي من سلة المحذوفات' } as SyncOpResult;
        } else if (!current && op.op === 'upsert' && typeof op.baseV === 'number' && op.baseV > 0 && isTrashCollection(collection)) {
          // A stale edit must not re-create a purged record.
          if (collection === 'bulletinStories' && op.upcomingAirStartedAt !== undefined) {
            return { ok: false, code: 'CONFLICT', message: 'لم تعد هذه القصة متاحة في النشرة. لم يُطبّق التعديل.' } as SyncOpResult;
          }
          return { ok: false, code: 'NOT_FOUND', message: 'لم يعد السجل موجوداً' } as SyncOpResult;
        }
        const module = moduleForRecord(collection, id, before, key => !!context.lookup('episodes', key)) ??
          moduleForRecord(collection, id, op.d, key => !!context.lookup('episodes', key));
        if (module && (!moduleAllowsRecord(auth, module, collection, before, context.lookup) ||
          !moduleAllowsRecord(auth, module, collection, op.d, context.lookup))) {
          return { ok: false, code: 'FORBIDDEN', message: MODULE_UNAVAILABLE } as SyncOpResult;
        }
        if (isPrivateRecord(collection)) {
          const owner = context.db.privateRecordOwner(collection, id);
          if ((owner && owner !== auth.user.id) || (collection === 'workspacePrefs' && id !== auth.user.id)) {
            return { ok: false, code: 'FORBIDDEN', message: 'هذا السجل الخاص غير متاح لك' } as SyncOpResult;
          }
          if (current && op.op === 'delete' && op.baseV !== current.v) {
            return { ok: false, code: 'CONFLICT', message: 'تغيّر السجل؛ راجع النسخة الحالية قبل حذفه', current } as SyncOpResult;
          }
          if (owner && !current && op.op === 'upsert' && collection !== 'workspacePrefs') {
            return { ok: false, code: 'CONFLICT', message: 'حُذف هذا السجل؛ أنشئ سجلًا جديدًا' } as SyncOpResult;
          }
        }
        if (taskTrash && !restore && op.op === 'upsert' && (before?.deletedAt || (isPlainObject(op.d) && op.d.deletedAt))) {
          if (current && !context.visible(auth, current, true)) {
            return { ok: false, code: 'FORBIDDEN', message: 'لا يمكن الوصول إلى هذا السجل' } as SyncOpResult;
          }
          return { ok: false, code: 'FORBIDDEN', message: 'استخدم سلة المحذوفات لاستعادة المهمة' } as SyncOpResult;
        }
        if (current && auth.user.stationScopeIds != null && ACCOUNT_STATION_READ_BOUND.has(collection) &&
            !context.visible(auth, current, true)) {
          return { ok: false, code: 'FORBIDDEN', message: 'هذا السجل خارج نطاق إشرافك' } as SyncOpResult;
        }
        if (current && (PRODUCTION_READ_BOUND.has(collection) || (collection === 'requests' && before?.storyCopy)) &&
            !context.visible(auth, current, restore || purgeTrash)) {
          return { ok: false, code: 'FORBIDDEN', message: 'هذه المادة الإنتاجية غير متاحة لك' } as SyncOpResult;
        }
        // Check the director's current position in the write transaction, including
        // queued offline edits. Never derive air status from a presenter's scroll.
        if (op.upcomingAirStartedAt !== undefined) {
          if (collection !== 'bulletinStories' || op.op !== 'upsert' || !Number.isSafeInteger(op.baseV) ||
              typeof op.upcomingAirStartedAt !== 'string' || op.upcomingAirStartedAt.length > 64 ||
              !isPlainObject(op.d) || (before && op.d.bulletinId !== before.bulletinId)) {
            return { ok: false, code: 'INVALID', message: 'طلب تعديل الخبر القادم غير صالح' } as SyncOpResult;
          }
          const bulletin = before?.bulletinId ? context.lookup('bulletins', before.bulletinId) : undefined;
          const live = bulletin && context.lookup('onAir', bulletin.id);
          if ((bulletin && !canRead(auth, 'bulletins', bulletin, context.lookup)) ||
              (live && !canRead(auth, 'onAir', live, context.lookup))) {
            return { ok: false, code: 'FORBIDDEN', message: 'متابعة هذه النشرة غير متاحة لك' } as SyncOpResult;
          }
          if (!current || current.deleted || !bulletin || !live ||
              !isUpcomingStory(bulletin, context.listData('bulletinStories'), live, id, op.upcomingAirStartedAt)) {
            return { ok: false, code: 'CONFLICT', message: 'تغيّر سير النشرة. لم يُطبّق التعديل. راجع الفقرة الحالية قبل المتابعة.',
              ...(current ? { current: context.readableRow(auth, current) } : {}) } as SyncOpResult;
          }
        }
        // This exact retry is a read of a committed receipt. It must not wait
        // for a desk editor's lock, take it over or replace the edited story.
        if (collection === 'news' && op.op === 'upsert' && op.baseV === undefined && !restore &&
            current && !current.deleted && before && isPlainObject(op.d) && context.visible(auth, current) &&
            sameFieldDispatch(auth, before, op.d)) {
          return { ok: true, row: context.readableRow(auth, current) };
        }
        const bulletinBase = collection === 'bulletinStories' && current && op.op === 'upsert' && isPlainObject(op.d) &&
          typeof op.baseV === 'number' && Number.isSafeInteger(op.baseV)
          ? current.v === op.baseV ? current.d : context.db.getHistoryVersion(collection, id, op.baseV) : null;
        const bulletinEdit = bulletinBase && current ? reconcileBulletinStory(bulletinBase, current.d, op.d) : null;
        const rankOnly = !!bulletinEdit?.rankOnly && (op.p === undefined || current?.p === op.p);
        // A move in the running order is independent of the current copy editor's lock.
        if (LOCKABLE_COLLECTIONS.has(collection) && current && !rankOnly) {
          const lock = context.db.getRow('editLocks', lockIdFor(collection, id))?.d;
          if (op.op === 'upsert' && lock?.revokedAt && lock.userId === auth.user.id && Date.now() - Date.parse(lock.revokedAt) < 120_000) {
            return { ok: false, code: 'CONFLICT', message: 'حررت الإدارة القفل. راجع أحدث نسخة واطلب التحرير مجددًا', current };
          }
          // Warnings never grant access, bypass deletion policy or merge a stale submission.
          const advisory = (collection === 'news' || collection === 'bulletinStories') &&
            op.op === 'upsert' && op.baseV === current.v && isPlainObject(op.d) && !op.d.deletedAt &&
            !before?.deletedAt && context.lookup('settings', SINGLETON_ID)?.editorialLockMode === 'warn';
          if (isLockActive(lock) && lock.userId !== auth.user.id && !advisory) {
            return {
              ok: false,
              code: 'CONFLICT',
              message: `${collection === 'episodes' ? 'الحلقة' : collection === 'bulletinStories' ? 'قصة النشرة' : 'الخبر'} قيد التحرير الآن لدى ${lock.userName}، لا يمكن حفظ تغييرات عليها حتى ينتهي`,
              current,
            } as SyncOpResult;
          }
        }

        if ((collection === 'episodes' || collection === 'programs') &&
            (op.op === 'delete' || (op.d?.deletedAt && !before?.deletedAt)) &&
            context.db.getRow('broadcastState', SINGLETON_ID)?.d?.liveLock) {
          return { ok: false, code: 'FORBIDDEN', message: 'قفل البث المباشر مفعّل: لا يمكن حذف البرامج أو الحلقات حتى يُرفع القفل', current } as SyncOpResult;
        }

        if (op.op === 'delete') {
          if (!current) return { ok: true, row: { c: collection, id, v: 0, p: 0, deleted: true } } as SyncOpResult;
          const denied = POLICIES[collection]({ auth, collection, kind: 'delete', before, after: null, list: context.listData });
          if (denied) return { ok: false, code: 'FORBIDDEN', message: denied, current } as SyncOpResult;
          if (collection === 'rosterPlans' && (typeof op.baseV !== 'number' || op.baseV !== current.v)) {
            return { ok: false, code: 'CONFLICT', message: 'تغيّر سجل الدوام؛ حدّثه قبل الحذف', current } as SyncOpResult;
          }
          if ((taskTrash || folderTrash) && !purgeTrash) {
            if (!before.deletedAt && (folderTrash || op.baseV !== undefined) && op.baseV !== current.v) {
              return { ok: false, code: 'CONFLICT', message: 'تغيّر السجل؛ راجع النسخة الحالية قبل حذفه', current } as SyncOpResult;
            }
            if (before.deletedAt) return { ok: true, row: context.readableRow(auth, current) } as SyncOpResult;
            const after = { ...before, deletedAt: new Date().toISOString() };
            const row = context.db.writeRow(collection, id, after, current.p, auth.user.id);
            if (collection === 'tasks') context.db.setMeta('account_station_binding_rev', String(context.db.currentRev()));
            if (collection === 'tasks') updateWorkReminders(context.db, collection, id, null);
            context.auditLifecycle(collection, before, after, auth, ip);
            return { ok: true, row: context.readableRow(auth, row) } as SyncOpResult;
          }
          const uploadId = collection === 'media' ? uploadIdFromMedia(before) : null;
          const workUploadIds = collection === 'productionCards' || collection === 'tasks' ? workUploadIdsFromEntity(before) : [];
          const row = context.db.deleteRow(collection, id, auth.user.id)!;
          if (collection === 'users' || collection === 'roles' || collection === 'settings') {
            const issue = privilegedTotpChangeError(context.db);
            if (issue) throw new SyncReject('FORBIDDEN', issue);
          }
          if (collection === 'news') revokeDeliveryApproval(context.db, id);
          if (purgeTrash) recordAuditEntry(context.db, auth.user, 'TRASH_PURGE', collection, id, 'WARNING',
            `حذف نهائي من السلة بعد التأكيد · نسخة ${current.v}`, ip);
          if (['users', 'productionCards', 'requests', 'tasks'].includes(collection)) {
            context.db.setMeta('account_station_binding_rev', String(context.db.currentRev()));
          }
          if (collection === 'bulletinStories' && before) resolveStoryActions(context.db, before);
          if (collection === 'productionCards') settleCardNotifications(context.db, id);
          if (collection === 'users') {
            context.db.deleteCredentials(id);
            context.db.deleteUserSessions(id);
            context.db.deleteUserPushSubscriptions(id);
            changeBus.emit('session-revoked', { userId: id });
          }
          context.auditAdministration(collection, before, null, auth, ip);
          if (uploadId) removeUnreferencedMediaUpload(context.db, context.dataDir, uploadId);
          for (const workUploadId of workUploadIds) removeUnreferencedWorkUpload(context.db, context.dataDir, workUploadId);
          return { ok: true, row } as SyncOpResult;
        }

        if (!isPlainObject(op.d)) return { ok: false, code: 'INVALID', message: 'بيانات غير صالحة' } as SyncOpResult;
        const size = Buffer.byteLength(JSON.stringify(op.d));
        if (size > MAX_ENTITY_BYTES) return { ok: false, code: 'INVALID', message: 'حجم السجل يتجاوز الحد المسموح' } as SyncOpResult;

        const kind: WriteKind = current ? 'update' : 'create';
        // A card written from an older version (offline, or while a colleague saved) is merged when
        // the two sides touched different things; the merged card then passes the usual rules.
        const writeOp = cardWriteOp ?? op;
        let incoming: any = writeOp.d;
        if (collection === 'bulletinStories' && before?.customFieldValues && !Object.hasOwn(incoming, 'customFieldValues')) {
          incoming = { ...incoming, customFieldValues: before.customFieldValues };
        }
        // Older clients omit these fields. Only an explicit empty string clears the copy.
        if (collection === 'bulletinStories' && before) {
          for (const field of ['montageGraphicText', 'presenterNote']) {
            if (before[field] !== undefined && !Object.hasOwn(incoming, field)) incoming = { ...incoming, [field]: before[field] };
          }
        }
        if (current && op.baseV !== undefined && op.baseV !== current.v && MERGE_COLLECTIONS.has(collection)) {
          const base = cardPartialBase(context.db, op, current);
          if (base) {
            const partial = verifyCardPartialReplay({auth, current, base, op: writeOp, list: context.listData,
              lookup: context.lookup, visible: context.visible(auth, current)});
            if (partial === 'match') return { ok: true, row: context.readableRow(auth, current) };
            if (partial === 'forbidden') return { ok: false, code: 'FORBIDDEN', message: 'التسليم غير متاح بصلاحياتك الحالية' };
            if (partial === 'conflict') return { ok: false, code: 'CONFLICT', message: 'تغيّر محتوى التسليم أو سبق استخدام معرّفه' };
          }
          incoming = base ? mergeCardChanges(base, writeOp.d as any, current.d) : null;
        }
        if (collection === 'bulletinStories' && current && current.v !== op.baseV) incoming = bulletinEdit?.data;
        if (current && op.baseV !== undefined && op.baseV !== current.v && !((MERGE_COLLECTIONS.has(collection) || collection === 'bulletinStories') && incoming)) {
          return {
            ok: false,
            code: 'CONFLICT',
            message: 'تم تعديل هذا السجل من مستخدم آخر، تم تحميل أحدث نسخة',
            current,
          } as SyncOpResult;
        }
        if (current && op.baseV === undefined && !APPEND_ONLY_COLLECTIONS.has(collection)) {
          if (collection === 'comments' && !restore && !current.deleted && before &&
            context.visible(auth, current) && sameFieldUpdate(before, incoming, auth.user.id)) {
            return { ok: true, row: context.readableRow(auth, current) };
          }
          // Client thought this was new but the id already exists (created elsewhere).
          return { ok: false, code: 'CONFLICT', message: 'السجل موجود مسبقاً', current } as SyncOpResult;
        }

        let after: any = { ...incoming };
        // Old settings clients may omit this server-managed catalog; omission must not erase it.
        if (collection === 'settings' && before?.administrativeRequestCategories !== undefined && after.administrativeRequestCategories === undefined) {
          after.administrativeRequestCategories = before.administrativeRequestCategories;
        }
        const aiReviewRequest = collection === 'news' || collection === 'bulletinStories'
          ? prepareAiReview(before, after) : undefined;
        if (COLLECTIONS[collection].kind === 'list') after.id = id;
        if (collection === 'productionCards' && !auth.can('media.view')) {
          const attachedIds = Array.isArray(before?.mediaIds) ? before.mediaIds : [];
          const submittedIds = after.mediaIds;
          const sameIds = Array.isArray(submittedIds) && submittedIds.length === attachedIds.length &&
            [...submittedIds].sort().every((value, index) => value === [...attachedIds].sort()[index]);
          if (submittedIds !== undefined && !sameIds) {
            throw new SyncReject('FORBIDDEN', 'لا تملك صلاحية تغيير مرفقات مكتبة الوسائط في هذا التكليف');
          }
          if (before && attachedIds.length) after.mediaIds = attachedIds;
          const previousLogCount = Array.isArray(before?.log) ? before.log.length : 0;
          const newEntries = Array.isArray(after.log) ? after.log.slice(previousLogCount) : [];
          for (const entry of newEntries) {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
            if (Array.isArray(entry.mediaIds) && entry.mediaIds.length) {
              throw new SyncReject('FORBIDDEN', 'لا تملك صلاحية إرفاق مواد المكتبة بهذا التسليم');
            }
            const rangeMediaId = entry.partial?.range?.mediaId;
            if (typeof rangeMediaId === 'string' && context.db.getRow('media', rangeMediaId, true)) {
              throw new SyncReject('FORBIDDEN', 'لا تملك صلاحية ربط نطاق زمني بمادة من مكتبة الوسائط');
            }
          }
        }
        const productionStation = rehearseProductionStation
          ? prepareProductionStationCreate(context.db, auth, collection, id, before, after)
          : undefined;
        if (productionStation) after = productionStation.row;
        const newsStation = rehearseNewsStation ? prepareNewsStationCreate(context.db, auth, id, before, after) : undefined;
        if (newsStation) after = newsStation.row;
        after = stamp(collection, after, auth, ip);
        if (collection === 'media') after = canonicalMediaAsset(after);
        if (collection === 'news') {
          after = canonicalNewsItem(after);
          checkMediaTimeline(context, auth, collection, before, after);
          checkNewsGraphics(context.db, auth, context.graphicsStudioDrafts === true, before, after);
          if (before?.fieldDispatchFingerprint) after.fieldDispatchFingerprint = before.fieldDispatchFingerprint;
          else delete after.fieldDispatchFingerprint;
          if (!restore) {
            // A queued field request may arrive hours after it was written.
            if (!before?.breakingRequest && after.breakingRequest) {
              after.breakingRequest = { ...after.breakingRequest, at: new Date().toISOString() };
              after.stationId = before?.stationId ?? auth.user.stationId;
            }
            if (before?.deskAlertCount === undefined) delete after.deskAlertCount;
            else after.deskAlertCount = before.deskAlertCount;
          }
        }
        if (collection === 'users' && before) {
          for (const field of ['workflowRoles', 'workflowDelegations'] as const) {
            if (!Object.hasOwn(after, field) && Object.hasOwn(before, field)) after[field] = before[field];
          }
        }
        if ((collection === 'media' || folderTrash) && before && after.deletedAt) after.deletedAt = new Date().toISOString();
        const target = collection === 'productionCards' ? after.target : null;
        if (target && (target.kind === 'episode' || target.kind === 'bulletin') &&
            (target.kind !== before?.target?.kind || target.id !== before?.target?.id)) {
          const targetCollection = target.kind === 'episode' ? 'episodes' : 'bulletins';
          const material = typeof target.id === 'string' ? context.lookup(targetCollection, target.id) : null;
          if (!material || material.deletedAt || !canRead(auth, targetCollection, material, context.lookup)) {
            return { ok: false, code: 'FORBIDDEN', message: 'لا تملك صلاحية ربط هذه المادة الإنتاجية' } as SyncOpResult;
          }
        }
        if ((collection === 'bulletinStories' || collection === 'onAir') && !canRead(auth, collection, after, context.lookup)) {
          return { ok: false, code: 'FORBIDDEN', message: 'المادة الإنتاجية المرتبطة غير متاحة لك' } as SyncOpResult;
        }
        if (collection === 'savedNewsFilters') {
          const now = new Date().toISOString();
          after = { ...after, ownerId: auth.user.id, createdAt: before?.createdAt || now, updatedAt: now,
            name: typeof after.name === 'string' ? after.name.trim() : after.name };
        }
        if (collection === 'workspacePrefs') {
          const chatInbox = after.chatInbox ?? before?.chatInbox;
          const dashboardSections = after.dashboardSections ?? before?.dashboardSections;
          after = {
            id, ownerId: auth.user.id, workSections: sanitizeWorkSections(after.workSections ?? before?.workSections),
            ...(chatInbox ? { chatInbox: sanitizeChatInbox(chatInbox, departmentsOf(context.db.getRow('settings', 'singleton')?.d)) } : {}),
            ...(dashboardSections ? { dashboardSections: sanitizeDashboardPreferences(dashboardSections) } : {}),
            updatedAt: new Date().toISOString(),
          };
        }
        if (restore && collection === 'personalTasks') {
          try {
            after = preparePersonalTask(id, auth.user.id, after, before);
          } catch (error) {
            throw new SyncReject('INVALID', error instanceof Error ? error.message : 'المهمة الشخصية غير صالحة');
          }
        }
        if (collection === 'pronunciationTerms') {
          const now = new Date().toISOString();
          after = { id, term: after.term, pronunciation: after.pronunciation, note: after.note, enabled: after.enabled,
            createdBy: before?.createdBy || auth.user.id, createdAt: before?.createdAt || now, updatedBy: auth.user.id, updatedAt: now };
        }
        if (collection === 'requests' && (before?.storyCopy || after.storyCopy !== undefined) &&
            (after.deletedAt || (before && (before.departmentId !== after.departmentId || before.addressedToId !== after.addressedToId)))) {
          throw new SyncReject('INVALID', 'لا يمكن تغيير وجهة طلب القصة أو نقله إلى سجل محذوف');
        }
        if (collection === 'requests' && !after.deletedAt) {
          const destination = after.addressedToId;
          const requestSettings = context.db.getRow('settings', SINGLETON_ID)?.d;
          const requestDepartments = departmentsOf(requestSettings);
          after = stampRequest(before, after, auth, requestDepartments, stationsOf(requestSettings));
          if (!before && !after.departmentId && after.type !== 'GENERAL') throw new SyncReject('INVALID', 'اختر قسم التنفيذ المتاح لهذا الاختصاص والمحطة ثم أعد إرسال الطلب');
          if (supportTrack(after.type) && (!before || destination !== before.addressedToId)) {
            const member = typeof destination === 'string' ? context.db.getRow('users', destination)?.d : undefined;
            const recipient = member && buildAuthContext(context.db, member, 'support-recipient');
            if (!recipient || !moduleAllowed(recipient, 'requests') || !(recipient.can('requests.view') || recipient.can('requests.manage') || recipient.can('requests.create'))) {
              throw new SyncReject('INVALID', 'المستلم لا يستطيع الوصول إلى طلبات المساندة');
            }
            after = { ...after, addressedToId: member.id, addressedToName: member.fullName };
            if (before) after.history = [...after.history, { status: after.status, byId: auth.user.id, byName: auth.user.fullName, at: after.updatedAt,
              redirectedFromId: before.addressedToId, note: `أُعيد التوجيه إلى ${member.fullName}` }];
          } else if (after.addressedToId && (!before || destination !== before.addressedToId)) {
            // A named colleague must be a real, active member of the receiving department.
            const member = context.db.getRow('users', String(after.addressedToId))?.d;
            if (!member || !requestRecipientMatches(member, after.departmentId, after.stationId, requestDepartments, requestSettings)) {
              throw new SyncReject('INVALID', 'الزميل المختار ليس من القسم المنفذ للطلب');
            }
            const recipient = buildAuthContext(context.db, member, 'request-recipient');
            if (!moduleAllowed(recipient, 'requests', after.stationId) || !canOpenScreen('requests', findUserRole(member, recipient.roles), recipient.can, member.role === 'SUPER_ADMIN')) throw new SyncReject('INVALID', 'المستلم لا يستطيع الوصول إلى وحدة الطلبات');
            after = { ...after, addressedToName: member.fullName };
          }
        }
        if (collection === 'episodes' && !after.deletedAt) {
          checkEpisodeNewsLinks(context.db, auth, before, after);
          checkEpisodeKnowledgeLinks(context.db, auth, before, after);
          checkEpisodeGraphics(context.db, auth, context.graphicsStudioDrafts === true, before, after);
        }
        let handover: AirControlAction | undefined;
        let recoveryReason = '';
        if (collection === 'onAir') {
          const action = after.controlAction;
          const request = before?.controlRequest;
          const owner = before?.operatorId;
          const parent = context.lookup('episodes', id) || context.lookup('bulletins', id);
          const stationId = parent?.stationId || parent?.ownerStationId;
          const inScope = (actor: AuthContext) => parent && !parent.deletedAt &&
            moduleAllowed(actor, 'air', stationId) &&
            stationBindingVisible(actor, stationId, context.lookup('settings', SINGLETON_ID));
          if (!inScope(auth)) throw new SyncReject('FORBIDDEN', 'هذه المادة خارج نطاق التحكم في محطتك.');
          if (action !== undefined) {
            if (before?.status !== 'LIVE' || !owner || after.status !== 'LIVE' || after.episodeId !== before.episodeId ||
                after.currentSegmentId !== before.currentSegmentId || !auth.can('onair.control') || !moduleAllowed(auth, 'air')) {
              throw new SyncReject('FORBIDDEN', 'تعذّر تسليم التحكم. راجع حالة الهواء وصلاحياتك.');
            }
            // A handover must never move the rundown or change its log or timings.
            after = { ...before };
            if (action === 'request' && owner !== auth.user.id && !request) {
              after.controlRequest = { userId: auth.user.id, name: auth.user.fullName, at: new Date().toISOString() };
            } else if (owner !== auth.user.id && (action === 'takeover' || (action === 'recover' && request))) {
              if (auth.user.role !== 'SUPER_ADMIN') throw new SyncReject('FORBIDDEN', 'استرداد التحكم مخصّص لمدير النظام المخوّل بالبث.');
              // Keep the waiting period for recovery requests from older clients.
              if (action === 'recover' && airRecoveryWait(before, Date.now()) !== 0) throw new SyncReject('FORBIDDEN', 'انتظر دقيقتين من الطلب أو آخر انتقال أو تسليم، أيّها أحدث.');
              const error = recoveryReasonError(incoming.recoveryReason);
              if (error) throw new SyncReject('INVALID', error);
              recoveryReason = incoming.recoveryReason.trim().replace(/\s+/g, ' ');
              after.operatorId = auth.user.id;
              after.operatorName = auth.user.fullName;
              after.transferredAt = new Date().toISOString();
              delete after.controlRequest;
            } else if (action === 'accept' && request && owner === auth.user.id) {
              const user = context.db.getRow('users', request.userId)?.d;
              const recipient = user && !user.deletedAt && user.isActive !== false && buildAuthContext(context.db, user, 'air-recipient');
              if (!recipient || !recipient.can('onair.control') || !inScope(recipient) ||
                  !canRead(recipient, 'onAir', before, context.lookup)) {
                throw new SyncReject('FORBIDDEN', 'لم يعد المستلم مخوّلًا للتحكم في البث.');
              }
              after.operatorId = user.id;
              after.operatorName = user.fullName;
              after.transferredAt = new Date().toISOString();
              delete after.controlRequest;
            } else if (request && ((action === 'decline' && owner === auth.user.id) ||
                       (action === 'cancel' && request.userId === auth.user.id))) {
              delete after.controlRequest;
            } else {
              return { ok: false, code: 'CONFLICT', message: 'تغيّر طلب تسليم التحكم. حدّث شاشة الهواء.', current };
            }
            handover = action;
          } else {
            if (before?.status === 'LIVE' && owner && owner !== auth.user.id) {
              return { ok: false, code: 'CONFLICT', message: 'يتحكم زميل آخر في البث. اطلب تسلّم التحكم أولًا.', current };
            }
            const show = findShow(String(after.episodeId), context.listData);
            if (after.status === 'LIVE' && before?.status !== 'LIVE' && episodeAiReviewPending(show)) {
              throw new SyncReject('FORBIDDEN', AI_REVIEW_REQUIRED);
            }
            after = stampOnAir(before, after, auth, show);
            if (before?.status === 'LIVE' && after.status === 'LIVE') {
              if (request) after.controlRequest = request;
              if (before.transferredAt) after.transferredAt = before.transferredAt;
            }
          }
        }
        if ((collection === 'bulletins' || collection === 'programs') && !after.deletedAt) {
          if (before?.stationId && !Object.hasOwn(after, 'stationId')) after.stationId = before.stationId;
          if (before?.ownerStationId && !Object.hasOwn(after, 'ownerStationId')) after.ownerStationId = before.ownerStationId;
        }
        if (collection === 'bulletins' && !after.deletedAt) {
          // The editor's name comes from the directory, never from the client.
          const editor = after.editorId ? context.db.getRow('users', String(after.editorId))?.d : null;
          if (after.editorId && (!editor || editor.isActive === false)) throw new SyncReject('INVALID', 'محرر النشرة غير موجود أو موقوف');
          after = { ...after, editorName: editor?.fullName, createdAt: before?.createdAt ?? after.createdAt ?? new Date().toISOString() };
        }
        if (collection === 'bulletinStories') checkMediaTimeline(context, auth, collection, before, after);
        if (collection === 'bulletinStories' && !after.deletedAt) {
          const bulletin = context.db.getRow('bulletins', String(after.bulletinId))?.d;
          if (after.approvedOgraf != null) {
            const reference = approvedOgrafReferenceSchema.safeParse(after.approvedOgraf);
            if (!reference.success) throw new SyncReject('INVALID', 'مرجع قالب الجرافيك غير صالح.');
            const introduced = !sameApprovedOgrafReference(before?.approvedOgraf, reference.data) ||
              before?.bulletinId !== after.bulletinId || before?.killed || before?.deletedAt;
            if (introduced) {
              if (!context.graphicsStudioDrafts || !bulletin || bulletin.deletedAt || isArchivedOgraf(context.db, reference.data) ||
                !canAttachApprovedOgraf(context.db, auth, reference.data, bulletin)) {
                throw new SyncReject('FORBIDDEN', 'لا يتاح إصدار قالب الجرافيك المعتمد في نطاق هذه النشرة.');
              }
              if (bulletin.status !== 'PLANNING' || context.db.getRow('onAir', bulletin.id)?.d.status === 'LIVE') {
                throw new SyncReject('INVALID', 'يمكن إدراج قالب جرافيك معتمد في نشرة قيد الإعداد فقط.');
              }
            }
          }
          const introducingNews = !before || before.bulletinId !== after.bulletinId ||
            before.newsId !== after.newsId || before.deletedAt || before.killed;
          if (introducingNews && after.newsId != null && after.newsId !== '' &&
            (typeof after.newsId !== 'string' || !ENTITY_ID_PATTERN.test(after.newsId))) {
            throw new SyncReject('INVALID', 'مرجع الخبر غير صالح');
          }
          if (introducingNews && !after.killed && typeof after.newsId === 'string' && after.newsId) {
            // Recheck both ends inside the write transaction. A picker may have been
            // left open while a station grant was revoked or the show went live.
            const sourceNews = context.db.getRow('news', after.newsId);
            const access = coverageRecordAccess(context.db, auth);
            if (!access.canRead('news', sourceNews)
              || !stationBindingVisible(auth, sourceNews.d.ownerStationId, access.settings)
              || !stationBindingVisible(auth, bulletin?.stationId, access.settings)
              || !stationBindingVisible(auth, bulletin?.ownerStationId, access.settings)) {
              throw new SyncReject('FORBIDDEN', 'لا يمكن إتاحة الخبر أو النشرة ضمن صلاحياتك الحالية.');
            }
            if (!before || before.newsId !== after.newsId) {
              if (!bulletin || bulletin.deletedAt || bulletin.status !== 'PLANNING'
                || context.db.getRow('onAir', bulletin.id)?.d.status === 'LIVE') {
                throw new SyncReject('INVALID', 'اختر نشرة قيد الإعداد لإضافة الخبر.');
              }
              if (!PULLABLE_NEWS.includes(sourceNews.d.status)) {
                throw new SyncReject('INVALID', 'تغيّرت حالة الخبر. يلزم إرساله للمراجعة قبل إضافته إلى النشرة.');
              }
              if (sourceNews.d.aiAssisted) after.aiAssisted = true;
            }
            // Check in the same canonical transaction as the upsert. PostgreSQL's outer transaction
            // takes the shared writer lock before policy/entity reads; a stale tab cannot race this check.
            const matching = context.db.listBulletinStories(String(after.bulletinId)).filter(row =>
              row.id !== id && !row.d.deletedAt && !row.d.killed && row.d.newsId === after.newsId);
            if (matching.length) {
              // The dedicated «من نشرة أخرى» picker intentionally allows distinct, referenced
              // occurrences. An invented, inaccessible or already-copied source is not an override.
              const source = typeof after.sourceStoryId === 'string' ? context.db.getRow('bulletinStories', after.sourceStoryId) : null;
              const isExplicitCopy = source && source.d.bulletinId !== after.bulletinId &&
                source.d.newsId === after.newsId && !source.d.deletedAt && !source.d.killed &&
                context.visible(auth, source) && !matching.some(row => row.d.sourceStoryId === source.id);
              if (!isExplicitCopy) return { ok: false, code: 'CONFLICT',
                message: 'هذا الخبر موجود في النشرة بالفعل؛ افتح القصة الموجودة بدل إضافة نسخة جديدة.' } as SyncOpResult;
            }
          }
          checkBulletinOgrafUsage(context.db, auth, context.graphicsStudioDrafts === true, bulletin, before, after);
          checkKnowledgeLinks(context.db, auth, before?.knowledgeRefs, after.knowledgeRefs, bulletin, bulletin?.status === 'PLANNING');
          after = stampBulletinMediaReview(context.db, before, stampBulletinStory(before, after, auth, bulletin));
        }
        if (collection === 'cues') after = stampCue(before, after, auth);
        if (collection === 'notifications') {
          if (before?.userId === auth.user.id && typeof after.isRead === 'boolean' && after.isRead !== before.isRead) {
            const generic = taskNoticeSnapshot(before);
            if (generic) {
              // A client echoing the projection may update read status, not the stored private snapshot.
              if ((after.title !== generic.title && after.title !== before.title) ||
                  (after.message !== generic.message && after.message !== before.message)) {
                throw new SyncReject('FORBIDDEN', 'لا يمكن تعديل نص إشعار المهمة عند تغيير حالة القراءة');
              }
              after.title = before.title;
              after.message = before.message;
            }
          }
          const createdAt = before?.createdAt ?? (typeof after.createdAt === 'string' && Number.isFinite(Date.parse(after.createdAt)) ? after.createdAt : new Date().toISOString());
          after = {
            ...after,
            senderId: before ? before.senderId : auth.user.id,
            createdAt,
            ...(before ? {} : { isRead: after.userId !== auth.user.id ? false : Boolean(after.isRead) }),
          };
        }
          if (collection === 'tasks') {
            const assigneeId = taskAssigneeId(after);
            const member = assigneeId ? context.db.getRow('users', String(assigneeId))?.d : null;
            const status = after.status === 'DONE' ? 'COMPLETED' : after.status;
            const finished = status === 'COMPLETED';
            const now = new Date().toISOString();
            const canonicalTask = canonicalTaskPayload(after);
            const checklist = Array.isArray(after.checklist)
              ? after.checklist.map((item: any) => {
                  const prev = Array.isArray(before?.checklist)
                    ? before.checklist.find((p: any) => p?.id === item?.id)
                    : undefined;
                  if (item?.done) {
                    return {
                      ...item,
                      doneAt: prev?.done && prev.doneAt ? prev.doneAt : now,
                      doneById: prev?.done && prev.doneById ? prev.doneById : auth.user.id,
                    };
                  }
                  const { doneAt: _da, doneById: _db, ...undone } = item || {};
                  return undone;
                })
              : after.checklist;
            // Completion time is the server's, so output can be measured per period.
            after = stampTaskWorkflow(before, {
              ...canonicalTask,
              ...(checklist !== undefined ? { checklist } : {}),
              status,
              cgTitleEdited: before?.cgOrigin && (before.cgTitleEdited || before.title !== after.title) ? true : undefined,
              assigneeId,
              assigneeName: assigneeId ? (member?.fullName || after.assigneeName || after.assignedToName) : undefined,
              creatorId: before?.creatorId || auth.user.id,
              creatorName: before?.creatorName || auth.user.fullName,
              createdAt: before?.createdAt || now,
              completedAt: finished ? before?.completedAt || now : undefined,
            }, auth.user.id, now);
          }
          if (collection === 'reviewThreads') {
            const now = new Date().toISOString();
            after = { ...after, createdById: before?.createdById || auth.user.id, createdAt: before?.createdAt || now,
              resolvedById: after.resolved ? (before?.resolved && before.resolvedById || auth.user.id) : undefined,
              resolvedAt: after.resolved ? (before?.resolved && before.resolvedAt || now) : undefined };
          }
          if (collection === 'comments' && !before && !after.deletedAt) {
          const known = new Set(context.listData('users').filter((u: any) => u.isActive !== false).map((u: any) => u.id));
          after = {
            ...after,
            text: String(after.text).trim(),
            mentions: [...new Set<string>((after.mentions || []).filter((id: string) => known.has(id) && id !== auth.user.id))],
            authorId: auth.user.id,
            authorName: auth.user.fullName,
            createdAt: new Date().toISOString(),
          };
        }
        if (collection === 'roster' && !after.deletedAt) {
          // A rollback copy in 9.5 can carry an unused suffix field on a legacy base ID.
          // Repair only the matching persisted row during an authorized explicit update.
          if (kind === 'update' && before && !current?.deleted && !before.deletedAt &&
              canonicalLegacyRosterCopy(before) !== before) {
            const immutable = ['id', 'assignmentId', 'date', 'stationId', 'departmentId', 'shift',
              'userId', 'startTime', 'endTime', 'shiftLabel'] as const;
            if (immutable.some(field => after[field] !== before[field]))
              throw new SyncReject('FORBIDDEN', 'لا يمكن تغيير هوية أو ساعات مناوبة منسوخة؛ راجع الدوام');
            after = canonicalLegacyRosterCopy(after);
          }
          // The person on duty must be a real, active colleague; their name comes from the server.
          const member = context.db.getRow('users', String(after.userId))?.d;
          if (!member || member.isActive === false) {
            return { ok: false, code: 'INVALID', message: 'الموظف غير موجود أو موقوف' } as SyncOpResult;
          }
          after = { ...after, userName: member.fullName, createdBy: before?.createdBy ?? auth.user.id };
        }
        if (collection === 'media') {
          // Ownership decides who may delete a file, so it is set by the server and never changes.
          // Folder discovery can label the uploader differently from the owner.
          // Preserve each stored field, including absent legacy display names.
          after = kind === 'create'
            ? { ...after, ownerId: auth.user.id, ownerName: auth.user.fullName, uploadedById: auth.user.id, uploadedByName: auth.user.fullName }
            : { ...after, ownerId: before?.ownerId, ownerName: before?.ownerName, uploadedById: before?.uploadedById, uploadedByName: before?.uploadedByName };
        }

        if (collection === 'diary' || collection === 'resources' || collection === 'bookings') {
          const now = new Date().toISOString();
          after = { ...after, createdAt: before?.createdAt ?? now, updatedAt: now };
          if (collection === 'diary') after = { ...after, createdById: before?.createdById ?? auth.user.id, createdByName: before?.createdByName ?? auth.user.fullName };
          if (collection === 'bookings') {
            delete after.stationAtDeletion;
            after = { ...after, bookedById: before?.bookedById ?? auth.user.id, bookedByName: before?.bookedByName ?? auth.user.fullName };
            if (!after.assigneeId) after.assigneeId = after.bookedById;
          }
        }
          if (collection === 'productionPeople') {
            const now = new Date().toISOString();
            after = { ...after, name: typeof after.name === 'string' ? after.name.trim() : after.name, createdAt: before?.createdAt ?? now, updatedAt: now };
          }
          if (collection === 'notificationPrefs') after = { ...after, updatedAt: new Date().toISOString() };
        if (collection === 'users') {
          // Sign-in time is the server's record (set at login), never the browser's: empty until the first sign-in.
          if (before?.lastLogin) after.lastLogin = before.lastLogin;
          else delete after.lastLogin;
        }
        if (collection === 'settings') {
          if (after.cardStepTypes) after.cardStepTypes = recordStepWeights(stepTypesOf(before), after.cardStepTypes, new Date().toISOString());
          // Removed stations keep their name in the archive (history of finished work); browsers cannot rewrite it.
          after.stationsArchive = archiveRemovedStations(stationsOf(before), stationsOf(after), stationsArchiveOf(before));
          if (!after.stationsArchive.length) delete after.stationsArchive;
        }

        if (collection === 'news' || collection === 'requests' || collection === 'productionCards') {
          if (before?.messageOrigin) after.messageOrigin = before.messageOrigin;
          else if (after.messageOrigin) {
            const message = readableActionMessage(context.db, auth, after.messageOrigin.messageId);
            if (!message) throw new SyncReject('FORBIDDEN', 'مصدر الرسالة غير متاح');
            after.messageOrigin = messageActionOrigin(message);
          }
        }
        if (collection === 'tasks' || collection === 'productionCards') {
          if (before?.contextSnapshot !== undefined) after.contextSnapshot = before.contextSnapshot;
          else delete after.contextSnapshot;
        }
        if (collection === 'chatReads') {
          const departments = departmentsOf(context.db.getRow('settings', SINGLETON_ID)?.d);
          after = { ...after, seen: discardUnchangedLegacyChatReads(after.seen, before?.seen, departments) };
          if (after.id === auth.user.id && after.userId === auth.user.id) {
            const invalid = chatReadsError(after, auth.user.id, departments);
            if (invalid) return { ok: false, code: 'INVALID', message: invalid, current } as SyncOpResult;
          }
        }
        const policyAfter = collection === 'editLocks' ? { ...after, explicit: incoming.explicit === true } : after;
        // Compare equivalent representations. Older destination uploads stored
        // both url and fileUrl, while every incoming media write is canonical.
        const policyBefore = collection === 'media' && before ? canonicalMediaAsset(before) : before;
        const denied = POLICIES[collection]({ auth, collection, kind, before: policyBefore, after: policyAfter, list: context.listData, verifiedAirHandover: !!handover });
        if (denied) return { ok: false, code: 'FORBIDDEN', message: denied, current } as SyncOpResult;
        if(collection==='roster'||collection==='rosterPlans'){const rest=rosterMutationRestIssue(context.db,collection,before,after);if(rest)return {ok:false,code:'FORBIDDEN',message:rest,current} as SyncOpResult;}
        if (collection === 'requests' && after.storyCopy) checkStoryCopyRequest(context.db, auth, before, after);

        if (collection === 'tasks') {
          if (!after.deletedAt) after = stampTaskContextSnapshot(context.db, before, after, auth);
          after = stampWorkDeliverables(context.db, before, after, auth);
          if (!after.deletedAt && after.historyReason !== undefined && (typeof after.historyReason !== 'string' || after.historyReason.trim().length > TASK_HISTORY_REASON_LIMIT)) {
            throw new SyncReject('INVALID', 'يجب ألا يزيد سبب التعديل على 500 حرف');
          }
          if (after.deletedAt) {
            delete after.historyReason;
            after.editHistory = before?.editHistory;
          } else {
            const memberId = taskAssigneeId(after);
            const member = memberId ? context.db.getRow('users', memberId)?.d : undefined;
            after = stampTaskTimeline(before, after, {
              id: auth.user.id, name: auth.sessionId === 'scheduler' ? 'جدولة المهام' : auth.user.fullName,
              assigneeName: member?.fullName, now: new Date().toISOString(),
            });
          }
        }
        if (collection === 'news' && (before?.digitalPackage !== undefined || after.digitalPackage !== undefined)) {
          const prepared = prepareDigitalPackage(before, after, { id: auth.user.id, canApprove: auth.can('news.approve'), now: new Date().toISOString() });
          if (prepared.error) return { ok: false, code: 'FORBIDDEN', message: prepared.error, current } as SyncOpResult;
          after = { ...after, digitalPackage: prepared.value };
        }
        if (collection === 'messages') after = stampMessage(context.db, after, auth);
        if (collection === 'conversations') {
          const now = new Date().toISOString();
          const ownerId = before ? (after.ownerId || before.ownerId) : auth.user.id;
          const owner = context.db.getRow('users', ownerId)?.d;
          after = { ...after, name: String(after.name).trim(), ownerId, ownerName: owner?.fullName || before?.ownerName || auth.user.fullName, adminIds: after.adminIds || [], createdAt: before?.createdAt || now, updatedAt: now };
        }
        if (collection === 'chatReads') after = { id, userId: auth.user.id, seen: after.seen, updatedAt: new Date().toISOString() };
        if (collection === 'workflowTemplates' && !after.deletedAt) {
          const now = new Date().toISOString();
          after = stampWorkflowPublication(before, { ...after, name: String(after.name).trim(), builtIn: before?.builtIn === true || undefined, createdById: before?.createdById ?? auth.user.id, createdByName: before?.createdByName ?? auth.user.fullName, createdAt: before?.createdAt ?? now, updatedAt: now }, auth.user, now);
        }
        if (collection === 'productionCards') {
          if (!after.deletedAt) {
            // Stamped after the policy so the rules compare exactly what the browser sent.
            const users = new Map<string, any>(context.listData('users').map((u: any) => [u.id, u]));
            // Library items attached to a card must exist; their titles go into the trail.
            const mediaTitle = (mediaId: string) => {
              const item = context.db.getRow('media', mediaId)?.d;
              if (item?.privateMessageMedia) return item.ownerId === auth.user.id && !item.deletedAt ? 'مرفق رسالة خاص' : undefined;
              return item && !item.deletedAt ? String(item.title || item.originalName || item.fileName || 'ملف') : undefined;
            };
            const attached = new Set(before?.mediaIds || []);
            if ((after.mediaIds || []).some((mid: string) => !attached.has(mid) && !mediaTitle(mid))) throw new SyncReject('INVALID', 'الملف المرفق غير موجود في مكتبة الوسائط');
            after = stampCardContextSnapshot(context.db, before, stampCard(before, after, auth.user, users, stepTypesOf(context.db.getRow('settings', SINGLETON_ID)?.d), auth.can('cards.manage'), { mediaTitle }), auth);
          }
          after = stampWorkDeliverables(context.db, before, after, auth);
        }
        if (collection === 'users') {
          // 2FA status is owned by the server (enrolment endpoints), never by the client.
          after.twoFactorEnabled = !!context.db.getCredentials(id)?.totpEnabled;
          // A station removed later does not block other edits to its former members.
          const settings = context.db.getRow('settings', SINGLETON_ID)?.d;
          const stationUnknown = after.stationId && after.stationId !== before?.stationId && !stationsOf(settings).some((s) => s.id === after.stationId);
          const scopeChanged = JSON.stringify([after.managedStationIds ?? null, after.managedGroupIds ?? null]) !== JSON.stringify([before?.managedStationIds ?? null, before?.managedGroupIds ?? null]);
          const scopeInvalid = scopeChanged ? managedScopeError(after, stationsOf(settings), stationGroupsOf(settings)) : null;
          const invalid = stationUnknown ? 'المحطة المختارة غير موجودة' : scopeInvalid || context.validateUser(id, after);
          if (invalid) return { ok: false, code: 'INVALID', message: invalid, current } as SyncOpResult;
        }

        let position: RowPosition | undefined = !handover && typeof op.p === 'number' && Number.isFinite(op.p) ? op.p : undefined;
        if (position === undefined) {
          if (current) position = current.p;
          else if (collection === 'tasks' && !mode) position = context.db.syncInsertPosition('tasks');
          else position = context.db.positionBounds(collection).max + 1;
        }
        if (APPEND_ONLY_COLLECTIONS.has(collection) && !current) {
          // Newest entries first regardless of what the client asked for.
          position = context.db.positionBounds(collection).min - 1;
        }

        if (current && collection === 'settings' && JSON.stringify(before.moduleAccess) !== JSON.stringify(after.moduleAccess)) {
          context.db.recordHistory(collection, id, current.v, { moduleAccess: before.moduleAccess }, auth.user.id, auth.user.fullName, MERGE_HISTORY_KEEP);
        }
        if (current && (HISTORY_COLLECTIONS.has(collection) || collection === 'bulletinStories')) {
          context.db.recordHistory(collection, id, current.v, current.d, auth.user.id, auth.user.fullName);
        }
        if (current && MERGE_COLLECTIONS.has(collection)) {
          context.db.recordHistory(collection, id, current.v, current.d, auth.user.id, auth.user.fullName, MERGE_HISTORY_KEEP);
        }
        if (collection === 'bookings' && !after.deletedAt) {
          // Checked inside the write transaction so two desks cannot book the same slot at once.
          const resource = context.db.getRow('resources', String(after.resourceId))?.d;
          if (!resource || resource.deletedAt) throw new SyncReject('INVALID', 'المورد غير موجود');
          if (resource.isActive === false && (!before || before.resourceId !== after.resourceId)) throw new SyncReject('INVALID', `${resource.name} خارج الخدمة حالياً`);
          if (after.status !== 'CANCELLED' && (after.link?.kind === 'episode' || after.link?.kind === 'bulletin')) {
            const target = after.link.kind === 'episode' ? 'episodes' : 'bulletins';
            const show = context.lookup(target, after.link.id);
            if (!show || show.deletedAt || !canRead(auth, target, show, context.lookup) ||
                !stationBindingVisible(auth, show.stationId, context.lookup('settings', SINGLETON_ID))) {
              throw new SyncReject('FORBIDDEN', 'موعد البث المرتبط غير متاح لهذا الحساب');
            }
          }
          const clash = context.db.listBookingConflicts(after)[0]?.d;
          if (clash) {
            throw new SyncReject('INVALID', BOOKING_CONFLICT_MESSAGE);
          }
          const conflict = bookingScheduleConflict(context.db, after, resource);
          if (conflict) throw new SyncReject('INVALID', conflict);
        }
        if ((collection === 'episodes' || collection === 'bulletins') && !after.deletedAt) {
          const conflict = showBookingConflict(context.db, before, after, () => context.listData('resources'));
          if (conflict) throw new SyncReject('INVALID', conflict);
        }
        if (collection === 'diary' && !after.deletedAt && (after.assigneeIds || []).length) {
          const known = new Set(context.listData('users').filter((u: any) => u.isActive !== false).map((u: any) => u.id));
          if ((after.assigneeIds as string[]).some((uid) => !known.has(uid))) throw new SyncReject('INVALID', 'أحد المكلفين غير موجود أو موقوف');
        }

        if (collection === 'episodes' && !after.deletedAt) after = stampGuestBookingTimes(before, after, new Date().toISOString());
        if (collection === 'onAir' && after.status === 'ENDED') {
          after = { ...after, archivedPlan: before?.archivedPlan || captureBroadcastPlan(after.episodeId, context.listData, context.lookup) };
        }
        if (collection === 'media' && kind === 'create' && !after.deletedAt && context.autoMedia) {
          const job = newAutoTranscriptionJob(after, context.autoMedia.video);
          if (job && moduleAllowed(auth, 'transcription', after.stationId)) after.autoTranscriptionJob = job;
        }
        if (collection === 'media') {
          if (id.startsWith('field-upl-') && !before) {
            const confirmedUploadId = uploadIdFromMedia(after);
            const upload = confirmedUploadId ? context.db.getUpload(confirmedUploadId) : undefined;
            if (id !== 'field-' + confirmedUploadId || upload?.scope !== 'media' || upload.uploadedBy !== auth.user.id) {
              throw new SyncReject('FORBIDDEN', 'يجب أن يؤكد الخادم اكتمال رفع ملفك قبل تسجيله');
            }
            if ((after.relatedEntityId || after.relatedEntityType) && !fieldMediaTarget(context, auth, after)) {
              throw new SyncReject('FORBIDDEN', 'لم يعد الخبر أو التكليف المرتبط متاحًا؛ احفظ الملف في المكتبة دون ربط أو راجع صلاحياتك');
            }
          }
          if (id.startsWith('field-upl-') && before) {
            const suppliedLink = after.relatedEntityType !== undefined || after.relatedEntityId !== undefined;
            if (uploadIdFromMedia(after) !== uploadIdFromMedia(before) || suppliedLink &&
              (after.relatedEntityId !== before.relatedEntityId || after.relatedEntityType !== before.relatedEntityType)) {
              throw new SyncReject('FORBIDDEN', 'لا يمكن تغيير ملف التسليم أو سياقه بعد تأكيد الرفع');
            }
            after.relatedEntityId = before.relatedEntityId;
            after.relatedEntityType = before.relatedEntityType;
          }
          // The uploader or a media administrator may attach a file to the library.
          const uploadId = uploadIdFromMedia(after);
          if (uploadId && uploadId !== uploadIdFromMedia(before)) {
            const upload = context.db.getUpload(uploadId);
            if (!upload || upload.scope === 'chat') throw new SyncReject('INVALID', 'الملف المرفوع غير متاح لمكتبة الوسائط');
            if (upload.uploadedBy !== auth.user.id && !auth.can('media.delete')) throw new SyncReject('FORBIDDEN', 'لا يمكنك إرفاق ملف رفعه مستخدم آخر');
            if (mediaUploadIsTrashed(context.db, uploadId)) throw new SyncReject('FORBIDDEN', 'استعد الملف من سلة المحذوفات قبل ربطه مجدداً');
            if (upload.scope === 'legacy') {
              if (upload.uploadedBy !== auth.user.id) throw new SyncReject('FORBIDDEN', 'الملف القديم متاح لمن رفعه');
              context.db.publishLegacyUpload(uploadId, auth.user.id);
            }
          }
        }
        if (collection === 'news' && !restore && !after.deletedAt) {
          stampEditorialReview(context.db, auth, before, after);
          applyDeskHandoff(context.db, auth, before, after);
        }
        const aiReceipt = collection === 'news' || collection === 'bulletinStories'
          ? enforceAiReview(auth.user, collection, before, after, current?.v, aiReviewRequest)
          : collection === 'episodes'
            ? enforceEpisodeAiReview(auth.user, before, after, current?.v, context.lookup('onAir', id)?.status === 'LIVE')
            : undefined;
        if (aiReceipt && (collection === 'news' || collection === 'bulletinStories' || collection === 'episodes')) {
          requirePolicySupervisor(context.db, auth, collection, after);
        }
        const row = context.db.writeRow(collection, id, after, position, auth.user.id);
        if(collection==='users')recordHrAffiliationChange(context.db,before,after);
        if (handover) {
          const labels = { request: 'طلب تسلّم', accept: 'تسليم', decline: 'رفض', cancel: 'سحب', recover: 'استرداد إداري', takeover: 'استلام إداري مباشر' };
          const requester = before.controlRequest?.userId ?? after.controlRequest?.userId;
          recordAuditEntry(context.db, auth.user, handover === 'recover' ? 'ON_AIR_CONTROL_RECOVERED' : 'ON_AIR_CONTROL_' + handover.toUpperCase(),
            'onAir', id, handover === 'recover' || handover === 'takeover' ? 'WARNING' : 'INFO',
            `${labels[handover]} · المتحكم السابق ${before.operatorId}` +
              (requester ? ` · مقدّم الطلب ${requester}` : '') + ` · المتحكم الحالي ${after.operatorId}` +
              (recoveryReason ? ' · السبب ' + recoveryReason : ''), ip);
        } else if (collection === 'onAir' && (before?.status !== after.status || before?.currentSegmentId !== after.currentSegmentId)) {
          const action = after.status === 'ENDED' ? 'ON_AIR_ENDED' : before?.status === 'LIVE' ? 'ON_AIR_SEGMENT' : 'ON_AIR_STARTED';
          recordAuditEntry(context.db, auth.user, action, 'onAir', id, 'INFO',
            `جلسة مدار · ${after.episodeTitle} · بدء الجلسة ${after.startedAt} · الفقرة ${after.currentSegmentId}`, ip);
        }
        if (aiReceipt) auditHumanReview(context.db, auth.user, collection, id, aiReceipt.version, ip);
        if (collection === 'users' || collection === 'roles' ||
          (collection === 'settings' && JSON.stringify(before?.departments) !== JSON.stringify(after.departments))) {
          const issue = privilegedTotpChangeError(context.db);
          if (issue) throw new SyncReject('FORBIDDEN', issue);
        }
        if (collection === 'news') {
          if (restore) revokeDeliveryApproval(context.db, id);
          else syncDeliveryApproval(context.db, before, row.d, auth.user.id);
        }
        if (collection === 'editLocks' && before && before.userId !== auth.user.id && incoming.explicit === true && isLockActive(before)) {
          recordAuditEntry(context.db, auth.user, 'EDIT_LOCK_TAKEOVER', after.collection, after.entityId, 'WARNING',
            `تولّى التحرير من ${before.userName}`, ip);
        }
        if (newsStation?.binding) persistNewsStationBinding(context.db, id, newsStation.binding);
        if (rehearseProductionStation && productionStation?.binding) {
          persistProductionStationBinding(context.db, collection, id, productionStation.binding);
        }
        if (collection === 'tasks' && !restore && before && !before.deletedAt &&
            !row.d.deletedAt && normalizeTaskStatus(before.status) !== 'BLOCKED' && row.d.status === 'BLOCKED') {
          const stationId = row.d.stationId;
          const settings = context.db.getRow('settings', SINGLETON_ID)?.d;
          // Legacy unbound tasks and station rebinds have no unambiguous event scope.
          if (typeof stationId === 'string' && stationId === before.stationId &&
              stationsOf(settings).some(station => station.id === stationId) &&
              stationBindingVisible(auth, stationId, settings) && moduleAllowed(auth, 'tasks', stationId)) {
            const session = context.db.getSession(auth.sessionId, true);
            const now = new Date().toISOString();
            if (session?.userId === auth.user.id && session.expiresAt > now) {
              const published = taskHasPublishedBlockedAutomation(context.db, row, Date.parse(now));
              if (context.taskBlockedLedger || published) {
                context.db.recordTaskBlockedTransition(row, stationId, auth.user.id, now);
                if (published) enqueueBlockedTaskAutomation(context.db, row, context.db.currentRev(), now);
              }
              if (context.taskBlockedLedger && !rehearseCanonicalTaskOutbox(context.db, auth, row, stationId)) {
                rehearseCanonicalTaskAuditReceipt(context.db, auth, row, stationId);
              }
            }
          }
        }
        if (collection === 'media' && !before && id.startsWith('field-upl-')) notifyFieldMedia(context, auth, row.d);
        if (collection === 'tasks' || collection === 'productionCards') recordWorkLogCompletion(context.db, collection, row.d);
        // A rebind can remove a previously visible record (and a resource's bookings)
        // without a deletion. Refresh old projections instead of sending a hidden ID.
        const stationRebound = before && (collection === 'stories' || collection === 'resources')
          && (before.stationId || null) !== (after.stationId || null);
        const bookingRebound = before && collection === 'bookings' && before.resourceId !== after.resourceId
          && context.lookup('resources', before.resourceId)?.stationId !== context.lookup('resources', after.resourceId)?.stationId;
        if (stationRebound || bookingRebound) context.db.setMeta('station_binding_rev', String(context.db.currentRev()));
        // Readers with an explicit account fence must discard records that became invisible
        // after a rebind. Ordinary accounts retain their existing bootstrap/change stamp.
        if (before && (
          collection === 'users' && before.stationId !== after.stationId ||
          collection === 'tasks' && (before.stationId !== after.stationId || taskAssigneeId(before) !== taskAssigneeId(after)) ||
          collection === 'requests' && (before.stationId !== after.stationId || before.requesterId !== after.requesterId) ||
          collection === 'productionCards' && cardAccountScopeKey(before) !== cardAccountScopeKey(row.d) ||
          ACCOUNT_STATION_READ_BOUND.has(collection) && before.deletedAt !== after.deletedAt
        )) context.db.setMeta('account_station_binding_rev', String(context.db.currentRev()));
        if (collection === 'news' || collection === 'requests' || collection === 'productionCards') {
          publishMessageWorkAttachments(context.db, collection, id, before, row.d, auth);
        }
        if (collection === 'tasks' && suppressTaskNotices) {
          updateWorkReminders(context.db, collection, id, null);
        } else if (collection === 'productionCards' || (collection === 'tasks' && (before?.reminderOptions || after.reminderOptions))) {
          updateWorkReminders(context.db, collection, id, after.deletedAt ? null : row.d);
        }
        if (collection === 'requests' && !after.deletedAt) notifyRequest(context.db, before, after, auth);
        if (collection === 'productionCards' && !after.deletedAt) {
          if (before) resolveCardActions(context.db, after);
          const settings = context.db.getRow('settings', SINGLETON_ID)?.d;
          for (const n of cardNotices(before, after, auth.user.id, auth.user.fullName, stepTypesOf(settings), cardPeopleContext(context.db, settings))) {
            notifyUser(context.db, n.userId, n.title, n.message, `/cards/${after.id}`, 'assignment', n.urgent, auth.user.id, n);
          }
        }
        if (collection === 'productionCards' && after.deletedAt && !before?.deletedAt) settleCardNotifications(context.db, id);
        if (collection === 'tasks' && !after.deletedAt && !suppressTaskNotices) {
          const assignee = taskAssigneeId(after);
          const assigned = assignee && assignee !== taskAssigneeId(before);
          const deadline = before && after.dueDate !== before.dueDate;
          const nextStatus = normalizeTaskStatus(after.status);
          const status = before && nextStatus !== normalizeTaskStatus(before.status) && ['BLOCKED', 'IN_REVIEW', 'COMPLETED'].includes(nextStatus);
          const recipients = new Set<string>();
          if ((assigned || deadline) && assignee) recipients.add(assignee);
          if (status && after.creatorId) recipients.add(after.creatorId);
          const completed = status && nextStatus === 'COMPLETED';
          if (completed) suggestTaskResume(context.db, id, new Date().toISOString());
          if (completed && assignee) recipients.add(assignee);
          const urgent = ['URGENT', 'CRITICAL'].includes(after.priority);
          const raisedUrgency = Boolean(before && urgent && !['URGENT', 'CRITICAL'].includes(before.priority));
          if (raisedUrgency && assignee && !['DONE', 'COMPLETED', 'CANCELLED'].includes(nextStatus)) recipients.add(assignee);
          for (const uid of recipients) {
            if (uid === auth.user.id) continue;
            const decision = completed && uid === assignee;
            const urgentAssignment = !decision && uid === assignee && urgent && Boolean(assigned || raisedUrgency);
            const title = decision ? 'تم اعتماد إنجاز مهمتك' : assigned ? 'مهمة تحريرية جديدة مسندة إليك' : `تحديث التكليف: ${after.title}`;
            const noticeId = notifyUser(context.db, uid, title, `${after.title} — ${after.status}`, `/tasks/${after.id}`, 'assignment', urgentAssignment, auth.user.id,
              decision ? { actionKind: 'task-completed' } : undefined);
            if (urgentAssignment && noticeId) enrollReceiptEscalation(context.db, 'assignment', row, uid, noticeId);
          }
        }
        if (collection === 'comments' && !before && !after.deletedAt) notifyComment(context.db, after, auth);
        if (collection === 'messages' && !before) notifyMessage(context.db, after);
        if (collection === 'bulletinStories') {
          notifyBulletinStory(context.db, before, after, auth);
          if (!after.deletedAt) cueBulletinExclusion(context.db, before, after, auth.user);
        }
        if (collection === 'bulletinStories' && (!before || ['rank', 'floated', 'killed', 'newsId', 'deletedAt'].some(field => before[field] !== after[field]))) {
          const state = context.lookup('onAir', after.bulletinId);
          if (state?.status === 'LIVE') notifyBulletinSourceCorrections(context.db, state);
        }
        context.auditLifecycle(collection, before, after, auth, ip);
        context.auditAdministration(collection, before, after, auth, ip);
        if (collection === 'settings' && before) handoverDepartmentDecisions(context.db, before, after, auth.user.id);
        if (collection === 'news' && !after.deletedAt) {
          notifyNewsWorkflow(context.db, before, after, auth);
          alertForNewsKeywords(context.db, before, row.d);
          if (!restore) alertCoverageFollowers(context.db, before, row);
        }
        if (collection === 'diary' && !after.deletedAt) notifyDiary(context.db, before, after, auth);
        if (collection === 'bookings' && !after.deletedAt) notifyBooking(context.db, before, after, auth);
        if (collection === 'bulletins' && !after.deletedAt && after.editorId && after.editorId !== before?.editorId && after.editorId !== auth.user.id) {
          notifyUser(context.db, after.editorId, `أنت محرر النشرة: ${after.title}`, `${after.date} ${after.startTime} — تعتمد قصصها قبل الهواء`, `/bulletins/${after.id}`, 'bulletin');
        }
        if (collection === 'onAir') {
          if (after.status === 'LIVE' && (before?.status !== 'LIVE' || before.currentSegmentId !== after.currentSegmentId)) recordOneTimeMediaUse(context.db, { showId: after.episodeId, startedAt: after.startedAt, segmentId: after.currentSegmentId, recordedAt: after.segmentStartedAt }, auth.user.id);
          // The episode (or bulletin) follows the live state: on air while live, broadcast once ended.
          const ep = context.db.getRow('episodes', String(after.episodeId));
          const status = after.status === 'LIVE' ? 'ON_AIR' : 'BROADCASTED';
          if (ep && ep.d.status !== status) {
            context.db.writeRow('episodes', ep.id, { ...ep.d, status, updatedAt: new Date().toISOString() }, ep.p, null);
          }
          const bul = context.db.getRow('bulletins', String(after.episodeId));
          if (bul && after.status === 'LIVE' && (!before || ['status', 'currentSegmentId', 'operatorId'].some(field => before[field] !== after[field]))) {
            notifyBulletinSourceCorrections(context.db, row.d);
          }
          const bulStatus = after.status === 'LIVE' ? 'ON_AIR' : 'DONE';
          if (bul && bul.d.status !== bulStatus) {
            context.db.writeRow('bulletins', bul.id, { ...bul.d, status: bulStatus, updatedAt: new Date().toISOString() }, bul.p, null);
          }
        }


        if (collection === 'users') {
          if (before && before.email !== after.email) context.db.updateCredentialEmail(id, String(after.email).toLowerCase());
          if (after.isActive === false || after.deletedAt) {
            context.db.deleteUserSessions(id);
            context.db.deleteUserPushSubscriptions(id);
            changeBus.emit('session-revoked', { userId: id });
          }
        }
        return { ok: true, row: collection === 'notifications' ? context.readableRow(auth, row) : row } as SyncOpResult;
      });
    } catch (err: any) {
      if (err instanceof SyncReject) return { ok: false, code: err.code, message: err.message, current: context.db.getRow(collection, id) };
      if (err?.code === 'CREDENTIAL_EMAIL_IN_USE') {
        return { ok: false, code: 'INVALID', message: 'البريد الإلكتروني مستخدم لحساب آخر' };
      }
      throw err;
    }
  }
