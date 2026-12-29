import { storyTiming, storyTypeOf, type StoryType } from './bulletins';

export const bulletinImportFields = ['slug', 'format', 'editor', 'montage', 'mediaUrl', 'state', 'programme', 'region', 'headline', 'script', 'graphics', 'duration'] as const;
export type BulletinImportField = typeof bulletinImportFields[number];
export type BulletinColumnMap = Partial<Record<BulletinImportField, string>>;
export type BulletinSheetRow = { row: number; cells: Record<string, string> };

/** Layout of the supplied daily newsroom workbook. Other desks can map any column. */
export const MIDDAY_BULLETIN_MAP: BulletinColumnMap = {
  slug: 'A', format: 'B', editor: 'C', montage: 'D', mediaUrl: 'E',
  state: 'F', programme: 'G', region: 'H', headline: 'I', script: 'J', graphics: 'K',
};

export interface BulletinImportRow {
  row: number;
  values: Partial<Record<BulletinImportField, string>>;
  issues: string[];
  durationSeconds?: number;
}

export const BULLETIN_IMPORT_STATUSES = [
  { id: 'PLANNING', label: 'قيد الإعداد' },
  { id: 'DONE', label: 'تم البث (أُذيعت)' },
] as const;
export type BulletinImportStatus = (typeof BULLETIN_IMPORT_STATUSES)[number]['id'];

export const BULLETIN_IMPORT_TASK_MODES = ['AUTO', 'none', 'TODO', 'COMPLETED'] as const;
export type BulletinImportTaskMode = typeof BULLETIN_IMPORT_TASK_MODES[number];

export function resolveBulletinImportTaskMode(mode: BulletinImportTaskMode, status: BulletinImportStatus, tasksEnabled: boolean) {
  if (mode !== 'AUTO') return mode;
  return status === 'DONE' && tasksEnabled ? 'COMPLETED' : 'none';
}

export const MAX_BULLETIN_DURATION_SECONDS = 6 * 3600;

export function parseBulletinDuration(value: string): number | undefined {
  const text = value.trim()
    .replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) & 15))
    .replace(/٫/g, '.');
  let seconds: number;
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    seconds = Number(text);
  } else if (/^\d{1,3}(?::[0-5]\d){1,2}(?:\.\d+)?$/.test(text)) {
    seconds = text.split(':').reduce((total, part) => total * 60 + Number(part), 0);
  } else {
    return undefined;
  }
  return seconds <= MAX_BULLETIN_DURATION_SECONDS ? Math.round(seconds) : undefined;
}

export function importedStoryDuration(type: StoryType, seconds: number | undefined, includeVideoDurations: boolean) {
  const timing = storyTypeOf(type);
  if (seconds === undefined) return {};
  if (timing.clip && includeVideoDurations) return { clipSeconds: seconds };
  if (timing.manual) return { manualSeconds: seconds };
  return {};
}

/** Use the same reading pace and per-type duration rules as the saved rundown. */
export function bulletinImportTiming(rows: readonly { type: StoryType; script: string; durationSeconds?: number }[]) {
  let baseSeconds = 0, videoSeconds = 0, withVideoSeconds = 0, missingVideo = 0;
  for (const { type, script, durationSeconds } of rows) {
    const timing = storyTiming({ type, script, ...importedStoryDuration(type, durationSeconds, true) });
    baseSeconds += timing.read + timing.manual;
    videoSeconds += timing.clip;
    withVideoSeconds += timing.total;
    if (storyTypeOf(type).clip && !timing.clip) missingVideo++;
  }
  return { baseSeconds, videoSeconds, withVideoSeconds, missingVideo };
}

export function mapBulletinSheet(rows: readonly BulletinSheetRow[], columns: BulletinColumnMap, firstRow: number): BulletinImportRow[] {
  return rows.filter(row => row.row >= firstRow).flatMap(({ row, cells }) => {
    const values: BulletinImportRow['values'] = {};
    for (const field of bulletinImportFields) {
      const column = columns[field];
      const value = column && cells[column]?.trim();
      if (value) values[field] = value;
    }
    if (!Object.keys(values).length) return [];
    const issues: string[] = [];
    if (!values.slug && !values.headline) issues.push('عنوان الفقرة مطلوب');
    if (!values.format) issues.push('نوع الفقرة غير محدد');
    if (values.mediaUrl) {
      try {
        const url = new URL(values.mediaUrl);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
      } catch {
        issues.push('رابط المادة غير صالح');
      }
    }
    const durationSeconds = values.duration === undefined ? undefined : parseBulletinDuration(values.duration);
    if (values.duration && durationSeconds === undefined) issues.push('صيغة المدة غير صالحة؛ سيتم تجاهلها');
    return [{ row, values, issues, durationSeconds }];
  });
}

/** Require an unambiguous match. Preview can assign the actual account explicitly. */
export function resolveImportedColleague(name: string, eligible: readonly { id: string; fullName: string }[]): string | undefined {
  const key = (value: string) => value.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  const wanted = key(name);
  if (!wanted) return undefined;
  const exact = eligible.filter(person => key(person.fullName) === wanted);
  if (exact.length === 1) return exact[0].id;
  if (exact.length > 1 || wanted.includes(' ')) return undefined;
  const firstName = eligible.filter(person => key(person.fullName).split(' ')[0] === wanted);
  return firstName.length === 1 ? firstName[0].id : undefined;
}
export interface BulletinReimportPlan {
  bulletinId: string;
  revision: string;
  changes: { row: number; slug: string; kind: 'duration' | 'append' | 'blocked'; storyId?: string; from?: number; to?: number }[];
}

