import type { User } from '../../types';
import { passwordPolicySnapshot, type PasswordPolicyProof } from '../accountSecurity';
import type { TrashCollection } from '../../shared/trash';
import { moduleForScreen, MODULE_UNAVAILABLE } from '../../shared/moduleAccess';
import { parseEditLockId, type CollectionName, type SyncOp } from '../../shared/collections';
import type { CreateCorrectionInput } from '../../shared/newsCorrections';
import { currentBusinessActor, markTemporaryPassword, type AuthContext } from '../auth';
import { changeOwnTotp, executeAccountManagement, prepareOwnTotp, type AccountManagementInputs } from '../accountManagement';
import { commitBulletinImport } from '../bulletinImportRouter';
import { changeAiUsageExportSchedule } from '../aiUsageExportSchedule';
import { AqAdminConfigError, aqAdminErrors, saveAqAdminDraft } from '../aqTasksAdminConfig';
import { recordAuditEntry } from '../businessAudit';
import { BulletinMediaReviewError, decideBulletinMediaReview } from '../bulletinMediaReview';
import { bulletinStoryVersionAccess, restoreBulletinStoryDraft } from '../bulletinStoryVersions';
import { CardMergeError } from '../cardConsolidation';
import { enrollBeforeGrant } from '../privilegedTotp';
import { OfflineAirError } from '../offlineAir';
import { applyOfflineDraft } from '../offlineAirDrafts';
import { applyEpisodeTimingReview } from '../episodeTimingReview';
import { applyEpisodeQuestionImport, previewEpisodeQuestionImport } from '../episodeQuestionImport';
import { addBroadcastCorrectionRequest } from '../broadcastCorrectionRequests';
import { approveCgWork } from '../cgWorkReview';
import { commitCgWork } from '../cgWorkLog';
import { changeChatMessage } from '../chatMessageChanges';
import type { NewsroomDatabase } from '../db';
import { revokeEditLock } from '../editLockAdministration';
import { moduleAllowed } from '../moduleAccess';
import { createNewsCorrection, NewsCorrectionError } from '../newsCorrections';
import { updatePermissionsWorkspace } from '../permissionsWorkspace';
import { removeStation, StationRemovalError } from '../stationRemoval';
import { executeShiftHandoverTransfer } from '../shiftHandoverTransfer';
import { undoNewsDraftTitle } from '../newsDraftUndo';
import { changeCoverageFollowUp } from '../coverageFollowUp';
import { confirmCoverageRelation } from '../coverageRelations';
import { changeEditorialIdeaBank } from '../editorialIdeaBank';
import { acceptWireEditorialIdea } from '../wireEditorialIdea';
import { SingleOpSyncRollback } from '../syncMutation';
import type { SyncService } from '../sync';
import { BusinessWriteError, sessionChanged, type AccountCredentials, type BusinessCommand, type BusinessRequest, type BusinessResult } from './businessCommands';

