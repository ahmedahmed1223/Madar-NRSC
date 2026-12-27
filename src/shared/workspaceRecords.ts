import { ENTITY_ID_PATTERN, type CollectionName } from './collections';

export const workspaceRecordKinds = {
  news: { collection: 'news', list: 'news' },
  task: { collection: 'tasks', list: 'tasks' },
  story: { collection: 'stories', list: 'stories' },
  program: { collection: 'programs', list: 'programs' },
  episode: { collection: 'episodes', list: 'episodes' },
  bulletin: { collection: 'bulletins', list: 'bulletins' },
  card: { collection: 'productionCards', list: 'cards' },
} as const satisfies Record<string, { collection: CollectionName; list: string }>;

export type WorkspaceRecord = { kind: keyof typeof workspaceRecordKinds; id: string };

export function workspaceRecordPath({ kind, id }: WorkspaceRecord) {
  return '/' + workspaceRecordKinds[kind].list + '/' + encodeURIComponent(id);
}
export const MAX_WORKSPACE_RECORDS = 12;

export const workspaceRecordKey = ({ kind, id }: WorkspaceRecord) => `${kind}:${id}`;

export function isWorkspaceRecord(ref: unknown): ref is WorkspaceRecord {
  if (!ref || typeof ref !== 'object') return false;
  const { kind, id } = ref as Partial<WorkspaceRecord>;
  return typeof kind === 'string' && Object.hasOwn(workspaceRecordKinds, kind) && typeof id === 'string' &&
    ENTITY_ID_PATTERN.test(id) && id !== '.' && id !== '..' && id !== 'new' &&
    !id.startsWith('assign:') && !id.startsWith('draft-') && !id.startsWith('create-focus:');
}
