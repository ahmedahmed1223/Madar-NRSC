import type { NewsroomDatabase } from './db';
import { normalizeSearchText } from '../shared/arabicSearch';
import type { WorkFocusCategory } from '../shared/workFocus';

export const WORK_FOCUS_CATEGORIES_KEY = 'work-focus:v1:categories';

const defaults: readonly WorkFocusCategory[] = [
  { id: 'humanitarian', name: 'إنساني وخدمات', revision: 1 },
  { id: 'politics', name: 'سياسة وحوكمة', revision: 1 },
  { id: 'field', name: 'تغطية ميدانية', revision: 1 },
  { id: 'monitoring', name: 'رصد إعلامي', revision: 1 },
  { id: 'recovery', name: 'تعافٍ وإعمار', revision: 1 },
  { id: 'accountability', name: 'تمويل ومساءلة', revision: 1 },
  { id: 'production', name: 'برامج وإنتاج', revision: 1 },
  { id: 'operations', name: 'متابعة تشغيلية', revision: 1 },
];

export function focusCategoryKey(name: string) {
  return normalizeSearchText(name.normalize('NFKC')).replace(/\s+/g, '');
}

export function readFocusCategories(db: NewsroomDatabase, lock = false): WorkFocusCategory[] {
  if (lock) return JSON.parse(db.lockMeta(WORK_FOCUS_CATEGORIES_KEY, JSON.stringify(defaults))!) as WorkFocusCategory[];
  const raw = db.getMeta(WORK_FOCUS_CATEGORIES_KEY);
  return raw ? JSON.parse(raw) as WorkFocusCategory[] : [...defaults];
}
