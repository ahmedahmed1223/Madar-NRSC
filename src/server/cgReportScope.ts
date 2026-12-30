import type { AuthContext } from './auth';
import type { EffectiveOversight } from '../shared/managementReports';
import type { CgHistoryStamp } from '../shared/cgHistory';

/** Authorize historical identity separately from the station which received the command. */
export function cgActorVisibility(auth: AuthContext, stations: ReadonlySet<string>, stationCount: number,
  oversight: EffectiveOversight | null | undefined, userId: string, stamp: Pick<CgHistoryStamp,'actorStationId'|'actorDepartmentId'>) {
  const own = userId === auth.user.id;
  const inScope = stamp.actorStationId ? stations.has(stamp.actorStationId) &&
    (!oversight || oversight.allows(stamp.actorStationId, stamp.actorDepartmentId)) :
    !oversight && stations.size === stationCount;
  const identified = own || (inScope && auth.can('audit.view_all') && auth.can('users.view'));
  return { identified, affiliation: identified && inScope };
}
