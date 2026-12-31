import { EXTENDED_LAUNCHER_RESULT_LIMIT, TASK_LAUNCHER_LIMIT, taskLauncherHit, type ExtendedLauncherResults, type ExtendedLauncherSource, type TaskLauncherHit } from "../shared/taskLauncherSearch";
import { taskNoticeSnapshot } from '../shared/taskNotificationTarget';
import { syncReceiptKey, syncReceiptDigest, syncReceiptExpiration, type SyncReceipt } from './syncReceipts';
import { cardPartialAppend, cardPartialBase, restoreHiddenCardMedia, verifyCardPartialReplay } from './cardPartialReplay';
import { stationAuditProjection } from './stationAudit';
import { reportOversight, reportScopeRevision } from './reportOversight';
import { workLogReportDelegation } from './workLogMonitoring';
import { applySyncMutation, MAX_ENTITY_BYTES } from './syncMutation';
import { isPersonalSyncOp, preparePersonalMutation, type PersonalSyncOp } from './personalSyncMutation';
import { passwordPolicySnapshot } from './accountSecurity';
import { taskSearchCohort } from './taskSearchRollout';
import { BusinessWriteError, sessionChanged, type AccountCredentials, type BusinessCommand, type BusinessResult } from './postgres/businessCommands';
import { executeBusiness, type Operations } from './postgres/businessOperations';
import { DatabaseMaintenanceBusy } from './databaseMaintenance';
export { MAX_ENTITY_BYTES } from './syncMutation';
import { operationalReport, operationalTaskReport, type TaskOperationalFilter } from './operationalReports';
import { collectWork } from '../shared/workload';
import { canManageWorkLogScope } from '../shared/workLogScope';
import { stationTimeZone } from '../shared/dates';
import { taskCategoriesOf } from '../shared/taskCustomization';

import { changeBus } from './changeBus';
export { changeBus };
import { createHash } from 'node:crypto';
import { APPEND_ONLY_COLLECTIONS, COLLECTION_NAMES, CollectionName, ENTITY_ID_PATTERN, EntityRow, LOG_BOOTSTRAP_LIMIT, COLLECTION_PAGE_LIMIT, PAGED_BOOTSTRAP_COLLECTIONS, PAGED_BOOTSTRAP_LIMIT, MESSAGE_BOOTSTRAP_LIMIT, MESSAGE_BOOTSTRAP_SCAN, SINGLETON_ID, SyncOp, SyncOpResult, isPrivateRecord } from '../shared/collections';
import { buildAuthContext, currentBusinessActor, markTemporaryPassword, type AuthContext } from './auth';
import type { CollectionPagePosition, NewsroomDatabase } from './db';
import { canRead, stationBindingVisible } from './policy';
import { taskEditedFields, taskEditFieldLabel } from '../shared/taskEdits';

import { assignedWorkOnly } from '../shared/assignedWork';
import { departmentTaskIds } from './departmentWork';

import { supportTrack } from '../shared/trackSupport';
import { newId } from '../shared/ids';

import type { RoleDefinition } from '../shared/rbac';
import { statusLabel } from '../shared/labels';
import { storyStatusName } from '../shared/bulletins';
import { storyFlagName } from '../shared/storyFlags';

import { stepTypesOf } from '../shared/productionCards';

import { stationGroupsOf, stationScope, stationsOf } from '../shared/stations';
import { managerScope } from '../shared/managerToday';
import { departmentMemberStation, departmentsOf, departmentWorkScope, findDepartmentId } from '../shared/departments';
import { roleAuditEntries, settingsAuditEntries, userAuditEntries, type AuditEntryDraft } from '../shared/auditTrail';
import { mergeCardOutputs } from './cardConsolidation';

import { cardWorkflowAccess, cardWorkflowTrack, workflowAccess } from '../shared/workflowAccess';
import { WORKFLOW_TRACKS } from '../shared/workflowTracks';

import { moduleForRecord } from '../shared/moduleAccess';
import { moduleAvailability, moduleAllowed } from './moduleAccess';
import { linkedMediaAsset, linkedMediaIds } from './linkedMedia';
import { matchesQuery, matchesRecordQuery } from '../shared/search';
import { logger } from './logger';
import { episodeGuestList, guestKey } from '../shared/episodePlan';
import { isTaskTrashCollection, type TrashCollection } from '../shared/trash';

export const MAX_OPS_PER_REQUEST = 500;

function decodeCollectionCursor(cursor: string | null): CollectionPagePosition | null | undefined {
  if (cursor === null) return null;
  const separator = cursor.indexOf('~');
  if (separator <= 0 || separator === cursor.length - 1) return undefined;
  const position = Number(cursor.slice(0, separator));
  const id = cursor.slice(separator + 1);
  if (!Number.isFinite(position) || !ENTITY_ID_PATTERN.test(id)) return undefined;
  return { position, id };
}

export function isValidCollectionPageCursor(cursor: string): boolean {
  return decodeCollectionCursor(cursor) !== undefined && cursor.length <= 200;
}

function encodeCollectionCursor(position: CollectionPagePosition): string {
  return `${position.position}~${position.id}`;
}
export const MAX_CHANGES_PER_POLL = 5000;

export const SSE_REV_COALESCE_MS = 80;

/** Micro-batches rapid `changeBus` revision bursts into one flush with the latest revision. */
export function createRevCoalescer(flush: (rev: number, collections?: CollectionName[]) => void, delayMs = SSE_REV_COALESCE_MS) {
  let pendingRev: number | null = null;
  let pendingCollections = new Set<CollectionName>();
  let unscoped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const push = (rev: number, collections?: readonly CollectionName[]) => {
    pendingRev = rev;
    if (!collections) unscoped = true;
    else collections.forEach(collection => pendingCollections.add(collection));
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      const latest = pendingRev;
      pendingRev = null;
      const collections = unscoped ? undefined : [...pendingCollections].sort();
      pendingCollections = new Set();
      unscoped = false;
      if (latest !== null) {
        if (collections) flush(latest, collections);
        else flush(latest);
      }
    }, delayMs);
  };

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pendingRev = null;
    pendingCollections.clear();
    unscoped = false;
  };

  return { push, cancel };
}

// These rows all carry working content or parent-specific broadcast state.

export class SyncService {
  constructor(private db: NewsroomDatabase, private dataDir: string, private newsActiveDays = 0, private autoMedia?: { video: boolean }, private taskBlockedLedger = false,
    private readonly experimentalTaskSync = false, private readonly graphicsStudioDrafts = false,
    private readonly taskSearchPercent = 0) {}

  personalWorkspace(auth: AuthContext) {
    const read = (collection: 'personalTasks' | 'personalNotes') => this.db.listPrivateRecords(collection, auth.user.id)
      .filter(row => this.visible(auth, row))
      .map(row => this.readableRow(auth, row));
    const tasks = moduleAllowed(auth, 'personalTasks');
    return {
      userId: auth.user.id, dbId: this.db.dbId, rev: this.db.currentRev(), tasks, roster: moduleAllowed(auth, 'planning'),
      media: moduleAllowed(auth, 'media') && auth.can('media.upload'),
      collections: { personalTasks: tasks ? read('personalTasks') : [], personalNotes: read('personalNotes') },
    };
  }

  private bootstrapRows = { rev: -1, generation: -1, rows: new Map<CollectionName, EntityRow[]>(), initialBatches: new Map<string, EntityRow[]>() };
  private warmingBootstrap?: Promise<void>;
  private privateWrites = Promise.resolve();
  private pendingPrivateWrites = 0;
  private activeNews?: { since: string; nextCutoff?: string; rows: EntityRow[] };
  private readCache?: { records: Map<string, any>; lists: Map<CollectionName, any[]> };
  private listData = (c: CollectionName) => {
    if (!this.readCache) return this.db.listCollection(c).map(row => row.d);
    const cached = this.readCache.lists.get(c);
    if (cached) return cached;
    const rows = this.db.listCollection(c).map(row => row.d);
    this.readCache.lists.set(c, rows);
    return rows;
  };
  private lookup = (c: CollectionName, id: string) => {
    if (!this.readCache) return this.db.getRow(c, id)?.d;
    const key = `${c}:${id}`;
    if (!this.readCache.records.has(key)) this.readCache.records.set(key, this.db.getRow(c, id)?.d);
    return this.readCache.records.get(key);
  };

