import { ENTITY_ID_PATTERN, type CollectionName } from '../shared/collections';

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

export const workspaceRecordsStorageKey = (database: string, account: string) =>
  'madar-workspace-records:v1:' + JSON.stringify([database, account]);

export function readWorkspaceRecords(key: string): WorkspaceRecord[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (!Array.isArray(raw)) return [];
    const known = new Set<string>();
    return raw.slice(0, MAX_WORKSPACE_RECORDS).filter((record): record is WorkspaceRecord => {
      if (!isWorkspaceRecord(record) || known.has(workspaceRecordKey(record))) return false;
      known.add(workspaceRecordKey(record));
      return true;
    }).map(({ kind, id }) => ({ kind, id }));
  } catch { return []; }
}
