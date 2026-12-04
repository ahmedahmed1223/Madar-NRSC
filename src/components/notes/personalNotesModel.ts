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
  loadDraft?(): Promise<PersonalNoteDraft | null>;
  storeDraft?(draft: PersonalNoteDraft | null, expected: PersonalNoteDraft | null): Promise<void>;
}

export function checkNoteDraftVersion(current: PersonalNoteDraft | null, expected: PersonalNoteDraft | null) {
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new Error('تغيّرت المسودة في نافذة أخرى. احتفظ بالنص أو احفظه كملاحظة.');
  }
}
