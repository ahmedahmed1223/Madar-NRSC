import { addDaysIso } from './dates';
import type { HrLeaveCharge, HrApprovalSteps } from './hrLeavePolicy';
import { stationWall } from './stationTime';
import { rosterClockMinutes, rosterDay, rosterHours, type RosterEntry } from './roster';

export const leaveTypes = { ANNUAL: 'سنوية', SICK: 'مرضية', PERSONAL: 'شخصية', EMERGENCY: 'طارئة', OTHER: 'أخرى' } as const;
export type LeaveType = string;
export type LeaveStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'CANCELLED';
export const leaveStatuses: Record<LeaveStatus, string> = { PENDING: 'بانتظار المراجعة', APPROVED: 'معتمدة', REJECTED: 'مرفوضة', WITHDRAWN: 'مسحوبة', CANCELLED: 'ملغاة' };
export type LeaveOffer = {
  id: string; leaveId: string; leaveStatus: LeaveStatus; shiftId: string;
  date: string; label: string; start: string; end: string;
  userId: string; userName: string; createdAt: string; respondedAt?: string;
  status: 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'CANCELLED';
};
export type LeaveCancellation = {
  status: 'PENDING' | 'APPROVED' | 'REJECTED'; requestedAt: string; reason?: string;
  decidedAt?: string; decidedBy?: string; decisionNote?: string; hrApprovals?: HrApprovalSteps;
};
export type LeavePeriod = { from: string; to: string; start?: string; end?: string };
export type ApprovedLeave = LeavePeriod & { userId: string };
export function leaveActiveAt(period: LeavePeriod, now: number, zone?: string) {
  const wall = stationWall(now, zone);
  const minute = wallMinute(wall.date, wall.clock.slice(0,5));
  const window = leaveWindow(period);
  return window.start <= minute && minute < window.end;
}
export type LeaveRequest = LeavePeriod & {
  id: string; userId: string; userName: string; departmentId: string; stationId?: string;
  type: LeaveType; reason?: string; status: LeaveStatus; createdAt: string; hrPolicy?: HrLeaveCharge; hrApprovals?: HrApprovalSteps;
  decidedAt?: string; decidedBy?: string; decisionNote?: string;
  cancellation?: LeaveCancellation; offers?: LeaveOffer[]; impactRevision?: string;
  affectedShifts?: Array<{ id: string; date: string; label: string; start: string; end: string;
    beforeCoverage?: number; minimumCoverage?: number; remainingCoverage?: number; alternatives?: Array<{ id: string; name: string }> }>;
};
export const leavePeriodError = (period: LeavePeriod): string | null => {
  if (!rosterDay(period.from) || !rosterDay(period.to) || period.from > period.to || period.to > addDaysIso(period.from, 30))
    return 'اختر فترة صالحة لا تتجاوز 31 يومًا.';
  const partial = period.start != null || period.end != null;
  if (partial) {
    const start = rosterClockMinutes(period.start);
    const end = rosterClockMinutes(period.end);
    if (start === null || end === null ||
      !(period.from === period.to ? start < end : period.to === addDaysIso(period.from, 1) && end < start))
      return 'حدّد وقتين في يوم واحد أو وقتَي وردية ليلية تنتهي في اليوم التالي.';
  }
  return null;
};
function wallMinute(date: string, clock = '00:00') {
  return Date.parse(date + 'T' + clock + ':00Z') / 60000;
}
export function leaveWindow(period: LeavePeriod) {
  return { start: wallMinute(period.from, period.start), end: wallMinute(period.end ? period.to : addDaysIso(period.to, 1), period.end) };
}
export function leaveOverlaps(a: LeavePeriod, b: LeavePeriod) {
  const x = leaveWindow(a), y = leaveWindow(b);
  return x.start < y.end && y.start < x.end;
}
/** Civil-time comparison in the station's calendar; a night shift ends the next date. */
export function leaveOverlapsShift(leave: LeavePeriod, shift: Pick<RosterEntry, 'date' | 'shift' | 'startTime' | 'endTime' | 'shiftLabel'>) {
  const hours = rosterHours(shift);
  if (!hours) return false;
  const start = wallMinute(shift.date, hours.start);
  const end = wallMinute(hours.end < hours.start ? addDaysIso(shift.date, 1) : shift.date, hours.end);
  const window = leaveWindow(leave);
  return start < window.end && window.start < end;
}
