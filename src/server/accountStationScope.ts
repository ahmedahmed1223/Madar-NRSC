import { taskAssigneeId } from '../shared/assignedWork';
import type { CollectionName } from '../shared/collections';
import { hasStationScopeRestriction, stationGroupsOf, stationScope, stationsOf } from '../shared/stations';
import type { SystemSettings, User } from '../types';

type Lookup = (collection: CollectionName, id: string) => any;

export function stationInAccountScope(user: User, stationId: unknown, settings?: SystemSettings): boolean {
  return !hasStationScopeRestriction(user) ||
    typeof stationId === 'string' && stationScope(stationsOf(settings), user, stationGroupsOf(settings)).has(stationId);
}

export const cardAccountScopeKey = (card: any): string => JSON.stringify([
  card?.ownerId, card?.ownerStationId, Array.isArray(card?.steps)
    ? card.steps.map((step: any) => [step?.stationId, step?.assigneeId, step?.reviewerId]) : [],
]);

/** An assignment card is one record. Do not expose a mixed-station card as though only its in-scope steps existed. */
export function cardInAccountScope(user: User, card: any, lookup?: Lookup, creating = false): boolean {
  if (!hasStationScopeRestriction(user) || !card) return true;
  const settings = lookup?.('settings', 'singleton');
  const owner = card.ownerId ? lookup?.('users', card.ownerId) : undefined;
  const ownerStation = creating ? owner?.stationId ?? (!card.ownerId ? user.stationId : undefined)
    : card.ownerStationId ?? owner?.stationId;
  const permitted = (station: unknown) => stationInAccountScope(user, station, settings);
  const personPermitted = (id: string) => permitted(id === user.id ? user.stationId : lookup?.('users', id)?.stationId);
  return permitted(ownerStation) &&
    (!card.ownerId || personPermitted(card.ownerId)) &&
    (!Array.isArray(card.steps) || card.steps.every(step =>
      (!step?.stationId || permitted(step.stationId)) &&
      (!step?.assigneeId || personPermitted(step.assigneeId)) &&
      (!step?.reviewerId || personPermitted(step.reviewerId))));
}

export function taskInAccountScope(user: User, task: any, lookup?: Lookup): boolean {
  if (!hasStationScopeRestriction(user) || !task) return true;
  const settings = lookup?.('settings', 'singleton');
  const assignee = taskAssigneeId(task);
  return stationInAccountScope(user, task.stationId, settings) &&
    (!assignee || stationInAccountScope(user, assignee === user.id ? user.stationId : lookup?.('users', assignee)?.stationId, settings));
}