  /** Synchronous request-local reads only: never retained across writes, users or DB switches. */
  private withReadCache<T>(read: () => T): T {
    if (this.readCache) return read();
    this.readCache = { records: new Map(), lists: new Map() };
    try { return read(); } finally { this.readCache = undefined; }
  }

  private accessRevision(auth: AuthContext): string {
    const legacy = { view: auth.can('cards.view'), manage: auth.can('cards.manage'), work: auth.can('cards.work') };
    const rights = WORKFLOW_TRACKS.map(track => workflowAccess(auth.user, track, legacy));
    const restrictedWorker = rights.some(track => !track.view) && rights.some(track => track.canWork);
    const limited = assignedWorkOnly(auth.can);
    const ownedIds = limited || restrictedWorker ? this.db.assignedWorkIds(auth.user.id) : [];
    const assigned = limited ? ownedIds : [];
    // A named step can reveal just one card from the opposite track. Drop it on re-assignment.
    const sharedCards = restrictedWorker ? ownedIds.filter(key => {
      if (!key.startsWith('productionCards:')) return false;
      const card = this.lookup('productionCards', key.slice('productionCards:'.length));
      return card && !workflowAccess(auth.user, cardWorkflowTrack(card), legacy).view && cardWorkflowAccess(auth.user, card, legacy).view;
    }) : [];
    const team = auth.departmentTaskMembers?.();
    const teamTasks = team ? departmentTaskIds(this.db, auth.user.id, team) : null;
    const settings = this.lookup('settings', SINGLETON_ID);
    const stationIds = [...stationScope(stationsOf(settings), auth.user, stationGroupsOf(settings))].sort();
    const access = JSON.stringify([[...auth.permissions].sort(), [...auth.productionAssignments?.() || []].sort(), assigned, teamTasks, moduleAvailability(auth), auth.user.stationId, auth.user.departmentId,
      WORKFLOW_TRACKS.map(track => auth.user.workflowRoles?.[track]), rights, sharedCards, settings?.moduleAccess,
      stationIds, this.db.getMeta('station_binding_rev'), settings?.administrativeRequestCategories,
      ...reportScopeRevision(this.db, auth.user.id),
      ...(auth.user.stationScopeIds != null ? [auth.user.stationScopeIds, this.db.getMeta('account_station_binding_rev')] : []),
      !moduleAllowed(auth, 'media') && auth.can('media.view') ? [...linkedMediaIds(this.db, auth)].sort() : null]);
    return createHash('sha256').update(access).digest('base64url');
  }

  private visible(auth: AuthContext, row: EntityRow, includeTaskTrash = false): boolean {
    if (!includeTaskTrash && (isTaskTrashCollection(row.c) || row.c === 'mediaFolders') && row.d?.deletedAt) return false;
    if (row.c === 'media' && !moduleAllowed(auth, 'media')) {
      return row.deleted ? auth.can('media.view') && linkedMediaIds(this.db, auth).has(row.id) : !!linkedMediaAsset(this.db, auth, row.id);
    }
    if (row.c === 'editorialIdeas' || row.c === 'storyRelations' || row.c === 'shiftHandovers' || row.c === 'handoverReceipts') return false;
    if (isPrivateRecord(row.c) && row.deleted) return this.db.privateRecordOwner(row.c, row.id) === auth.user.id;
    if (row.c === 'notifications' && row.deleted) {
      const recipient = this.db.notificationTombstoneRecipient(row.id);
      return recipient === auth.user.id || recipient === 'all';
    }
    // A changed assigned-work scope prompts a fresh bootstrap; no hidden IDs travel as tombstones.
    if (row.deleted && assignedWorkOnly(auth.can)) return false;
    if (row.deleted && auth.user.stationScopeIds != null &&
        ['users', 'tasks', 'productionCards', 'requests'].includes(row.c)) return false;
    if (row.deleted && row.c === 'chatPins') return canRead(auth, row.c, this.db.chatPinTombstone(row.id), this.lookup);
    if (row.deleted && row.c === 'tasks' && auth.departmentTaskMembers?.()) return false;
    if (row.deleted) {
      const module = moduleForRecord(row.c, row.id, row.d, id => !!this.lookup('episodes', id));
      if (row.c === 'stories' || row.c === 'resources' || row.c === 'bookings') {
        const binding = this.db.stationTombstoneScope(row.c, row.id);
        if (binding === undefined && !auth.can('system.settings')) return false;
        if (row.c === 'stories' && !auth.can('news.view')) return false;
        const settings = this.lookup('settings', SINGLETON_ID);
        return stationBindingVisible(auth, binding, settings) && (!module || moduleAllowed(auth, module, binding || undefined));
      }
      return !module || moduleAllowed(auth, module, row.d?.stationId);
    }
    return canRead(auth, row.c, row.d, this.lookup);
  }

