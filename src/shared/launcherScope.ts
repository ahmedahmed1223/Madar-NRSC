import { toLocalInputValue } from './dates';

export interface LauncherScope {
  station?: string;
  owner?: string;
  date?: string;
}

export const defaultLauncherFilters = { station: '', owner: '', from: '', to: '' };
export function matchesLauncherScope(scope: LauncherScope | undefined, filters: typeof defaultLauncherFilters) {
  return (!filters.station || scope?.station === filters.station)
    && (!filters.owner || scope?.owner === filters.owner)
    && (!filters.from || (!!scope?.date && scope.date >= filters.from))
    && (!filters.to || (!!scope?.date && scope.date <= filters.to));
}

/** Derive facets only from the authorized record already shown in the launcher. */
export function launcherScope(record: object): LauncherScope {
  const fields = record as Record<string, unknown>;
  const value = (...keys: string[]) => {
    for (const key of keys) if (typeof fields[key] === 'string' && fields[key]) return fields[key] as string;
  };
  const time = value('eventDate', 'broadcastDate', 'date', 'updatedAt', 'createdAt');
  return {
    station: value('stationId'),
    owner: value('editorName', 'authorName', 'producerName', 'ownerName', 'assignee', 'uploadedByName'),
    date: time && (/^\d{4}-\d{2}-\d{2}$/.test(time) ? time : toLocalInputValue(time).slice(0, 10)),
  };
}
