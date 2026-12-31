import { addDaysIso } from './dates';
import { leavePeriodError, leaveWindow, type LeavePeriod } from './rosterLeaves';

export type HrLeaveUnit = 'NONE' | 'DAYS' | 'MINUTES';
export type HrApproval = 'MANAGER' | 'HR' | 'BOTH';
export type HrLeaveType = { id: string; label: string; unit: HrLeaveUnit; approval: HrApproval; allowNegative: boolean; dailyMinutes?: number; accrual?: {date:string;amount:number}[] };
export type HrScope = { stationId: string; departmentId: string };
export type HrLeavePolicy = HrScope & {
  version: number;
  periodFrom: string;
  periodTo: string;
  /** Canonical zone observed when the policy was saved; no per-station override. */
  canonicalZone?: string;
  types: HrLeaveType[];
  /** These dates are explicitly configured; no holiday or working day is inferred. */
  holidays: string[];
  workingDays?: number[];
};
export type HrLeaveCharge = HrScope & {
  version: number; typeId: string; label: string; unit: HrLeaveUnit; approval: HrApproval;
  amount: number; periodFrom: string; periodTo: string; allowNegative: boolean;canonicalZone?:string;
};
export type HrApprovalSteps = { manager?: string; hr?: string };
export type HrLedgerKind = 'OPENING' | 'GRANT' | 'ACCRUAL' | 'CARRYOVER' | 'TRANSFER_OUT' | 'TRANSFER_IN' | 'ADJUSTMENT' | 'CONSUME' | 'REVERSE';
export type HrLedgerEntry = { operationId: string; kind: HrLedgerKind; amount: number; actorId: string; at: string; sourceId?: string };
export type HrLedger = { revision: number; balance: number | null; entries: HrLedgerEntry[]; unit: HrLeaveUnit | null };

/** Civil-time units are explicit and remain unchanged once a request is submitted.
 * A day policy never silently converts hours. Minute policies may use an explicitly
 * configured daily amount for whole-day requests. Holidays are policy dates only. */
export function chargeFor(policy: HrLeavePolicy, type: HrLeaveType, period: LeavePeriod): HrLeaveCharge | null {
  if (leavePeriodError(period) || period.from < policy.periodFrom || period.to > policy.periodTo) return null;
  let amount = 0;
  if (type.unit !== 'NONE') {
    if (period.start && period.end) {
      if (type.unit !== 'MINUTES') return null;
      const span = leaveWindow(period);
      amount = span.end - span.start;
    } else {
      const holidays = new Set(policy.holidays);
      for (let day = period.from; day <= period.to; day = addDaysIso(day, 1)) {
        if (holidays.has(day) || (policy.workingDays && !policy.workingDays.includes(new Date(day + 'T00:00:00Z').getUTCDay()))) continue;
        if (type.unit === 'DAYS') amount++;
        else if (type.dailyMinutes) amount += type.dailyMinutes;
        else return null;
      }
    }
  }
  if (!Number.isSafeInteger(amount) || amount < 0) return null;
  return { stationId: policy.stationId, departmentId: policy.departmentId, version: policy.version, typeId: type.id,
    label: type.label, unit: type.unit, approval: type.approval, allowNegative: type.allowNegative, amount,
    periodFrom: policy.periodFrom, periodTo: policy.periodTo, canonicalZone:policy.canonicalZone };
}

export function nextHrApproval(mode: HrApproval, steps?: HrApprovalSteps): 'MANAGER' | 'HR' | null {
  if ((mode === 'MANAGER' || mode === 'BOTH') && !steps?.manager) return 'MANAGER';
  if ((mode === 'HR' || mode === 'BOTH') && !steps?.hr) return 'HR';
  return null;
}

export type HrPersonalBalanceRow={typeId:string;label:string;unit:HrLeaveUnit;available:number|null;used:number|null;pending:number;estimatedAfterPending:number|null};
export type HrPersonalBalance={status:'NO_POLICY'|'NO_ACTIVE_POLICY'|'ACTIVE';periodFrom?:string;periodTo?:string;rows:HrPersonalBalanceRow[]};
export type HrLeavePreview={status:'NO_POLICY'|'NO_ACTIVE_POLICY'|'INVALID_PERIOD'|'OVERLAP'|'NOT_DEDUCTED'|'UNKNOWN_BALANCE'|'INSUFFICIENT'|'NEGATIVE_ALLOWED'|'PENDING_RISK'|'AVAILABLE';
  amount?:number;unit?:HrLeaveUnit;available?:number|null;pending?:number;afterRequest?:number|null;afterPendingAndRequest?:number|null};
