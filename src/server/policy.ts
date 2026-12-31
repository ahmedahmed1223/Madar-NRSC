import { isSocialChannel, socialChannelUrl } from '../shared/socialSources';
import { readsStationActivity } from './stationAudit';
import { isProductionDuty } from '../shared/productionDuties';
import { isProgramPresenterAccount, isProgramProducerAccount, programAssignmentsError } from '../shared/programAssignments';
import { programClassificationError } from '../shared/programClassification';
import { announcementCanRead } from '../shared/announcements';
import { mayHandleDepartmentRequest, mayReadDepartmentRequest, requestDestinationStation } from '../shared/requestScope';
import { mayEditOwnTaskDetails } from '../shared/taskEdits';
import { taskScheduleError, taskDependencyError } from '../shared/taskScheduling';
import { canDeleteNotification, isNotificationCategory, NEWS_KEYWORD_NOTICE_PREFIX, prefsError, RECEIPT_ESCALATION_NOTICE_PREFIX, requiresAssignmentReceipt, requiresNotificationAcknowledgment } from '../shared/notifications';
import { CATEGORY_HAS_CHILDREN, categoryParentError } from '../shared/newsCategories';
import { savedNewsFilterError } from '../shared/savedNewsFilters';
import { guestFollowUpError } from '../shared/guestFollowUp';
import { pronunciationError } from '../shared/pronunciation';
import { normalizeArabic } from '../shared/search';
import { normalizeProductionName, productionPersonError } from '../shared/productionPeople';
import { evaluateBulletinReadiness } from '../shared/bulletinReadiness';
import { firstMediaRightsBlocker, mediaEditorialError, mediaRightsIssue, plannedMediaAirAt, segmentMediaIds } from '../shared/mediaEditorial';
import { reviewThreadError } from '../shared/reviewThreads';
import { bookingError, diaryError, RESOURCE_KINDS } from '../shared/planning';
import { commentError } from '../shared/comments';
import { canRequestBreaking, deskOpen } from '../shared/newsWorkflow';
import { episodePlanError } from '../shared/episodePlan';
import { episodeReadiness, requestChangeError } from '../shared/production';
import { handlesSupport, supportRecipient, supportTrack } from '../shared/trackSupport';
import { departmentIdOf, departmentHead, departmentsAtStation, departmentsError, departmentsOf, departmentStationIds, departmentWorkScope, findDepartmentId, isDepartmentId, removedDepartmentsInUse } from '../shared/departments';
import { DEFAULT_ROLE_DEFINITIONS, findUserRole } from '../shared/rbac';
import { canOpenScreen } from '../shared/screens';
import { canControlOnAir, isCueForUser, isPresenterAccount, PRESENTER_INSTRUCTION_MS } from '../shared/onair';
import { bulletinError, findShow, formatError, isApprover, nextApprovalStep, canActOnStep, approvalStepName, plainText, storyError, storyStatusError } from '../shared/bulletins';
import { rosterEntryError, rosterEntryWindow } from '../shared/roster';
import { rosterScope } from '../shared/rosterScope';
import { projectRoster } from '../shared/rosterPlans';
import { addDaysIso as addRosterDays, stationTimeZone } from '../shared/dates';
import { canReadRosterPlan, rosterPlanPolicy } from './rosterPlanPolicy';
import type { CollectionName } from '../shared/collections';
import { messageWorkMediaIds, type PrivateMessageMedia } from '../shared/messageActions';
import type { AuthContext } from './auth';
import type { SystemSettings } from '../types';
import { videosError } from '../shared/newsVideos';
import { settingsError } from '../shared/settings';
import { storyFlagError } from '../shared/storyFlags';
import { validGuestEmail } from '../shared/guestTransfer';
import { allowsModule, moduleForCollection, moduleForRecord, moduleSubject, MODULE_UNAVAILABLE } from '../shared/moduleAccess';
import { inferredStationPolicyChangeError, moduleAllowed, moduleAllowsRecord } from './moduleAccess';
import { canGovernCard, cardChangeError, cardContextOf, GOVERN_DENIED, isStepOpen, type CardLogEntry } from '../shared/productionCards';
import { evaluatePermission } from '../shared/rbac';
import { mayReadWorkflowTrack } from '../shared/workflowTracks';
import { cardWorkflowAccess, cardWorkflowTrack, workflowAccess } from '../shared/workflowAccess';
import { mayManageTemplate, publishedWorkflow, templateScope } from '../shared/workflowPublication';
import { templateChangeError } from '../shared/workflowTemplates';
import { screensError } from '../shared/screens';
import { permissionTargetRestriction } from '../shared/permissionsWorkspace';
import { canReadMessage, chatReadsError, conversationChangeError, parseChannel, sendError, splitMessageFocus } from '../shared/chat';
import { hasStationScopeRestriction, stationsOf, stationGroupsOf, stationScope, stationScopeRestrictionError } from '../shared/stations';
import { mediaFolderInScope } from '../shared/mediaFolders';
import { mediaFolderChangeError, mediaPlacementError, mediaRestoreFolderError } from './mediaFolders';
import { canAssignDesk, canEditNewsContent, canReceiveDesk, contentDenial, embargoDenial, isUnderEmbargo, reviewBookkeepingDenial, transitionDenial } from '../shared/newsWorkflow';
import { newsApprovalBlock, reviewedContentChanged, urgentApprovalAllowed } from '../shared/newsApproval';
import { editorialDefaults, fieldBreakingLineError } from '../shared/editorialDefaults';
import { handledChangeError, manualWireError } from '../shared/wires';
import { PERSONAL_NOTE_BODY_LIMIT, PERSONAL_NOTE_TITLE_LIMIT } from '../shared/personalWorkspace';
import { isTaskClosed, normalizeTaskStatus, taskTransitionError } from '../shared/taskWorkflow';
import { customFieldsValueError, taskChecklistError, taskCustomFieldsOf } from '../shared/taskCustomization';
import { deliverablesError } from '../shared/workContext';
import { ENTITY_ID_PATTERN, isEditLockTarget } from '../shared/collections';
import { assignedWorkOnly, cardAssignedTo, taskAssignedTo, taskAssigneeId } from '../shared/assignedWork';
import { assignmentScope } from '../shared/assignmentScope';
import { workReminderError, workReminderInstant } from '../shared/workReminders';
import { canEditOwnStation, ownStationChangeError } from '../shared/ownStationChange';
import { accountStationError, permissionChangeError, permissionListError, restrictionRemovalError } from './permissionChanges';
import { mayManageWorkflowTrack, workflowScopeError, WORKFLOW_TRACKS } from '../shared/workflowTracks';

import { cardInAccountScope, stationInAccountScope, taskInAccountScope } from './accountStationScope';

export type WriteKind = 'create' | 'update' | 'delete';

export interface PolicyInput {
  /** Set only after sync has rebuilt the entire handover from the current server row. */
  verifiedAirHandover?: boolean;
  auth: AuthContext;
  collection: CollectionName;
  kind: WriteKind;
  before: any | null;
  after: any | null;
  /** Read access to other rows (e.g. to check for duplicate role codes). */
  list?: (collection: CollectionName) => any[];
}

/** Returns an Arabic error message when the write is not allowed, otherwise null. */
export type Policy = (input: PolicyInput) => string | null;

const DENIED = 'صلاحياتك لا تسمح بتنفيذ هذا الإجراء';

const any = (auth: AuthContext, ...perms: string[]) => perms.some((p) => auth.can(p));

const require =
  (...perms: string[]): Policy =>
  ({ auth }) =>
    any(auth, ...perms) ? null : DENIED;

/** Soft-deletes arrive as updates that set `deletedAt`. */
const isSoftDelete = (before: any, after: any) => !!after?.deletedAt && !before?.deletedAt;
const isRestore = (before: any, after: any) => !!before?.deletedAt && !!after && !after.deletedAt;

const PRIVILEGED_USER_FIELDS = ['role', 'customRoleId', 'customPermissions', 'isActive', 'departmentId', 'department', 'stationId', 'managedStationIds', 'managedGroupIds', 'stationScopeIds', 'cgAirStationIds'] as const;

/** Codes of the built-in roles: a user's `role` is always one of them; custom roles go through `customRoleId`. */
const systemRoleCodes = (roles: any[]) => new Set<string>([...DEFAULT_ROLE_DEFINITIONS.map((r) => r.roleCode), ...roles.filter((r) => r?.isSystemRole).map((r) => r.roleCode)]);

/** The role fields of a user write: `role` must be a system role, `customRoleId` an existing custom role. */
function userRoleError(before: any, after: any, list: PolicyInput['list']): string | null {
  const roles = list?.('roles') || [];
  if ((!before || changed(before, after, 'role')) && !systemRoleCodes(roles).has(after?.role)) return 'الدور غير معروف؛ تُسند الأدوار المخصصة باختيارها من القائمة (customRoleId)';
  if (after?.customRoleId !== undefined && after.customRoleId !== null && after.customRoleId !== '' && (!before || changed(before, after, 'customRoleId'))) {
    const role = roles.find((r: any) => r?.id === after.customRoleId);
    if (!role || role.isSystemRole) return 'الدور المخصص غير موجود';
  }
  return null;
}

function changed(before: any, after: any, field: string) {
  return JSON.stringify(before?.[field] ?? null) !== JSON.stringify(after?.[field] ?? null);
}

const privilegedStationFieldsChanged = (before: any, after: any) =>
  ['role', 'customRoleId', 'stationId', 'managedStationIds', 'managedGroupIds', 'stationScopeIds'].some(field => changed(before, after, field));

function changesFieldsBesidesRestore(before: any, after: any) {
  return Object.keys({ ...before, ...after }).some(field => field !== 'deletedAt' && field !== 'updatedAt' && changed(before, after, field));
}

const newsPolicy: Policy = ({ auth, kind, before, after, list }) => {
  const can = (p: string) => auth.can(p);
  const me = auth.user.id;
  const assigning = kind !== 'delete' && changed(before, after, 'deskAssignment');
  const receiving = kind !== 'delete' && changed(before, after, 'deskReceipt');
  if (assigning || receiving) {
    if (!before || after?.deletedAt || before.status !== after.status || !can('news.view') ||
      !stationBindingVisible(auth, before.stationId, list?.('settings')[0])) return DENIED;
    if (assigning) {
      if (!canAssignDesk(can, before) || !after.deskAssignment?.userId ||
        after.deskAssignment.userId === before.deskAssignment?.userId || after.deskReceipt) return 'لا يمكنك تغيير محرر هذا الخبر';
    } else if (!canReceiveDesk(can, me, before) || after.deskReceipt?.userId !== me) {
      return 'لا يمكنك تأكيد استلام هذا الخبر';
    }
  }
  if (kind !== 'delete' && (before?.deskAssignment || before?.breakingRequest || before?.deskAlertCount !== undefined) &&
    (changed(before, after, 'authorId') || changed(before, after, 'stationId'))) {
    return 'لا يمكن تغيير كاتب الخبر أو محطته أثناء التسليم';
  }
  if (kind === 'update' && before.deskAssignment?.userId === me &&
    !stationBindingVisible(auth, before.stationId, list?.('settings')[0])) return STATION_OUT_OF_SCOPE;
  if (kind === 'delete' || isSoftDelete(before, after)) {
    return auth.can('news.delete') ? null : 'صلاحياتك لا تسمح بحذف الأخبار';
  }
  if (before?.deletedAt && !after?.deletedAt) {
    return auth.can('news.delete') ? null : 'صلاحياتك لا تسمح باستعادة الأخبار المحذوفة';
  }

  const fieldRequest = !before?.breakingRequest && after?.breakingRequest;
  if (fieldRequest) {
    if (after.authorId !== me || after.status !== 'UNDER_REVIEW' || after.priority !== 'URGENT' || after.isBreaking) {
      return 'يُرسل سطر العاجل إلى الديسك للمراجعة فقط';
    }
    const settings = list?.('settings')[0];
    const issue = fieldBreakingLineError(after.summary, editorialDefaults(settings, after.stationId ?? auth.user.stationId).fieldBreakingLineLimit);
    if (issue) return issue;
  }
  const statusChanged = kind === 'create' || before?.status !== after?.status;
  if (before) {
    const settings = list?.('settings')[0];
    const defaults = editorialDefaults(settings, before.stationId ?? auth.user.stationId);
    const approving = before.status === 'UNDER_REVIEW' && after.status === 'APPROVED';
    if (approving || changed(before, after, 'qualityCheck') || changed(before, after, 'revisionFollowup') ||
        after.status === 'NEEDS_REVISION' && statusChanged || before.revisionFollowup && !before.revisionFollowup.completedAt) {
      if (!stationBindingVisible(auth, before.stationId, settings)) return STATION_OUT_OF_SCOPE;
      if (changed(before, after, 'stationId') || changed(before, after, 'authorId')) return 'لا تغيّر المحطة أو الكاتب أثناء المراجعة';
    }
    if (defaults.newsApprovalPolicy !== 'direct' && reviewedContentChanged(before, after) &&
        ['APPROVED', 'SCHEDULED', 'PUBLISHED'].includes(after.status)) return 'أعد الخبر للمراجعة قبل تعديل النص أو المصدر أو الوسائط';
    if (approving) {
      const block = newsApprovalBlock(before, me, defaults);
      if (block && !(urgentApprovalAllowed(before, defaults) && typeof after.urgentApprovalReason === 'string' &&
        after.urgentApprovalReason.trim() && after.urgentApprovalReason.length <= 500)) return block;
      if (!block && after.urgentApprovalReason) return 'لا يحتاج هذا الاعتماد إلى استثناء';
    }
    if (after.qualityCheck && changed(before, after, 'qualityCheck') && reviewedContentChanged(before, after)) {
      return 'احفظ التعديلات أولًا ثم دقّق النسخة المحفوظة';
    }
  }
  if (statusChanged) {
    const denial = transitionDenial(can, me, kind === 'create' ? null : before, after?.status);
    if (denial) return denial;
  }
  // Only the initial dispatch to the desk accepts a headline + line without a story.
  if (statusChanged || (['APPROVED', 'PUBLISHED', 'SCHEDULED'].includes(after?.status) && changed(before, after, 'content'))) {
    const empty = contentDenial(after, after?.status);
    if (empty && !(fieldRequest && empty.field === 'content')) return empty.message;
  }
  if (after?.status === 'SCHEDULED') {
    if (!after.scheduledDate || !Number.isFinite(new Date(after.scheduledDate).getTime())) return 'حدد موعداً صالحاً للنشر المجدول';
    if (changed(before, after, 'scheduledDate') && !can('news.publish')) return 'صلاحياتك لا تسمح بجدولة النشر';
  }
  // The embargo is checked against the stored story as it will be after this write.
  if (after && !after.deletedAt) {
    if (after.embargoUntil !== undefined && after.embargoUntil !== null && after.embargoUntil !== '' && !Number.isFinite(Date.parse(after.embargoUntil))) return 'موعد الحظر غير صالح';
    if (after.status === 'PUBLISHED' && before?.status !== 'PUBLISHED' && isUnderEmbargo(after)) return embargoDenial(after, 'PUBLISHED');
    if (after.status === 'SCHEDULED') {
      const denial = embargoDenial(after, 'SCHEDULED');
      if (denial) return denial;
    }
    // Lifting or shortening an embargo that is still running is an editor's call.
    if (before && isUnderEmbargo(before) && changed(before, after, 'embargoUntil') && !(after.embargoUntil && Date.parse(after.embargoUntil) >= Date.parse(before.embargoUntil)) && !any(auth, 'news.approve', 'news.publish')) {
      return 'رفع الحظر أو تقديمه لرئيس التحرير';
    }
  }

  // Content edits (anything besides workflow bookkeeping) need edit rights on the story as it was.
  const contentChanged =
    kind === 'create' ||
    [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])].some(
      (k) => !WORKFLOW_FIELDS.has(k) && changed(before, after, k)
    );
  if (contentChanged && !canEditNewsContent(can, me, kind === 'create' ? null : before)) {
    if (kind === 'create') return 'صلاحياتك لا تسمح بإنشاء الأخبار';
    if (before?.status === 'PUBLISHED' || before?.status === 'SCHEDULED') return 'لا يمكن تعديل خبر منشور دون صلاحية النشر';
    if (before?.status === 'APPROVED') return 'لا يمكن تعديل خبر معتمد دون صلاحية الاعتماد';
    return 'صلاحياتك لا تسمح بتعديل هذا الخبر';
  }

  if (changed(before, after, 'editorialFlagId')) {
    const error = storyFlagError(list?.('settings')[0], after?.editorialFlagId, before?.editorialFlagId);
    if (error) return error;
  }
  // Quality pass, review claim and breaking requests: review rights, checked on their own.
  const bookkeeping = reviewBookkeepingDenial(can, { id: me, name: auth.user.fullName }, kind === 'create' ? null : before, after);
  if (bookkeeping) return bookkeeping;

  if (!!before?.isBreaking !== !!after?.isBreaking && !auth.can('news.breaking_push')) {
    return 'صلاحياتك لا تسمح بإطلاق الأخبار العاجلة أو إيقافها';
  }
  if (changed(before, after, 'videos')) {
    const bad = videosError(after?.videos);
    if (bad) return bad;
  }
  return null;
};