type Context = { db: NewsroomDatabase; sync: SyncService; auth: AuthContext; ip?: string };
const operations = {
  changeAiUsageExportSchedule,
  changeChatMessage,
  saveAqTasksDraft: ({ db, auth, ip }: Context, input: unknown) => {
    try { return saveAqAdminDraft(db, { userId: auth.user.id, sessionId: auth.sessionId }, input, ip); }
    catch (error) {
      if (error instanceof AqAdminConfigError) {
        const [status, message] = aqAdminErrors[error.code];
        throw new BusinessWriteError(status, message, error.code);
      }
      throw error;
    }
  },
  undoNewsDraftTitle,
  confirmCoverageRelation,
  acceptWireEditorialIdea,
  changeEditorialIdeaBank,
  changeCoverageFollowUp,
  shiftHandoverTransfer: executeShiftHandoverTransfer,
  sync: ({ sync, auth, ip }: Context, { op }: { op: SyncOp }) => sync.applyBusinessOperation(auth, op, ip),
  restore: ({ sync, auth, ip }: Context, { collection, id, baseV }: { collection: TrashCollection; id: string; baseV: number }) =>
    sync.restoreTrashLocal(auth, collection, id, baseV, ip),
  purgeTrash: ({ sync, auth, ip }: Context, { collection, id, baseV }: { collection: TrashCollection; id: string; baseV: number }) =>
    sync.purgeTrashLocal(auth, collection, id, baseV, ip),
  createAccount: ({ sync, auth, ip }: Context, { id, profile, credentials }: { id: string; profile: Record<string, unknown>; credentials: AccountCredentials }) =>
    sync.createAccountLocal(auth, id, profile, credentials, ip),
  setupAdministrator: ({ db, auth, ip }: Context, input: { role: 'ADMIN' | 'SUPER_ADMIN'; id: string; fullName: string; email: string; hash: string; proof: PasswordPolicyProof }) => {
    const { role, id, fullName, email, hash, proof } = input;
    const actor = auth.user;
    if (!['system.settings', 'users.create', 'users.manage_roles_permissions'].every(permission => auth.can(permission)) ||
        (actor.role !== 'SUPER_ADMIN' && actor.role !== 'ADMIN') || (role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN')) {
      throw new BusinessWriteError(403, 'يتطلب إنشاء مسؤول حساب إدارة بالصلاحيات المناسبة');
    }
    const { policy, proof: current } = passwordPolicySnapshot(db, proof);
    if (policy.requirePrivilegedTotp) throw new BusinessWriteError(409, enrollBeforeGrant, 'TOTP_POLICY');
    if (current.version !== proof.version) throw new BusinessWriteError(409, 'تغيّرت سياسة كلمات المرور.', 'ACCOUNT_POLICY_CHANGED');
    if (db.findUserIdByEmail(email) || db.getCredentialsByEmail(email)) throw new BusinessWriteError(409, 'البريد الإلكتروني مستخدم لحساب آخر');
    const user: User = { id, fullName, email, role, avatarUrl: '/icon.svg', jobTitle: 'مسؤول النظام',
      department: 'غرفة التحرير', departmentId: 'newsroom', isActive: true, createdAt: new Date().toISOString() };
    const row = db.writeRow('users', id, user, db.positionBounds('users').max + 1, actor.id);
    db.setPassword(id, email, hash, true);
    markTemporaryPassword(db, id, policy.temporaryHours);
    recordAuditEntry(db, actor, 'USER_CREATED', 'USER', id, 'SECURITY', `إنشاء حساب مسؤول من معالج الإعداد (${role})`, ip);
    return row;
  },
  dismissSetupReview: ({ db, auth }: Context, { id }: { id: string }) => {
    if (!auth.can('system.settings')) throw new BusinessWriteError(403, 'صلاحياتك لا تسمح بتغيير إعداد النظام');
    if (db.getMeta('setup_review') === id) db.setMeta('setup_review', '');
  },
  changeOwnPassword: ({ db, auth, ip }: Context, input: { hash: string; previousHash: string; proof: PasswordPolicyProof }) => {
    const { hash, previousHash, proof } = input;
    const credentials = db.getCredentials(auth.user.id);
    if (!credentials || credentials.passwordHash !== previousHash) throw new BusinessWriteError(409,
      'تغيّرت بيانات تسجيل الدخول. سجّل الدخول من جديد.', 'ACCOUNT_SECURITY_CHANGED');
    if (passwordPolicySnapshot(db, proof).proof.version !== proof.version) throw new BusinessWriteError(409,
      'تغيّرت سياسة كلمات المرور. حدّث الإعدادات قبل المحاولة.', 'ACCOUNT_POLICY_CHANGED');
    db.setPassword(auth.user.id, credentials.email, hash, false);
    markTemporaryPassword(db, auth.user.id, 0);
    db.deleteUserSessions(auth.user.id, auth.sessionId);
    recordAuditEntry(db, auth.user, 'PASSWORD_CHANGE', 'USER', auth.user.id, 'SECURITY', `قام ${auth.user.fullName} بتغيير كلمة المرور`, ip);
  },
  prepareTotp: ({ db, auth }: Context, input: Parameters<typeof prepareOwnTotp>[2]) => prepareOwnTotp(db, auth, input),
  changeTotp: ({ db, auth, ip }: Context, input: Parameters<typeof changeOwnTotp>[2]) => changeOwnTotp(db, auth, input, ip),
  accountUnlock: ({ db, auth, ip }: Context, input: AccountManagementInputs['accountUnlock']) =>
    executeAccountManagement(db, auth, { kind: 'accountUnlock', input }, ip),
  accountRevokeSessions: ({ db, auth, ip }: Context, input: AccountManagementInputs['accountRevokeSessions']) =>
    executeAccountManagement(db, auth, { kind: 'accountRevokeSessions', input }, ip),
  cgApprove: ({ db, auth, ip }: Context, input: Parameters<typeof approveCgWork>[2]) => approveCgWork(db, auth, input, ip),
  cgWork: ({ db, auth }: Context, input: Parameters<typeof commitCgWork>[2]) => commitCgWork(db, auth, input),
  accountTotpReset: ({ db, auth, ip }: Context, input: AccountManagementInputs['accountTotpReset']) =>
    executeAccountManagement(db, auth, { kind: 'accountTotpReset', input }, ip),
  accountPasswordReset: ({ db, auth, ip }: Context, input: AccountManagementInputs['accountPasswordReset']) =>
    executeAccountManagement(db, auth, { kind: 'accountPasswordReset', input }, ip),
  accountSecurityPolicy: ({ db, auth, ip }: Context, input: AccountManagementInputs['accountSecurityPolicy']) =>
    executeAccountManagement(db, auth, { kind: 'accountSecurityPolicy', input }, ip),
  bulletinImport: ({ db, auth, ip }: Context, input: { payload: Parameters<typeof commitBulletinImport>[2]; idempotencyKey: string }) =>
    commitBulletinImport(db, auth, input.payload, input.idempotencyKey, ip),
  permissions: ({ db, auth, ip }: Context, input: Parameters<typeof updatePermissionsWorkspace>[2]) =>
    updatePermissionsWorkspace(db, auth, input, ip),
  revokeEditLock: ({ db, auth, ip }: Context, input: Parameters<typeof revokeEditLock>[2]) => revokeEditLock(db, auth, input, ip),
  releaseEditLock: ({ db, sync, auth, ip }: Context, { id }: { id: string }) => {
    const target = parseEditLockId(id);
    if (!target) throw new BusinessWriteError(400, 'معرّف القفل غير صالح');
    const module = moduleForScreen(target.collection === 'bulletinStories' ? 'bulletins' : target.collection);
    if (module && !moduleAllowed(auth, module)) throw new BusinessWriteError(403, MODULE_UNAVAILABLE);
    const lock = db.getRow('editLocks', id);
    return !!lock && !lock.d?.revokedAt && lock.d?.userId === auth.user.id &&
      sync.apply(auth, [{ c: 'editLocks', op: 'delete', id, baseV: lock.v }], ip, false)[0].ok;
  },
  correction: ({ db, auth }: Context, input: CreateCorrectionInput) => {
    if (!moduleAllowed(auth, 'news', db.getRow('news', input.newsId)?.d.stationId)) throw new BusinessWriteError(403, MODULE_UNAVAILABLE);
    try { return createNewsCorrection(db, auth, input); }
    catch (error) {
      if (error instanceof NewsCorrectionError) throw new BusinessWriteError(error.status, error.message);
      throw error;
    }
  },
  broadcastCorrection: ({ db, auth }: Context, { showId, input }: { showId: string; input: Parameters<typeof addBroadcastCorrectionRequest>[3] }) =>
    addBroadcastCorrectionRequest(db, auth, showId, input),
  restoreBulletinDraft: ({ db, sync, auth, ip }: Context, input: { bulletinId: string; storyId: string; baseV: number; version: number }) => {
    const { bulletinId, storyId, baseV, version } = input;
    const access = bulletinStoryVersionAccess(db, auth, bulletinId, storyId);
    if (!access) throw new BusinessWriteError(404, 'قصة النشرة غير متاحة');
    if (!access.canRestore) throw new BusinessWriteError(403, 'استعادة المسودة لمحرر النشرة أو المفوّض');
    if (baseV !== access.current.v) throw new BusinessWriteError(409, 'تغيرت القصة؛ افتح سجل النسخ مجدداً قبل الاستعادة');
    const historical = db.getHistoryVersion('bulletinStories', access.current.id, version);
    if (!historical || historical.deletedAt) throw new BusinessWriteError(404, 'النسخة السابقة غير متاحة');
    const result = sync.apply(auth, [{ c: 'bulletinStories', id: access.current.id, op: 'upsert', baseV,
      d: restoreBulletinStoryDraft(access.current.d, historical) }], ip, false)[0];
    if (result.ok === false) throw new BusinessWriteError(result.code === 'CONFLICT' ? 409 : result.code === 'FORBIDDEN' ? 403 : 400, result.message);
    return result.row;
  },
  bulletinMediaReview: ({ db, auth }: Context, input: { bulletinId: string; storyId: string; body: unknown }) => {
    const { bulletinId, storyId, body } = input;
    try { return decideBulletinMediaReview(db, auth, bulletinId, storyId, body); }
    catch (error) {
      if (error instanceof BulletinMediaReviewError) throw new BusinessWriteError(error.status, error.message);
      throw error;
    }
  },
  episodeQuestionImportPreview: ({ db, auth }: Context, { id, body }: { id: string; body: unknown }) =>
    previewEpisodeQuestionImport(db, auth, id, body),
  episodeQuestionImportApply: ({ db, sync, auth, ip }: Context, { id, body }: { id: string; body: unknown }) =>
    applyEpisodeQuestionImport(db, sync, auth, id, body, ip),
  episodeTimingReview: ({ db, sync, auth, ip }: Context, { id, body }: { id: string; body: unknown }) =>
    applyEpisodeTimingReview(db, sync, auth, id, body, ip),
  offlineDraft: ({ db, sync, auth, ip }: Context, { body }: { body: unknown }) => {
    try { return applyOfflineDraft(db, sync, auth, body, ip); }
    catch (error) {
      if (error instanceof OfflineAirError) throw new BusinessWriteError(error.status, error.message);
      throw error;
    }
  },
  consolidateCards: ({ sync, auth, ip }: Context, { id, choice }: { id: string; choice: Parameters<SyncService['consolidateCards']>[2] }) => {
    try { sync.consolidateCards(auth, id, choice, ip, false); }
    catch (error) {
      if (error instanceof CardMergeError) throw new BusinessWriteError(error.status, error.message);
      throw error;
    }
  },
  removeStation: ({ db, auth, ip }: Context, { id, replacementId }: { id: string; replacementId?: string }) => {
    if (!auth.can('system.settings')) throw new BusinessWriteError(403, 'صلاحياتك لا تسمح بحذف المحطة');
    try {
      const result = removeStation(db, id, replacementId, auth.user);
      recordAuditEntry(db, auth.user, 'STATION_REMOVE', 'STATION', result.station.id, 'WARNING',
        `حذف محطة «${result.station.name}»${result.replacement ? `: نُقل ${result.movedUsers} من الزملاء و${result.movedSteps} مهمة مفتوحة إلى «${result.replacement.name}»` : ''}؛ يبقى اسمها في سجل الأعمال المنجزة`, ip);
      return { movedUsers: result.movedUsers, movedSteps: result.movedSteps };
    } catch (error) {
      if (error instanceof StationRemovalError) throw new BusinessWriteError(error.status, error.message);
      throw error;
    }
  },
};
export type Operations = typeof operations;

function execute<K extends keyof Operations>(command: BusinessCommand<K>, context: Context): BusinessResult<K> {
  // The command union binds the input to its handler before crossing the worker boundary.
  return operations[command.kind](context, command.input as never) as BusinessResult<K>;
}

export function executeBusiness<K extends keyof Operations>(db: NewsroomDatabase, sync: SyncService, request: BusinessRequest<K>) {
  const experimentalTaskSync = request.experimentalTaskSync === true && request.command.kind === 'sync' && db.engine === 'postgresql';
  let rollbackAuth: AuthContext | undefined;
  let rollbackBefore = 0;
  try {
    return db.transaction(lockedRevision => {
      const before = lockedRevision ?? db.currentRev();
      rollbackBefore = before;
      const auth = currentBusinessActor(db, request.actor, true, request.command.kind === 'changeOwnPassword', experimentalTaskSync);
      if (!auth) {
        if (request.command.kind === 'sync' || request.command.kind === 'restore' || request.command.kind === 'purgeTrash' || request.command.kind === 'createAccount') {
          return { result: sessionChanged as BusinessResult<K>, revision: before, collections: [] as CollectionName[] };
        }
        throw new BusinessWriteError(401, 'انتهت صلاحية الجلسة', 'SYNC_SESSION_CHANGED');
      }
      rollbackAuth = auth;
      const result = execute(request.command, { db, sync, auth, ip: request.actor.ip });
      if (experimentalTaskSync && lockedRevision !== undefined) {
        return { result, ...db.indexedSyncChanges(before, { includeDbId: true, commit: true }) };
      }
      const revision = db.currentRev();
      return { result, revision, collections: revision > before ? db.changedCollectionsSince(before, revision) : [] };
    }, {
      experimentalTaskSync,
      singleOpSync: experimentalTaskSync,
      preloadActor: experimentalTaskSync ? { sessionId: request.actor.sessionId, userId: request.actor.userId } : undefined,
    });
  } catch (error) {
    if (error instanceof SingleOpSyncRollback && rollbackAuth) {
      return {
        result: sync.formatSingleOpSyncRollback(rollbackAuth, error.collection, error.id, error.causeError) as BusinessResult<K>,
        revision: rollbackBefore,
        collections: [] as CollectionName[],
      };
    }
    throw error;
  }
}
