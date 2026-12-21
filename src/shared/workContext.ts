import { ENTITY_ID_PATTERN } from './collections';
import { isFilterObject, sanitizeNewsFilterDefinition, type SavedNewsFilterDefinition } from './savedNewsFilters';

export interface WorkContextSnapshot {
  kind: string;
  id: string;
  title: string;
  subtitle?: string;
  targetAt?: string;
  excerpt?: string;
}

export interface TaskDeliverable {
  id: string;
  kind: 'file' | 'link';
  name: string;
  url: string;
  uploadId?: string;
  mimeType?: string;
  sizeBytes?: number;
  note?: string;
  addedById?: string;
  addedByName?: string;
  addedAt?: string;
  uploadedAt?: string;
  uploadedById?: string;
  uploadedByName?: string;
}

export function deliverablesError(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length > 20) return 'الحد الأقصى 20 مرفق تسليم';
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object') return 'مرفق التسليم غير صالح';
    const d = item as Record<string, unknown>;
    if (typeof d.id !== 'string' || !ENTITY_ID_PATTERN.test(d.id) || seen.has(d.id)) return 'معرّف مرفق التسليم غير صالح أو مكرر';
    seen.add(d.id);
    if (d.kind !== 'file' && d.kind !== 'link') return 'نوع مرفق التسليم غير معروف';
    if (typeof d.name !== 'string' || !d.name.trim() || d.name.length > 240) return 'اسم مرفق التسليم مطلوب وبحد أقصى 240 حرفاً';
    if (typeof d.url !== 'string' || !d.url.trim() || d.url.length > 2000) return 'رابط مرفق التسليم غير صالح';
    if (d.kind === 'link') {
      if (!/^https?:\/\/\S+$/i.test(d.url)) return 'رابط التسليم يجب أن يبدأ بـ http أو https';
      if (d.uploadId !== undefined) return 'الرابط الخارجي لا يحمل معرّف ملف مرفوع';
      if (d.url.includes('/api/v1/work/files/')) return 'الرابط الخارجي لا يمكن أن يشير إلى ملفات التسليم الداخلية';
    }
    if (d.kind === 'file') {
      if (!(d.url.startsWith('/api/v1/work/files/') || /^https?:\/\/\S+$/i.test(d.url))) return 'مسار ملف التسليم غير صالح';
      if (d.url.startsWith('/api/v1/work/files/')) {
        const urlId = d.url.slice('/api/v1/work/files/'.length).split(/[?#]/, 1)[0];
        if (!urlId || !ENTITY_ID_PATTERN.test(urlId)) return 'مسار ملف التسليم غير صالح';
        if (typeof d.uploadId === 'string' && d.uploadId && urlId !== d.uploadId) return 'معرّف ملف التسليم لا يطابق مساره';
      }
    }
    if (d.uploadId !== undefined && (typeof d.uploadId !== 'string' || !ENTITY_ID_PATTERN.test(d.uploadId))) return 'معرّف ملف الرفع غير صالح';
    if (d.note !== undefined && d.note !== null && (typeof d.note !== 'string' || d.note.length > 500)) return 'ملاحظة مرفق التسليم بحد أقصى 500 حرف';
  }
  return null;
}

export interface WorkContext {
  schemaVersion: 1;
  definition: SavedNewsFilterDefinition;
  page: number;
  anchorId?: string;
  anchorOffset?: number;
  deskEditor?: string;
  deadlineLimit?: number;
  loadOpen?: boolean;
}

export const WORK_SECTION_KEYS = ['my-news', 'my-review', 'my-tasks', 'my-achievements', 'my-personal-tasks', 'my-personal-notes', 'my-dept-requests', 'my-episodes', 'my-bulletins', 'my-sent-requests', 'my-plan', 'my-mentions', 'my-card-steps'] as const;
export type WorkSectionKey = typeof WORK_SECTION_KEYS[number];
export interface WorkSectionPreferences { order: WorkSectionKey[]; hidden: WorkSectionKey[] }