const STATION_OUT_OF_SCOPE = 'المحطة خارج نطاق المحطات التي يمكنك الوصول إليها';

export function stationBindingVisible(auth: AuthContext, stationId: unknown, settings?: SystemSettings): boolean {
  return stationId == null || stationId === '' || typeof stationId === 'string' &&
    ((!hasStationScopeRestriction(auth.user) && auth.can('system.settings')) || stationScope(stationsOf(settings), auth.user, stationGroupsOf(settings)).has(stationId));
}

function stationBindingError(auth: AuthContext, beforeId: unknown, afterId: unknown, settings?: SystemSettings): string | null {
  if (!stationBindingVisible(auth, beforeId, settings)) return STATION_OUT_OF_SCOPE;
  if (afterId == null || afterId === '' || afterId === beforeId) return null;
  if (!stationsOf(settings).some(station => station.id === afterId)) return 'المحطة المختارة غير موجودة أو أُزيلت';
  return stationBindingVisible(auth, afterId, settings) ? null : STATION_OUT_OF_SCOPE;
}

const storiesPolicy: Policy = ({ auth, kind, before, after, list }) => {
  const canEdit = any(auth, 'news.create', 'news.edit_any');
  const mayWrite = kind === 'delete' || isSoftDelete(before, after) ? auth.can('news.delete')
    : isRestore(before, after) ? auth.can('news.delete') && (canEdit || !changesFieldsBesidesRestore(before, after))
    : canEdit;
  if (!mayWrite) return DENIED;
  return stationBindingError(auth, before?.stationId, after?.stationId, list?.('settings')[0]);
};

/** Fields a status transition is allowed to touch without content-edit rights. */
const WORKFLOW_FIELDS = new Set([
  'status',
  'workflowLogs',
  'updatedAt',
  'publishDate',
  'editorId',
  'editorName',
  'approvedById',
  'approvedByName',
  'approvedAt',
  'publishedById',
  'publishedByName',
  'isBreaking',
  'breakingUntil',
  'slug',
  'scheduledDate',
  // Review bookkeeping (see reviewBookkeepingDenial): reviewers record these without edit rights.
  'qualityCheck',
  'urgentApprovalReason',
  'revisionFollowup',
  'reviewClaim',
  'breakingRequest',
  'deskAssignment',
  'deskReceipt',
  'deskAlertCount',
  'fieldDispatchFingerprint',
]);

const usersPolicy: Policy = (input) => {
  const { auth, kind, before, after, list } = input;
  const self = auth.user.id;
  const targetId = (after ?? before)?.id;
  const actorIsSuper = auth.user.role === 'SUPER_ADMIN';
  if (!actorIsSuper && targetId !== self &&
    (before?.role === 'ADMIN' || before?.role === 'SUPER_ADMIN' || after?.role === 'SUPER_ADMIN')) {
    return 'فقط مدير النظام العام يمكنه تعديل أو حذف حسابات الإدارة العليا';
  }
  if (after?.role === 'ADMIN' && !actorIsSuper && auth.user.role !== 'ADMIN') return DENIED;
  const settings = list?.('settings')?.[0];
  for (const target of [before, after]) {
    if (!target) continue;
    const scopeError = accountStationError(auth.user, target, settings);
    if (scopeError) return scopeError;
  }

  if (after && (changed(before, after, 'stationScopeIds') || changed(before, after, 'cgAirStationIds')) &&
      (targetId === self || !['ADMIN', 'SUPER_ADMIN'].includes(auth.user.role) ||
        !auth.can('system.settings') || !auth.can('users.manage_roles_permissions'))) return DENIED;
  if (after?.cgAirStationIds != null && changed(before, after, 'cgAirStationIds')) {
    const ids = after.cgAirStationIds;
    const allowed = assignmentScope(after, settings).stations;
    const managed = assignmentScope(auth.user, settings).stations;
    if (!Array.isArray(ids) || ids.length > allowed.size || new Set(ids).size !== ids.length ||
        ids.some(id => typeof id !== 'string' || !allowed.has(id) || !managed.has(id))) {
      return 'اختر محطات تشغيل الجرافيك ضمن نطاق الحساب وإدارتك.';
    }
  }
  if (after?.stationScopeIds != null && (!before || privilegedStationFieldsChanged(before, after))) {
    const invalid = stationScopeRestrictionError(after, stationsOf(settings), stationGroupsOf(settings));
    if (invalid) return invalid;
  }

  const workflowRolesChanged = after && changed(before, after, 'workflowRoles');
  const workflowDelegationsChanged = after && changed(before, after, 'workflowDelegations');
  if (workflowRolesChanged || workflowDelegationsChanged) {
    if (targetId === self || !auth.can('users.manage_roles_permissions')) return DENIED;
    const invalid = workflowScopeError(after.workflowRoles, after.workflowDelegations);
    if (invalid) return invalid;
    const returnsToLegacy = before?.workflowRoles != null && after.workflowRoles == null;
    if (WORKFLOW_TRACKS.some(track => (
      returnsToLegacy ||
      before?.workflowRoles?.[track] !== after.workflowRoles?.[track] ||
      JSON.stringify(before?.workflowDelegations?.[track]) !== JSON.stringify(after.workflowDelegations?.[track])
    ) && !mayManageWorkflowTrack(auth.user, track, auth.can('cards.manage')))) {
      return 'تغيير الأدوار والتفويضات يتطلب صلاحية إدارة المسار المعني';
    }
  }

  if (kind === 'delete' || isSoftDelete(before, after)) {
    if (targetId === self) return 'لا يمكن حذف الحساب النشط حالياً';
    return auth.can('users.suspend_delete') ? null : DENIED;
  }
  const roleError = userRoleError(kind === 'create' ? null : before, after, list);
  if (roleError) return roleError;
  if (after?.departmentId && (before?.departmentId !== after.departmentId || before?.stationId !== after.stationId)) {
    const departments = departmentsOf(list?.('settings')?.[0]);
    if (!departmentsAtStation(after.stationId, departments).some(department => department.id === after.departmentId)) {
      return 'القسم المختار غير متاح في محطة الموظف';
    }
  }
  if (kind === 'create') {
    if (!auth.can('users.create')) return DENIED;
    const privileged =
      ['ADMIN', 'SUPER_ADMIN'].includes(after?.role) || (after?.customPermissions?.length ?? 0) > 0 || !!after?.customRoleId ||
      (after?.managedStationIds?.length ?? 0) > 0 || (after?.managedGroupIds?.length ?? 0) > 0;
    if (privileged && !auth.can('users.manage_roles_permissions')) return 'منح دور إداري أو مخصص أو صلاحيات مخصصة يتطلب صلاحية إدارة الأدوار';
    return permissionChangeError(input);
  }
  const privilegedChanges = PRIVILEGED_USER_FIELDS.filter((field) => changed(before, after, field));
  if (targetId === self && privilegedChanges.length) {
    if (privilegedChanges.length !== 1 || privilegedChanges[0] !== 'stationId') return 'لا يمكنك تعديل دورك أو صلاحياتك أو حالة حسابك بنفسك';
    if (!canEditOwnStation(auth.can)) return 'تغيير محطة حسابك يتطلب مسؤولاً مخوّلاً';
    const error = ownStationChangeError(before, after.stationId, settings, findUserRole(auth.user, auth.roles)?.id, auth.can);
    if (error) return error;
    const recordError = inferredStationPolicyChangeError(before, after, settings, list);
    if (recordError) return recordError;
  } else if (privilegedChanges.length) {
    if (privilegedChanges.includes('isActive') && !auth.can('users.suspend_delete')) return DENIED;
    if (privilegedChanges.some((field) => field !== 'isActive') && !auth.can('users.manage_roles_permissions')) return DENIED;
  }
  if (targetId === self) return permissionChangeError(input); // own profile fields
  return auth.can('users.edit_profile') ? permissionChangeError(input) : DENIED;
};

/**
 * Role definitions: nobody may edit the role they hold (no self-escalation), grant permissions
 * they do not have themselves, or touch the ADMIN/SUPER_ADMIN roles unless super admin.
 */
const rolesPolicy: Policy = ({ auth, kind, before, after, list }) => {
  if (!auth.can('users.manage_roles_permissions')) return DENIED;
  if (kind !== 'delete') {
    const invalid = permissionListError(after?.permissions, false, true);
    if (invalid) return invalid;
  }
  for (const role of [before, after]) {
    const restriction = permissionTargetRestriction(auth.user, 'role', role);
    if (restriction) return restriction;
  }
  if (auth.user.role !== 'SUPER_ADMIN') {
    const added = ((after?.permissions as string[]) || []).filter((p) => !((before?.permissions as string[]) || []).includes(p));
    const notHeld = added.filter((p) => !auth.can(p));
    if (notHeld.length) return `لا يمكنك منح صلاحيات لا تملكها: ${notHeld.join('، ')}`;
  }
  if (kind === 'delete') return before?.isSystemRole ? 'لا يمكن حذف الأدوار الأساسية للنظام' : null;
  const relaxation = restrictionRemovalError({ auth, kind, before, after, list } as PolicyInput, before?.permissions, after?.permissions);
  if (relaxation) return relaxation;
  const badScreens = screensError(after?.screens);
  if (badScreens) return badScreens;
  if (before && (before.isSystemRole !== after?.isSystemRole || (before.isSystemRole && before.roleCode !== after?.roleCode))) {
    return 'لا يمكن تغيير رمز أو صفة دور أساسي';
  }
  if (kind === 'create' && after?.isSystemRole) return 'لا يمكن إنشاء دور أساسي جديد';
  // A code is a role's identity in every user record: never empty, never shared, on create as on update.
  if (kind === 'create' || before?.roleCode !== after?.roleCode) {
    const code = typeof after?.roleCode === 'string' ? after.roleCode : '';
    if (!code.trim()) return 'رمز الدور مطلوب';
    if (!/^[A-Z][A-Z0-9_]{1,39}$/.test(code)) return 'رمز الدور: حروف إنجليزية كبيرة وأرقام وشرطة سفلية (_) فقط';
    const taken = DEFAULT_ROLE_DEFINITIONS.some((r) => r.roleCode === code) || (list?.('roles') || []).some((r) => r.id !== after.id && r.roleCode === code);
    if (taken) return 'يوجد دور بنفس الرمز مسبقاً';
  }
  return null;
};

const episodesPolicy: Policy = ({ auth, kind, before, after, list }) => {
  if (after && !after.deletedAt) {
    const err = episodePlanError(after);
    if (err) return err;
    const settings = list?.('settings')[0];
    const flagError = storyFlagError(settings, after.editorialFlagId, before?.editorialFlagId);
    if (flagError) return flagError;
    const canEditFlags = kind === 'create' || any(auth, 'episodes.edit', 'rundown.edit');
    for (const key of ['rundown', 'rundownSegments']) {
      if (!Array.isArray(after[key])) continue;
      // An archived flag stays with its segment even after the rundown is reordered.
      const previous = new Map<string, string>();
      for (const segment of Array.isArray(before?.[key]) ? before[key] : []) {
        if (segment?.id && segment.editorialFlagId) previous.set(segment.id, segment.editorialFlagId);
      }
      for (const segment of after[key]) {
        const priorFlag = previous.get(segment?.id);
        if (!canEditFlags && segment?.editorialFlagId !== priorFlag) return DENIED;
        const error = storyFlagError(settings, segment?.editorialFlagId, priorFlag);
        if (error) return `حالة الفقرة: ${error}`;
      }
    }
    for (const guest of after.guests || []) {
      const previous = (before?.guests || []).find((g: any) => (g.id || g.guestId) === (guest.id || guest.guestId));
      const followUpError = guestFollowUpError(guest, list?.('users') || [], previous);
      if (followUpError) return followUpError;
    }
    if (changed(before, after, 'rundown')) {
      const media = list?.('media') || [];
      const previous = new Map<string, any>((Array.isArray(before?.rundown) ? before.rundown : []).map((segment: any) => [segment.id, segment]));
      for (const segment of Array.isArray(after.rundown) ? after.rundown : []) {
        if (!segment) continue;
        const old = previous.get(segment.id);
        const priorIds = old ? segmentMediaIds(old, before.id, media) : new Set<string>();
        const airAt = plannedMediaAirAt(after.broadcastDate, after.startTime, settings?.defaultTimezone, segment.startTimeOffset);
        const blocker = firstMediaRightsBlocker([...segmentMediaIds(segment, after.id, media)].filter(id => !priorIds.has(id)), media, new Date(), airAt);
        if (blocker) return `لا يمكن إرفاق المادة بالرانداون: ${blocker}`;
      }
    }
  }
  // An episode is only declared ready for air when every department has delivered.
  if (after?.status === 'READY_FOR_BROADCAST' && before?.status !== 'READY_FOR_BROADCAST' && !after?.deletedAt) {
    const readiness = episodeReadiness(after, { requests: list?.('requests') || [], media: list?.('media') || [], timeZone: list?.('settings')[0]?.defaultTimezone });
    if (!readiness.ready) {
      const first = readiness.blockers[0];
      return readiness.total === 0
        ? 'لا يمكن اعتماد حلقة بلا فقرات للبث'
        : `لا يمكن اعتماد الحلقة للبث: ${readiness.blockers.length} عنصر غير جاهز (مثلاً «${first.segmentTitle}»: ${first.detail})`;
    }
  }
  if (kind === 'create') return auth.can('episodes.create') ? null : 'صلاحياتك لا تسمح بإنشاء الحلقات';
  // Deleting (or restoring) an episode is its own permission: preparing or directing one is not enough.
  if (kind === 'delete' || isSoftDelete(before, after)) {
    return auth.can('episodes.delete') ? null : 'حذف الحلقات للمنتج ومدير البرامج (صلاحية «حذف الحلقات»)';
  }
  if (before?.deletedAt && !after?.deletedAt) {
    return auth.can('episodes.delete') ? null : 'صلاحياتك لا تسمح باستعادة الحلقات المحذوفة';
  }
  if (any(auth, 'episodes.edit')) return null;
  // Narrower roles may only touch the parts of the episode their permission covers.
  const changedKeys = new Set(
    [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])].filter(
      (k) => k !== 'updatedAt' && changed(before, after, k)
    )
  );
  const allowed = new Set<string>();
  if (any(auth, 'rundown.edit', 'rundown.reorder')) allowed.add('rundown').add('durationMinutes');
  if (auth.can('rundown.presenter_teleprompter')) allowed.add('questions');
  return [...changedKeys].every((k) => allowed.has(k)) ? null : 'صلاحياتك لا تسمح بتعديل هذه الحلقة';
};

