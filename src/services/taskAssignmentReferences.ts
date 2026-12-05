import { ENTITY_ID_PATTERN } from '../shared/collections';
import { apiService } from './api';
import { dataStore } from './dataStore';

export const assignmentReferenceTypes = [
  { id: 'NEWS', label: 'خبر', collection: 'news', read: () => apiService.getNews() },
  { id: 'BULLETIN', label: 'نشرة إخبارية', collection: 'bulletins', read: () => apiService.getBulletins() },
  { id: 'PROGRAM', label: 'برنامج', collection: 'programs', read: () => apiService.getPrograms().map(program => ({ id: program.id, title: program.name })) },
  { id: 'EPISODE', label: 'حلقة', collection: 'episodes', read: () => apiService.getEpisodes() },
] as const;

export type AssignmentReferenceKind = (typeof assignmentReferenceTypes)[number]['id'];
export type AssignmentReference = { kind: AssignmentReferenceKind; id: string; title: string };

export const assignmentWizardPath = (kind: AssignmentReferenceKind, id: string) =>
  '/tasks/' + encodeURIComponent(`assign:${kind}:${id}`);

export async function getAssignmentReference(focusId: string): Promise<AssignmentReference | null> {
  const [, kind, id] = /^assign:([A-Z]+):(.+)$/.exec(focusId) ?? [];
  const type = assignmentReferenceTypes.find(candidate => candidate.id === kind);
  if (!type || !id || !ENTITY_ID_PATTERN.test(id)) return null;
  let item = type.read().find(value => value.id === id);
  if (!item) {
    await dataStore.loadReferences(type.collection, [id]);
    item = type.read().find(value => value.id === id);
  }
  return item ? { kind: type.id, id, title: item.title } : null;
}
