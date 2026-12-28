/**
 * Registry of every data collection persisted on the server (SQLite `entities` table).
 * The browser keeps a synchronous in-memory mirror keyed by the legacy storage keys,
 * so existing views keep calling ApiService synchronously.
 */
export const COLLECTIONS = {
  users: { storageKey: 'nrcs_users_v1', kind: 'list' },
  productionPeople: { storageKey: 'nrcs_production_people_v1', kind: 'list' },
  roles: { storageKey: 'nrcs_custom_roles_v2', kind: 'list' },
  news: { storageKey: 'nrcs_news_v1', kind: 'list' },
  newsCorrections: { storageKey: 'madar_news_corrections_v1', kind: 'list' },
  stories: { storageKey: 'nrcs_stories_v1', kind: 'list' },
  editorialIdeas: { storageKey: 'madar_editorial_ideas_v1', kind: 'list' },
  storyRelations: { storageKey: 'madar_story_relations_v1', kind: 'list' },
  programs: { storageKey: 'nrcs_programs_v1', kind: 'list' },
  episodes: { storageKey: 'nrcs_episodes_v1', kind: 'list' },
  guests: { storageKey: 'nrcs_guests_v1', kind: 'list' },
  tasks: { storageKey: 'nrcs_tasks_v1', kind: 'list' },
  media: { storageKey: 'nrcs_media_v1', kind: 'list' },
  mediaFolders: { storageKey: 'madar_media_folders_v1', kind: 'list' },
  categories: { storageKey: 'nrcs_categories_v1', kind: 'list' },
  sources: { storageKey: 'nrcs_sources_v1', kind: 'list' },
  pronunciationTerms: { storageKey: 'madar_pronunciation_terms_v1', kind: 'list' },
  programTypes: { storageKey: 'nrcs_prg_types_v1', kind: 'list' },
  notifications: { storageKey: 'nrcs_notifs_v1', kind: 'list' },
  /** Official administration announcements and server-stamped acknowledgements. */
  announcements: { storageKey: 'madar_announcements_v1', kind: 'list' },
  announcementAcks: { storageKey: 'madar_announcement_acks_v1', kind: 'list' },
  workLogConfigs: { storageKey: 'madar_work_log_configs_v1', kind: 'list' },
  workLogEntries: { storageKey: 'madar_work_log_entries_v1', kind: 'list' },
  workLogCompletions: { storageKey: 'madar_work_log_completions_v1', kind: 'list' },
  activityLogs: { storageKey: 'nrcs_activity_v1', kind: 'list' },
  auditLogs: { storageKey: 'nrcs_audit_v1', kind: 'list' },
  settings: { storageKey: 'nrcs_settings_v1', kind: 'singleton' },
  /** Shared on-air state (e.g. the live lock) that every workstation must see. */
  broadcastState: { storageKey: 'nrcs_broadcast_state_v1', kind: 'singleton' },
  /** Internal newsroom chat (intercom channels). */
  messages: { storageKey: 'nrcs_messages_v1', kind: 'list' },
  chatPins: { storageKey: 'madar_chat_pins_v1', kind: 'list' },
  /** Soft edit locks ("X is editing this story"); id = `${collection}:${entityId}`. */
  editLocks: { storageKey: 'nrcs_edit_locks_v1', kind: 'list' },
  /** Team comments with @mentions (append-only; author stamped by the server). */
  comments: { storageKey: 'nrcs_comments_v1', kind: 'list' },
  reviewThreads: { storageKey: 'madar_review_threads_v1', kind: 'list' },
  /** Live broadcast state per episode (id = episodeId); timings are stamped by the server. */
  onAir: { storageKey: 'nrcs_onair_v1', kind: 'list' },
  offlineAirSessions: { storageKey: 'madar_offline_air_sessions_v1', kind: 'list' },
  /** On-air alerts from the director/control room to departments. */
  cues: { storageKey: 'nrcs_cues_v1', kind: 'list' },
  /** Requests between departments (montage, graphics, studio, ...). */
  requests: { storageKey: 'nrcs_requests_v1', kind: 'list' },
  /** Duty roster: who is on shift in each department; id = `${date}:${departmentId}:${shift}:${userId}`. */
  roster: { storageKey: 'nrcs_roster_v1', kind: 'list' },
  /** Effective-dated recurring plans and their reusable shift definitions. */
  rosterPlans: { storageKey: 'madar_roster_plans_v1', kind: 'list' },
  /** Agency wire items pulled by the server from RSS/Atom feeds (server-written only). */
  wires: { storageKey: 'nrcs_wires_v1', kind: 'list' },
  /** News bulletins (newscasts): time slot, editor, anchors. */
  bulletins: { storageKey: 'nrcs_bulletins_v1', kind: 'list' },
  /** Stories of a bulletin, one row each so colleagues can edit different stories at once. */
  bulletinStories: { storageKey: 'nrcs_bulletin_stories_v1', kind: 'list' },
  /** Bulletin templates, optionally scheduled on weekdays. */
  bulletinFormats: { storageKey: 'nrcs_bulletin_formats_v1', kind: 'list' },
  /** Each colleague's notification channels and wire watch words; id = userId (private). */
  notificationPrefs: { storageKey: 'nrcs_notification_prefs_v1', kind: 'list' },
  savedNewsFilters: { storageKey: 'madar_saved_news_filters_v1', kind: 'list' },
  workspacePrefs: { storageKey: 'madar_workspace_preferences_v1', kind: 'list' },
  personalNotes: { storageKey: 'madar_personal_notes_v1', kind: 'list' },
  personalTasks: { storageKey: 'madar_personal_tasks_v1', kind: 'list' },
  shiftHandovers: { storageKey: 'madar_shift_handovers_v1', kind: 'list' },
  handoverReceipts: { storageKey: 'madar_handover_receipts_v1', kind: 'list' },
  /** Planning diary (news agenda): upcoming events, coverage decisions and assignments. */
  diary: { storageKey: 'nrcs_diary_v1', kind: 'list' },
  /** Bookable resources: studios, cameras, SNG/live units, edit suites, crews. */
  resources: { storageKey: 'nrcs_resources_v1', kind: 'list' },
  /** Resource bookings (the server rejects overlapping bookings of the same resource). */
  bookings: { storageKey: 'nrcs_bookings_v1', kind: 'list' },
  /** Production cards that travel with an item between stations (see shared/productionCards). */
  productionCards: { storageKey: 'madar_production_cards_v1', kind: 'list' },
  /** Workflow templates assignments are created from (see shared/workflowTemplates). */
  workflowTemplates: { storageKey: 'madar_workflow_templates_v1', kind: 'list' },
  /** Group conversations; a row is visible to its members only (see shared/chat). */
  conversations: { storageKey: 'madar_conversations_v1', kind: 'list' },
  /** Where each colleague has read up to, per channel; id = userId (private). */
  chatReads: { storageKey: 'madar_chat_reads_v1', kind: 'list' },
} as const;

