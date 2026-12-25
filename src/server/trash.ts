import { z } from 'zod';
import { matchesQuery } from '../shared/search';
import { stationWall } from '../shared/stationTime';
import { stationTimeZone } from '../shared/dates';
import { ENTITY_ID_PATTERN, type CollectionName } from '../shared/collections';
import { moduleForCollection } from '../shared/moduleAccess';
import { findUserRole } from '../shared/rbac';
import { canOpenScreen } from '../shared/screens';
import { isTrashCollection, mayManageTrashCollection, TRASH_COLLECTIONS, TRASH_SECTIONS, type TrashCollection, type TrashFilters, type TrashItem, type TrashPage, type TrashScreen } from '../shared/trash';
import type { AuthContext } from './auth';
import type { NewsroomDatabase, TrashPagePosition } from './db';
import { moduleAllowed } from './moduleAccess';
import { canRead, POLICIES, type PolicyInput } from './policy';
import { mayManageMediaFolderRecord } from './mediaFolders';
import type { TrashRetentionPolicy } from './retention';

export const trashFiltersSchema = z.object({
  q: z.string().trim().max(120).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  order: z.enum(['newest', 'oldest']).optional(),
  limit: z.enum(['25', '50']).transform(value => value === '25' ? 25 as const : 50 as const).optional(),
}).refine(value => !value.from || !value.to || value.from <= value.to);
const SCAN_SIZE = 100;

/** Prevent manual purge of records still used by live or restorable editorial work.
 * Only a conflict is returned to the caller, never metadata about a linked record. */
const links: Partial<Record<TrashCollection, [CollectionName[], string[]]>> = {
  programs: [['episodes', 'bookings', 'tasks', 'productionCards'], ['programId', 'programmeId']],
  episodes: [['onAir', 'bookings', 'tasks', 'productionCards', 'workLogEntries'], ['episodeId']],
  bulletins: [['bulletinStories', 'onAir', 'tasks', 'productionCards', 'bookings'], ['bulletinId']],
  bulletinStories: [['bulletinStories', 'tasks', 'productionCards'], ['sourceStoryId', 'bulletinStoryId']],
  bulletinFormats: [['bulletins'], ['formatId', 'templateId']],
  news: [['bulletinStories', 'episodes', 'stories', 'newsCorrections', 'productionCards', 'tasks'], ['newsId', 'newsIds', 'linkedNewsIds', 'sourceNewsId']],
  stories: [['news', 'tasks', 'productionCards'], ['storyId']],
  guests: [['episodes', 'bulletinStories', 'bookings'], ['guestId', 'guestIds']],
  diary: [['news', 'stories', 'productionCards', 'tasks'], ['diaryId']],
  resources: [['bookings'], ['resourceId']],
  bookings: [['episodes', 'bulletins'], ['bookingId', 'bookingIds']],
  workflowTemplates: [['productionCards'], ['workflowTemplateId', 'templateId']],
  productionCards: [['tasks', 'workLogEntries'], ['productionCardId', 'cardId', 'assignmentId']],
  tasks: [['tasks', 'productionCards', 'workLogEntries'], ['parentTaskId', 'taskId', 'taskIds', 'linkedTaskId']],
  media: [['news', 'bulletinStories', 'episodes', 'tasks', 'requests', 'productionCards', 'workLogEntries'],
    ['mediaId', 'mediaIds', 'sourceMediaIds', 'resultMediaId', 'clipMediaId', 'attachments']],
};

export function hasTrashDependents(db: NewsroomDatabase, collection: TrashCollection, id: string) {
  if (['bulletins', 'episodes', 'programs'].includes(collection) && db.getRow('onAir', id)?.d.status === 'LIVE') return true;
  const rule = links[collection];
  if (!rule) return false;
  const [sources, fields] = rule;
  function references(value: unknown): boolean {
    if (Array.isArray(value)) return value.some(references);
    if (!value || typeof value !== 'object') return false;
    return Object.entries(value).some(([key, part]) => {
      if (fields.includes(key) && (part === id ||
          Array.isArray(part) && part.some(entry => entry === id || entry?.id === id))) return true;
      if (key === 'target' && part?.id === id || key === 'relatedEntityId' && part === id) return true;
      return references(part);
    });
  }
  return db.hasTrashReference(sources, id, references);
}

export function trashScope(auth: AuthContext): TrashCollection[] {
  const role = findUserRole(auth.user, auth.roles);
  const leadsTasks = !!auth.departmentTaskMembers?.();
  return TRASH_COLLECTIONS.filter(collection => {
    const { screen } = TRASH_SECTIONS[collection];
    const module = moduleForCollection(collection);
    return mayManageTrashCollection(collection, auth.can, leadsTasks) && (!module || moduleAllowed(auth, module)) &&
      (screen === 'tasks' && leadsTasks || canOpenScreen(screen, role, auth.can, auth.user.role === 'SUPER_ADMIN'));
  });
}