const productionStationPolicy: Policy = ({ auth, before, after, list, collection }) => {
  if (after && !after.deletedAt) {
    const station = after.stationId ?? after.ownerStationId;
    const previous = before?.stationId ?? before?.ownerStationId;
    if (after.ownerStationId && station !== after.ownerStationId) return STATION_OUT_OF_SCOPE;
    if (before && previous && station !== previous) return 'لا يمكن تغيير محطة نشرة أو برنامج قائم.';
    if (station && station !== previous) {
      if (!auth.can(collection === 'programs' ? 'programs.manage' : 'bulletins.manage')) return STATION_OUT_OF_SCOPE;
      const error = stationBindingError(auth, previous, station, list?.('settings')[0]);
      if (error) return error;
    }
  }
  return null;
};
const bulletinsPolicy: Policy = input => {
  const { auth, kind, before, after, list } = input;
  const stationError = productionStationPolicy(input);
  if (stationError) return stationError;
  if (kind === 'create' || kind === 'delete' || isSoftDelete(before, after)) {
    return auth.can('bulletins.manage') ? null : 'إنشاء النشرات وحذفها لمسؤولي النشرات';
  }
  if (isRestore(before, after) && !auth.can('bulletins.manage')) return 'استعادة النشرات لمسؤولي النشرات';
  const isEditor = !!before?.editorId && before.editorId === auth.user.id;
  if (!auth.can('bulletins.manage') && !isEditor) return 'تعديل بيانات النشرة لمحررها المسؤول';
  if (!auth.can('bulletins.manage') && after?.editorId !== before?.editorId) return 'تغيير محرر النشرة لمسؤولي النشرات';
  if (!auth.can('bulletins.manage') && JSON.stringify(after?.approvalSteps || null) !== JSON.stringify(before?.approvalSteps || null)) {
    return 'تغيير مسار الاعتماد لمسؤولي النشرات';
  }
  if (before?.status !== after?.status) {
    if (after?.status === 'ON_AIR' && !canControlOnAir(auth.user, auth.can)) return 'تشغيل وضع الهواء للمخرج والكنترول فقط';
    if (after?.status === 'DONE' && !any(auth, 'bulletins.manage', 'bulletins.approve')) return 'توثيق النشرة المذاعة لمسؤولي النشرات أو اعتمادها';
  }
  return after?.deletedAt ? null : bulletinError(after, list?.('settings')[0]);
};

const bulletinStoriesPolicy: Policy = ({ auth, kind, before, after, list }) => {
  const record = after || before;
  const bulletin = (list?.('bulletins') || []).find((b: any) => b.id === record?.bulletinId);
  const actor = { id: auth.user.id, canApprove: auth.can('bulletins.approve'), canEdit: auth.can('bulletins.edit'), role: auth.user.role };
  const approver = isApprover(bulletin, actor);
  const canDelete = approver || auth.can('bulletins.manage') || (actor.canEdit && before?.writerId === auth.user.id);
  if (kind === 'delete' || isSoftDelete(before, after)) {
    return canDelete ? null : 'حذف القصة لكاتبها أو لمحرر النشرة';
  }
  if (!bulletin || bulletin.deletedAt) return 'النشرة غير موجودة';
  const restoring = isRestore(before, after);
  if (restoring && !canDelete) return 'استعادة القصة لكاتبها أو لمحرر النشرة';
  if (after.remoteGuest?.guestId && after.remoteGuest.guestId !== before?.remoteGuest?.guestId &&
      !(list?.('guests') || []).some(guest => guest.id === after.remoteGuest.guestId && !guest.deletedAt)) return 'ضيف النشرة غير موجود';
  if (!actor.canEdit && !approver && (!restoring || changesFieldsBesidesRestore(before, after))) return 'صلاحياتك لا تسمح بتعديل قصص النشرة';
  if (before && before.bulletinId !== after.bulletinId) return 'لا يمكن نقل القصة بين النشرات؛ انسخها بدلاً من ذلك';
  if (after.clipMediaId && changed(before, after, 'clipMediaId')) {
    const airAt = plannedMediaAirAt(bulletin.date, bulletin.startTime, list?.('settings')[0]?.defaultTimezone);
    const blocker = firstMediaRightsBlocker([after.clipMediaId], list?.('media') || [], new Date(), airAt);
    if (blocker) return `لا يمكن إرفاق المادة بالرانداون: ${blocker}`;
  }
    const pending = nextApprovalStep(bulletin, before);
    if (before && after.status === 'APPROVED' && pending && !canActOnStep(pending, bulletin, actor)) return `القصة بانتظار اعتماد: ${approvalStepName(pending, bulletin)}`;
  return storyError(after, list?.('settings')[0], before) || storyStatusError(before, after, bulletin, actor);
};

const TASK_PROTECTED_FIELDS = [
  'estimateMinutes',
  'title',
  'description',
  'dueDate',
  'relatedEntityType',
  'relatedEntityId',
  'relatedEntityTitle',
  'priority',
  'recurrence',
  'recurrenceSourceId',
  'dependsOnTaskIds',
  'reminderOptions',
  'categoryId',
  'departmentId',
  'stationId',
] as const;

const checklistStructureChanged = (before: any, after: any) => {
  const prev = Array.isArray(before?.checklist) ? before.checklist.map((c: any) => ({ id: c?.id, text: c?.text })) : [];
  const next = Array.isArray(after?.checklist) ? after.checklist.map((c: any) => ({ id: c?.id, text: c?.text })) : [];
  return JSON.stringify(prev) !== JSON.stringify(next);
};

const foreignDeliverablesTampered = (before: any, after: any, actorId: string) => {
  const prev = Array.isArray(before?.deliverables) ? before.deliverables : [];
  const next = Array.isArray(after?.deliverables) ? after.deliverables : [];
  const nextById = new Map<string, any>(next.filter((d: any) => d?.id).map((d: any) => [d.id, d]));
  const normText = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  for (const item of prev) {
    if (!item?.id) continue;
    const ownerId = item.addedById || item.uploadedById;
    if (!ownerId || ownerId === actorId) continue;
    const kept = nextById.get(item.id);
    if (
      !kept ||
      kept.kind !== item.kind ||
      kept.url !== item.url ||
      (kept.uploadId ?? null) !== (item.uploadId ?? null) ||
      normText(kept.name) !== normText(item.name) ||
      normText(kept.note) !== normText(item.note)
    ) {
      return true;
    }
  }
  return false;
};

/** The same delegated team may update a task and obtain its editing lock. */
function departmentTaskAccess(auth: AuthContext, settings: SystemSettings | undefined) {
  const team = auth.departmentTaskMembers?.();
  if (!team) return undefined;
  const led = departmentWorkScope(auth.user.id, departmentsOf(settings)).led;
  return (task: { assigneeId?: string; assignedToId?: string; departmentId?: string } | undefined) => {
    const assignee = taskAssigneeId(task);
    if (assignee) return team.has(assignee);
    return !!settings?.taskWorkflow?.allowSelfClaim && !!task?.departmentId && led.some(desk => desk.id === task.departmentId);
  };
}

const tasksPolicy: Policy = ({ auth, kind, before, after, list }) => {
  if (after && (after.cgOrigin !== before?.cgOrigin || changed(before, after, 'cgEvidence'))) return 'مصدر مهمة الجرافيك يحدده الجسر';
  if (before?.cgOrigin && after && !isSoftDelete(before, after)
      && ['status', 'assigneeId', 'departmentId', 'stationId', 'recurrence', 'recurrenceSourceId'].some(key => changed(before, after, key))) {
    return 'يمكن تعديل بيانات المهمة. تعتمد الحالة والمسؤول على سجل الجسر، ويُعتمد الإنجاز اليدوي من تفاصيل المهمة أو سجل العمل.';
  }
  const settings = list?.('settings')[0];
  const rules = settings?.taskWorkflow;
  const departments = departmentsOf(settings);
  const inTeam = departmentTaskAccess(auth, settings);
  const lookup = list ? (collection: CollectionName, id: string) => collection === 'settings' ? settings : list(collection).find(row => row.id === id) : undefined;
  const accountError = !taskInAccountScope(auth.user, before, lookup) || !taskInAccountScope(auth.user, after, lookup);
  const stationError = accountError ? STATION_OUT_OF_SCOPE : stationBindingError(auth, before?.stationId, after?.stationId, settings);
  // An existing assignment can still be performed after a roster/station change, but it
  // does not confer management, delegation or deletion in the other station.
  const continuesOwnAssignment = kind === 'update' && before && after &&
    !before.deletedAt && !after.deletedAt && !isSoftDelete(before, after) &&
    before.stationId === after.stationId &&
    taskAssignedTo(before, auth.user.id) && taskAssignedTo(after, auth.user.id);
  if (stationError && !continuesOwnAssignment) return stationError;
  const canManage = !stationError &&
    (inTeam ? (!before || inTeam(before)) && (kind === 'delete' || inTeam(after)) : auth.can('tasks.create_assign'));
  if (after && kind !== 'delete') {
    if (kind === 'create' && !canManage && (after.recurrence || after.recurrenceSourceId || after.dependsOnTaskIds?.length)) return 'إعداد التكرار ومتطلبات المهام لمسؤولي المهام';
    const scheduleError = taskScheduleError(after);
    if (scheduleError) return scheduleError;
    const changedDependencies = JSON.stringify(before?.dependsOnTaskIds || []) !== JSON.stringify(after.dependsOnTaskIds || []);
    const starting = before?.status !== after.status && ['IN_PROGRESS', 'IN_REVIEW', 'COMPLETED', 'DONE'].includes(after.status);
    if (after.dependsOnTaskIds?.length && (changedDependencies || starting)) {
      // Keep visibility and dependency checks on one snapshot for this decision only.
      const tasks = list?.('tasks') || [];
      if (changedDependencies) {
        const lookup = list ? (c: CollectionName, id: string) => (c === 'tasks' ? tasks : list(c)).find(row => row.id === id) : undefined;
        if (after.dependsOnTaskIds.some((id: string) => {
          const record = tasks.find(row => row.id === id);
          return !record || !canRead(auth, 'tasks', record, lookup);
        })) return 'أحد متطلبات المهمة غير متاح ضمن صلاحياتك';
      }
      const dependencyError = taskDependencyError(after, tasks, starting);
      if (dependencyError) return dependencyError;
    }
    if (after.estimateMinutes != null && (!Number.isSafeInteger(after.estimateMinutes) || after.estimateMinutes < 1 || after.estimateMinutes > 100000)) return 'تقدير المهمة بالدقائق غير صالح';
    if (after.blockerReviewAt && (typeof after.blockerReviewAt !== 'string' || !Number.isFinite(Date.parse(after.blockerReviewAt)))) return 'موعد مراجعة العائق غير صالح';
    if (after.blockerOwnerId && before?.blockerOwnerId !== after.blockerOwnerId && !(list?.('users') || []).some(user =>
      user.id === after.blockerOwnerId && !user.deletedAt && user.isActive !== false && canRead(auth, 'users', user))) return 'اختر مسؤول متابعة متاحًا';
    const reminder = workReminderError(after.reminderOptions, Number.isFinite(workReminderInstant(after.dueDate)));
    if (reminder) return reminder;
    const checklistErr = taskChecklistError(after.checklist);
    if (checklistErr) return checklistErr;
    const delivErr = deliverablesError(after.deliverables);
    if (delivErr) return delivErr;
    const transition = taskTransitionError(before, after, rules, canManage);
    if (transition) return transition;

    const fieldDefs = taskCustomFieldsOf(settings);
    const prevStatus = normalizeTaskStatus(before?.status);
    const nextStatus = normalizeTaskStatus(after.status);
    const enteringReviewOrComplete = prevStatus !== nextStatus && (nextStatus === 'IN_REVIEW' || nextStatus === 'COMPLETED');
    if (kind === 'create') {
      const cfCreate = customFieldsValueError(fieldDefs, after.customFieldValues, 'create', after.categoryId);
      if (cfCreate) return cfCreate;
    }
    if (enteringReviewOrComplete) {
      const cfComplete = customFieldsValueError(fieldDefs, after.customFieldValues, 'complete', after.categoryId);
      if (cfComplete) return cfComplete;
    } else if (kind === 'update' && changed(before, after, 'customFieldValues')) {
      const cfUpdate = customFieldsValueError(fieldDefs, after.customFieldValues, 'update', after.categoryId);
      if (cfUpdate) return cfUpdate;
    }

    const assigneeId = taskAssigneeId(after);
    if (assigneeId && taskAssigneeId(before) !== assigneeId) {
      const scope = assignmentScope(auth.user, settings);
      const error = scope.errorFor((list?.('users') || []).find(u => u.id === assigneeId));
      if (error) return error;
    }
    const targets: Record<string, CollectionName> = {
      NEWS: 'news',
      EPISODE: 'episodes',
      PROGRAM: 'programs',
      BULLETIN: 'bulletins',
      BULLETIN_STORY: 'bulletinStories',
      CARD: 'productionCards',
      REQUEST: 'requests',
      DIARY: 'diary',
      BOOKING: 'bookings',
    };
    const target = Object.hasOwn(targets, after.relatedEntityType) ? targets[after.relatedEntityType] : undefined;
    const linkChanged = before?.relatedEntityType !== after.relatedEntityType || before?.relatedEntityId !== after.relatedEntityId;
    if (target && linkChanged) {
      const targetModule = moduleForCollection(target);
      if (targetModule && !moduleAllowed(auth, targetModule)) return MODULE_UNAVAILABLE;
      const lookup = list ? (c: CollectionName, id: string) => (c === 'settings' ? list('settings')[0] : list(c).find((r: any) => r.id === id)) : undefined;
      const targetRow = (list?.(target) || []).find((r: any) => r.id === after.relatedEntityId && !r.deletedAt);
      if (!targetRow || !canRead(auth, target, targetRow, lookup)) return 'موضع التكليف غير متاح';
    }
    if (after.relatedEntityType === 'MESSAGE' && linkChanged) {
      const targetModule = moduleForCollection('messages');
      if (targetModule && !moduleAllowed(auth, targetModule)) return MODULE_UNAVAILABLE;
      const msgId = splitMessageFocus(String(after.relatedEntityId || '')).messageId || String(after.relatedEntityId || '');
      const lookup = list ? (c: CollectionName, id: string) => (c === 'settings' ? list('settings')[0] : list(c).find((r: any) => r.id === id)) : undefined;
      const targetRow = (list?.('messages') || []).find((r: any) => r.id === msgId && !r.deletedAt && !r.removedAt);
      if (!targetRow || !canRead(auth, 'messages', targetRow, lookup)) return 'موضع التكليف غير متاح';
    }
  }
  const dutyChanged = before?.productionDuty !== after?.productionDuty || before?.relatedSegmentId !== after?.relatedSegmentId;
  if (after && dutyChanged) {
    if (!canManage) return 'تحديد مسؤولية الإنتاج أو الفقرة للمخوّل بالإسناد';
    if (after.productionDuty !== undefined && !isProductionDuty(after.productionDuty)) return 'مسؤولية الإنتاج غير صالحة';
    if (after.relatedSegmentId !== undefined) {
      const episode = after.relatedEntityType === 'EPISODE' && list?.('episodes').find(row => row.id === after.relatedEntityId && !row.deletedAt);
      if (!episode || !(episode.rundown || episode.rundownSegments || []).some((segment: { id?: string }) => segment.id === after.relatedSegmentId)) return 'فقرة التكليف غير موجودة في الحلقة';
    }
  }
  if (canManage) return null;

  const isAssignedOnly = assignedWorkOnly(auth.can);

  // Self-created task: when allowAssigneeCreateOwn is enabled, a tasks.view user (not assigned-only) may create a task assigned strictly to themselves.
  if (kind === 'create' && rules?.allowAssigneeCreateOwn && auth.can('tasks.view') && !isAssignedOnly &&
      !after?.deletedAt && taskAssigneeId(after) === auth.user.id) {
    return null;
  }

  // Self-claim pool: when allowSelfClaim is enabled, a regular tasks.view user (not assigned-only) may claim an open, active unassigned task matching their department/station.
  if (kind === 'update' && rules?.allowSelfClaim && auth.can('tasks.view') && !isAssignedOnly &&
      before && !before.deletedAt && !after?.deletedAt && !isTaskClosed(before.status) &&
      !taskAssigneeId(before) && taskAssigneeId(after) === auth.user.id && !isSoftDelete(before, after)) {
    const actorDeptId = findDepartmentId(auth.user, departments) || departmentIdOf(auth.user, departments);
    if (before.departmentId && before.departmentId !== actorDeptId) {
      return 'لا يمكنك استلام مهمة مخصصة لقسم آخر';
    }
    if (before.stationId && auth.user.stationId && before.stationId !== auth.user.stationId) {
      return 'لا يمكنك استلام مهمة مخصصة لمحطة أخرى';
    }
    if (TASK_PROTECTED_FIELDS.some((key) => changed(before, after, key)) || checklistStructureChanged(before, after)) {
      return 'تغيير تفاصيل التكليف لمسؤولي المهام';
    }
    if (foreignDeliverablesTampered(before, after, auth.user.id)) {
      return 'لا يمكنك حذف أو تعديل مرفق تسليم أضافه زميل آخر';
    }
    return null;
  }

  // Assignees may progress their own active tasks (status, blockedReason, checklist ticking, deliveryNote, deliverables, customFieldValues).
  if ((auth.can('tasks.view') || inTeam) && kind === 'update' &&
      !before?.deletedAt && !after?.deletedAt &&
      taskAssignedTo(before, auth.user.id) && taskAssignedTo(after, auth.user.id) && !isSoftDelete(before, after)) {
    const editOwnDetails = !isAssignedOnly && auth.can('tasks.view') &&
      mayEditOwnTaskDetails(before, auth.user.id, rules) && normalizeTaskStatus(before.status) === normalizeTaskStatus(after.status);
    if (taskAssigneeId(before) !== taskAssigneeId(after) ||
        TASK_PROTECTED_FIELDS.some(key => changed(before, after, key) && !(editOwnDetails && (key === 'title' || key === 'description'))) ||
        checklistStructureChanged(before, after)) {
      return 'تغيير التكليف لمسؤولي المهام';
    }
    if (editOwnDetails && (changed(before, after, 'title') || changed(before, after, 'description')) &&
      (typeof after.title !== 'string' || !after.title.trim() || after.title.length > 240 ||
        (after.description !== undefined && (typeof after.description !== 'string' || after.description.length > 4000)))) {
      return 'أدخل عنوانًا صالحًا ووصفًا لا يتجاوز 4000 حرف.';
    }
    if (foreignDeliverablesTampered(before, after, auth.user.id)) {
      return 'لا يمكنك حذف أو تعديل مرفق تسليم أضافه زميل آخر';
    }
    return null;
  }
  return 'صلاحياتك لا تسمح بإدارة المهام';
};

