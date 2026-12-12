import { useState } from 'react';
import { cleanLayout, defaultLayout, workspaceLayoutKey, type WorkspaceLayoutPreferences } from '../services/workspaceLayoutPreferences';
import type { WorkspaceRecord } from '../services/workspaceRecords';

function read(key: string | null): WorkspaceLayoutPreferences {
  try {
    return (key && JSON.parse(localStorage.getItem(key) || '{}')) || defaultLayout;
  } catch { return defaultLayout; }
}

export function useWorkspaceLayout(user: string, database: string | null, records: readonly WorkspaceRecord[]) {
  const key = database ? workspaceLayoutKey(database, user) : null;
  const [state, setState] = useState(() => ({ key, layout: read(key), temporary: !key }));
  if (state.key !== key) setState({ key, layout: read(key), temporary: !key });
  const layout = cleanLayout(state.layout, records);
  const update = (patch: Partial<WorkspaceLayoutPreferences>) => {
    const next = cleanLayout({ ...layout, ...patch }, records);
    let temporary = !key;
    try {
      if (key) localStorage.setItem(key, JSON.stringify(next));
    } catch { temporary = true; }
    setState({ key, layout: next, temporary });
  };
  return { layout, update, temporary: state.temporary };
}
