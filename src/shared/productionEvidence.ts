import { stationWall } from './stationTime';
import { normalizeTaskStatus } from './taskWorkflow';

export type ProductionEvidence = {
  turnaroundMinutes?: number; queueMinutes?: number; reviewMinutes?: number; blockedMinutes?: number;
  reworks?: number; firstReview?: boolean; late?: boolean; plannedMinutes?: number; actualMinutes?: number;
};
type TaskEvidenceInput = {
  status?: string; dueDate?: string; completedAt?: string; estimateMinutes?: number;
  execution?: {activeSeconds?: number; endedAt?: string};
  statusHistory?: {status?: string; at?: string; event?: string}[];
};
const minutes = (ms: number) => Math.round(ms / 60000);
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const timestamp = (value?: string) => typeof value === 'string' ? Date.parse(value) : NaN;

/** Source-stamped closure and complete recorded history only. Missing/truncated records are unknown, never zero. */
export function taskProductionEvidence(task: TaskEvidenceInput, zone: string): ProductionEvidence {
  const result: ProductionEvidence = {};
  if (!['DONE', 'COMPLETED'].includes(task.status ?? '')) return result;
  const doneAt = timestamp(task.completedAt);
  if (!Number.isFinite(doneAt)) return result;
  if (task.dueDate && Number.isFinite(timestamp(task.dueDate))) {
    result.late = /^\d{4}-\d{2}-\d{2}$/.test(task.dueDate)
      ? stationWall(doneAt, zone).date > task.dueDate
      : doneAt > timestamp(task.dueDate);
  }
  if (finite(task.estimateMinutes) && task.estimateMinutes > 0 && finite(task.execution?.activeSeconds) &&
    Number.isFinite(timestamp(task.execution?.endedAt))) {
    result.plannedMinutes = task.estimateMinutes;
    result.actualMinutes = Math.round(task.execution.activeSeconds! / 60);
  }
  const history = task.statusHistory;
  if (!Array.isArray(history) || !history.length || history.length > 100 || history[0]?.event !== 'created' ||
    !['approved', 'completed'].includes(history.at(-1)?.event ?? '') || normalizeTaskStatus(history.at(-1)?.status) !== 'COMPLETED') return result;
  const times = history.map(entry => timestamp(entry.at));
  if (times.some((time, i) => !Number.isFinite(time) || (i > 0 && time < times[i-1])) || Math.abs(times.at(-1)! - doneAt) > 1000) return result;
  const allowed = new Set(['TODO', 'IN_PROGRESS', 'IN_REVIEW', 'BLOCKED', 'COMPLETED', 'CANCELLED', 'DONE']);
  if (history.some(entry => !allowed.has(entry.status ?? ''))) return result;
  let queue = 0, review = 0, blocked = 0;
  for (let i=0; i<history.length-1; i++) {
    const duration = times[i+1] - times[i];
    if (history[i].status === 'TODO') queue += duration;
    if (history[i].status === 'IN_REVIEW') review += duration;
    if (history[i].status === 'BLOCKED') blocked += duration;
  }
  result.turnaroundMinutes = minutes(doneAt - times[0]);
  result.queueMinutes = minutes(queue);
  result.reviewMinutes = minutes(review);
  result.blockedMinutes = minutes(blocked);
  result.reworks = history.filter(entry => entry.event === 'returned').length;
  if (history.at(-1)?.event === 'approved' && history.some(entry => entry.event === 'submitted'))
    result.firstReview = result.reworks === 0 && history.filter(entry => entry.event === 'submitted').length === 1 &&
      !history.some(entry => entry.event === 'reopened');
  return result;
}
function distribution(numbers: number[]) {
  numbers.sort((a,b) => a-b);
  const count = numbers.length;
  return { count, median: count ? count%2 ? numbers[Math.floor(count/2)] : (numbers[count/2-1]+numbers[count/2])/2 : null,
    p95: count ? numbers[Math.ceil(count*.95)-1] : null };
}
export function summarizeProductionEvidence(rows: ProductionEvidence[]) {
  const values = (key: keyof ProductionEvidence) => rows.map(row => row[key]).filter(finite);
  const deadline = rows.filter(row => row.late !== undefined);
  const review = rows.filter(row => row.firstReview !== undefined);
  const paired = rows.filter(row => row.plannedMinutes !== undefined && row.actualMinutes !== undefined);
  return {records: rows.length,
    turnaround: distribution(values('turnaroundMinutes')), queue: distribution(values('queueMinutes')),
    review: distribution(values('reviewMinutes')), blocked: distribution(values('blockedMinutes')),
    rework: {known: values('reworks').length, count: values('reworks').reduce((a,b)=>a+b,0)},
    firstReview: {eligible: review.length, accepted: review.filter(row=>row.firstReview).length},
    deadlines:{known:deadline.length, late:deadline.filter(row=>row.late).length},
    effort:{paired:paired.length, planned:paired.reduce((n,row)=>n+row.plannedMinutes!,0), actual:paired.reduce((n,row)=>n+row.actualMinutes!,0)}};
}

type Owner = {id:string;name:string;role?:string};
export type ProductionInsight = {
  key: string; owner?:Owner; deadline?:string; createdAt?:string; blocked?:boolean;
  blockerOwner?:Owner; blockerReviewAt?:string; dependencies?:{id:string;title:string;status?:string}[];
  deliverables?:number; template?:string; demand?:{known:number; unknown:number; minutes:number}; milestones?:{title:string;status?:string;deadline?:string;owner?:Owner;optional:boolean}[];
  milestonesPartial?:boolean; evidence?:ProductionEvidence;
  asRun?:{planned:number;recorded:number;source:'archived-rundown'};
};
export type ProductionFocusInsights = {items:ProductionInsight[];complete:boolean};
