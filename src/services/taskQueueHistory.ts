import { ENTITY_ID_PATTERN } from '../shared/collections';
import { writeBrowserHistory } from './browserHistory';

const positionKey = 'nrcsTaskQueuePosition';
const maxOffset = 2048;
type QueuePosition = { scope: string; id: string; offset: number };

function queueRow(id: string) {
  const scroller = document.getElementById('app-main')?.parentElement;
  const row = scroller?.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(id)}"]`);
  return scroller && row ? { scroller, row } : null;
}

export function rememberTaskQueuePosition(scope: string, id: string) {
  if (window.location.pathname !== '/tasks' || !ENTITY_ID_PATTERN.test(id)) return;
  const target = queueRow(id);
  if (!target) return;
  const offset = Math.round(target.row.getBoundingClientRect().top - target.scroller.getBoundingClientRect().top);
  if (Math.abs(offset) <= maxOffset) writeBrowserHistory('replace', { ...window.history.state, [positionKey]: { scope, id, offset } });
}

export function readTaskQueuePosition(scope: string): QueuePosition | null {
  if (window.location.pathname !== '/tasks') return null;
  const position = window.history.state?.[positionKey];
  if (position?.scope !== scope || typeof position.id !== 'string' || !ENTITY_ID_PATTERN.test(position.id) ||
      !Number.isInteger(position.offset) || Math.abs(position.offset) > maxOffset) return null;
  return position;
}

export function consumeTaskQueuePosition(position: QueuePosition, restore: boolean) {
  const current = readTaskQueuePosition(position.scope);
  if (!current || current.id !== position.id || current.offset !== position.offset) return;
  const state = { ...window.history.state };
  delete state[positionKey];
  writeBrowserHistory('replace', state);
  const target = restore && queueRow(position.id);
  if (!target) return;
  const { row, scroller } = target;
  row.focus({ preventScroll: true });
  scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - position.offset;
}
