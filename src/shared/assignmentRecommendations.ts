import { addDaysIso } from './dates';
import { STEP_TYPE_FIT } from './productionCards';
import { onDutyAt, rosterHours, type RosterEntry } from './roster';
import { stationWall } from './stationTime';
import type { TemplateStep } from './workflowTemplates';
import { mayReadWorkflowTrack, type WorkflowTrack } from './workflowTracks';
import type { User } from '../types';

export type RecommendationCandidate = Pick<User, 'id' | 'role' | 'stationId' | 'departmentId' | 'isActive' | 'deletedAt' | 'workflowRoles' | 'workflowDelegations'> & {
  name: string;
  effectiveRole?: string;
  canManage?: boolean;
};
type Duty = 'on' | 'off' | 'unknown';
type Match = 'person' | 'role' | 'department' | 'station' | 'speciality';

type Input = {
  stations: ReadonlySet<string>;
  stationId?: string;
  track: WorkflowTrack;
  canReceive: (candidate: RecommendationCandidate) => boolean;
  singleDepartmentStation: (departmentId: string) => string | undefined;
  /** Rows already visible to this viewer, selected for the appointment date and preceding day. */
  roster: readonly RosterEntry[];
  zone?: string;
  now: number;
  at: number;
};

export type AssignmentRecommendation = {
  id: string;
  name: string;
  stationId: string;
  duty: Duty;
  match: Match;
};

function matchStep(step: TemplateStep, candidate: RecommendationCandidate): Match | undefined {
  const fit = Object.hasOwn(STEP_TYPE_FIT, step.type) ? STEP_TYPE_FIT[step.type] : undefined;
  const role = candidate.effectiveRole ?? candidate.role;
  const specialty = fit && (fit.roles.includes(role) || fit.departments.includes(candidate.departmentId ?? '') ||
    (step.type === 'approve' && candidate.canManage));
  if (fit && !specialty) return;
  const { rule } = step;
  switch (rule.kind) {
    case 'PERSON': return candidate.id === rule.userId ? 'person' : undefined;
    case 'ROLE': return role === rule.role ? 'role' : undefined;
    case 'DEPARTMENT': return candidate.departmentId === rule.departmentId ? 'department' : undefined;
    case 'STATION': return candidate.stationId === rule.stationId ? 'station' : undefined;
    case 'ASK': return specialty ? 'speciality' : undefined;
  }
}

/** Score published-template matches for display only, from an already permitted picker projection. */
export function recommendAssignment(step: TemplateStep, candidates: readonly RecommendationCandidate[], input: Input): AssignmentRecommendation[] {
  if (!Number.isFinite(input.now) || !Number.isFinite(input.at)) return [];
  const day = input.zone ? stationWall(input.at, input.zone).date : undefined;
  const previous = day && addDaysIso(day, -1);
  const visibleRoster = new Map<string, RosterEntry[]>();
  if (day) for (const row of input.roster) {
    if (row.deletedAt || (row.date !== day && row.date !== previous) || !rosterHours(row)) continue;
    const rows = visibleRoster.get(row.userId) ?? [];
    rows.push(row);
    visibleRoster.set(row.userId, rows);
  }
  const current = new Date(input.now);
  const appointment = new Date(Math.max(input.now, input.at));
  const dutyOrder: Record<Duty, number> = { on: 0, unknown: 1, off: 2 };
  return candidates.flatMap((person): AssignmentRecommendation[] => {
    const { stationId } = person;
    if (!person.isActive || person.deletedAt || !stationId || !input.stations.has(stationId) ||
      (input.stationId && stationId !== input.stationId) || !input.canReceive(person) ||
      !mayReadWorkflowTrack(person, input.track, current) || !mayReadWorkflowTrack(person, input.track, appointment)) return [];
    const match = matchStep(step, person);
    if (!match) return [];
    const scoped = (visibleRoster.get(person.id) ?? []).filter(row => row.departmentId === person.departmentId &&
      (row.stationId ?? input.singleDepartmentStation(row.departmentId)) === stationId);
    const duty = input.zone && scoped.length ? onDutyAt(scoped, input.at, person.departmentId, input.zone).length ? 'on' : 'off' : 'unknown';
    return [{ id: person.id, name: person.name, stationId, match, duty }];
  }).sort((a, b) => dutyOrder[a.duty] - dutyOrder[b.duty] || a.name.localeCompare(b.name, 'ar') || a.id.localeCompare(b.id));
}
