import { ENTITY_ID_PATTERN } from '../shared/collections';
import { apiService } from './api';
import { dataStore } from './dataStore';
import { apiFetch } from './http';
import type { ProgrammeTaskDraft } from '../server/programmeStudioDrafts';

export const assignmentReferenceTypes = [
  { id: 'NEWS', label: 'خبر', collection: 'news', read: () => apiService.getNews() },
  { id: 'BULLETIN', label: 'نشرة إخبارية', collection: 'bulletins', read: () => apiService.getBulletins() },
  { id: 'PROGRAM', label: 'برنامج', collection: 'programs', read: () => apiService.getPrograms().map(program => ({ id: program.id, title: program.name })) },
  { id: 'EPISODE', label: 'حلقة', collection: 'episodes', read: () => apiService.getEpisodes() },
] as const;

export type AssignmentReferenceKind = (typeof assignmentReferenceTypes)[number]['id'];
export type AssignmentReference = { kind: AssignmentReferenceKind; id: string; title: string;
  proposal?: Pick<ProgrammeTaskDraft, 'id' | 'title' | 'detail'> };

export const assignmentWizardPath = (kind: AssignmentReferenceKind, id: string, proposalId?: string) =>
  '/tasks/' + encodeURIComponent(`assign:${kind}:${id}${proposalId ? `:proposal:${proposalId}` : ''}`);

export async function getAssignmentReference(focusId: string, userId: string): Promise<AssignmentReference | null> {
  const [, kind, target] = /^assign:([A-Z]+):(.+)$/.exec(focusId) ?? [];
  const proposalTarget = kind === 'EPISODE' ? /^(.+):proposal:(psd_[a-f0-9]{64})$/.exec(target ?? '') : null;
  const id = proposalTarget?.[1] ?? target;
  const type = assignmentReferenceTypes.find(candidate => candidate.id === kind);
  if (!type || !id || !ENTITY_ID_PATTERN.test(id)) return null;
  let item = type.read().find(value => value.id === id);
  if (!item) {
    await dataStore.loadReferences(type.collection, [id]);
    item = type.read().find(value => value.id === id);
  }
  if (!item) return null;
  const reference = { kind: type.id, id, title: item.title };
  if (!proposalTarget) return reference;
  const workspace = dataStore.workspaceEntryScope(userId);
  if (!workspace) return null;
  const { data } = await apiFetch<{ data: { episodeVersion: number; drafts: ProgrammeTaskDraft[] } }>(
    `/api/v1/programme-studio/${encodeURIComponent(id)}/drafts`, { cache: 'no-store' });
  if (dataStore.workspaceEntryScope(userId) !== workspace) return null;
  const draft = data.drafts.find(row => row.id === proposalTarget[2] && row.episodeId === id &&
    row.ownerId === userId && row.episodeVersion === data.episodeVersion && row.status === 'DRAFT');
  return draft ? { ...reference, proposal: { id: draft.id, title: draft.title, detail: draft.detail } } : null;
}