const mediaPolicy: Policy = (input) => {
  const { auth, kind, before, after } = input;
  if (kind === 'create' && (after.privateMessageMedia || String(after.id).startsWith('msgmedia-'))) return 'يسجل الخادم مراجع مرفقات الرسائل';
  if (kind === 'create' && after.deletedAt) return 'أضف المادة إلى المكتبة قبل نقلها إلى سلة المحذوفات';
  if (kind !== 'delete' && changed(before, after, 'privateMessageMedia')) return 'لا يمكن تغيير مرجع مرفق الرسالة';
  if (before?.privateMessageMedia && before.ownerId !== auth.user.id) return DENIED;
  if (kind !== 'delete' && before?.privateMessageMedia && (changed(before, after, 'url') || changed(before, after, 'fileUrl'))) return 'لا يمكن تغيير مصدر مرفق الرسالة';
  if (kind !== 'delete' && changed(before, after, 'rights') && !(auth.can('news.approve') || auth.can('media.delete'))) return 'تعديل حقوق البث لمن يملك صلاحية الاعتماد أو إدارة الوسائط';
  if (kind !== 'delete' && changed(before, after, 'transcript')) return 'يحفظ الخادم نتيجة التفريغ';
  if (kind !== 'delete' && changed(before, after, 'autoTranscriptionJob')) return 'يجدول الخادم التفريغ التلقائي';
  if (kind !== 'delete' && changed(before, after, 'broadcastUse')) return 'يسجل الخادم استخدام التصاريح لمرة واحدة';
  if (kind === 'delete' || isSoftDelete(before, after) || isRestore(before, after)) {
    if (kind !== 'delete' && (before?.privateMessageMedia || changesFieldsBesidesRestore(before, after))) {
      return 'لا يمكن تغيير بيانات المادة أو نقل مرفق رسالة إلى سلة المحذوفات بهذه العملية';
    }
    const isOwner = [before?.ownerId, before?.uploadedById].includes(auth.user.id);
    if (!(auth.can('media.delete') || (isOwner && auth.can('media.upload')))) return 'صلاحياتك لا تسمح بحذف الوسائط';
    return isRestore(before, after) ? mediaRestoreFolderError(input) : null;
  }
  if (!auth.can('media.upload')) return 'صلاحياتك لا تسمح برفع الوسائط';
  // Approving a video for air (or withdrawing that approval) is an editorial decision.
  const approvalChanged = (before?.videoStatus === 'APPROVED') !== (after?.videoStatus === 'APPROVED');
  if (approvalChanged && !(auth.can('news.approve') || auth.can('media.delete'))) return 'اعتماد الفيديو للبث لمن يملك صلاحية الاعتماد';
  if (before?.rights && !(auth.can('news.approve') || auth.can('media.delete')) &&
    (changed(before, after, 'url') || changed(before, after, 'fileUrl'))) return 'تغيير مصدر مادة تحمل حقوق بث لمن يملك صلاحية الاعتماد أو إدارة الوسائط';
  return mediaPlacementError(input) || mediaEditorialError(after);
};

const notificationsPolicy: Policy = ({ auth, kind, before, after, list }) => {
  if (kind === 'delete') {
    if (before?.userId !== auth.user.id) return DENIED;
    return canDeleteNotification(before, auth.user.id) ? null : 'أقرّ قراءة التنبيه العاجل قبل حذفه';
  }
  if (isSoftDelete(before, after) || (before && (changed(before, after, 'userId') || changed(before, after, 'senderId')))) return DENIED;
  if ((!before && after?.id?.startsWith(RECEIPT_ESCALATION_NOTICE_PREFIX)) ||
      (before?.inAppOnly && (changed(before, after, 'category') || changed(before, after, 'linkUrl'))) ||
      changed(before, after, 'inAppOnly') || changed(before, after, 'acknowledgedAt') ||
      changed(before, after, 'actionKind') || changed(before, after, 'actionStepId') || changed(before, after, 'resolvedAt') ||
      (before && requiresAssignmentReceipt(before) && (changed(before, after, 'isRead') || changed(before, after, 'linkUrl'))) ||
      (!before && requiresAssignmentReceipt(after) && after.isRead === true) ||
      (before && !requiresAssignmentReceipt(before) && requiresAssignmentReceipt(after))) return DENIED;
  if (before && requiresNotificationAcknowledgment(before) &&
      (changed(before, after, 'urgent') || changed(before, after, 'category') ||
        (changed(before, after, 'isRead') && before.userId !== auth.user.id))) return DENIED;
  if (before?.category === 'news-keyword') {
    if (before.userId !== auth.user.id) return DENIED;
    const allowed = new Set(['isRead']);
    return Object.keys({ ...before, ...after }).some(key => !allowed.has(key) && changed(before, after, key)) ? DENIED : null;
  }
  if (after?.category === 'news-keyword' || after?.id?.startsWith(NEWS_KEYWORD_NOTICE_PREFIX)) return DENIED;
  if (assignedWorkOnly(auth.can)) {
    if (kind === 'create' || before?.userId !== auth.user.id) return DENIED;
    const allowed = new Set(['isRead']);
    return Object.keys({ ...before, ...after }).some(key => !allowed.has(key) && changed(before, after, key)) ? DENIED : null;
  }
  if (kind === 'create') {
    if (typeof after?.title !== 'string' || !after.title.trim() || after.title.length > 300) return 'عنوان التنبيه غير صالح';
    if (after.category !== undefined && !isNotificationCategory(after.category)) return 'تصنيف التنبيه غير صالح';
    if (after.userId !== auth.user.id) {
      if (!auth.can('system.settings') && !auth.can('tasks.intercom_broadcast')) return DENIED;
      if (after.userId !== 'all') {
        if (typeof after.userId !== 'string' || !after.userId) return 'مستلم التنبيه غير صالح';
        if (list && !list('users').some(u => u.id === after.userId && u.isActive !== false && !u.deletedAt)) {
          return 'مستلم التنبيه غير موجود أو موقوف';
        }
      }
    }
    return null;
  }
  if (before?.userId === auth.user.id) {
    const allowed = new Set(['isRead', 'acknowledgedAt', 'snoozedUntil']);
    if (Object.keys({ ...before, ...after }).some(key => !allowed.has(key) && changed(before, after, key))) {
      return auth.can('system.settings') ? null : DENIED;
    }
    return null;
  }
  return auth.can('system.settings') ? null : DENIED;
};

/** Reference data (categories/sources) cannot be removed while active news still points at it. */
const referencedPolicy = (field: 'categoryId' | 'sourceId', label: string): Policy => (input) => {
  const base = require('system.settings')(input);
  if (base) return base;
  const { kind, before, after, list } = input;
  if (!before || !(kind === 'delete' || isSoftDelete(before, after))) return null;
  const inUse = ['news', 'stories']
    .flatMap((c) => list?.(c as CollectionName) || [])
    .filter((n) => !n.deletedAt && n[field] === before.id).length;
  return inUse > 0 ? `لا يمكن حذف ${label} لأنه مرتبط بـ ${inUse} مادة إخبارية نشطة؛ انقل المواد إلى ${label} آخر أولاً` : null;
};

const sourceReferences = referencedPolicy('sourceId', 'المصدر');
const sourcePolicy: Policy = input => {
  const denied = sourceReferences(input);
  if (denied || !input.after) return denied;
  const { monitorRule, monitorTransport } = input.after;
  if (isSocialChannel(monitorTransport)) {
    const { feedUrl, feedEnabled } = input.after;
    if (feedUrl && socialChannelUrl(monitorTransport, feedUrl) !== feedUrl) return 'استخدم رابط القناة الرسمي دون إضافات';
    if (feedEnabled && (!feedUrl || monitorTransport === 'whatsapp')) return 'هذه القناة متاحة للرصد اليدوي فقط';
  } else if (monitorTransport !== undefined && monitorTransport !== 'web' && monitorTransport !== 'feed') return 'نوع متابعة المصدر غير صالح';
  if (input.after.channelOwner !== undefined && !['organization', 'public'].includes(input.after.channelOwner)) return 'حدد ملكية القناة';
  if (monitorRule === undefined || monitorRule === null) return null;
  if (!monitorRule || typeof monitorRule.id !== 'string' || !monitorRule.id ||
    !['user', 'department'].includes(monitorRule.recipient) ||
    (monitorRule.urgentOnly !== undefined && typeof monitorRule.urgentOnly !== 'boolean') ||
    (monitorRule.keywords !== undefined && (!Array.isArray(monitorRule.keywords) || monitorRule.keywords.length > 20 ||
      monitorRule.keywords.some((word: unknown) => typeof word !== 'string' || !word.trim() || word.length > 80)))) return 'قاعدة متابعة المصدر غير صالحة';
  const allowed = monitorRule.recipient === 'user'
    ? input.list?.('users').some(user => user.id === monitorRule.id && user.isActive !== false && !user.deletedAt)
    : departmentsOf(input.list?.('settings')[0]).some(department => department.id === monitorRule.id && !department.archived);
  return allowed ? null : 'مستلم تنبيه المصدر غير متاح';
};
const categoryReferences = referencedPolicy('categoryId', 'القسم');
const categoryPolicy: Policy = (input) => {
  const denial = categoryReferences(input);
  if (denial) return denial;
  const { before, after, kind, list } = input;
  if (kind === 'delete' || isSoftDelete(before, after)) {
    return list?.('categories').some(category => !category.deletedAt && (category.parentId === before?.id || category.mergedIntoId === before?.id)) ? CATEGORY_HAS_CHILDREN : null;
  }
  if (after?.deletedAt || after?.parentId == null && after?.mergedIntoId == null) return null;
  return categoryParentError(after, (list?.('categories') || []).filter(category => !category.deletedAt));
};

const notificationPrefsPolicy: Policy = ({ auth, kind, after, before }) => {
  if (kind === 'delete') return (before?.userId === auth.user.id) ? null : 'يعدّل كل زميل إعدادات تنبيهاته فقط';
  return prefsError(after, auth.user.id);
};

/** Diary: planners manage entries; people assigned to an entry may note progress on it. */
const diaryPolicy: Policy = ({ auth, kind, before, after }) => {
  if (auth.can('diary.manage')) return kind === 'delete' || !after || after.deletedAt ? null : diaryError(after);
  if (isRestore(before, after)) return 'استعادة مواعيد التغطية لمسؤولي الأجندة';
  const assigned = (before?.assigneeIds || []).includes(auth.user.id);
  if (kind === 'update' && assigned && after && !after.deletedAt) {
    const locked = ['title', 'date', 'startTime', 'endTime', 'kind', 'coverage', 'priority', 'assigneeIds', 'location'] as const;
    if (locked.some((k) => JSON.stringify(before?.[k] ?? null) !== JSON.stringify(after?.[k] ?? null))) return 'يمكنك إضافة ملاحظات وربط الأخبار فقط؛ تعديل الموعد والتكليف لمسؤول الأجندة';
    return diaryError(after);
  }
  return 'صلاحياتك لا تسمح بتعديل أجندة التغطية';
};

const resourcesPolicy: Policy = ({ auth, kind, before, after, list }) => {
  if (!auth.can('resources.manage')) return 'إدارة الموارد لمسؤول الحجوزات';
  const stationError = stationBindingError(auth, before?.stationId, after?.stationId, list?.('settings')[0]);
  if (stationError) return stationError;
  if (kind === 'delete' && before?.stationId && list?.('bookings').some(booking => booking.resourceId === before.id)) {
    return 'احتفظ بالمورد في الأرشيف للحفاظ على محطة حجوزاته السابقة';
  }
  if (kind === 'delete' || !after || after.deletedAt) return null;
  if (typeof after.name !== 'string' || !after.name.trim() || after.name.length > 120) return 'اسم المورد مطلوب';
  if (!RESOURCE_KINDS.some((k) => k.id === after.kind)) return 'نوع المورد غير معروف';
  return null;
};

