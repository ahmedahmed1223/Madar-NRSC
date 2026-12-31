import { nextHrApproval } from './hrLeavePolicy';
import { leaveTypes, type LeaveRequest } from './rosterLeaves';

/** Projection used both in HR inbox and in HR decision response. It intentionally
 * excludes reason, cancellation reason, private notes and delegate details. */
export function hrLeaveSummary(row: LeaveRequest) {
  const pendingCancel = row.cancellation?.status === 'PENDING';
  const next = row.hrPolicy && (row.status === 'PENDING' || pendingCancel)
    ? nextHrApproval(row.hrPolicy.approval,pendingCancel ? row.cancellation?.hrApprovals : row.hrApprovals) : null;
  const label = row.hrPolicy?.label || (Object.hasOwn(leaveTypes,row.type) ? leaveTypes[row.type as keyof typeof leaveTypes] : row.type);
  return { id:row.id,userId:row.userId,userName:row.userName,stationId:row.stationId,departmentId:row.departmentId,
    typeLabel:label,from:row.from,to:row.to,start:row.start,end:row.end,status:row.status,createdAt:row.createdAt,
    cancellation:row.cancellation?.status, nextApproval:next, impactRevision:row.impactRevision,
    coverage:row.affectedShifts?.map(({id,date,label,start,end,beforeCoverage,remainingCoverage,minimumCoverage})=>
      ({id,date,label,start,end,beforeCoverage,remainingCoverage,minimumCoverage})), amount:row.hrPolicy?.amount??null, unit:row.hrPolicy?.unit??null };
}
