import { ENTITY_ID_PATTERN } from './collections';
import { normalizeArabic } from './search';
import type { WorkLogTemplate } from './workLogTemplates';

export type WorkLogSource = {
  kind: 'task' | 'news' | 'episode' | 'bulletin' | 'media' | 'productionCard' | 'departmentRequest' | 'cgBulletin' | 'cgDaily';
  id: string;
};

export type WorkLogFieldValue = string | number | boolean | string[];

export interface WorkLogDraftEntry {
  templateId: string;
  values: Record<string, WorkLogFieldValue>;
  source?: WorkLogSource;
}

export interface WorkLogBatchDraft {
  workDate: string;
  entries: WorkLogDraftEntry[];
}

export const WORK_LOG_LONG_TEXT_MAX = 16_000;
export const WORK_LOG_TAGS_MAX = 20;
export const WORK_LOG_TAG_MAX = 80;

export function normalizeWorkLogTags(tags: readonly string[]) {
  const seen = new Set<string>();
  return tags.map(tag => tag.trim()).filter(tag => {
    const key = normalizeArabic(tag);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const DAY_MS = 86_400_000;

function dateOrdinal(date: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  const time = Date.parse(date);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date
    ? time / DAY_MS
    : NaN;
}

function stationDate(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone, calendar: 'gregory', numberingSystem: 'latn',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  return ['year', 'month', 'day'].map(key => parts.find(part => part.type === key)?.value).join('-');
}

export function workLogDateError(workDate: string, graceDays: number, timeZone: string, now: Date): string | null {
  const day = dateOrdinal(workDate);
  if (!Number.isFinite(day)) return 'أدخل تاريخ عمل صالحاً.';
  const elapsed = dateOrdinal(stationDate(now, timeZone)) - day;
  if (elapsed < 0) return 'لا يمكن تسجيل إنجاز بتاريخ مستقبلي.';
  return elapsed > graceDays ? 'انتهت مهلة تسجيل إنجازات هذا اليوم.' : null;
}

/** Linked records and attachment IDs must be checked against the submitter's access separately. */
export function workLogEntriesError(entries: readonly WorkLogDraftEntry[], templates: readonly WorkLogTemplate[]): string | null {
  if (!entries.length || entries.length > 50) return 'أضف من إنجاز واحد إلى 50 إنجازاً في الدفعة.';
  const available = new Map(templates.map(template => [template.id, template]));
  for (const [index, entry] of entries.entries()) {
    const template = available.get(entry.templateId);
    if (!template) return `نوع الإنجاز في البند ${index + 1} غير متاح.`;
    for (const field of template.fields) {
      const rawValue = entry.values[field.id];
      if (typeof rawValue === 'string' && rawValue.length > (field.kind === 'longText' ? WORK_LOG_LONG_TEXT_MAX : 4_000)) {
        return `تحقق من حقل «${field.label}» في البند ${index + 1}.`;
      }
      const value = field.kind === 'tags' && Array.isArray(rawValue) ? normalizeWorkLogTags(rawValue) : rawValue;
      if (value === undefined || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length)) {
        if (field.required) return `أكمل حقل «${field.label}» في البند ${index + 1}.`;
        continue;
      }
      let valid: boolean;
      switch (field.kind) {
        case 'longText':
          valid = typeof value === 'string' && value.length <= WORK_LOG_LONG_TEXT_MAX;
          break;
        case 'reference':
          valid = typeof value === 'string' && value.length <= 160 && ENTITY_ID_PATTERN.test(value);
          break;
        case 'tags':
          valid = Array.isArray(value) && value.length <= WORK_LOG_TAGS_MAX &&
            Array.isArray(rawValue) && rawValue.every(tag => tag.trim().length <= WORK_LOG_TAG_MAX);
          break;
        case 'number':
          valid = typeof value === 'number' && Number.isFinite(value);
          break;
        case 'checkbox':
          valid = typeof value === 'boolean';
          break;
        case 'multiChoice':
          valid = Array.isArray(value) && new Set(value).size === value.length
            && value.every(option => field.options?.includes(option));
          break;
        case 'choice':
          valid = typeof value === 'string' && field.options?.includes(value) === true;
          break;
        case 'date':
          valid = typeof value === 'string' && Number.isFinite(dateOrdinal(value));
          break;
        default:
          valid = typeof value === 'string' && value.length <= 4_000;
      }
      if (!valid) return `تحقق من حقل «${field.label}» في البند ${index + 1}.`;
    }
  }
  return null;
}