export function canRestoreTrashRecord(auth: AuthContext, collection: TrashCollection, data: PolicyInput['before'],
  lookup: (collection: CollectionName, id: string) => unknown, list: NonNullable<PolicyInput['list']>): boolean {
  if (collection === 'media' && data?.privateMessageMedia) return false;
  if (collection === 'mediaFolders') {
    // A deleted parent or name conflict is a recoverable restore obstacle, not a reason
    // to hide the folder from its authorized owner's trash. Revalidate on the actual restore.
    return !!data && canRead(auth, collection, data, lookup) &&
      mayManageMediaFolderRecord({ auth, collection, kind: 'delete', before: data, after: null, list }, data);
  }
  return canRead(auth, collection, data, lookup) &&
    !POLICIES[collection]({ auth, collection, kind: 'delete', before: data, after: null, list });
}

export function decodeTrashCursor(value: unknown): (TrashPagePosition & { collection: TrashCollection }) | null | undefined {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.length > 450 || !/^[A-Za-z0-9_-]+$/.test(value)) return undefined;
  const [deletedAt = '', collection, id = '', ...rest] = Buffer.from(value, 'base64url').toString('utf8').split('~');
  if (rest.length || !Number.isFinite(Date.parse(deletedAt)) || !isTrashCollection(collection) || !ENTITY_ID_PATTERN.test(id)) return undefined;
  return { deletedAt, collection, id };
}

export function readTrashPage(db: NewsroomDatabase, auth: AuthContext, scope: { collection?: TrashCollection; section?: TrashScreen },
  after: TrashPagePosition | null, retention: TrashRetentionPolicy, filters: TrashFilters = {}): TrashPage {
  const collections = trashScope(auth);
  const { section, collection } = scope;
  if (!section && !collection) return { items: [], collections, nextCursor: null, retentionDays: retention.defaultDays };
  const selected = collections.filter(item => (!section || TRASH_SECTIONS[item].screen === section) && (!collection || item === collection));
  const items: TrashItem[] = [];
  const recordsByCollection = new Map<CollectionName, ReturnType<NonNullable<PolicyInput['list']>>>();
  const list = (target: CollectionName) => {
    let records = recordsByCollection.get(target);
    if (!records) {
      records = db.listCollection(target).map(row => row.d);
      recordsByCollection.set(target, records);
    }
    return records;
  };
  const lookup = (target: CollectionName, id: string) => db.getRow(target, id)?.d;
  const { q = '', from, to, order, limit = 50 } = filters;
  const zone = stationTimeZone(db.getRow('settings', 'singleton')?.d.defaultTimezone) || 'UTC';
  let cursor = after;
  while (items.length <= limit) {
    const rows = db.listTrashPageAfter(selected, cursor, SCAN_SIZE, order);
    for (const { row, deletedAt } of rows) {
      cursor = { collection: row.c, id: row.id, deletedAt };
      const deletedAtMs = Date.parse(deletedAt);
      if (!isTrashCollection(row.c) || !Number.isFinite(deletedAtMs)) continue;
      if (from || to) {
        const day = stationWall(deletedAtMs, zone).date;
        if ((from && day < from) || (to && day > to)) continue;
      }
      const title = [row.d.title, row.d.name, row.d.fullName, row.d.originalName, row.d.fileName].find(value => typeof value === 'string' && value.trim());
      if (!matchesQuery(q, title || row.id) || !canRestoreTrashRecord(auth, row.c, row.d, lookup, list)) continue;
      const { days, activeSince } = retention.byCollection[row.c];
      const retentionDays = activeSince && deletedAt < activeSince ? 0 : days;
      const dependencies: NonNullable<TrashItem['dependencies']> = [];
      function check(target: TrashCollection, label: string, values: unknown[]) {
        const ids = [...new Set(values.filter((id): id is string => typeof id === 'string' && !!id))];
        if (!ids.length) return;
        const unavailable = ids.filter(id => {
          const record = db.getRow(target, id);
          return !record || record.d.deletedAt || record.d.privateMessageMedia || !canRead(auth, target, record.d, lookup);
        }).length;
        dependencies.push({ label, total: ids.length, unavailable });
      }
      if (Array.isArray(row.d.attachments)) check('media', 'المرفقات', row.d.attachments.map((file: { id?: string }) => file?.id));
      if (Array.isArray(row.d.linkedNewsIds)) check('news', 'الأخبار المرتبطة', row.d.linkedNewsIds);
      if (row.c === 'episodes') check('programs', 'البرنامج', [row.d.programId]);
      if (row.c === 'bulletinStories') check('bulletins', 'النشرة', [row.d.bulletinId]);
      if (row.c === 'bookings') check('resources', 'المورد', [row.d.resourceId]);
      if (row.c === 'mediaFolders') check('mediaFolders', 'المجلد الأعلى', [row.d.parentId]);
      if (row.c === 'media') check('mediaFolders', 'مجلد الوسائط الأصلي', [row.d.folderId]);
      items.push({ collection: row.c, id: row.id, title: title?.trim() || row.id,
        deletedAt, version: row.v, retentionDays, ...(dependencies.length ? { dependencies } : {}) });
      if (items.length > limit) break;
    }
    if (rows.length < SCAN_SIZE) break;
  }
  let nextCursor: string | null = null;
  if (items.length > limit) {
    items.pop();
    const last = items[items.length - 1];
    nextCursor = Buffer.from(`${last.deletedAt}~${last.collection}~${last.id}`).toString('base64url');
  }
  return { items, collections: section ? selected : collections, nextCursor, retentionDays: retention.defaultDays };
}
