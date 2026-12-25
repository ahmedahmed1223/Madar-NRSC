import type { ChatInboxPreferences } from './chatInbox';
import { ENTITY_ID_PATTERN } from './collections';
import type { WorkSectionPreferences } from './workContext';
import type { DashboardPreferences } from './dashboardPreferences';

export interface WorkspacePreferences {
  id: string;
  ownerId: string;
  workSections: WorkSectionPreferences;
  dashboardSections?: DashboardPreferences;
  chatInbox?: ChatInboxPreferences;
  updatedAt: string;
}

export interface PersonalNoteChecklistItem {
  id: string;
  text: string;
  checked: boolean;
}

export interface PersonalNoteContent {
  title: string;
  body: string;
  pinned: boolean;
  archived?: boolean;
  labels?: string[];
  checklist?: PersonalNoteChecklistItem[];
}

export interface PersonalNote extends PersonalNoteContent {
  id: string;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
}

export const PERSONAL_NOTE_TITLE_LIMIT = 160;
export const PERSONAL_NOTE_BODY_LIMIT = 12000;
export const PERSONAL_NOTE_LABEL_LIMIT = 32;
export const PERSONAL_NOTE_LABEL_COUNT = 8;
export const PERSONAL_NOTE_ITEM_LIMIT = 240;
export const PERSONAL_NOTE_ITEM_COUNT = 30;

export function preparePersonalNote(
  id: string,
  ownerId: string,
  input: PersonalNoteContent,
  previous?: PersonalNote | null,
  now = new Date().toISOString(),
): PersonalNote {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title || title.length > PERSONAL_NOTE_TITLE_LIMIT || typeof input.body !== 'string' || input.body.length > PERSONAL_NOTE_BODY_LIMIT) {
    throw new Error('عنوان الملاحظة أو نصها غير صالح');
  }

  // Older clients omit organization fields when editing an existing note.
  const rawLabels = input.labels === undefined ? previous?.labels ?? [] : input.labels;
  const rawChecklist = input.checklist === undefined ? previous?.checklist ?? [] : input.checklist;
  const archived = input.archived === undefined ? previous?.archived ?? false : input.archived;
  if (typeof archived !== 'boolean') throw new Error('حالة أرشفة الملاحظة غير صالحة');
  if (!Array.isArray(rawLabels) || rawLabels.length > PERSONAL_NOTE_LABEL_COUNT) throw new Error('وسوم الملاحظة غير صالحة');
  const labels = [...new Set(rawLabels.map(label => {
    if (typeof label !== 'string' || !label.trim() || label.trim().length > PERSONAL_NOTE_LABEL_LIMIT) {
      throw new Error('أدخل وسمًا صالحًا للملاحظة');
    }
    return label.trim().normalize('NFC');
  }))];

  if (!Array.isArray(rawChecklist) || rawChecklist.length > PERSONAL_NOTE_ITEM_COUNT) throw new Error('قائمة التحقق غير صالحة');
  const seen = new Set<string>();
  const checklist = rawChecklist.map(item => {
    if (!item || typeof item.id !== 'string' || !ENTITY_ID_PATTERN.test(item.id) || seen.has(item.id) ||
        typeof item.text !== 'string' || !item.text.trim() || item.text.trim().length > PERSONAL_NOTE_ITEM_LIMIT ||
        typeof item.checked !== 'boolean') throw new Error('بند قائمة التحقق غير صالح');
    seen.add(item.id);
    return { id: item.id, text: item.text.trim(), checked: item.checked };
  });

  return {
    id, ownerId, title, body: input.body, pinned: !archived && input.pinned === true, archived, labels, checklist,
    createdAt: previous?.createdAt || now, updatedAt: now,
  };
}