export type CollectionName = keyof typeof COLLECTIONS;
export type PrivateRecordCollection = 'savedNewsFilters' | 'workspacePrefs' | 'personalNotes' | 'personalTasks';

export const isPrivateRecord = (collection: CollectionName): collection is PrivateRecordCollection =>
  collection === 'savedNewsFilters' || collection === 'workspacePrefs' || collection === 'personalNotes' || collection === 'personalTasks';

export const COLLECTION_NAMES = Object.keys(COLLECTIONS) as CollectionName[];

/** Row id used for singleton collections (e.g. settings). */
export const SINGLETON_ID = 'singleton';

/** Append-only collections: clients may add rows but never edit or remove them. */
export const APPEND_ONLY_COLLECTIONS: ReadonlySet<CollectionName> = new Set(['auditLogs', 'activityLogs', 'messages']);

export interface BroadcastState {
  liveLock: boolean;
  lockedById?: string;
  lockedByName?: string;
  lockedAt?: string;
}

/** Collections whose previous versions are kept for review and restore. */
export const HISTORY_COLLECTIONS: ReadonlySet<CollectionName> = new Set(['news', 'stories', 'workflowTemplates']);

/**
 * Collections where a write based on an older version is merged on the server instead of refused
 * (see mergeCardChanges); their recent versions are kept so the merge can find what the sender started from.
 */
export const MERGE_COLLECTIONS: ReadonlySet<CollectionName> = new Set(['productionCards']);
export const MERGE_HISTORY_KEEP = 50;

/** Collections protected by edit locks. */
export const EDIT_LOCK_TARGETS = ['news', 'episodes', 'bulletinStories', 'tasks', 'bulletins'] as const;
export type EditLockTarget = typeof EDIT_LOCK_TARGETS[number];
export const LOCKABLE_COLLECTIONS: ReadonlySet<CollectionName> = new Set(EDIT_LOCK_TARGETS);
export const EDIT_LOCK_LABELS: Record<EditLockTarget, string> = {
  news: 'خبر', episodes: 'حلقة', bulletinStories: 'قصة نشرة', tasks: 'مهمة', bulletins: 'نشرة',
};

