import type { PersonalNote, PersonalNoteContent } from '../../shared/personalWorkspace';

export interface PersonalNoteDraft extends PersonalNoteContent {
  id: string;
  editing: boolean;
  sourceUpdatedAt?: string;
}

export interface PersonalNoteWriteResult {
  ok: boolean;
  pending?: boolean;
  queued?: boolean;
  message?: string;
}

export interface PersonalNotesModel {
  notes: readonly PersonalNote[];
  save(input: PersonalNoteContent & { id: string }): Promise<PersonalNoteWriteResult>;
  remove(id: string): Promise<PersonalNoteWriteResult>;
  pending?(id: string): boolean;
  loadDrafts?(): Promise<PersonalNoteDraft[]>;
  storeDraft?(id: string, draft: PersonalNoteDraft | null, expected: PersonalNoteDraft | null): Promise<void>;
  syncStatus?(id: string): string;
}

// The account key (or encrypted vault record) remains the atomic write boundary.
// A legacy single draft is promoted in place so there is no second copy to import.
export type NoteDraftStore = PersonalNoteDraft | PersonalNoteDraft[] | null;

export function readNoteDrafts(stored?: NoteDraftStore): PersonalNoteDraft[] {
  const drafts = stored == null ? [] : Array.isArray(stored) ? stored : [stored];
  if (drafts.some(d => !d || typeof d.id !== 'string' || !d.id || typeof d.title !== 'string' ||
      typeof d.body !== 'string' || typeof d.editing !== 'boolean') ||
      new Set(drafts.map(d => d.id)).size !== drafts.length) throw new Error('تعذّر التحقق من المسودات المحفوظة.');
  return drafts;
}

export function updateNoteDraft(stored: NoteDraftStore | undefined, id: string, value: PersonalNoteDraft | null, expected: PersonalNoteDraft | null) {
  const drafts = readNoteDrafts(stored);
  checkNoteDraftVersion(drafts.find(d => d.id === id) ?? null, expected);
  if (value && value.id !== id) throw new Error('تغيّر معرّف الملاحظة.');
  const next = drafts.filter(d => d.id !== id);
  if (value) next.unshift(value);
  return next.length ? next : null;
}

export function checkNoteDraftVersion(current: PersonalNoteDraft | null, expected: PersonalNoteDraft | null) {
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new Error('تغيّرت المسودة في نافذة أخرى. احتفظ بالنص أو احفظه كملاحظة.');
  }
}