  private readableRow(auth: AuthContext, row: EntityRow): EntityRow {
    if (row.c === 'productionCards' && row.d && !auth.can('media.view')) {
      // A card's assignment access does not grant access to its linked library assets.
      // Strip IDs and titles from the card payload, including the append-only audit entries,
      // so a revoked media permission cannot be bypassed through a still-visible work card.
      const log = Array.isArray(row.d.log) ? row.d.log.map((entry: any) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
        const { mediaIds: _mediaIds, ...safeEntry } = entry;
        const text = typeof entry.text === 'string' && entry.text.startsWith('أُرفق من المكتبة:')
          ? 'أُرفق مرفق من مكتبة الوسائط'
          : entry.text;
        const range = safeEntry.partial?.range;
        if (range && typeof range.mediaId === 'string' && this.db.getRow('media', range.mediaId, true)) {
          const { range: _range, ...partial } = safeEntry.partial;
          safeEntry.partial = partial;
        }
        return { ...safeEntry, ...(text !== undefined ? { text } : {}) };
      }) : row.d.log;
      const { mediaIds: _mediaIds, ...safeCard } = row.d;
      return { ...row, d: { ...safeCard, ...(log !== undefined ? { log } : {}) } };
    }
    if (row.c === 'notifications' && row.d && !row.deleted) {
      // The inbox may legitimately outlive a task assignment. Only the scoped task reference may expose its current name.
      const generic = taskNoticeSnapshot(row.d);
      if (generic) return { ...row, d: { ...row.d, ...generic } };
    }
    if (row.c === 'auditLogs' && row.d && !auth.can('audit.view_all')) {
      if (row.d.userId !== auth.user.id) return { ...row, d: stationAuditProjection(row.d) };
      const { ipAddress: _address, ...d } = row.d;
      return { ...row, d };
    }
    if (row.c === 'media' && row.id.startsWith('field-upl-') && row.d?.relatedEntityId) {
      const collection = row.d.relatedEntityType === 'NEWS' ? 'news' : row.d.relatedEntityType === 'TASK' ? 'tasks' : undefined;
      const target = collection ? this.db.getRow(collection, row.d.relatedEntityId) : undefined;
      if (!target || target.deleted || target.d?.deletedAt || !this.visible(auth, target)) {
        const { relatedEntityId: _id, relatedEntityType: _type, ...d } = row.d;
        return { ...row, d };
      }
    }
    if (row.c === 'announcements' && row.d && !row.deleted) {
      const { recipientIds, ...announcement } = row.d;
      return { ...row, d: { ...announcement, isRecipient: !Array.isArray(recipientIds) || recipientIds.includes(auth.user.id) } };
    }
    if ((isTaskTrashCollection(row.c) || row.c === 'mediaFolders') && row.d?.deletedAt) {
      return { c: row.c, id: row.id, v: row.v, p: row.p, deleted: true };
    }
    if (row.c === 'settings' && row.d && !auth.can('system.settings')) {
      const { moduleAccess: _moduleAccess, administrativeRequestCategories: _administrativeRequestCategories, ...settings } = row.d;
      // Station thresholds are disclosed through the station-authorized report.
      if (Array.isArray(settings.stations)) {
        settings.stations = stationsOf(settings).map(({ taskWarnings: _warnings, ...station }) => station);
      }
      return { ...row, d: settings };
    }
    if (row.c !== 'guests' || row.deleted || auth.can('guests.manage')) return row;
    const { phone: _phone, email: _email, notes: _notes, ...profile } = row.d;
    return { ...row, d: profile };
  }

  private canPageCollection(auth: AuthContext, collection: CollectionName): boolean {
    if (collection === 'programs') return moduleAllowed(auth, 'programmes') && (auth.can('programs.view') || auth.can('programs.manage'));
    if (collection === 'stories') return moduleAllowed(auth, 'news') && auth.can('news.view');
    if (collection === 'news') return moduleAllowed(auth, 'news') && auth.can('news.view');
    if (collection === 'guests') return auth.can('guests.view') || auth.can('guests.manage');
    if (collection === 'tasks') return moduleAllowed(auth, 'tasks') && (auth.can('tasks.view') || auth.can('tasks.create_assign') || !!auth.departmentTaskMembers?.());
    if (collection === 'productionCards') return moduleAllowed(auth, 'assignments') && (auth.can('cards.view') || auth.can('cards.work') || auth.can('cards.manage'));
    // Requests are scoped by department, station, or support assignment in visible().
    if (collection === 'requests') return moduleAllowed(auth, 'requests');
    // With the library disabled, visible() limits this to linked assets the user may read.
    if (collection === 'media') return auth.can('media.view') || auth.can('media.upload');
    if (collection === 'bulletins' || collection === 'bulletinStories') return moduleAllowed(auth, 'bulletins') &&
      (auth.can('rundown.view') || auth.can('rundown.edit') || auth.can('bulletins.edit') || auth.can('bulletins.manage') || auth.can('bulletins.approve') || auth.can('bulletins.view') || auth.can('bulletins.import_excel') || !!auth.productionAssignments?.().size);
    // Booking visibility is scoped by the linked resource station in visible().
    if (collection === 'bookings') return moduleAllowed(auth, 'planning');
    if (collection === 'diary') return moduleAllowed(auth, 'planning');
    if (collection === 'episodes') return moduleAllowed(auth, 'programmes') &&
      (auth.can('rundown.view') || auth.can('rundown.edit') || auth.can('episodes.create') || auth.can('episodes.edit') || auth.can('episodes.view') || !!auth.productionAssignments?.().size);
    return false;
  }

  private matchesCollectionSearch(auth: AuthContext, collection: CollectionName, data: any, query: string): boolean {
    if (!query) return true;
    if (data?.deletedAt) return false;
    if (collection === 'guests') return matchesRecordQuery(query, data.id, data.fullName, data.organization, data.jobTitle, data.specialty, ...(auth.can('guests.manage') ? [data.email, data.phone] : []));
    if (collection === 'tasks') return matchesQuery(query, data.title, data.description, data.assigneeName, data.assignedToName, data.relatedEntityTitle);
    if (collection === 'episodes') return matchesQuery(query, data.title, data.programName, data.presenterName, data.producerName, data.studioName, String(data.episodeNumber ?? ''));
    if (collection === 'productionCards') return matchesQuery(query, data.title, data.brief, data.ownerName, data.target?.title, data.templateName, ...(data.steps || []).map((step: any) => step.assigneeName));
    if (collection === 'requests') return matchesQuery(query, data.title, data.details, data.requesterName, data.assigneeName, data.addressedToName, data.link?.kind === 'episode' ? undefined : data.link?.title, ...(data.lines || []).map((line: any) => line.description));
    if (collection === 'media') return matchesQuery(query, data.title, data.fileName, data.originalName, data.description, ...(data.tags || []));
    if (collection === 'bulletins') return matchesQuery(query, data.title, data.date, data.startTime, data.kind, data.studioName, data.editorName);
    if (collection === 'bulletinStories') return matchesQuery(query, data.title, data.summary, data.body, data.slug, data.reporterName, data.writerName);
    if (collection === 'bookings') return matchesQuery(query, data.title, data.description, data.start, data.end, data.status);
    if (collection === 'diary') return matchesQuery(query, data.title, data.description, data.location, data.notes, data.date, data.category);
    return false;
  }

  private nextVisibleExists(auth: AuthContext, collection: CollectionName, cursor: CollectionPagePosition | null): boolean {
    let after = cursor;
    while (true) {
      const rows = this.db.listCollectionPageAfter(collection, after, COLLECTION_PAGE_LIMIT);
      if (!rows.length) return false;
      if (rows.some(row => this.visible(auth, row))) return true;
      const last = rows[rows.length - 1];
      after = { position: last.p, id: last.id };
    }
  }

  private readCollectionPage(auth: AuthContext, collection: CollectionName, cursor: string | null, limit: number, query = '', reuseBootstrapPage = false) {
    if (!this.canPageCollection(auth, collection)) {
      return { rows: [] as EntityRow[], cursor: null, hasMore: false };
    }
    const after = decodeCollectionCursor(cursor);
    if (after === undefined) return { rows: [] as EntityRow[], cursor, hasMore: false };
    if (query) {
      const matches = this.db.listCollection(collection)
        .filter(row => this.visible(auth, row) &&
          (!after || row.p > after.position || (row.p === after.position && row.id > after.id)) &&
          this.matchesCollectionSearch(auth, collection, row.d, query))
        .sort((a, b) => a.p - b.p || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const page = matches.slice(0, limit);
      const rows = page.map(row => this.readableRow(auth, row));
      const last = page[page.length - 1];
      const nextCursor = last ? encodeCollectionCursor({ position: last.p, id: last.id }) : cursor;
      return { rows, cursor: nextCursor, hasMore: matches.length > page.length };
    }

    const rows: EntityRow[] = [];
    let scanAfter = after;
    let hasMore = false;
    let batchCount = 0;
    while (rows.length <= limit) {
      let batch: EntityRow[];
      if (reuseBootstrapPage && batchCount < 4) {
        // Share only raw candidates, with a bounded cache per snapshot. Apply scope per request.
        const key = collection + '/' + (scanAfter ? scanAfter.position + '/' + scanAfter.id : '');
        batch = this.bootstrapRows.initialBatches.get(key) ?? this.db.listCollectionPageAfter(collection, scanAfter, COLLECTION_PAGE_LIMIT);
        this.bootstrapRows.initialBatches.set(key, batch);
      } else {
        batch = this.db.listCollectionPageAfter(collection, scanAfter, COLLECTION_PAGE_LIMIT);
      }
      batchCount++;
      if (!batch.length) break;
      for (const row of batch) {
        scanAfter = { position: row.p, id: row.id };
        if (!this.visible(auth, row)) continue;
        if (rows.length === limit) {
          hasMore = true;
          break;
        }
        rows.push(this.readableRow(auth, row));
      }
      if (hasMore || batch.length < COLLECTION_PAGE_LIMIT) break;
    }
    const last = rows[rows.length - 1];
    const nextCursor = last ? encodeCollectionCursor({ position: last.p, id: last.id }) : cursor;
    return { rows, cursor: nextCursor, hasMore };
  }

  /** Server-side audit trail for the main records: who created, changed status, deleted or restored what. */
  private auditLifecycle(collection: CollectionName, before: any, after: any, auth: AuthContext, ip?: string) {
    if (collection === 'bulletinStories' && after && !after.deletedAt) {
      const changes: string[] = [];
      if ((before?.status ?? 'DRAFT') !== after.status) {
        changes.push(`الاعتماد من ${storyStatusName(before?.status)} إلى ${storyStatusName(after.status)}`);
      }
      if ((after.approvals?.length || 0) > (before?.approvals?.length || 0)) {
        changes.push(`تسجيل الاعتماد رقم ${after.approvals.length}`);
      }
      if (before?.editorialFlagId !== after.editorialFlagId) {
        const settings = this.db.getRow('settings', SINGLETON_ID)?.d;
        const label = (id?: string) => storyFlagName(settings, id) || 'بلا حالة تحريرية';
        changes.push(`الحالة التحريرية من ${label(before?.editorialFlagId)} إلى ${label(after.editorialFlagId)}`);
      }
      if (changes.length) this.writeAudit([{
        actionType: 'STATUS_CHANGE', targetEntity: 'BULLETIN_STORY', targetId: after.id, severity: 'INFO',
        details: after.slug + ' — ' + changes.join('، '),
      }], auth, ip);
      return;
    }
    const NAMES: Partial<Record<CollectionName, string>> = {
      news: 'NEWS', stories: 'STORY', programs: 'PROGRAM', episodes: 'EPISODE', bulletins: 'BULLETIN', guests: 'GUEST',
        media: 'MEDIA', mediaFolders: 'MEDIA_FOLDER', tasks: 'TASK', diary: 'DIARY', bookings: 'BOOKING', resources: 'RESOURCE', requests: 'REQUEST', productionCards: 'PRODUCTION_CARD', bulletinFormats: 'BULLETIN_FORMAT',
    };
    const entity = NAMES[collection];
    if (!entity || !after) return;
    const title = after.title || after.name || after.fullName || after.slug || after.id;
    let action = '';
    let severity = 'INFO';
    let details = '';
    if (!before) [action, details] = ['CREATE', `إنشاء: ${title}`];
    else if (after.deletedAt && !before.deletedAt) [action, severity, details] = ['DELETE', 'WARNING', `نقل إلى المحذوفات: ${title}`];
    else if (!after.deletedAt && before.deletedAt) [action, details] = ['RESTORE', `استعادة: ${title}`];
    else if (before.status !== after.status && after.status) {
      if (collection === 'news' && after.status === 'PUBLISHED') [action, details] = ['PUBLISH', `نشر: ${title}`];
      else if (collection === 'news' && before.status === 'PUBLISHED') [action, severity, details] = ['UNPUBLISH', 'WARNING', `إلغاء نشر: ${title}`];
      else [action, details] = ['STATUS_CHANGE', `${title}: ${statusLabel(before.status)} ← ${statusLabel(after.status)}`];
    } else return;
    const id = newId('aud');
    const stationId = after.stationId ?? before?.stationId;
    this.db.writeRow(
      'auditLogs',
      id,
      { id, userId: auth.user.id, userName: auth.user.fullName, userRole: auth.user.role, actorStationId: auth.user.stationId, actorDepartmentId: auth.user.departmentId, actionType: action, targetEntity: entity, targetId: after.id, severity, details, ...(typeof stationId === 'string' && stationId && { stationId }), ipAddress: ip ?? 'unknown', timestamp: new Date().toISOString() },
      this.db.syncInsertPosition('auditLogs'),
      null
    );
  }

  private writeAudit(entries: AuditEntryDraft[], auth: AuthContext, ip?: string) {
    for (const entry of entries) {
      const id = newId('aud');
      this.db.writeRow(
        'auditLogs',
        id,
        { id, userId: auth.user.id, userName: auth.user.fullName, userRole: auth.user.role, ...entry, actorStationId: auth.user.stationId, actorDepartmentId: auth.user.departmentId, ipAddress: ip ?? 'unknown', timestamp: new Date().toISOString() },
        this.db.syncInsertPosition('auditLogs'),
        null
      );
    }
  }

  /**
   * Server-side audit of tasks and administration: accounts (role, exceptions, suspension, station,
   * department), roles (permissions and screens), settings, stations, departments and the live lock,
   * each with a readable «before ← after». Written after the change was accepted, in the same transaction.
   */
  private auditAdministration(collection: CollectionName, before: any, after: any, auth: AuthContext, ip?: string) {
    // Only account audit entries resolve role and station labels. Avoid a
    // settings read/decode on every unrelated write, without caching authority.
    if (collection === 'users') {
      const settings = this.db.getRow('settings', SINGLETON_ID)?.d;
      const context = { roles: this.listData('roles') as RoleDefinition[], stations: stationsOf(settings), groups: stationGroupsOf(settings) };
      this.writeAudit(userAuditEntries(before, after, context), auth, ip);
    }
    else if (collection === 'roles') this.writeAudit(roleAuditEntries(before, after), auth, ip);
    else if (collection === 'tasks' && before && after && !after.deletedAt) {
      const fields = taskEditedFields(before, after);
      if (fields.length) this.writeAudit([{
        actionType: 'TASK_UPDATE', targetEntity: 'TASK', targetId: after.id, severity: 'INFO',
        details: 'تعديل ' + fields.map(taskEditFieldLabel).join('، '),
      }], auth, ip);
    }
    else if (collection === 'settings' && after) this.writeAudit(settingsAuditEntries(before, after), auth, ip);
    else if (collection === 'broadcastState' && !!before?.liveLock !== !!after?.liveLock) {
      this.writeAudit([{ actionType: after?.liveLock ? 'BROADCAST_LOCK' : 'BROADCAST_UNLOCK', targetEntity: 'BROADCAST', targetId: 'live-lock', severity: 'WARNING', details: after?.liveLock ? 'تفعيل قفل البث المباشر' : 'رفع قفل البث المباشر' }], auth, ip);
    }
  }

  /**
   * Share the bounded first pages while PostgreSQL prepares them off the request thread.
   * All user-specific filtering still runs in bootstrapSnapshot after authentication.
   */
  prepareBootstrap(): Promise<void> | undefined {
    if (this.db.engine !== 'postgresql') return undefined;
    const rev = this.db.currentRev();
    const generation = this.db.generation;
    if (this.bootstrapRows.rev === rev && this.bootstrapRows.generation === generation) return undefined;
    if (this.warmingBootstrap) return this.warmingBootstrap;
    const collections = [...PAGED_BOOTSTRAP_COLLECTIONS];
    this.warmingBootstrap = this.db.bootstrapPageCandidates(rev, collections, COLLECTION_PAGE_LIMIT)
      .then(rows => {
        if (!rows || this.db.generation !== generation || this.db.currentRev() !== rev) return;
        if (this.bootstrapRows.rev === rev && this.bootstrapRows.generation === generation) return;
        const initialBatches = new Map<string, EntityRow[]>(collections.map(name => [name + '/', []]));
        for (const row of rows) initialBatches.get(row.c + '/')?.push(row);
        this.bootstrapRows = { rev, generation, rows: new Map(), initialBatches };
        this.activeNews = undefined;
      })
      .catch(() => logger.warn('PostgreSQL bootstrap preload unavailable; using the regular read path'))
      .finally(() => { this.warmingBootstrap = undefined; });
    return this.warmingBootstrap;
  }

  bootstrap(auth: AuthContext) {
    return this.withReadCache(() => this.bootstrapSnapshot(auth));
  }

  private bootstrapSnapshot(auth: AuthContext) {
    const rev = this.db.currentRev();
    if (this.bootstrapRows.rev !== rev || this.bootstrapRows.generation !== this.db.generation) {
      this.bootstrapRows = { rev, generation: this.db.generation, rows: new Map(), initialBatches: new Map() };
      this.activeNews = undefined;
    }
    const snapshotRows = (name: CollectionName, limit?: number) => {
      let rows = this.bootstrapRows.rows.get(name);
      if (!rows) {
        rows = this.db.listCollection(name, { limit });
        this.bootstrapRows.rows.set(name, rows);
      }
      return rows;
    };
    const collections: Partial<Record<CollectionName, EntityRow[]>> = {};
    const windows: Partial<Record<CollectionName, { cursor: string | null; hasMore: boolean }>> = {};
    for (const name of COLLECTION_NAMES) {
      if (name === 'editorialIdeas' || name === 'storyRelations' || name === 'shiftHandovers' || name === 'handoverReceipts') {
        collections[name] = [];
        continue;
      }
      let rows: EntityRow[];
      if (PAGED_BOOTSTRAP_COLLECTIONS.has(name)) {
        const page = this.readCollectionPage(auth, name, null, PAGED_BOOTSTRAP_LIMIT, '', true);
        collections[name] = page.rows;
        windows[name] = { cursor: page.cursor, hasMore: page.hasMore };
        continue;
      } else if (name === 'messages') {
        // The newest messages this user may read; most rows of a busy newsroom are other people's conversations.
        rows = snapshotRows(name, MESSAGE_BOOTSTRAP_SCAN).filter((r) => canRead(auth, name, r.d)).slice(0, MESSAGE_BOOTSTRAP_LIMIT);
      } else if (isPrivateRecord(name)) {
        rows = this.db.listPrivateRecords(name, auth.user.id);
      } else if (APPEND_ONLY_COLLECTIONS.has(name)) {
        // Logs are ordered newest first (lowest position); only ship the recent window.
        rows = name === 'auditLogs' && !auth.can('audit.view') ? [] : snapshotRows(name, LOG_BOOTSTRAP_LIMIT);
      } else if (name === 'news' && this.newsActiveDays > 0) {
        // Old finished news stays on the server (archive search) instead of every browser.
        const since = new Date(Date.now() - this.newsActiveDays * 24 * 60 * 60 * 1000).toISOString();
        // Settled items expire at their exact cutoff, even during a revision with no writes.
        if (!this.activeNews || since < this.activeNews.since || (this.activeNews.nextCutoff && since > this.activeNews.nextCutoff)) {
          this.activeNews = { since, ...this.db.listActiveNews(since) };
        }
        rows = this.activeNews.rows;
      } else {
        rows = snapshotRows(name);
      }
      collections[name] = rows.filter((r) => this.visible(auth, r)).map((r) => this.readableRow(auth, r));
    }
    // Keep records referenced by the first visible work windows available to synchronous getters.
    // These supplemental rows never affect the canonical position/id cursor.
    const referenceRows = (sources: CollectionName[]) => sources.flatMap(source => collections[source] || []);
    const cardIds = new Set<string>();
    for (const row of referenceRows(['requests'])) if (row.d?.supportCardId) cardIds.add(row.d.supportCardId);
    if (cardIds.size) {
      const pinned = this.collectionReferences(auth, 'productionCards', [...cardIds]) || [];
      collections.productionCards = [...new Map([...(collections.productionCards || []), ...pinned].map(row => [row.id, row])).values()];
    }
    const mediaIds = new Set<string>();
    for (const row of referenceRows(['news', 'productionCards', 'requests', 'bulletinStories', 'episodes'])) {
      const data = row.d;
      if (Array.isArray(data?.mediaIds)) data.mediaIds.forEach((id: unknown) => typeof id === 'string' && mediaIds.add(id));
      if (Array.isArray(data?.sourceMediaIds)) data.sourceMediaIds.forEach((id: unknown) => typeof id === 'string' && mediaIds.add(id));
      if (data?.resultMediaId) mediaIds.add(data.resultMediaId);
      if (data?.clipMediaId) mediaIds.add(data.clipMediaId);
      if (Array.isArray(data?.videos)) for (const video of data.videos) if (video?.kind === 'library' && video.mediaId) mediaIds.add(video.mediaId);
      if (Array.isArray(data?.rundown)) for (const segment of data.rundown) if (Array.isArray(segment?.mediaIds)) segment.mediaIds.forEach((id: unknown) => typeof id === 'string' && mediaIds.add(id));
    }
    if (mediaIds.size) {
      const pinned = this.collectionReferences(auth, 'media', [...mediaIds]) || [];
      collections.media = [...new Map([...(collections.media || []), ...pinned].map(row => [row.id, row])).values()];
    }
    const delegated = workLogReportDelegation(this.db, auth);
    return { rev, access: this.accessRevision(auth), modules: moduleAvailability(auth), collections, windows,
      ...(delegated !== undefined && {workLogReportDelegated: delegated}) };
  }

  /** Exact-reference reads do not advance the list cursor and use canonical visibility/redaction. */
  collectionReferences(auth: AuthContext, collection: CollectionName, ids: string[]) {
    if ((!PAGED_BOOTSTRAP_COLLECTIONS.has(collection) && !['news', 'programs', 'stories'].includes(collection)) ||
        !this.canPageCollection(auth, collection)) return null;
    const unique = [...new Set(ids)].filter(id => typeof id === 'string' && ENTITY_ID_PATTERN.test(id)).slice(0, 200);
    return this.withReadCache(() => {
      const candidates = this.db.entityRowsFor(collection, unique);
      // SQL IN does not preserve caller order. Project each row under this request's authority.
      return unique.flatMap(id => {
        const row = candidates.get(id);
        return row && this.visible(auth, row) ? [this.readableRow(auth, row)] : [];
      });
    });
  }

  /** An opened rundown gets its complete child-story context without fetching every bulletin. */
  collectionContext(auth: AuthContext, collection: 'episodes' | 'bulletins', id: string) {
    return this.withReadCache(() => {
      const parent = this.db.getRow(collection, id);
      if (!parent || !this.visible(auth, parent)) return null;
      const parentRow = this.readableRow(auth, parent);
      const rows = collection === 'bulletins'
        ? this.db.listBulletinStories(id).filter(row => this.visible(auth, row)).map(row => this.readableRow(auth, row))
        : [];
      return { parent: parentRow, rows };
    });
  }

  collectionPage(auth: AuthContext, collection: CollectionName, cursor: string | null, limit = COLLECTION_PAGE_LIMIT, query = '') {
    if (!PAGED_BOOTSTRAP_COLLECTIONS.has(collection)) return null;
    if (!this.canPageCollection(auth, collection)) return null;
    if (cursor !== null && !isValidCollectionPageCursor(cursor)) return null;
    return this.withReadCache(() => this.readCollectionPage(auth, collection, cursor, limit, query));
  }

  /** Older paginated records are searchable without loading the full collection or projecting private fields. */
  searchLauncherSource(auth: AuthContext, source: ExtendedLauncherSource, query: string): ExtendedLauncherResults | null {
    return this.withReadCache(() => {
      if (!this.canPageCollection(auth, source) || (source === 'media' && !moduleAllowed(auth, 'media'))) return null;
      const hits: ExtendedLauncherResults['hits'] = [];
      const deadline = performance.now() + 150;
      const rowsPerPage = 50;
      const maxPages = 16;
      let cursor: CollectionPagePosition | null = null;
      for (let page = 0; page < maxPages && performance.now() < deadline; page++) {
        const rows = this.db.listCollectionPageAfter(source, cursor, rowsPerPage);
        for (const row of rows) {
          if (performance.now() >= deadline) return { hits, incomplete: true };
          if (!row.d || row.deleted || row.d.deletedAt || !this.visible(auth, row)) continue;
          const data = this.readableRow(auth, row).d;
          const title = data.title || (source === 'media' ? data.fileName : undefined);
          if (typeof title !== 'string' || !title.trim() || !this.matchesCollectionSearch(auth, source, data, query)) continue;
          if (hits.length === EXTENDED_LAUNCHER_RESULT_LIMIT) return { hits, incomplete: true };
          hits.push({ id: row.id, title });
        }
        if (rows.length < rowsPerPage) return { hits, incomplete: false };
        const last = rows[rows.length - 1];
        cursor = { position: last.p, id: last.id };
      }
      return { hits, incomplete: true };
    });
  }

  /** Only task metadata already authorized for this actor may match or be returned. */
  searchTaskLauncher(auth: AuthContext, query: string): TaskLauncherHit[] | null {
    return this.withReadCache(() => {
      if (!this.canPageCollection(auth, 'tasks')) return null;
      const hits: TaskLauncherHit[] = [];
      const onlyAssignedTo = assignedWorkOnly(auth.can) ? auth.user.id : undefined;
      for (const row of this.db.listTaskLauncherCandidates(onlyAssignedTo)) {
        if (!row.d || row.deleted || row.d.deletedAt || !this.visible(auth, row)) continue;
        const hit = taskLauncherHit(this.readableRow(auth, row).d);
        if (hit && matchesQuery(query, hit.title, hit.assignee)) hits.push(hit);
        if (hits.length >= TASK_LAUNCHER_LIMIT) break;
      }
      return hits;
    });
  }

  operationalSummary(auth: AuthContext, filters: { days: string; category: string; department: string }) {
    const rule = reportOversight(this.db,auth,'tasks');
    return operationalReport(this.db, auth, row => this.visible(auth, row) &&
      (!rule || (row.c === 'tasks' ? rule.allows(row.d?.stationId,row.d?.departmentId) :
        row.d?.steps?.every((s:{stationId:string;departmentId:string}) => rule.allows(s.stationId,s.departmentId)))), filters);
  }

  operationalTaskSummary(auth: AuthContext, filters: TaskOperationalFilter) {
    const rule = reportOversight(this.db,auth,'tasks');
    if (rule && !rule.allows(filters.station)) return { kind:'denied' as const };
    if (!this.canPageCollection(auth, 'tasks')) return { kind: 'denied' as const };
    const settings = this.lookup('settings', SINGLETON_ID);
    const station = filters.station;
    if (!stationsOf(settings).some(item => item.id === station) ||
      !stationBindingVisible(auth, station, settings) ||
      !moduleAllowed(auth, 'reports', station) || !moduleAllowed(auth, 'tasks', station)) {
      return { kind: 'unavailable' as const };
    }
    return {
      kind: 'report' as const,
      data: operationalTaskReport(
        this.db,
        row => this.visible(auth, row) ? this.readableRow(auth, row).d : null,
        filters,
        // Department workload visibility uses a narrower cohort than task read visibility.
        !assignedWorkOnly(auth.can) && auth.can('workload.view_all'),
        auth,
      ),
    };
  }

  /** Complete workload rows, including archived news, projected through the same read ACL as bootstrap and scoped to workload permissions. */
  workloadSummary(auth: AuthContext) {
    const settings = this.lookup('settings', SINGLETON_ID);
    const readable = (collection: CollectionName) => this.db.listCollection(collection)
      .filter(row => row.d && !row.d.deletedAt && this.visible(auth, row))
      .map(row => row.d);
    const users = readable('users').filter(user => user.isActive !== false);
    const usersById = new Map(users.map(user => [user.id, user]));
    const departments = departmentsOf(settings);
    const ownOnly = assignedWorkOnly(auth.can);
    // Work logs are private to their API. Apply its personal/report scope at submission,
    // then the workload cohort below. Never include form values, references or review notes.
    const workLogEntries = auth.can('tasks.view') && moduleAllowed(auth, 'tasks')
      ? this.db.listCollection('workLogEntries').flatMap(({ id, d }) => {
        if (!d || d.id !== id || d.deletedAt || d.status !== 'approved' || !usersById.has(d.employeeId)) return [];
        if (d.employeeId !== auth.user.id && (ownOnly || !canManageWorkLogScope(auth, d, departments, settings))) return [];
        const department = departments.find(item => item.id === d.departmentId);
        const stationId = department ? departmentMemberStation(d.stationId, department, departments) : d.stationId;
        if (!moduleAllowed(auth, 'tasks', stationId) || !moduleAllowed(auth, 'reports', stationId)) return [];
        return [{ id, employeeId: d.employeeId, stationId, workDate: d.workDate, status: d.status, source: d.source,
          templateTitle: typeof d.templateSnapshot?.title === 'string' ? d.templateSnapshot.title : undefined }];
      }) : [];
    const taskLimit = reportOversight(this.db,auth,'tasks');
    const productionLimit = reportOversight(this.db,auth,'production');
    const workLimit = reportOversight(this.db,auth,'workLog');
    const items = collectWork({
      cards: readable('productionCards'),
      tasks: readable('tasks'),
      requests: readable('requests'),
      news: readable('news'),
      users,
      stepTypes: stepTypesOf(settings),
      taskCategories: taskCategoriesOf(settings),
      workLogEntries,
      workLogZone: stationTimeZone(settings?.defaultTimezone) || 'UTC',
    }).filter(item => {
      const rule = item.source==='WORK_LOG' ? workLimit : item.source==='NEWS'||item.source==='REVIEW' ? productionLimit : taskLimit;
      if (!rule) return true;
      // This legacy projection has no reliable historical department. Never infer it from today's user.
      return rule.allows(item.stationId);
    });
    const canViewAll = auth.can('workload.view_all');
    const canViewStation = auth.can('workload.view');
    const canViewDept = auth.can('workload.view_department');
    const allStations = stationsOf(settings);
    const allowedStations = managerScope(auth.user, allStations, canViewAll, stationGroupsOf(settings));
    if (canViewAll && auth.user.stationScopeIds == null) return items;
    const ledScope = departmentWorkScope(auth.user.id, departments);
    const ownDeptId = findDepartmentId(auth.user, departments);
    const deptOnly = canViewDept && !canViewStation;
    return items.filter(item => {
      if (item.userId === auth.user.id && auth.user.stationScopeIds == null) return true;
      const person = item.userId ? usersById.get(item.userId) : undefined;
      const itemStation = item.stationId || person?.stationId;
      if (auth.user.stationScopeIds != null ? !itemStation || !allowedStations.has(itemStation)
        : itemStation && allowedStations.size > 0 && !allowedStations.has(itemStation)) return false;
      if (!deptOnly) return true;
      const itemDept = person ? findDepartmentId(person, departments) : undefined;
      if (itemDept && ownDeptId && itemDept === ownDeptId) return true;
      return !!(person && ledScope.departmentFor(person));
    });
  }

  episodeSummaries(auth: AuthContext) {
    const available = this.canPageCollection(auth, 'episodes');
    const canSummarizePrograms = auth.can('programs.view') || auth.can('programs.manage');
    const canSummarizeGuests = auth.can('guests.view') || auth.can('guests.manage');
    const programCounts: Record<string, number> = Object.create(null);
    const guestSummaries: Record<string, {
      totalAppearances: number;
      lastAppearanceDate?: string;
      appearanceHistory: { episodeId: string; episodeTitle: string; programName: string; date: string }[];
      monthlyAppearanceCounts: Record<string, number>;
    }> = Object.create(null);
    if (!available) return { available, programCounts, guestSummaries };

    const deletedPrograms = new Set(this.db.listCollection('programs')
      .filter(row => row.d?.deletedAt)
      .map(row => row.id));
    for (const row of this.db.listCollection('episodes')) {
      const episode = row.d;
      if (!this.visible(auth, row) || episode?.deletedAt || deletedPrograms.has(episode?.programId)) continue;

      if (canSummarizePrograms && episode.programId) {
        programCounts[episode.programId] = (programCounts[episode.programId] || 0) + 1;
      }

      if (!canSummarizeGuests) continue;
      const guestIds = new Set<string>();
      for (const booking of episodeGuestList(episode)) {
        const id = guestKey(booking);
        if (typeof id === 'string' && id) guestIds.add(id);
      }
      for (const id of guestIds) {
        const summary = guestSummaries[id] || {
          totalAppearances: 0,
          appearanceHistory: [],
          monthlyAppearanceCounts: {},
        };
        const date = typeof episode.broadcastDate === 'string' ? episode.broadcastDate : '';
        summary.totalAppearances += 1;
        if (date) {
          summary.monthlyAppearanceCounts[date.slice(0, 7)] = (summary.monthlyAppearanceCounts[date.slice(0, 7)] || 0) + 1;
          if (!summary.lastAppearanceDate || date > summary.lastAppearanceDate) summary.lastAppearanceDate = date;
        }
        summary.appearanceHistory.push({
          episodeId: row.id,
          episodeTitle: episode.title || '',
          programName: episode.programName || '',
          date,
        });
        guestSummaries[id] = summary;
      }
    }

    for (const summary of Object.values(guestSummaries)) {
      summary.appearanceHistory.sort((a, b) => b.date.localeCompare(a.date) || b.episodeId.localeCompare(a.episodeId));
      summary.appearanceHistory = summary.appearanceHistory.slice(0, 5);
    }
    return { available, programCounts, guestSummaries };
  }

  changes(auth: AuthContext, since: number, knownAccess?: string) {
    return this.withReadCache(() => this.changesSnapshot(auth, since, knownAccess));
  }

  private changesSnapshot(auth: AuthContext, since: number, knownAccess?: string) {
    const rev = this.db.currentRev();
    if (knownAccess !== undefined && knownAccess !== this.accessRevision(auth)) return { rev, reset: true as const };
    if (since < this.db.tombstoneFloor() || since > rev) return { rev, reset: true as const };
    const { rows, truncated } = this.db.changesSince(since, MAX_CHANGES_PER_POLL, rev);
    if (truncated) return { rev, reset: true as const };
    // Rows published after the captured revision remain eligible for the next poll.
    return {
      rev,
      reset: false as const,
      changes: rows.flatMap((r): EntityRow[] => {
        if (this.visible(auth, r, true)) return [this.readableRow(auth, r)];
        if (r.c === 'requests' && supportTrack(r.d?.type) && r.d.history?.some((entry: { redirectedFromId?: string }) => entry.redirectedFromId === auth.user.id)) {
          return [{ c: r.c, id: r.id, v: r.v, p: r.p, deleted: true }];
        }
        // Someone removed from a group stops seeing it: their browser is told the row is gone
        // (only its random id travels), instead of keeping a group they can no longer write to.
        return r.c === 'conversations' && !assignedWorkOnly(auth.can) ? [{ c: r.c, id: r.id, v: r.v, p: r.p, deleted: true }] : [];
      }),
    };
  }

  private hasBoundProductionReceipt(key: string) {
    const value = this.db.getMeta(key);
    const receipt = value ? JSON.parse(value) as SyncReceipt : undefined;
    return (receipt?.partialCard === true || receipt?.c === 'bulletinStories') && receipt.expiresAt > new Date().toISOString();
  }

  /**
   * Apply a batch of writes. Each op is validated and authorized independently and
   * runs in its own transaction; one rejected op never blocks the others.
   */
  apply(auth: AuthContext, ops: SyncOp[], ip?: string, publish = true, sqliteTaskReceipts = false): SyncOpResult[] {
    const beforeRevision = publish ? this.db.currentRev() : 0;
    const results = ops.map((op): SyncOpResult => {
      // A live production token is bound before routing: changing the collection or
      // verb cannot move it into a path that omits receipts. New generic SQLite
      // writes retain their existing behavior.
      const key = sqliteTaskReceipts && (op?.op === 'upsert' || op?.op === 'delete') ? syncReceiptKey(auth.user.id, op) : undefined;
      const cardBase = op?.c === 'productionCards' ? cardPartialBase(this.db, op) : undefined;
      const receiptOp = cardBase && !auth.can('media.view') ? restoreHiddenCardMedia(cardBase, op) : op;
      const receiptPath = key && (this.hasBoundProductionReceipt(key) ||
        (op.c === 'bulletinStories' && op.upcomingAirStartedAt !== undefined) ||
        (op.op === 'upsert' && (op.c === 'tasks' || cardPartialAppend(cardBase, receiptOp))));
      const result = receiptPath
        ? executeBusiness(this.db, this, {
          actor: { userId: auth.user.id, sessionId: auth.sessionId, ip },
          command: { kind: 'sync', input: { op } },
        }).result
        : this.applyOne(auth, op, ip);
      if (result.ok && ['settings', 'roles', 'users'].includes(op.c)) auth = buildAuthContext(this.db, this.db.getRow('users', auth.user.id)?.d || auth.user, auth.sessionId);
      if (result.ok === false && result.current && !this.visible(auth, result.current)) {
        return { ok: false, code: 'FORBIDDEN', message: 'لا يمكن الوصول إلى هذا السجل' };
      }
      if (result.ok === false && result.current) return { ...result, current: this.readableRow(auth, result.current) };
      if (result.ok && result.row?.c === 'productionCards') return { ...result, row: this.readableRow(auth, result.row) };
      return result;
    });
    if (publish && results.some((r) => r.ok)) changeBus.emit('rev', this.db.currentRev(), this.db.changedCollectionsSince(beforeRevision));
    return results;
  }

  /** An acknowledged retry reads the committed version without applying its effects again. */
  applyBusinessOperation(auth: AuthContext, op: SyncOp, ip?: string): SyncOpResult {
    const key = syncReceiptKey(auth.user.id, op);
    if (!key) return this.apply(auth, [op], ip, false)[0];

    const digest = syncReceiptDigest(op);
    const stored = this.db.getMeta(key);
    const receipt = stored ? JSON.parse(stored) as SyncReceipt : undefined;
    if (receipt && receipt.expiresAt > new Date().toISOString()) {
      const { c, id, v, p, deleted } = receipt;
      const partialCurrent = receipt.partialCard ? this.db.getRow(c, id, true) : undefined;
      if (receipt.partialCard && (!partialCurrent || !this.visible(auth, partialCurrent, true))) {
        return { ok: false, code: 'FORBIDDEN', message: 'التسليم غير متاح بصلاحياتك الحالية' };
      }
      if (receipt.digest !== digest) return { ok: false, code: 'CONFLICT', message: 'تغيّر محتوى محاولة الحفظ. راجع السجل ثم احفظ التعديل.' };
      const current = partialCurrent ?? this.db.getRow(c, id, true);
      const base = c === 'productionCards' ? cardPartialBase(this.db, op, current) : undefined;
      const receiptOp = base && !auth.can('media.view') ? restoreHiddenCardMedia(base, op) : op;
      if (receipt.partialCard || cardPartialAppend(base, receiptOp)) {
        if (!current || !this.visible(auth, current, true)) return { ok: false, code: 'FORBIDDEN', message: 'التسليم غير متاح بصلاحياتك الحالية' };
        const partial = base ? verifyCardPartialReplay({auth,current,base,op:receiptOp,list:this.listData,lookup:this.lookup,visible:true}) : 'conflict';
        if (partial === 'forbidden') return { ok: false, code: 'FORBIDDEN', message: 'التسليم غير متاح بصلاحياتك الحالية' };
        if (partial !== 'match') return { ok: false, code: 'CONFLICT', message: 'تعذّر تأكيد التسليم السابق؛ راجع أحدث نسخة.' };
      }
      if ((!current || current.v === v) && deleted) return { ok: true, row: { c, id, v, p, deleted: true } };
      if (!current) return { ok: false, code: 'NOT_FOUND', message: 'لم يعد السجل موجودًا' };
      if (!this.visible(auth, current, true)) return { ok: false, code: 'FORBIDDEN', message: 'لا يمكن الوصول إلى هذا السجل' };
      const row = this.readableRow(auth, current);
      return row.v === v ? { ok: true, row } : {
        ok: false, code: 'CONFLICT', message: 'حُفظت المحاولة السابقة ثم تغيّر السجل. راجع أحدث نسخة.', current: row,
      };
    }

    const base = cardPartialBase(this.db, op);
    const receiptOp = base && !auth.can('media.view') ? restoreHiddenCardMedia(base, op) : op;
    const partialCard = !!cardPartialAppend(base, receiptOp);
    const result = this.apply(auth, [op], ip, false)[0];
    if (result.ok) {
      const { c, id, v, p, deleted } = result.row;
      const ack: SyncReceipt = { c, id, v, p, deleted, digest, expiresAt: syncReceiptExpiration(), ...(partialCard && {partialCard:true}) };
      this.db.setMeta(key, JSON.stringify(ack));
    }
    return result;
  }

  applyFromRequest(auth: AuthContext, ops: SyncOp[], ip?: string): SyncOpResult[] | Promise<SyncOpResult[]> {
    if (this.db.engine !== 'postgresql') return this.apply(auth, ops, ip, true, true);
    if (this.pendingPrivateWrites >= 96) throw new DatabaseMaintenanceBusy('Private workspace writer is busy');
    this.pendingPrivateWrites++;
    const result = this.db.maintenance.background(async () => {
      const run = this.privateWrites.then(async () => {
        const results: SyncOpResult[] = [];
        for (const op of ops) {
          if (isPersonalSyncOp(op)) {
            // The private fast path cannot redeem a token bound to a production write.
            const key = syncReceiptKey(auth.user.id, op);
            if (!key || !this.hasBoundProductionReceipt(key)) {
              results.push(await this.applyPersonalOperation(auth, op));
              continue;
            }
          }
          results.push(await this.runBusiness(auth, { kind: 'sync', input: { op } }, ip));
        }
        return results;
      });
      this.privateWrites = run.then(() => {}, () => {});
      return run;
    });
    return result.then(results => {
      if (!results) throw new DatabaseMaintenanceBusy('Database maintenance');
      return results;
    }).finally(() => { this.pendingPrivateWrites--; });
  }

  async runBusiness<K extends keyof Operations>(auth: AuthContext, command: BusinessCommand<K> & { kind: K }, ip?: string): Promise<BusinessResult<K>> {
    // Choose from the authenticated writer, never from a search socket or
    // client-provided scope. Keep the same queue, session locks and receipts.
    const taskOp = command.kind === 'sync' ? (command.input as BusinessCommand<'sync'>['input']).op : undefined;
    const stagedTaskSave = taskOp?.c === 'tasks' && taskOp.op === 'upsert' &&
      taskSearchCohort(auth.user.id, this.taskSearchPercent);
    const request = { actor: { userId: auth.user.id, sessionId: auth.sessionId, ip }, command, flags: this.autoMedia,
      taskBlockedLedger: this.taskBlockedLedger, experimentalTaskSync: (this.experimentalTaskSync && command.kind === 'sync') ||
        stagedTaskSave,
      graphicsStudioDrafts: this.graphicsStudioDrafts };
    const output = this.db.engine === 'postgresql' ? await this.db.dispatchBusiness(request)
      : executeBusiness(this.db, this, request);
    if (output.collections.length) changeBus.emit('rev', output.revision, output.collections);
    if (command.kind === 'accountRevokeSessions') {
      const targetId = (command.input as { targetId: string }).targetId;
      changeBus.emit('session-revoked', { userId: targetId, exceptSessionId: targetId === auth.user.id ? auth.sessionId : undefined });
    } else if (command.kind === 'accountPasswordReset' || command.kind === 'accountTotpReset') {
      changeBus.emit('session-revoked', { userId: (command.input as { targetId: string }).targetId });
    } else if (command.kind === 'changeOwnPassword' || command.kind === 'changeTotp') {
      changeBus.emit('session-revoked', { userId: auth.user.id, exceptSessionId: auth.sessionId });
    } else if (command.kind === 'sync' && (output.result as SyncOpResult)?.ok) {
      const op = (command.input as { op: SyncOp }).op;
      if (op.c === 'users' && (op.op === 'delete' || op.d?.isActive === false || op.d?.deletedAt)) {
        changeBus.emit('session-revoked', { userId: op.id });
      }
    }
    const result = output.result as BusinessResult<K>;
    if (command.kind === 'sync' && (command.input as { op: SyncOp }).op.c === 'productionCards' && result && typeof result === 'object') {
      const responseAuth = currentBusinessActor(this.db, { userId: auth.user.id, sessionId: auth.sessionId });
      if (!responseAuth) return sessionChanged as BusinessResult<K>;
      const syncResult = result as SyncOpResult;
      if (syncResult.ok && syncResult.row?.c) {
        const canonical = syncResult.row.c === 'productionCards' ? this.db.getRow('productionCards', syncResult.row.id, true) : undefined;
        if (canonical && !this.visible(responseAuth, canonical, true)) return { ok: false, code: 'FORBIDDEN', message: 'لا يمكن الوصول إلى هذا السجل' } as BusinessResult<K>;
        return { ...syncResult, row: this.readableRow(responseAuth, syncResult.row) } as BusinessResult<K>;
      }
      if (syncResult.ok === false && 'current' in syncResult && syncResult.current) {
        if (syncResult.current.c === 'productionCards' && !this.visible(responseAuth, syncResult.current, true)) {
          return { ok: false, code: 'FORBIDDEN', message: 'لا يمكن الوصول إلى هذا السجل' } as BusinessResult<K>;
        }
        return { ...syncResult, current: this.readableRow(responseAuth, syncResult.current) } as BusinessResult<K>;
      }
    }
    return result;
  }

  private async applyPersonalOperation(auth: AuthContext, op: PersonalSyncOp): Promise<SyncOpResult> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const rev = this.db.currentRev();
      const actor = currentBusinessActor(this.db, { userId: auth.user.id, sessionId: auth.sessionId });
      if (!actor) return sessionChanged;
      const prepared = preparePersonalMutation(this.db, actor, op, MAX_ENTITY_BYTES);
      if ('result' in prepared) {
        const { result } = prepared;
        if (result.ok === false && result.current && !this.visible(actor, result.current)) {
          return { ok: false, code: 'FORBIDDEN', message: 'لا يمكن الوصول إلى هذا السجل' };
        }
        return result.ok ? { ok: true, row: this.readableRow(actor, result.row) } : result;
      }
      const row = await this.db.commitPersonalMutation(rev, prepared.mutation, actor.user.id, actor.sessionId);
      if (row) {
        changeBus.emit('rev', this.db.currentRev(), [op.c]);
        return { ok: true, row: this.readableRow(actor, row) };
      }
      // A zero-row result is proof the statement wrote nothing. Re-read the latest state.
    }
    throw new DatabaseMaintenanceBusy('The workspace changed while saving');
  }

  consolidateCards(auth: AuthContext, id: string, choice: Parameters<typeof mergeCardOutputs>[3], ip?: string, publish = true) {
    mergeCardOutputs(this.db, auth, id, choice, op => this.applyOne(auth, op, ip));
    if (publish) changeBus.emit('rev', this.db.currentRev());
  }

  async createAccount(auth: AuthContext, id: string, profile: Record<string, unknown>, credentials: AccountCredentials, ip?: string) {
    if (this.db.engine === 'postgresql') return this.runBusiness(auth, { kind: 'createAccount', input: { id, profile, credentials } }, ip);
    const actor = currentBusinessActor(this.db, { userId: auth.user.id, sessionId: auth.sessionId });
    if (!actor) return sessionChanged;
    const result = this.createAccountLocal(actor, id, profile, credentials, ip);
    if (result.ok) changeBus.emit('rev', this.db.currentRev());
    return result;
  }

  createAccountLocal(auth: AuthContext, id: string, profile: Record<string, unknown>, credentials: AccountCredentials, ip?: string) {
    return this.db.transaction(() => {
      const { email, hash, proof } = credentials;
      const { policy, proof: current } = passwordPolicySnapshot(this.db, proof);
      if (current.version !== proof.version) throw new BusinessWriteError(409,
        'تغيّرت سياسة كلمات المرور. أعد إعداد كلمة المرور المؤقتة.', 'ACCOUNT_POLICY_CHANGED');
      if (this.db.findUserIdByEmail(email) || this.db.getCredentialsByEmail(email)) {
        throw new BusinessWriteError(409, 'البريد الإلكتروني مستخدم لحساب آخر');
      }
      const created = this.applyOne(auth, { c: 'users', op: 'upsert', id, d: profile }, ip);
      if (created.ok) {
        this.db.setPassword(id, email, hash, true);
        markTemporaryPassword(this.db, id, policy.temporaryHours);
      }
      return created;
    });
  }

  async restoreTrash(auth: AuthContext, collection: TrashCollection, id: string, baseV: number, ip?: string) {
    if (this.db.engine === 'postgresql') return this.runBusiness(auth, { kind: 'restore', input: { collection, id, baseV } }, ip);
    const result = this.restoreTrashLocal(auth, collection, id, baseV, ip);
    if (result.ok) changeBus.emit('rev', this.db.currentRev());
    return result;
  }

  restoreTrashLocal(auth: AuthContext, collection: TrashCollection, id: string, baseV: number, ip?: string) {
    return this.applyOne(auth, { c: collection, id, op: 'upsert', baseV, d: {} }, ip, 'restore');
  }

  purgeTrashLocal(auth: AuthContext, collection: TrashCollection, id: string, baseV: number, ip?: string) {
    return this.applyOne(auth, { c: collection, id, op: 'delete', baseV }, ip, 'purge');
  }

  /** Server-side handover consent is not an outbound reassignment notification. */
  applyHandoverTaskTransfer(issuer: AuthContext, op: SyncOp, ip?: string): SyncOpResult {
    return this.applyOne(issuer, op, ip, 'handover');
  }

  /** Canonical task writer for an explicit administrative dispatch in its parent transaction. */
  applyAdministrativeTask(auth: AuthContext, op: SyncOp, ip?: string): SyncOpResult {
    if (op.c !== 'tasks' || op.op !== 'upsert') return { ok: false, code: 'FORBIDDEN', message: 'تكليف غير صالح' };
    return this.applyOne(auth, op, ip);
  }

  private applyOne(auth: AuthContext, op: SyncOp, ip?: string, mode?: 'restore' | 'purge' | 'handover'): SyncOpResult {
    return applySyncMutation({
      db: this.db, dataDir: this.dataDir, autoMedia: this.autoMedia, taskBlockedLedger: this.taskBlockedLedger, graphicsStudioDrafts: this.graphicsStudioDrafts,
      lookup: this.lookup, listData: this.listData,
      visible: (actor, row, includeTrash) => this.visible(actor, row, includeTrash),
      readableRow: (actor, row) => this.readableRow(actor, row),
      validateUser: (id, user) => this.validateUser(id, user),
      auditLifecycle: (collection, before, after, actor, address) => this.auditLifecycle(collection, before, after, actor, address),
      auditAdministration: (collection, before, after, actor, address) => this.auditAdministration(collection, before, after, actor, address),
    }, auth, op, ip, mode);
  }

  private validateUser(id: string, user: any): string | null {
    if (typeof user.email !== 'string' || !/^\S+@\S+\.\S+$/.test(user.email)) return 'البريد الإلكتروني غير صالح';
    if (typeof user.fullName !== 'string' || !user.fullName.trim()) return 'اسم المستخدم مطلوب';
    const owner = this.db.findUserIdByEmail(user.email);
    if (owner && owner !== id) return 'البريد الإلكتروني مستخدم لحساب آخر';
    return null;
  }
}