export function sanitizeWorkContext(value: unknown): WorkContext {
  const raw = isFilterObject(value) && value.schemaVersion === 1 ? value : {};
  const context: WorkContext = {
    schemaVersion: 1,
    definition: sanitizeNewsFilterDefinition(raw.definition),
    page: typeof raw.page === 'number' && Number.isInteger(raw.page) && raw.page >= 0 && raw.page <= 100000 ? raw.page : 0,
  };
  if (typeof raw.anchorId === 'string' && ENTITY_ID_PATTERN.test(raw.anchorId)) {
    context.anchorId = raw.anchorId;
    if (typeof raw.anchorOffset === 'number' && Number.isInteger(raw.anchorOffset) && Math.abs(raw.anchorOffset) <= 2048) {
      context.anchorOffset = raw.anchorOffset;
    }
  }
  if (typeof raw.deskEditor === 'string' && ENTITY_ID_PATTERN.test(raw.deskEditor)) context.deskEditor = raw.deskEditor;
  if (typeof raw.deadlineLimit === 'number' && Number.isSafeInteger(raw.deadlineLimit) && raw.deadlineLimit > 5 && raw.deadlineLimit <= 100005)
    context.deadlineLimit = raw.deadlineLimit;
  if (raw.loadOpen === true) context.loadOpen = true;
  return context;
}

export function sanitizeWorkSections(value: unknown): WorkSectionPreferences {
  const raw = isFilterObject(value) ? value : {};
  const keys = (value: unknown): WorkSectionKey[] => Array.isArray(value)
    ? [...new Set(value.filter((key): key is WorkSectionKey => typeof key === 'string' && WORK_SECTION_KEYS.includes(key as WorkSectionKey)))] : [];
  return { order: [...new Set([...keys(raw.order), ...WORK_SECTION_KEYS])], hidden: keys(raw.hidden) };
}

type ContextStorage = Pick<Storage, 'getItem'> & Partial<Pick<Storage, 'setItem'>>;
export type QueueFilterValue = string | boolean;
export type QueueFilterScope = 'cards' | 'tasks' | 'department-work' | 'work-log-personal' | 'work-log-team' | 'requests' | 'media';
export const queueFilterKey = (userId: string, scope: QueueFilterScope, field: string) =>
  `nrcs_queue_filters:v1:${encodeURIComponent(userId)}:${scope}:${encodeURIComponent(field)}`;

export function sanitizeQueueFilter<T extends QueueFilterValue>(value: unknown, fallback: T, options?: readonly string[]): T {
  if (typeof value !== typeof fallback) return fallback;
  if (typeof value === 'string' && (value.length > 1000 || (options && value !== fallback && !options.includes(value)))) return fallback;
  return value as T;
}

export function readQueueFilter<T extends QueueFilterValue>(storage: ContextStorage, userId: string, scope: QueueFilterScope, field: string, fallback: T): T {
  if (!userId) return fallback;
  try {
    const raw = JSON.parse(storage.getItem(queueFilterKey(userId, scope, field)) || 'null');
    return isFilterObject(raw) && raw.schemaVersion === 1 ? sanitizeQueueFilter(raw.value, fallback) : fallback;
  } catch { return fallback; }
}

export function writeQueueFilter(storage: ContextStorage, userId: string, scope: QueueFilterScope, field: string, value: QueueFilterValue): boolean {
  if (!userId) return false;
  try {
    if (!storage.setItem) return false;
    storage.setItem(queueFilterKey(userId, scope, field), JSON.stringify({ schemaVersion: 1, value }));
    return true;
  } catch { return false; }
}

export const workContextKey = (userId: string, scope: string) => `nrcs_news_context:${userId}:${scope}`;

export function readWorkContext(storage: ContextStorage, userId: string, scope: string): WorkContext {
  const fallback = () => sanitizeWorkContext({ schemaVersion: 1, definition: { activeTab: scope } });
  try {
    const raw = JSON.parse(storage.getItem(workContextKey(userId, scope)) || 'null');
    if (!isFilterObject(raw)) return fallback();
    if (raw.schemaVersion === undefined) {
      return sanitizeWorkContext({ schemaVersion: 1, definition: { activeTab: scope, ...raw }, page: raw.page });
    }
    if (raw.schemaVersion !== 1) return fallback();
    return sanitizeWorkContext({ ...raw, definition: { activeTab: scope, ...(isFilterObject(raw.definition) ? raw.definition : {}) } });
  } catch { return fallback(); }
}

export function writeWorkContext(storage: ContextStorage, userId: string, scope: string, value: unknown): boolean {
  try {
    if (!storage.setItem) return false;
    storage.setItem(workContextKey(userId, scope), JSON.stringify(sanitizeWorkContext(value)));
    return true;
  } catch { return false; }
}

export function workContextPage(context: WorkContext, resultIds: string[], pageSize: number): number {
  const size = Number.isInteger(pageSize) && pageSize > 0 ? pageSize : 50;
  if (context.anchorId) {
    const index = resultIds.indexOf(context.anchorId);
    return index < 0 ? 0 : Math.floor(index / size);
  }
  return Math.min(Math.max(0, context.page), Math.max(0, Math.ceil(resultIds.length / size) - 1));
}