/** Anyone allowed to book may book; only the booker (or a resources manager) changes a booking. */
const bookingsPolicy: Policy = ({ auth, kind, before, after, list }) => {
  const manager = auth.can('resources.manage');
  if (!manager && !auth.can('resources.book')) return 'صلاحياتك لا تسمح بحجز الموارد';
  if (before && !manager && before.bookedById !== auth.user.id) return 'يعدّل الحجز أو يلغيه صاحبه أو مسؤول الحجوزات';
  const resources = list?.('resources') ?? [];
  const previousResource = resources.find(resource => resource.id === before?.resourceId);
  const nextResource = resources.find(resource => resource.id === after?.resourceId);
  if (before && !previousResource && !auth.can('system.settings')) return 'تعذر التحقق من نطاق المورد المحجوز';
  const previousStation = previousResource?.stationId;
  const nextStation = nextResource?.stationId;
  const settings = list?.('settings')[0];
  const stationError = stationBindingError(auth, previousStation, nextStation, settings);
  if (before?.resourceId !== after?.resourceId && nextStation && !stationsOf(settings).some(station => station.id === nextStation)) {
    return 'محطة المورد غير موجودة أو أُزيلت';
  }
  if (stationError) return stationError;
  if ([previousStation, nextStation].some(id => id && !moduleAllowed(auth, 'planning', id))) return MODULE_UNAVAILABLE;
  if (kind === 'delete' || !after || after.deletedAt) return null;
  return bookingError(after);
};

const activeUserIds = (list: PolicyInput['list']) => new Set<string>((list?.('users') || []).filter((u: any) => u.isActive !== false && !u.deletedAt).map((u: any) => u.id));

/** Logs are append-only: identity fields are stamped by the server, edits are rejected. */
const logPolicy: Policy = ({ kind }) => (kind === 'create' ? null : 'السجلات غير قابلة للتعديل أو الحذف');

/** The audit trail is written by the server alone (sync.ts, app.ts): a browser cannot add, edit or remove entries. */
const auditLogPolicy: Policy = () => 'سجل التدقيق يكتبه الخادم وحده';

/**
 * Shared settings: validation, plus the parts that would orphan records — a station still holding
 * colleagues or open card steps is removed through «حذف المحطة» (which moves them), and a
 * department still in use is archived, not deleted.
 */
const settingsPolicy: Policy = (input) => {
  const base = require('system.settings')(input);
  if (base) return base;
  const { kind, before, after, list } = input;
  if (kind === 'delete') return 'لا يمكن حذف إعدادات النظام';
  if (changed(before, after, 'editorialAssistance') && !['ADMIN', 'SUPER_ADMIN'].includes(input.auth.user.role)) {
    return 'تعديل سياسة المساعد يتطلب مدير النظام.';
  }
  if (changed(before, after, 'administrativeRequestCategories')) return 'تُضبط فئات الطلبات الإدارية من مسارها المخصص';
  const invalid = settingsError(after, before);
  if (invalid) return invalid;
  const permissionsInvalid = permissionChangeError(input);
  if (permissionsInvalid) return permissionsInvalid;
  const users = (list?.('users') || []).filter((u: any) => u && !u.deletedAt);
  if (JSON.stringify(before?.moduleAccess) !== JSON.stringify(after?.moduleAccess)) {
    const running = new Set((list?.('onAir') || []).filter(state => state.status === 'LIVE' && !state.deletedAt).map(state => state.episodeId || state.id));
    for (const [collection, module] of [['episodes', 'programmes'], ['bulletins', 'bulletins']] as const) {
      const live = (list?.(collection) || []).filter(show => !show.deletedAt && running.has(show.id));
      if (live.some(show => users.some(user => {
        if (!user.isActive) return false;
        const roleId = findUserRole(user, input.auth.roles)?.id;
        return allowsModule(before?.moduleAccess, module, moduleSubject(user, roleId, departmentsOf(before)), undefined, show.stationId) &&
          !allowsModule(after?.moduleAccess, module, moduleSubject(user, roleId, departmentsOf(after)), undefined, show.stationId);
      }))) return 'تنتهي جلسة البث المباشر قبل تقييد إتاحة هذه الوحدة';
    }
  }
  const removedStations = stationsOf(before).filter((s) => !stationsOf(after).some((x) => x.id === s.id));
  for (const station of removedStations) {
    const members = users.filter((u: any) => u.stationId === station.id).length;
    const openSteps = (list?.('productionCards') || [])
      .filter((c: any) => c && !c.deletedAt && c.status === 'OPEN')
      .reduce((n: number, c: any) => n + (c.steps || []).filter((st: any) => st.stationId === station.id && isStepOpen(st)).length, 0);
    if (members || openSteps) return `في محطة «${station.name}» ${members} من الزملاء و${openSteps} مهمة مفتوحة؛ احذفها من الإعدادات مع اختيار محطة بديلة تنتقل إليها`;
  }
  const userIds = users.map((u: any) => u.id);
  const departmentsInvalid = after?.departments !== undefined ? departmentsError(after.departments, { stationIds: stationsOf(after).map((s) => s.id), userIds, previous: before?.departments }) : null;
  if (departmentsInvalid) return departmentsInvalid;
  for (const department of departmentsOf(after)) {
    if (!department.actingHead || Date.parse(department.actingHead.until) <= Date.now()) continue;
    const member = users.find((u: any) => u.id === department.actingHead?.userId);
    const scope = departmentStationIds(department, departmentsOf(after));
    if (!member || member.isActive === false || member.deletedAt || scope && !scope.includes(member.stationId)) {
      return 'اختر بديلاً نشطًا ضمن نطاق محطات القسم';
    }
  }
  const usage = (id: string) =>
    users.filter((u: any) => departmentIdOf(u, departmentsOf(before)) === id).length +
    (list?.('roster') || []).filter((r: any) => r && !r.deletedAt && r.departmentId === id).length +
    (list?.('rosterPlans') || []).filter((r: any) => r && !r.deletedAt && r.departmentId === id).length +
    (list?.('requests') || []).filter((r: any) => r && !r.deletedAt && r.departmentId === id).length +
    (list?.('productionCards') || []).filter((card: any) => !card.deletedAt && card.steps?.some((step: any) => step.departmentId === id)).length;
  const inUse = removedDepartmentsInUse(departmentsOf(before), departmentsOf(after), usage)[0];
  if (inUse) return `القسم «${inUse.name}» مستخدم (${inUse.uses})؛ أرشفه بدلاً من حذفه`;
  return null;
};

