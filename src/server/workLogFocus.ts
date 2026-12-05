import type { WorkFocus } from '../shared/workFocus';
import type { WorkLogTemplate } from '../shared/workLogTemplates';
import type { WorkLogFieldValue } from '../shared/workLogBatch';
import type { NewsroomDatabase } from './db';

export const WORK_FOCUS_CATALOG_KEY = 'work-focus:v1:catalog';

export function readWorkFocusCatalog(db: NewsroomDatabase, lock = false): WorkFocus[] {
  return JSON.parse((lock ? db.lockMeta(WORK_FOCUS_CATALOG_KEY, '[]') : db.getMeta(WORK_FOCUS_CATALOG_KEY)) || '[]');
}

export function makeWorkFocusLookup(db: NewsroomDatabase, catalog?: readonly WorkFocus[]) {
  let byId: Map<string, WorkFocus> | undefined;
  return (id: string) => (byId ??= new Map((catalog ?? readWorkFocusCatalog(db)).map(focus => [focus.id, focus]))).get(id);
}

export function workLogFocusIds(template?: WorkLogTemplate, values?: Record<string, WorkLogFieldValue>) {
  const ids = new Set<string>();
  for (const field of template?.fields ?? []) {
    if (field.referenceKind !== 'workFocus' || field.managerOnly) continue;
    const value = values?.[field.id];
    for (const id of Array.isArray(value) ? value : [value]) {
      if (typeof id === 'string' && id.startsWith('wf-')) ids.add(id);
    }
  }
  return [...ids];
}