export function isEditLockTarget(value: unknown): value is EditLockTarget {
  return EDIT_LOCK_TARGETS.some(target => target === value);
}

export function parseEditLockId(value: unknown): { collection: EditLockTarget; entityId: string } | undefined {
  if (typeof value !== 'string') return;
  const separator = value.indexOf(':');
  const collection = value.slice(0, separator);
  const entityId = value.slice(separator + 1);
  if (separator > 0 && isEditLockTarget(collection) && ENTITY_ID_PATTERN.test(entityId)) return { collection, entityId };
}

/** A lock expires unless the editor renews it (the client heartbeats well within this window). */
export const EDIT_LOCK_TTL_MS = 2 * 60 * 1000;

export interface EditLock {
  id: string;
  collection: CollectionName;
  entityId: string;
  userId?: string;
  userName?: string;
  acquiredAt?: string;
  expiresAt?: string;
  revokedAt?: string;
  explicit?: boolean;
}

export function lockIdFor(collection: CollectionName, entityId: string) {
  return `${collection}:${entityId}`;
}

/**
 * Whether this browser may release the lock: one the server stamped with this user, or our own
 * request still waiting for the server (it has no owner yet). Leaving before the server answers
 * must still release it, otherwise the lock is granted afterwards and blocks colleagues until it expires.
 */
export function isOwnLock(lock: EditLock | null | undefined, userId: string | undefined): boolean {
  return !!lock && (!lock.userId || (!!userId && lock.userId === userId));
}

export function isLockActive(lock: EditLock | null | undefined, now = Date.now()): boolean {
  return !!lock && !lock.revokedAt && !!lock.expiresAt && new Date(lock.expiresAt).getTime() > now;
}

export type { ChatMessage } from './chat';

/** Maximum rows of an append-only log sent to a browser on bootstrap. */
export const LOG_BOOTSTRAP_LIMIT = 500;
/** Messages a browser starts with (the newest it may read); older ones are fetched per conversation. */
export const MESSAGE_BOOTSTRAP_LIMIT = 1500;
/** How far back the server looks for them, since most rows of a busy newsroom are other people's conversations. */
export const MESSAGE_BOOTSTRAP_SCAN = 30000;
/** Large, user-facing work lists start small and fetch older rows as the user browses. */
export const PAGED_BOOTSTRAP_COLLECTIONS: ReadonlySet<CollectionName> = new Set(['episodes', 'guests', 'tasks', 'productionCards', 'requests', 'media', 'bulletins', 'bulletinStories', 'bookings', 'diary']);
export const PAGED_BOOTSTRAP_LIMIT = 100;
export const COLLECTION_PAGE_LIMIT = 100;

/**
 * News in these states is finished work. Once untouched for NEWS_ACTIVE_DAYS it leaves the
 * synced newsroom (browsers stop downloading it) and is reached through the archive search.
 */
export const SETTLED_NEWS_STATUSES = ['PUBLISHED', 'ARCHIVED', 'UNPUBLISHED', 'REJECTED'] as const;

export function isCollectionName(value: unknown): value is CollectionName {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(COLLECTIONS, value);
}

export function collectionForStorageKey(storageKey: string): CollectionName | undefined {
  return COLLECTION_NAMES.find((name) => COLLECTIONS[name].storageKey === storageKey);
}

/** Wire format of one stored row. */
export interface EntityRow {
  c: CollectionName;
  id: string;
  /** Row version, incremented on every update (optimistic concurrency). */
  v: number;
  /** Ordering key inside the collection (ascending). */
  p: number;
  /** Entity payload; absent for deletions. */
  d?: any;
  deleted?: boolean;
}

export interface SyncOp {
  c: CollectionName;
  op: 'upsert' | 'delete';
  id: string;
  d?: any;
  p?: number;
  /** Stable across transport retries of the same pending write. */
  requestId?: string;
  /** Version the client based its edit on; omitted for new rows. */
  baseV?: number;
  /** A future-story edit is valid only while still upcoming in this live session. Never part of the story. */
  upcomingAirStartedAt?: string;
}

export type SyncOpResult =
  | { ok: true; row: EntityRow }
  | { ok: false; code: 'FORBIDDEN' | 'CONFLICT' | 'INVALID' | 'NOT_FOUND' | 'SYNC_SESSION_CHANGED'; message: string; current?: EntityRow | null };

export const ENTITY_ID_PATTERN = /^[A-Za-z0-9_.:\-]{1,128}$/;