export const POLICIES: Record<CollectionName, Policy> = {
  announcements: () => 'تُنشر التعاميم من قسم التعاميم والإعلانات',
  announcementAcks: () => 'يؤكد المستخدم الاطلاع عبر مسار التعاميم المخصص',
  workLogConfigs: () => 'استخدم واجهة سجل العمل',
  workLogEntries: () => 'استخدم واجهة سجل العمل',
  workLogCompletions: () => 'استخدم واجهة سجل العمل',
  shiftHandovers: () => 'تسليم الوردية يستخدم المسار المخصص فقط',
  handoverReceipts: () => 'الاستلام يستخدم المسار المخصص فقط',
  workspacePrefs: ({ auth, before, after }) => (after || before)?.id === auth.user.id ? null : DENIED,
  personalNotes: ({ auth, kind, before, after }) => {
    if ((before && before.ownerId !== auth.user.id) || (after && after.ownerId !== auth.user.id)) return DENIED;
    if (kind === 'delete') return null;
    if (typeof after?.title !== 'string' || !after.title || after.title.length > PERSONAL_NOTE_TITLE_LIMIT ||
        typeof after.body !== 'string' || after.body.length > PERSONAL_NOTE_BODY_LIMIT) return 'عنوان الملاحظة أو نصها غير صالح';
    return null;
  },
  personalTasks: ({ auth, before, after }) =>
    (before && before.ownerId !== auth.user.id) || (after && after.ownerId !== auth.user.id) ? DENIED : null,
  users: usersPolicy,
  roles: rolesPolicy,
  news: newsPolicy,
  newsCorrections: () => 'سجل التصحيحات يكتب من الخادم فقط ولا يمكن تعديله أو حذفه',
  stories: storiesPolicy,
  storyRelations: () => DENIED,
  editorialIdeas: () => DENIED,
  programs: input => {
    const { before, after, auth, list } = input;
    const denied = require('programs.manage')(input) || productionStationPolicy(input);
    if (denied || !after) return denied;
    const invalid = programClassificationError(after) || programAssignmentsError(after);
    if (invalid) return invalid;
    const settings = list?.('settings')[0];
    const lookup = (collection: CollectionName, id: string) => collection === 'settings' && id === 'singleton'
      ? settings : list?.(collection).find(row => row.id === id);
    const has = (value: unknown) => value !== undefined && value !== null && value !== '';
    if ((after.presenterAssignment === 'ASSIGNED' || has(after.presenterName) || has(after.presenterId)) &&
        (!before || before.presenterName !== after.presenterName || (before.presenterId || '') !== (after.presenterId || ''))) {
      const user = lookup('users', after.presenterId);
      if (!user || !isProgramPresenterAccount(user) || !canRead(auth, 'users', user, lookup) ||
          !stationBindingVisible(auth, user.stationId, settings) || user.fullName !== after.presenterName) {
        return 'اختر مذيعًا نشطًا من الموظفين المتاحين.';
      }
    }
    if (has(after.studioName) && before?.studioName !== after.studioName &&
        !list?.('resources').some(resource => resource.name === after.studioName && resource.kind === 'STUDIO' &&
          resource.isActive !== false && !resource.deletedAt && canRead(auth, 'resources', resource, lookup))) {
      return 'اختر استديو نشطًا من الموارد المتاحة.';
    }
    if (after.producerAssignment !== 'ASSIGNED' ||
      (before && (before.producerId || '') === (after.producerId || '') && before.producerName === after.producerName)) return null;
    const producer = lookup('users', after.producerId);
    return producer && isProgramProducerAccount(producer) && canRead(auth, 'users', producer) && producer.fullName === after.producerName
      ? null : 'اختر منتجًا نشطًا من الحسابات المتاحة.';
  },
  episodes: episodesPolicy,
  guests: ({ auth, kind, before, after }) => {
    if (!auth.can('guests.manage')) return DENIED;
    if (kind === 'delete' || !after) return null;
    const email = after.email;
    if (email == null || email === '' || email === before?.email) return null;
    return validGuestEmail(email) ? null : 'البريد الإلكتروني للضيف غير صالح';
  },
  tasks: tasksPolicy,
  media: mediaPolicy,
  mediaFolders: mediaFolderChangeError,
  categories: categoryPolicy,
  productionPeople: ({ auth, kind, before, after, list }) => {
    if (!auth.can('system.settings')) return DENIED;
    if (kind === 'delete' || after?.deletedAt) return 'عطّل الاسم بدلاً من حذفه';
    const invalid = productionPersonError(after);
    if (invalid) return invalid;
    if (before && before.id !== after.id) return 'لا يمكن تغيير معرف الاسم';
    const name = normalizeProductionName(after.name);
    if (list?.('productionPeople').some(p => p.id !== after.id && normalizeProductionName(p.name) === name)) return 'الاسم موجود بالفعل في قوائم الإنتاج';
    return null;
  },
  sources: sourcePolicy,
  pronunciationTerms: ({ auth, kind, after, list }) => {
    if (!auth.can('system.settings')) return DENIED;
    if (kind === 'delete') return null;
    const invalid = pronunciationError(after);
    if (invalid) return invalid;
    const other = (list?.('pronunciationTerms') || []).filter(p => p.id !== after.id && p.enabled && !p.deletedAt);
    if (after.enabled && other.some(p => normalizeArabic(p.term) === normalizeArabic(after.term))) return 'الاسم موجود بالفعل في قاموس النطق';
    if (after.enabled && other.length >= 2000) return 'الحد الأقصى 2000 اسم مفعّل';
    return null;
  },
  programTypes: (input) => {
    const base = require('system.settings')(input);
    if (base) return base;
    const { kind, before, after, list } = input;
    if (!before || !(kind === 'delete' || isSoftDelete(before, after))) return null;
    // A type still used by a programme cannot go (its programmes would lose their type).
    const inUse = (list?.('programs') || []).filter((p: any) => !p.deletedAt && p.typeId === before.id).length;
    return inUse ? `لا يمكن حذف نوع البرنامج لأن ${inUse} من البرامج تستخدمه؛ غيّر نوعها أولاً` : null;
  },
  settings: settingsPolicy,
  notifications: notificationsPolicy,
  broadcastState: input => moduleAllowed(input.auth, 'air') ? require('rundown.lock_override')(input) : MODULE_UNAVAILABLE,
  reviewThreads: ({ auth, kind, before, after, list }) => {
    if (kind === 'delete' || after?.deletedAt) return 'لا تحذف مراجعات النص';
    const invalid = reviewThreadError(after);
    if (invalid) return invalid;
    const target = (list?.(after.collection) || []).find((r: any) => r.id === after.entityId && !r.deletedAt);
    if (!target) return 'النص المستهدف غير موجود';
    const news = after.collection === 'news';
    if (news && !auth.can('news.view')) return DENIED;
    const canPost = news ? (auth.can('news.review') || auth.can('news.edit_any') || canEditNewsContent(p => auth.can(p), auth.user.id, target)) : (auth.can('bulletins.edit') || auth.can('bulletins.approve'));
    if (!canPost) return DENIED;
    if (!before) {
      if (after.baseVersion !== target.updatedAt || !plainText(target[after.field] || '').includes(after.quote)) return 'احفظ النص الحالي أولاً ثم أضف المراجعة على نسخته المحفوظة';
      return after.resolved ? 'تبدأ المراجعة مفتوحة' : null;
    }
    const keys = ['collection', 'entityId', 'field', 'baseVersion', 'quote', 'contextBefore', 'contextAfter', 'createdById', 'createdAt'];
    if (keys.some(key => changed(before, after, key))) return 'موضع المراجعة لا يعدل بعد إنشائه';
    const canResolve = news ? (auth.can('news.review') || auth.can('news.edit_any')) : auth.can('bulletins.approve');
    const ownsMaterial = (news ? target.authorId : target.writerId) === auth.user.id;
    return !ownsMaterial && (canResolve || before.createdById === auth.user.id) ? null : 'إغلاق المراجعة لمراجعها أو المحرر المسؤول غير كاتب المادة';
  },
  comments: ({ auth, kind, before, after, list }) => {
    if (before?.fieldUpdate) return 'التحديثات الميدانية محفوظة ضمن سجل الخبر';
    if (kind === 'delete' || isSoftDelete(before, after)) {
      return before?.authorId === auth.user.id || auth.can('system.settings') ? null : 'يحذف التعليق كاتبه فقط';
    }
    if (kind !== 'create') return 'التعليقات لا تُعدَّل بعد نشرها';
    const invalid = commentError(after);
    if (invalid) return invalid;
    if (after.threadId) {
      const thread = (list?.('reviewThreads') || []).find((t: any) => t.id === after.threadId);
      if (!thread || thread.entityId !== after.target?.id || after.target?.kind !== (thread.collection === 'news' ? 'news' : 'bulletinStory')) return 'المراجعة والرد لا يخصان النص نفسه';
      const target = (list?.(thread.collection) || []).find((r: any) => r.id === thread.entityId && !r.deletedAt);
      if (!target) return 'النص المستهدف غير موجود';
      const news = thread.collection === 'news';
      if (news && !auth.can('news.view')) return DENIED;
      const allowed = news ? (auth.can('news.review') || auth.can('news.edit_any') || canEditNewsContent(p => auth.can(p), auth.user.id, target)) : (auth.can('bulletins.edit') || auth.can('bulletins.approve'));
      if (!allowed) return DENIED;
      return null;
    }
    const lookup = list ? (c: CollectionName, id: string) => (c === 'settings' ? list('settings')[0] : list(c).find((r: any) => r.id === id)) : undefined;
    if (after.target?.kind === 'task') {
      const task = (list?.('tasks') || []).find((t: any) => t.id === after.target.id && !t.deletedAt);
      if (!task || !canRead(auth, 'tasks', task, lookup)) return 'المهمة غير متاحة للتعليق';
      return null;
    }
    if (after.target?.kind === 'card') {
      const card = (list?.('productionCards') || []).find((c: any) => c.id === after.target.id && !c.deletedAt);
      if (!card || !canRead(auth, 'productionCards', card, lookup)) return 'التكليف غير متاح للتعليق';
      return null;
    }
    if (assignedWorkOnly(auth.can) || !auth.can('news.view')) return DENIED;
    const targetKind = after.target?.kind;
    if (targetKind === 'news' || targetKind === 'story' || targetKind === 'episode' || targetKind === 'bulletinStory') {
      const col: CollectionName = targetKind === 'news' ? 'news' : targetKind === 'story' ? 'stories' : targetKind === 'episode' ? 'episodes' : 'bulletinStories';
      const parent = (list?.(col) || []).find((r: any) => r.id === after.target.id && !r.deletedAt);
      if (!parent || !canRead(auth, col, parent, lookup)) return 'المادة المستهدفة غير متاحة للتعليق';
      if (after.fieldUpdate) {
        if (col !== 'news' || !auth.can('news.create') || !canRequestBreaking(auth.can) ||
          parent.authorId !== auth.user.id || !deskOpen(parent) ||
          !(parent.breakingRequest?.byId === auth.user.id || parent.deskAlertCount !== undefined) ||
          (parent.stationId && parent.stationId !== auth.user.stationId)) return 'لا يمكنك تحديث هذا البلاغ الميداني';
        const invalidLine = fieldBreakingLineError(after.text, editorialDefaults(lookup?.('settings', 'singleton'), parent.stationId).fieldBreakingLineLimit);
        if (invalidLine) return invalidLine;
        const ids = new Set(after.fieldUpdate.mediaIds);
        const allowed = (ids.size ? list?.('media') ?? [] : []).filter((asset: any) => ids.has(asset.id) && !asset.deletedAt &&
          !asset.privateMessageMedia && canRead(auth, 'media', asset, lookup));
        if (ids.size !== allowed.length) return 'بعض مرفقات التحديث غير متاحة';
      }
    } else if (targetKind === 'segment') {
      const epId = after.target?.episodeId;
      const episode = typeof epId === 'string' ? (list?.('episodes') || []).find((e: any) => e.id === epId && !e.deletedAt) : null;
      const seg = episode?.rundown?.some((s: any) => s.id === after.target.id);
      if (!episode || !seg || !canRead(auth, 'episodes', episode, lookup)) return 'الفقرة غير متاحة للتعليق';
    }
    return null;
  },
  bulletins: bulletinsPolicy,
  bulletinStories: bulletinStoriesPolicy,
  bulletinFormats: (input) => require('bulletins.manage')(input) || (input.after && !input.after.deletedAt ? formatError(input.after, input.list?.('settings')[0]) : null),
  onAir: ({ auth, kind, before, after, list, verifiedAirHandover }) => {
    if (!moduleAllowed(auth, 'air')) return MODULE_UNAVAILABLE;
    if (!canControlOnAir(auth.user, auth.can)) return 'تشغيل وضع الهواء للمخرج والكنترول فقط';
    if (kind === 'delete') return auth.can('onair.delete_records') ? null : DENIED;
    if (!['LIVE', 'ENDED'].includes(after?.status)) return 'حالة البث غير صالحة';
    const episode = findShow(String(after?.episodeId), (c) => list?.(c) || []);
    if (!episode || after?.id !== episode.id) return 'الحلقة أو النشرة غير موجودة';
    // Receiving control must remain possible to end a session after rights expire.
    if (verifiedAirHandover && before?.status === 'LIVE' && after.status === 'LIVE' &&
        before.episodeId === after.episodeId && before.currentSegmentId === after.currentSegmentId) return null;
    const finishingCurrent = before?.status === 'LIVE' && after.status === 'ENDED' && before.currentSegmentId === after.currentSegmentId;
    if (!finishingCurrent && !(episode.rundown || []).some((seg: any) => seg.id === after.currentSegmentId)) return 'الفقرة ليست ضمن رانداون البث';
    if (after.status === 'LIVE') {
      const session = before?.status === 'LIVE' ? { showId: episode.id, startedAt: after.startedAt } : undefined;
      const bulletin = (list?.('bulletins') || []).find((b: any) => b.id === after.episodeId);
      if (bulletin) {
        const starting = before?.status !== 'LIVE';
        const stories = (list?.('bulletinStories') || []).filter((s: any) =>
          s.bulletinId === bulletin.id && (starting || s.id === after.currentSegmentId));
        const blocker = evaluateBulletinReadiness(bulletin, stories, list?.('news') || [], list?.('media') || [], new Date(), list?.('settings')[0]?.defaultTimezone, session).find(i => i.severity === 'blocker');
        if (blocker) return `${starting ? 'النشرة غير جاهزة للبث' : 'الفقرة غير جاهزة للبث'}: ${blocker.message}`;
        if (starting && episode.rundown[0]?.id !== after.currentSegmentId) {
          return 'تغيّر ترتيب النشرة. أعد المحاولة بعد مزامنة ترتيب الفقرات.';
        }
      } else {
        const media = list?.('media') || [];
        const requests = list?.('requests') || [];
        const segments = before?.status !== 'LIVE' ? episode.rundown : episode.rundown.filter(segment => segment.id === after.currentSegmentId);
        for (const segment of segments) {
          const airAt = plannedMediaAirAt(episode.broadcastDate, episode.startTime, list?.('settings')[0]?.defaultTimezone, segment.startTimeOffset);
          const blocker = firstMediaRightsBlocker(segmentMediaIds(segment, episode.id, media, requests), media, new Date(), airAt, session);
          if (blocker) return `حقوق مواد الفقرة «${segment.title}» تمنع البث: ${blocker}`;
        }
      }
    }
    return null;
  },
  cues: ({ auth, kind, before, after, list }) => {
    if (kind === 'create') {
      if (after?.purpose !== undefined) return 'نوع التنبيه خاص بتصحيح التلقين المسجّل على الخادم';
      if (!canControlOnAir(auth.user, auth.can) && !auth.can('tasks.intercom_broadcast')) return 'إرسال تنبيهات الهواء للمخرج والكنترول';
      if (typeof after?.message !== 'string' || !after.message.trim() || after.message.length > 300) return 'نص التنبيه غير صالح';
      if (!Array.isArray(after?.targetDepartmentIds) || !after.targetDepartmentIds.every((id: unknown) => isDepartmentId(id, departmentsOf(list?.('settings')[0])))) return 'القسم المستهدف غير معروف';
      if (after.expiresAt !== undefined || after.targetUserId !== undefined) {
        if (after.message.length > 120) return 'اكتب توجيهاً لا يتجاوز 120 حرفاً';
        const ttl = Date.parse(after.expiresAt) - Date.now();
        if (!(ttl > 0 && ttl <= PRESENTER_INSTRUCTION_MS + 5000)) return 'انتهت مهلة إرسال التوجيه. أرسله مجدداً عند عودة الاتصال.';
        if (!after.episodeId || !findShow(after.episodeId, (c) => list?.(c) || [])) return 'التوجيه غير مرتبط بحلقة أو نشرة';
        const expected = after.targetUserId === undefined ? ['studio', 'presenters'] : ['studio'];
        if (after.targetDepartmentIds.length !== expected.length || expected.some(id => !after.targetDepartmentIds.includes(id))) return 'وجهة التوجيه غير صالحة';
        if (after.targetUserId !== undefined && !(list?.('users') || []).some(user => user.id === after.targetUserId && !user.deletedAt && user.isActive !== false && isPresenterAccount(user))) return 'حساب المذيع المحدد غير متاح';
      }
      return null;
    }
    if (kind === 'delete') return auth.can('onair.delete_records') ? null : DENIED;
    if (!before || !isCueForUser(before, auth.user)) return DENIED;
    // Recipients may only acknowledge (the server records who and when).
    const { acks: _a, ...restBefore } = before || {};
    const { acks: _b, ...restAfter } = after || {};
    return JSON.stringify(restBefore) === JSON.stringify(restAfter) ? null : 'التنبيه لا يُعدَّل بعد إرساله';
  },
  requests: ({ auth, kind, before, after, list }) => {
    if (before?.adminReview !== undefined || after?.adminReview !== undefined) return DENIED;
    const track = supportTrack(before?.type || after?.type);
    if (track && !any(auth, 'requests.manage', 'requests.create')) return DENIED;
    if (!track && before && before.requesterId !== auth.user.id &&
      !canOpenScreen('requests', findUserRole(auth.user, auth.roles), auth.can, auth.user.role === 'SUPER_ADMIN')) return DENIED;
    const settings = list?.('settings')[0];
    const departments = departmentsOf(settings);
    const restricted = assignedWorkOnly(auth.can);
    const canManage = !track && !restricted && (auth.can('requests.manage') || departmentHead((before || after)?.departmentId, departments) === auth.user.id);
    const scopedStations = assignmentScope(auth.user, settings).stations;
    const destinationStation = requestDestinationStation(before || after, list?.('users').find(user => user.id === (before?.requesterId || after.requesterId)));
    if (!track && hasStationScopeRestriction(auth.user)) {
      const scopedRequest = (record: any, isNew: boolean) => !record || (record.requesterId === auth.user.id && !isNew) ||
        stationInAccountScope(auth.user, requestDestinationStation(record, list?.('users').find(user => user.id === record.requesterId)), settings);
      if (!scopedRequest(before, false) ||
          !scopedRequest(after, !before || changed(before, after, 'stationId'))) return STATION_OUT_OF_SCOPE;
    }
    const handlesRequest = !!before && (restricted ? (before.addressedToId === auth.user.id || before.assigneeId === auth.user.id) : mayHandleDepartmentRequest(before, auth.user, canManage, scopedStations, destinationStation, departments));
    if (kind === 'delete' || isSoftDelete(before, after)) {
      if (!track && destinationStation && !scopedStations.has(destinationStation) && before?.requesterId !== auth.user.id) return 'محطة الطلب خارج نطاق حسابك';
      return canManage || (before?.requesterId === auth.user.id && before?.status === 'OPEN') ? null : 'لا يمكنك حذف هذا الطلب';
    }
    if (!track) {
      if (destinationStation && !scopedStations.has(destinationStation) && (!before || before.requesterId !== auth.user.id)) return 'محطة الطلب خارج نطاق حسابك';
      const department = departmentsOf(settings).find(item => item.id === after.departmentId);
      if ((!before || before.departmentId !== after.departmentId) && (!department || department.archived)) return 'اختر قسماً فعالاً للطلب';
      if (!before && after.stationId && !departmentsAtStation(after.stationId, departmentsOf(settings)).some(item => item.id === after.departmentId)) return 'القسم غير متاح في محطة التنفيذ';
      if (after.stationId && !stationsOf(settings).some(station => station.id === after.stationId)) return 'محطة الطلب غير موجودة';
      if ((!before || after.addressedToId !== before.addressedToId) && after.addressedToId) {
        const recipient = list?.('users').find(user => user.id === after.addressedToId);
        if (!recipient || recipient.isActive === false || recipient.deletedAt || departmentIdOf(recipient, departments) !== after.departmentId) return 'الزميل المختار ليس من القسم المنفذ للطلب';
        if (after.stationId && ((recipient.stationId && recipient.stationId !== after.stationId) || !stationInAccountScope(recipient, after.stationId, settings))) return 'الزميل المختار ليس في محطة الطلب';
        if (recipient.stationId ? !scopedStations.has(recipient.stationId) : hasStationScopeRestriction(auth.user)) return 'مستلم الطلب خارج نطاق محطاتك';
      }
    }
    if (kind === 'create' && !auth.can('requests.create')) return 'صلاحياتك لا تسمح بإرسال طلبات للأقسام';
    if (track && (!before || after.addressedToId !== before.addressedToId)) {
      const user = list?.('users').find(item => item.id === after.addressedToId);
      if (!supportRecipient(user, track, !before) || user.id === after.requesterId) return 'اختر مستلماً مخوّلاً في المسار المطلوب';
      if (user.stationId ? !scopedStations.has(user.stationId) : hasStationScopeRestriction(auth.user)) return 'مستلم طلب المساندة خارج نطاق محطاتك';
      if (!before) {
        const card = list?.('productionCards').find(item => item.id === after.supportCardId);
        if (!card || card.deletedAt || card.status !== 'OPEN' || cardWorkflowTrack(card) === track ||
          (card.ownerId !== auth.user.id && card.createdById !== auth.user.id) ||
          !canRead(auth, 'productionCards', card, (collection, id) => list?.(collection).find(item => item.id === id))) return 'اختر تكليفاً مفتوحاً تملكه في المسار الآخر';
      }
    }
    const denied = requestChangeError(before, after, { id: auth.user.id, departmentId: departmentIdOf(auth.user, departments), canManage, departments, stations: stationsOf(settings),
      handlesRequest, handlesSupport: !!before && handlesSupport(before, auth.user), routesSupport: !!track && supportRecipient(auth.user, track, true) });
    if (denied) return denied;
    if (after.link?.episodeId && changed(before, after, 'link') && !moduleAllowed(auth, 'programmes')) return MODULE_UNAVAILABLE;
    if (after.sourceMediaIds?.length && changed(before, after, 'sourceMediaIds')) {
      if (!any(auth, 'media.view', 'media.upload')) return 'ربط مصادر المونتاج يتطلب الوصول إلى مكتبة الوسائط';
      const existing = new Set(before?.sourceMediaIds || []);
      const media = list?.('media') || [];
      if (track) {
        const card = list?.('productionCards').find(item => item.id === after.supportCardId && !item.deletedAt);
        const lookup = (collection: CollectionName, id: string) => list?.(collection).find(item => item.id === id);
        if (!card || !canRead(auth, 'productionCards', card, lookup) || after.sourceMediaIds.some((id: string) => {
          if (existing.has(id)) return false;
          const asset = media.find(item => item.id === id);
          return !card.mediaIds?.includes(id) || !asset || asset.deletedAt || asset.privateMessageMedia || !canRead(auth, 'media', asset, lookup);
        })) return 'اختر مواد متاحة من مرفقات التكليف الأصلي';
      } else if (after.sourceMediaIds.some((id: string) => !existing.has(id) && !media.some(asset => asset.id === id && !asset.deletedAt && ['VIDEO', 'AUDIO'].includes(asset.mediaType) && (!asset.privateMessageMedia || asset.ownerId === auth.user.id)))) return 'ملف مصدر المونتاج غير متاح في مكتبة الوسائط';
    }
    const resultId = after.resultMediaId;
    const completingWithResult = after.status === 'DONE' && (before?.status !== 'DONE' || changed(before, after, 'resultMediaId'));
    if (completingWithResult && resultId != null && resultId !== '' &&
      (typeof resultId !== 'string' || !list?.('media').some(asset => asset.id === resultId && !asset.deletedAt))) {
      return 'مادة التسليم غير متاحة.';
    }
    if (completingWithResult && after.type === 'MONTAGE' && after.link?.segmentId && resultId) {
      const episode = (list?.('episodes') || []).find(item => item.id === after.link.episodeId && !item.deletedAt);
      const segment = episode?.rundown?.find((item: any) => item.id === after.link.segmentId);
      const airAt = plannedMediaAirAt(episode?.broadcastDate, episode?.startTime, list?.('settings')[0]?.defaultTimezone, segment?.startTimeOffset);
      const issue = mediaRightsIssue((list?.('media') || []).find(asset => asset.id === resultId), new Date(), airAt);
      if (issue) return `لا يمكن تسليم المادة إلى الرانداون: ${issue}`;
    }
    return null;
  },
  rosterPlans: rosterPlanPolicy,
  roster: ({ auth, kind, before, after, list }) => {
    const settings = list?.('settings')[0];
    const scope = rosterScope(auth.user, auth.can, settings);
    const users = list?.('users') ?? [];
    const binding = (entry: any) => entry?.stationId === '' ? undefined : entry?.stationId ?? undefined;
    const allowed = (entry: any, adding: boolean) => {
      const member = users.find(user => user.id === entry.userId);
      const station = binding(entry);
      // An employee may move after a published assignment. Authorize both the stored
      // assignment's station and the member's current scope rather than inferring the former.
      return stationBindingVisible(auth, station, settings) &&
        (station === undefined || moduleAllowed(auth, 'planning', station)) &&
        moduleAllowed(auth, 'planning', member?.stationId ?? undefined) &&
        scope.canManageMember(entry.departmentId, member, adding);
    };
    if (before && !allowed(before, false)) return 'المناوبة الحالية خارج نطاق إدارتك';
    if (kind === 'delete') return null;
    if (before && binding(before) !== binding(after)) return 'لا يمكن تغيير محطة مناوبة قائمة؛ راجع جدول الدوام.';
    const station = binding(after);
    if (!before && station !== undefined &&
        (!stationsOf(settings).some(site => site.id === station) || users.find(user => user.id === after?.userId)?.stationId !== station)) {
      return 'المحطة غير متطابقة مع الموظف';
    }
    if (after?.deletedAt) return null;
    const error = rosterEntryError(after, departmentsOf(settings));
    if (error) return error;
    if (!allowed(after, true)) return 'صلاحياتك لا تسمح بإدارة مناوبات هذا الموظف في القسم';
    if (before && (before.startTime !== after.startTime || before.endTime !== after.endTime || before.shiftLabel !== after.shiftLabel)) return 'لا تُستبدل ساعات مناوبة قائمة؛ أنشئ مناوبة جديدة بعد مراجعة الجدول.';
    if (!before) {
      const custom = after.startTime !== undefined;
      const zone = stationTimeZone(settings?.defaultTimezone) ?? 'UTC';
      const window = rosterEntryWindow(after, zone);
      const previous = addRosterDays(after.date, -1), next = addRosterDays(after.date, 1);
      const explicit = list?.('roster') ?? [];
      const existing = custom
        ? projectRoster(explicit, list?.('rosterPlans') ?? [], users, previous, next, departmentsOf(settings))
        // Keep legacy ordinary-v-ordinary/recurring behavior, but never double-book a custom assignment.
        : explicit.filter(entry => !entry.deletedAt && !entry.generatedFrom &&
            entry.date >= previous && entry.date <= next && (entry.startTime !== undefined || entry.assignmentId !== undefined));
      if (existing.some(entry => {
        if (entry.id === after.id || entry.userId !== after.userId) return false;
        if (custom && entry.generatedFrom && entry.date === after.date && entry.departmentId === after.departmentId) return true;
        const other = rosterEntryWindow(entry, zone);
        return !!window && !!other && other.start < window.end && window.start < other.end;
      })) return 'المناوبة تتعارض مع جدول الموظف الحالي؛ راجع الدوام قبل الإضافة.';
    }
    return null;
  },
  // Agency items come from the feeds; the desk adds manual observations and marks what it followed up.
  wires: ({ auth, kind, before, after, list }) => {
    if (!auth.can('news.view') && !auth.can('news.create')) return DENIED;
    if (kind === 'delete' || isSoftDelete(before, after)) {
      return before?.manual && (before.createdById === auth.user.id || auth.can('system.settings')) ? null : 'مواد الوكالات لا تُحذف يدوياً؛ يحذف مادة الرصد كاتبها';
    }
    if (kind === 'create') {
      if (!auth.can('news.create')) return 'إضافة رصد يدوي لمن يكتب الأخبار';
      if (after?.createdById !== auth.user.id || after?.createdByName !== auth.user.fullName) return 'بيانات كاتب الرصد غير صالحة';
      const source = after.observedSourceId && list?.('sources').find(item => item.id === after.observedSourceId &&
        !item.deletedAt && !item.removedAt && canRead(auth, 'sources', item) && stationBindingVisible(auth, item.stationId, list?.('settings')[0]));
      return manualWireError(after, source);
    }
    return handledChangeError(before, after, auth.user.id);
  },
  offlineAirSessions: () => 'السجل المحلي يستورد عبر المسار المخصص ولا يعدل أو يحذف',
  editLocks: ({ auth, kind, before, after, list }) => {
    const target = after ?? before;
    if (!target || !isEditLockTarget(target.collection) || target.id !== `${target.collection}:${target.entityId}`) {
      return 'قفل تحرير غير صالح';
    }
    const task = target.collection === 'tasks' ? list?.('tasks').find(row => row.id === target.entityId && !row.deletedAt) : undefined;
    // A manager may not acquire/renew a lease on an out-of-scope task, but a
    // previously valid owner can still let go after cooperation is withdrawn.
    const releasesOwnLease = kind === 'delete' && before?.userId === auth.user.id;
    if (task && !releasesOwnLease && !stationBindingVisible(auth, task.stationId, list?.('settings')[0])) {
      return STATION_OUT_OF_SCOPE;
    }
    const noun = target.collection === 'episodes' ? 'الحلقة' : target.collection === 'bulletinStories' ? 'قصة النشرة'
      : target.collection === 'tasks' ? 'المهمة' : 'الخبر';
    const overridePerm = target.collection === 'episodes' ? 'rundown.lock_override'
      : target.collection === 'bulletinStories' ? 'bulletins.approve' : target.collection === 'bulletins' ? 'bulletins.manage'
      : target.collection === 'tasks' ? 'tasks.create_assign' : 'news.edit_any';
    if (before?.revokedAt && before.userId === auth.user.id && kind !== 'delete' && !after?.explicit) {
      return 'حررت الإدارة القفل. اطلب التحرير من جديد';
    }
    const heldByOther = before && before.userId !== auth.user.id && before.expiresAt && new Date(before.expiresAt).getTime() > Date.now();
    // Taking over (or clearing) a colleague's live lock is reserved for editors / rundown supervisors.
    if (heldByOther && (kind === 'delete' || !after?.explicit || !auth.can(overridePerm))) {
      return `${noun} قيد التحرير لدى ${before.userName}`;
    }
    const canHoldTeamTask = task && moduleAllowed(auth, 'tasks', task.stationId) &&
      departmentTaskAccess(auth, list?.('settings')[0])?.(task);
    const canHold =
      target.collection === 'episodes'
        ? any(auth, 'episodes.edit', 'rundown.edit', 'rundown.reorder', 'rundown.presenter_teleprompter')
        : target.collection === 'bulletinStories'
        ? any(auth, 'bulletins.edit', 'bulletins.approve', 'bulletins.manage')
        : target.collection === 'bulletins' ? any(auth, 'bulletins.edit', 'bulletins.manage')
        : target.collection === 'tasks' ? auth.can('tasks.create_assign') || canHoldTeamTask
        : any(auth, 'news.create', 'news.edit_any') || !!list?.('news').some(row =>
          row.id === target.entityId && row.deskAssignment?.userId === auth.user.id && canEditNewsContent(auth.can, auth.user.id, row));
    if (kind !== 'delete' && !canHold) return DENIED;
    return null;
  },
  chatPins: () => DENIED,
  messages: ({ auth, kind, after, list }) => {
    if (kind !== 'create') return 'الرسائل غير قابلة للتعديل أو الحذف';
    return sendError(after, auth.user.id, {
      users: activeUserIds(list),
      stations: new Set(stationsOf(list?.('settings')[0]).map((s) => s.id)),
      conversations: list?.('conversations') || [],
    });
  },
  conversations: ({ auth, kind, before, after, list }) => {
    if (kind === 'delete' || isSoftDelete(before, after)) return before?.ownerId === auth.user.id ? null : 'يحذف المجموعة منشئها';
    return conversationChangeError(before, after, auth.user.id, auth.can('messages.groups'), activeUserIds(list));
  },
  chatReads: ({ auth, kind, before, after, list }) => (kind === 'delete' ? (before?.userId === auth.user.id ? null : DENIED) : chatReadsError(after, auth.user.id, departmentsOf(list?.('settings')[0]))),
  activityLogs: logPolicy,
  auditLogs: auditLogPolicy,
  notificationPrefs: notificationPrefsPolicy,
  savedNewsFilters: ({ auth, kind, before, after, list }) => {
    if (before && before.ownerId !== auth.user.id) return DENIED;
    if (kind === 'delete') return null;
    if (after?.ownerId !== auth.user.id) return DENIED;
    const error = savedNewsFilterError(after);
    if (error) return error;
    if (kind === 'create' && (list?.('savedNewsFilters') || []).filter(row => row.ownerId === auth.user.id).length >= 30) return 'يمكن حفظ 30 فلترًا كحد أقصى؛ احذف فلترًا قبل إضافة آخر';
    return null;
  },
  diary: diaryPolicy,
  resources: resourcesPolicy,
  bookings: bookingsPolicy,
  productionCards: ({ auth, kind, before, after, list }) => {
    const track = cardWorkflowTrack(before || after);
    if (before && after && cardWorkflowTrack(after) !== track) return 'لا يمكن تغيير مسار تكليف محفوظ';
    const legacyAccess = { view: auth.can('cards.view'), manage: auth.can('cards.manage'), work: auth.can('cards.work') };
    const access = cardWorkflowAccess(auth.user, before || after, legacyAccess, !!before);
    if (!access.view) return 'هذا التكليف خارج مسار حسابك';
    const canManage = access.canManage;
    if (!before && after?.templateVersion !== undefined && (typeof after.templateId !== 'string' ||
        !ENTITY_ID_PATTERN.test(after.templateId) || after.templateId === '.' || after.templateId === '..')) {
      return 'اختر قالبًا صالحًا عند تحديد إصدار التكليف';
    }
    if (!before && after?.templateId) {
      const template = list?.('workflowTemplates').find(item => item.id === after.templateId);
      if (template?.drafting || after.templateVersion !== undefined) {
        const published = template && !template.deletedAt && !template.archived && publishedWorkflow(template);
        if (!published || published.version !== after.templateVersion ||
          (templateScope(template) !== 'shared' && templateScope(template) !== track)) return 'اختر الإصدار المنشور المناسب لمسار التكليف';
      }
    }
    if (assignedWorkOnly(auth.can)) {
      if (!cardAssignedTo(before, auth.user.id)) return 'يمكنك التعامل مع التكليفات المسندة إليك فقط';
      if (Array.isArray(after?.steps) && before?.steps?.some((step: any) => step.assigneeId !== auth.user.id &&
          JSON.stringify(step) !== JSON.stringify(after.steps.find((candidate: any) => candidate?.id === step.id)))) {
        return 'لا يمكنك تغيير خطوة مسندة إلى زميل آخر';
      }
    }
    const settings = list?.('settings')[0];
    const departments = departmentsOf(settings);
    const actor = { id: auth.user.id, stationId: auth.user.stationId, managedStationIds: auth.user.managedStationIds, managedGroupIds: auth.user.managedGroupIds, stationScopeIds: auth.user.stationScopeIds, role: auth.user.role, departmentId: findDepartmentId(auth.user, departments), ...access };
    const users = list?.('users') || [];
    const lookup = list ? (collection: CollectionName, id: string) => collection === 'settings' ? settings : list(collection).find(row => row.id === id) : undefined;
    if (!cardInAccountScope(auth.user, before, lookup) || !cardInAccountScope(auth.user, after, lookup, true)) return STATION_OUT_OF_SCOPE;
    const ctx = cardContextOf(settings, users);
    if (kind === 'delete' || isSoftDelete(before, after) || before?.deletedAt) {
      if (!canManage) return 'حذف التكليفات واستعادتها لمسؤولي التكليف';
      // A branch deletes or restores only the cards it governs (its own and those of the branches it follows).
      if (before && !canGovernCard(before, actor, ctx.stations)) return GOVERN_DENIED;
      if (kind === 'delete') return null;
    }
    const cardTargetCollections: Record<string, CollectionName> = { news: 'news', episode: 'episodes', bulletin: 'bulletins' };
    const afterTarget = after?.target;
    const beforeTarget = before?.target;
    if (afterTarget?.kind && typeof afterTarget.id === 'string' && afterTarget.id &&
      (beforeTarget?.kind !== afterTarget.kind || beforeTarget?.id !== afterTarget.id)) {
      const targetCollection = Object.hasOwn(cardTargetCollections, afterTarget.kind) ? cardTargetCollections[afterTarget.kind] : undefined;
      if (!targetCollection) return 'موضع التكليف غير متاح';
      const targetModule = moduleForCollection(targetCollection);
      if (targetModule && !moduleAllowed(auth, targetModule)) return MODULE_UNAVAILABLE;
      const lookup = list ? (c: CollectionName, id: string) => (c === 'settings' ? list('settings')[0] : list(c).find((r: any) => r.id === id)) : undefined;
      const targetRow = (list?.(targetCollection) || []).find((r: any) => r.id === afterTarget.id && !r.deletedAt);
      if (!targetRow || !canRead(auth, targetCollection, targetRow, lookup)) return 'موضع التكليف غير متاح';
    }
    const error = cardChangeError(before, after, actor, ctx);
    if (error) return error;
    const partialOutputs = (after.log || []).slice(before?.log?.length ?? 0).filter((entry: CardLogEntry) => entry.partial);
    if (partialOutputs.some((entry: CardLogEntry) => entry.mediaIds?.length)) {
      const media = new Map((list?.('media') || []).map(item => [item.id, item]));
      const lookup = (collection: CollectionName, id: string) => list?.(collection).find(item => item.id === id);
      for (const entry of partialOutputs) {
        for (const id of entry.mediaIds || []) {
          const asset = media.get(id);
          if (!before?.mediaIds?.includes(id) || !asset || asset.deletedAt || asset.privateMessageMedia || !canRead(auth, 'media', asset, lookup)) return 'اختر مواد متاحة من مرفقات التكليف';
          const range = entry.partial?.range;
          if (range?.mediaId !== id) continue;
          if (asset.mediaType !== 'VIDEO' && asset.mediaType !== 'AUDIO') return 'النطاق الزمني متاح للفيديو والصوت فقط';
          if (Number.isFinite(asset.durationSeconds) && asset.durationSeconds > 0 && range.endSeconds > asset.durationSeconds) return 'نهاية النطاق تتجاوز مدة المادة';
        }
      }
    }
    if (!canManage && before && after && foreignDeliverablesTampered(before, after, auth.user.id)) {
      return 'لا يمكنك حذف أو تعديل مرفق تسليم أضافه زميل آخر';
    }
    const scope = assignmentScope(auth.user, settings);
    const isNewWork = !before || before.status !== 'OPEN' && after.status === 'OPEN' ||
      after.steps.some((step: { id: string }) => !before.steps?.some((old: { id: string }) => old.id === step.id));
    if (isNewWork && (auth.moduleAllowsNewWork?.('assignments', after.stationId) === false ||
        after.steps.some((step: { stationId?: string }) => auth.moduleAllowsNewWork?.('assignments', step.stationId) === false))) {
      return 'التكليفات في وضع إنهاء الأعمال القائمة، ويمكن متابعة العمل المسند حالياً';
    }
    const now = new Date();
    // Match the template picker's appointment. A temporary track grant may be
    // valid now yet expire before the work it is being used to assign.
    const appointment = after.templateId ? workReminderInstant(after.airAt || after.dueAt) : NaN;
    const recipients = new Map<string, Map<typeof track, boolean>>();
    const recipientOf = (id: string, targetTrack: typeof track, throughAppointment = false) => {
      const tracks = recipients.get(id) ?? new Map<typeof track, boolean>();
      tracks.set(targetTrack, throughAppointment || tracks.get(targetTrack) === true);
      recipients.set(id, tracks);
    };
    if (after.ownerId && after.ownerId !== before?.ownerId) recipientOf(after.ownerId, track);
    const previous = new Map<string, { assigneeId?: string; stationId?: string; departmentId?: string; executionTrack?: typeof track }>((before?.steps || []).map(step => [step.id, step]));
    for (const step of after.steps) {
      const prior = previous.get(step.id);
      const targetTrack = step.executionTrack || track;
      const assignmentChanged = step.assigneeId !== prior?.assigneeId || step.executionTrack !== prior?.executionTrack;
      if (assignmentChanged && targetTrack !== track && (!canManage || !workflowAccess(auth.user, targetTrack, legacyAccess, !!before).canManage)) {
        return 'الإسناد المباشر بين المسارين يتطلب صلاحية الإسناد فيهما؛ استخدم طلب المساندة';
      }
      if (step.assigneeId && assignmentChanged) {
        if (after.templateId && [after.airAt, after.dueAt].some(value =>
            value != null && value !== '' && !Number.isFinite(workReminderInstant(value)))) {
          return 'حدّد موعد التكليف بصيغة تتضمن المنطقة الزمنية.';
        }
        recipientOf(step.assigneeId, targetTrack, appointment > now.getTime());
      }
      const poolChanged = !step.assigneeId && (prior?.assigneeId || step.stationId !== prior?.stationId || step.departmentId !== prior?.departmentId);
      if (poolChanged && step.stationId && !scope.stations.has(step.stationId)) {
        return 'محطة التكليف خارج نطاق المحطات التي تديرها أو ترتبط بها';
      }
      if (poolChanged && step.departmentId) {
        const department = departments.find(item => !item.archived && item.id === step.departmentId);
        if (!department) return 'قسم التكليف غير موجود أو مؤرشف';
        const poolStations = departmentStationIds(department, departments) ?? ctx.stations.map(station => station.id);
        if (step.stationId ? !poolStations.includes(step.stationId) : !poolStations.length || poolStations.some(id => !scope.stations.has(id))) {
          return 'اختر محطة ضمن نطاق القسم والتكليف';
        }
      }
    }
    for (const [id, tracks] of recipients) {
      const recipient = users.find(u => u.id === id);
      const denied = scope.errorFor(recipient);
      if (denied) return denied;
      if (recipient && [...tracks.keys()].some(targetTrack => !mayReadWorkflowTrack(recipient, targetTrack, now))) return 'المكلّف خارج مسار التكليف. استخدم طلب المساندة بين المسارين';
      if (recipient && !allowsModule(settings?.moduleAccess, 'assignments', moduleSubject(recipient, findUserRole(recipient, auth.roles)?.id, departments))) {
        return 'التكليفات غير متاحة لأحد الزملاء المختارين';
      }
      if (recipient && [...tracks].some(([targetTrack, throughAppointment]) => throughAppointment &&
          !mayReadWorkflowTrack(recipient, targetTrack, new Date(appointment)))) {
        return 'ينتهي تفويض المنفّذ قبل موعد التكليف. راجع المنفّذ أو الموعد.';
      }
    }
    return null;
  },
  workflowTemplates: ({ auth, kind, before, after, list }) => {
    const canManage = mayManageTemplate(auth.user, before || after, auth.can);
    if (kind === 'delete') return canManage ? null : 'قوالب سير العمل لمسؤولي التكليف في المسار';
    const settings = list?.('settings')[0];
    const error = templateChangeError(before, after, canManage, settings?.cardKinds);
    if (error || !after.publishRequested) return error;
    const track = templateScope(after) === 'shared' ? cardWorkflowTrack({ kind: after.kind }) : templateScope(after);
    const departments = departmentsOf(settings);
    const eligibleApprovers = (list?.('users') || []).filter(user => user.isActive && !user.deletedAt &&
      (track === 'operations'
        ? evaluatePermission(user, 'cards.manage', auth.roles, departments) ||
          evaluatePermission(user, 'tasks.create_assign', auth.roles, departments) ||
          user.workflowRoles?.operations === 'MANAGER'
        : track === 'programmes'
          ? evaluatePermission(user, 'episodes.edit', auth.roles, departments)
          : evaluatePermission(user, 'bulletins.approve', auth.roles, departments) || evaluatePermission(user, 'news.approve', auth.roles, departments)));
    for (const step of after.steps) {
      if (step.type !== 'approve') continue;
      const rule = step.rule;
      if (!eligibleApprovers.some(user => rule.kind === 'PERSON' ? user.id === rule.userId
        : rule.kind === 'ROLE' && (findUserRole(user, auth.roles)?.roleCode ?? user.role) === rule.role)) {
        return 'حدّد جهة مخوّلة للاعتماد الإلزامي قبل نشر القالب';
      }
    }
    return null;
  },
};

