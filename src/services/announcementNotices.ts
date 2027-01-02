import { useSyncExternalStore } from 'react';
import { announcementExpired, announcementNeedsAcknowledgment, type AnnouncementRecord } from '../shared/announcements';
import { dataStore } from './dataStore';

type State = 'expired' | 'pending' | 'acknowledged' | 'archived';
const empty = new Map<string, State>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
let current: { scope: string; states: Map<string, State> } | undefined;

/** Project only the recipient flags from the shell's existing refresh. No second
 * poll, message bodies, audience lists or persisted cross-account cache. */
export function shareAnnouncementStates(userId: string, rows: AnnouncementRecord[]) {
  const scope = dataStore.workspaceEntryScope(userId);
  if (!scope) return;
  const states = new Map<string, State>();
  for (const row of rows) {
    if (!row.isRecipient) continue;
    const state = row.archivedAt ? 'archived' : announcementExpired(row) ? 'expired'
      : row.acknowledgedAt ? 'acknowledged' : announcementNeedsAcknowledgment(row, userId) ? 'pending' : null;
    if (state) states.set('/announcements/' + encodeURIComponent(row.id), state);
  }
  const snapshot = current = { scope, states };
  listeners.forEach(listener => listener());
  return () => {
    if (current !== snapshot) return;
    current = undefined;
    listeners.forEach(listener => listener());
  };
}

export function useAnnouncementStates(userId: string) {
  const scope = dataStore.workspaceEntryScope(userId);
  return useSyncExternalStore(subscribe, () => current?.scope === scope ? current.states : empty);
}
