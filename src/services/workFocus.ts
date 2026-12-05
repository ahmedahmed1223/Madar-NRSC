import { ENTITY_ID_PATTERN } from '../shared/collections';
import type { WorkFocusRecordKind, WorkFocusRecordLinks } from '../shared/workFocus';
import { apiFetch } from './http';
import { notify } from './notify';

const base = '/api/v1/work-focus';

export const workFocusRecordPath = (kind: WorkFocusRecordKind, recordId: string) =>
  base + '/records/' + kind + '/' + encodeURIComponent(recordId);

export const focusIdForCreation = (segment?: string | null) => {
  if (!segment?.startsWith('create-focus:')) return null;
  const id = segment.slice('create-focus:'.length);
  return ENTITY_ID_PATTERN.test(id) ? id : null;
};

export function linkConfirmedWorkFocus(focusId: string, kind: WorkFocusRecordKind, recordId: string) {
  return apiFetch<WorkFocusRecordLinks>(base + '/' + encodeURIComponent(focusId) + '/links',
    { method: 'POST', json: { kind, recordId } });
}

export async function attachFocusToCreatedRecord(focusId: string, kind: WorkFocusRecordKind, recordId: string) {
  try {
    await linkConfirmedWorkFocus(focusId, kind, recordId);
    notify({ type: 'success', message: 'رُبط السجل الجديد بالمحدد.' });
  } catch (error) {
    const reason = error instanceof Error ? ' ' + error.message : '';
    notify({ type: 'error', message: 'حُفظ السجل، وتعذّر ربطه بالمحدد. يمكنك إعادة الربط من تفاصيل السجل.' + reason });
  }
}

export function unlinkWorkFocus(focusId: string, kind: WorkFocusRecordKind, recordId: string) {
  return apiFetch<WorkFocusRecordLinks>(base + '/' + encodeURIComponent(focusId) + '/links/' + kind + '/' + encodeURIComponent(recordId),
    { method: 'DELETE' });
}