const SUPPORT_COLLECTIONS = new Set<CollectionName>(['roles', 'users', 'settings', 'tasks', 'productionCards', 'requests', 'comments',
  'notifications', 'notificationPrefs', 'personalNotes', 'personalTasks', 'workspacePrefs']);

/** Read filter per collection; returning false hides the row from the user. */
export function canRead(auth: AuthContext, collection: CollectionName, data: any, lookup?: (collection: CollectionName, id: string) => any): boolean {
  if (collection === 'requests' && data?.adminReview !== undefined) return false;
  if (collection === 'announcements') return announcementCanRead(data, auth.user.id, auth.can('system.settings'));
  if (collection === 'announcementAcks') return data?.userId === auth.user.id;
  if (collection === 'workLogConfigs' || collection === 'workLogEntries' || collection === 'workLogCompletions') return false;
  const module = moduleForRecord(collection, data?.id, data, id => !!lookup?.('episodes', id));
  if (module && !moduleAllowsRecord(auth, module, collection, data, lookup)) return false;
  if (assignedWorkOnly(auth.can)) {
    if (!SUPPORT_COLLECTIONS.has(collection)) return false;
    if (collection === 'users') return data?.id === auth.user.id;
    if (collection === 'tasks') return auth.can('tasks.view') && taskAssignedTo(data, auth.user.id);
    if (collection === 'productionCards') return auth.can('cards.view') && cardAssignedTo(data, auth.user.id);
    if (collection === 'comments' && data?.target?.kind !== 'task' && data?.target?.kind !== 'card') return false;
  }
  const parentVisible = (parent: CollectionName, id: unknown) => {
    const target = typeof id === 'string' && lookup?.(parent, id);
    return !!target && canRead(auth, parent, target, lookup);
  };
  const delegated = (kind: string, id: unknown) => typeof id === 'string' && !!auth.productionAssignments?.().has(`${kind}:${id}`);
  const showVisible = (id: unknown) => parentVisible('episodes', id) || parentVisible('bulletins', id);
  switch (collection) {
    case 'users':
      return !data || data.id === auth.user.id || stationInAccountScope(auth.user, data.stationId, lookup?.('settings', 'singleton') ?? auth.accountScopeSettings);
    case 'editLocks':
      return isEditLockTarget(data?.collection) && parentVisible(data.collection, data.entityId);
    case 'requests':
      if (!supportTrack(data?.type)) {
        if (data?.requesterId !== auth.user.id && !canOpenScreen('requests', findUserRole(auth.user, auth.roles), auth.can, auth.user.role === 'SUPER_ADMIN')) return false;
        if (assignedWorkOnly(auth.can)) {
          return data?.requesterId === auth.user.id || data?.addressedToId === auth.user.id || data?.assigneeId === auth.user.id;
        }
        const settings = lookup?.('settings', 'singleton');
        const departments = departmentsOf(settings);
        const destination = requestDestinationStation(data, lookup?.('users', data?.requesterId));
        if (data && data.requesterId !== auth.user.id && !stationInAccountScope(auth.user, destination, settings)) return false;
        return mayReadDepartmentRequest(data, auth.user, auth.can('requests.manage') || departmentHead(data?.departmentId, departments) === auth.user.id, assignmentScope(auth.user, settings).stations, requestDestinationStation(data, lookup?.('users', data?.requesterId)), departments);
      }
      return any(auth, 'requests.view', 'requests.create', 'requests.manage') && (data?.requesterId === auth.user.id || handlesSupport(data, auth.user));
    case 'editorialIdeas':
    case 'storyRelations':
    case 'shiftHandovers':
    case 'handoverReceipts': return false;
    case 'savedNewsFilters':
    case 'workspacePrefs':
    case 'personalNotes':
    case 'personalTasks':
      return data?.ownerId === auth.user.id;
    case 'news':
      return auth.can('news.view');
    case 'stories':
      return auth.can('news.view') && stationBindingVisible(auth, data?.stationId, lookup?.('settings', 'singleton'));
    case 'rosterPlans':
      return canReadRosterPlan(auth, data, lookup?.('settings', 'singleton'));
    case 'resources':
      return stationBindingVisible(auth, data?.stationId, lookup?.('settings', 'singleton'));
    case 'bookings': {
      const resource = typeof data?.resourceId === 'string' ? lookup?.('resources', data.resourceId) : undefined;
      if (!resource) return auth.can('system.settings');
      return stationBindingVisible(auth, resource?.stationId, lookup?.('settings', 'singleton')) &&
        (!resource?.stationId || moduleAllowed(auth, 'planning', resource.stationId));
    }
    case 'programs':
      return any(auth, 'programs.view', 'programs.manage');
    case 'episodes':
      return any(auth, 'rundown.view', 'rundown.edit', 'episodes.view', 'episodes.create', 'episodes.edit') || delegated('episode', data?.id);
    case 'bulletins':
      return any(auth, 'rundown.view', 'bulletins.view', 'bulletins.edit', 'bulletins.manage', 'bulletins.approve', 'bulletins.import_excel') || delegated('bulletin', data?.id);
    case 'bulletinFormats':
      return any(auth, 'rundown.view', 'bulletins.view', 'bulletins.edit', 'bulletins.manage', 'bulletins.approve');
    case 'bulletinStories':
      return parentVisible('bulletins', data?.bulletinId);
    case 'onAir':
    case 'offlineAirSessions':
      return showVisible(data?.episodeId || data?.showId || data?.id);
    case 'cues':
      return !data?.expiresAt || data.fromId === auth.user.id || isCueForUser(data, auth.user);
    case 'guests':
      return any(auth, 'guests.view', 'guests.manage');
    case 'mediaFolders': {
      const settings = lookup?.('settings', 'singleton');
      return any(auth, 'media.view', 'media.upload') && mediaFolderInScope(data,
        stationScope(stationsOf(settings), auth.user, stationGroupsOf(settings)));
    }
    case 'media': {
      if (!any(auth, 'media.view', 'media.upload')) return false;
      const reference: PrivateMessageMedia | undefined = data?.privateMessageMedia;
      if (!reference) return true;
      const message = lookup?.('messages', reference.messageId);
      if (message?.deletedAt || !message?.attachments?.some((attachment: { id: string }) => attachment.id === reference.uploadId)) return false;
      if (data.ownerId === auth.user.id && canReadMessage(message, auth.user.id)) return true;
      if (!reference.work || !auth.can('media.view')) return false;
      const { collection, id } = reference.work;
      const work = lookup?.(collection, id);
      if (!work || work.deletedAt || work.messageOrigin?.messageId !== reference.messageId || !messageWorkMediaIds(collection, work).includes(data.id)) return false;
      if (collection === 'requests') {
        return canRead(auth, 'requests', work, lookup);
      }
      return canRead(auth, collection, work, lookup);
    }
    case 'tasks': {
      if (data && !taskAssignedTo(data, auth.user.id) && !taskInAccountScope(auth.user, data, lookup)) return false;
      const team = auth.departmentTaskMembers?.();
      const assigneeId = taskAssigneeId(data);
      if (team) {
        if (assigneeId) return team.has(assigneeId) || taskAssignedTo(data, auth.user.id);
        const settings = lookup?.('settings', 'singleton');
        const scope = departmentWorkScope(auth.user.id, departmentsOf(settings));
        return !!data?.departmentId && scope.led.some((d) => d.id === data.departmentId);
      }
      return auth.can('tasks.view') || auth.can('tasks.create_assign');
    }
    case 'newsCorrections':
      const news = typeof data?.newsId === 'string' ? lookup?.('news', data.newsId) : null;
      return !!news && !news.deletedAt && auth.can('news.view') && canRead(auth, 'news', news);
    case 'pronunciationTerms':
      return any(auth, 'system.settings', 'news.view', 'episodes.view', 'rundown.presenter_teleprompter', 'bulletins.view');
    case 'reviewThreads':
      return data?.collection === 'news' ? parentVisible('news', data?.entityId) : parentVisible('bulletinStories', data?.entityId);
    case 'comments': {
      if (data?.threadId) return parentVisible('reviewThreads', data.threadId);
      const kind = data?.target?.kind;
      const targetId = typeof data?.target?.id === 'string' ? data.target.id : null;
      if (!targetId) return false;
      if (kind === 'task') {
        const task = lookup?.('tasks', targetId);
        return !!task && !task.deletedAt && canRead(auth, 'tasks', task, lookup);
      }
      if (kind === 'card') {
        const card = lookup?.('productionCards', targetId);
        return !!card && !card.deletedAt && canRead(auth, 'productionCards', card, lookup);
      }
      if (kind === 'news' || kind === 'story' || kind === 'episode' || kind === 'bulletinStory') {
        const col: CollectionName = kind === 'news' ? 'news' : kind === 'story' ? 'stories' : kind === 'episode' ? 'episodes' : 'bulletinStories';
        const parent = lookup?.(col, targetId);
        return !!parent && !parent.deletedAt && canRead(auth, col, parent, lookup);
      }
      if (kind === 'segment') {
        const episode = typeof data?.target?.episodeId === 'string' ? lookup?.('episodes', data.target.episodeId) : null;
        return !!episode && !episode.deletedAt && canRead(auth, 'episodes', episode, lookup);
      }
      return false;
    }
    case 'auditLogs':
      return auth.can('audit.view') &&
        (auth.can('audit.view_all') ||
          (data?.userId === auth.user.id && data?.severity !== 'SECURITY') || readsStationActivity(auth, data, lookup?.('settings', 'singleton')));
    case 'wires':
      return auth.can('news.view') || auth.can('news.create');
    case 'notifications':
      if (data?.category === 'news-keyword') return data.userId === auth.user.id && auth.can('news.view') && !assignedWorkOnly(auth.can);
      return !data?.userId || data.userId === auth.user.id || data.userId === 'all';
    case 'notificationPrefs':
      return data?.userId === auth.user.id;
    case 'productionCards':
    case 'workflowTemplates': {
      const legacy = { view: auth.can('cards.view'), manage: auth.can('cards.manage'), work: auth.can('cards.work') };
      if (!data) return WORKFLOW_TRACKS.some(track => workflowAccess(auth.user, track, legacy).view);
      if (collection === 'productionCards') return cardInAccountScope(auth.user, data, lookup) && cardWorkflowAccess(auth.user, data, legacy).view;
      const scope = templateScope(data);
      if (mayManageTemplate(auth.user, data, auth.can)) return true;
      if (!publishedWorkflow(data)) return false;
      return scope === 'shared' ? WORKFLOW_TRACKS.some(track => workflowAccess(auth.user, track, legacy).view)
        : workflowAccess(auth.user, scope, legacy).view;
    }
    case 'chatPins': {
      const channel = parseChannel(data?.id, departmentsOf(lookup?.('settings', 'singleton')));
      if (!channel) return false;
      if (channel.kind === 'group') {
        const group = lookup?.('conversations', channel.id);
        if (!group?.memberIds?.includes(auth.user.id) || group.deletedAt) return false;
      }
      return canReadMessage({ channel: data.id, to: data.to }, auth.user.id);
    }
    case 'messages':
      return canReadMessage(data, auth.user.id);
    case 'conversations':
      return Array.isArray(data?.memberIds) && data.memberIds.includes(auth.user.id);
    case 'chatReads':
      return data?.userId === auth.user.id;
    default:
      return true;
  }
}
