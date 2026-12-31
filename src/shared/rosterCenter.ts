import type { HrApproval,HrApprovalSteps,HrScope } from './hrLeavePolicy';
import type { RosterEntry } from "./roster";
import type { ApprovedLeave } from "./rosterLeaves";
import type { RosterShiftType } from "./rosterPlans";

export type RosterCenterPolicy = {
	mode: "fixed" | "rotational" | "flex" | "assignment";
	workingDays: number[];
	restDays: number[];
	minCoverage: number;
	minCoverageByShift?: Record<string, number>;
	minRestMinutes?: number;
	allowScheduleRequests?: boolean;
	scheduleRequestApproval?: "MANAGER"|"HR"|"BOTH";
	minCoverageBySkill?: { shiftId:string; skill:string; minimum:number }[];
	delegateUserIds: string[];
};
export const DEFAULT_ROSTER_CENTER_POLICY: RosterCenterPolicy = {
	mode: "fixed",
	workingDays: [0, 1, 2, 3, 4],
	restDays: [5, 6],
	minCoverage: 0,
	delegateUserIds: [],
};
export type RosterCenterScope = { stationId: string; departmentId: string };
export type RosterCenterWindow = RosterCenterScope & {
	from: string;
	to: string;
};
export type RosterCenterDraft = RosterCenterWindow & {
	revision: number;
	status: "DRAFT" | "PUBLISHED";
	savedAt?: string;
	savedBy?: string;
	publishedAt?: string;
	publishedBy?: string;
	entries: RosterEntry[];
	eventName?: string;
};
export type RosterCenterConflict = {
	kind: "overlap" | "leave" | "existing-plan" | "invalid-member" | "rest";
	entryId: string;
	otherEntryId?: string;
	message: string;
};
export type RosterSwapStatus =
	"PENDING" | "ACCEPTED" | "DECLINED" | "APPROVED" | "REJECTED" | "WITHDRAWN";
export type RosterSwapSnapshot = {
	date: string;
	label: string;
	start: string;
	end: string;
	userName: string;
};
export type RosterSwapRequest = RosterCenterScope & {
	id: string;
	revision: number;
	status: RosterSwapStatus;
	sourceEntryId: string;
	sourceShift?: RosterSwapSnapshot;
	targetShift?: RosterSwapSnapshot;
	sourceUserId: string;
	sourceName: string;
	targetUserId: string;
	targetEntryId?: string;
	targetDate?: string;
	sourceVersion?: number;
	targetVersion?: number;
	targetName: string;
	date: string;
	note?: string;
	createdAt: string;
	decidedAt?: string;
	decidedBy?: string;
};
export type RosterCenterMember = { id: string; name: string };
export type RosterSwapResponse = {
	rows: RosterSwapRequest[];
	eligibleTargets: RosterCenterMember[];
	ownEntries: RosterEntry[];
	eligibleTargetEntries: RosterEntry[];
};
export type RosterCenterCoverageDay = {
	date: string;
	planned: number;
	available: number;
	minimum: number;
};
export type RosterSkillCoverage={skill:string;minimum:number;confirmed:number;possible:number;status:"met"|"gap"|"unknown"};
export type RosterCenterCoveragePeriod = RosterCenterCoverageDay & {
	shiftId: string;
	skills?: RosterSkillCoverage[];
	label: string;
	start: string;
	end: string;
};
export type RosterCenterCoverage = {
	coverage: RosterCenterCoverageDay[];
	periodCoverage: RosterCenterCoveragePeriod[];
};
export type RosterCenterResponse = RosterCenterCoverage & {
	policy: RosterCenterPolicy;
	entries: RosterEntry[];
	approvedLeaves: ApprovedLeave[];
	/** Published coverage is authoritative. This optional projection assumes a valid saved draft is fully published. */
	forecast: RosterCenterCoverage | null;
	conflicts: RosterCenterConflict[];
	draft: RosterCenterDraft | null;
	swaps: RosterSwapRequest[];
	members: RosterCenterMember[];
	report: {
		plannedHours: number;
		actualHours: null;
		achievementCount: number | null;
	};
	shiftTypes: RosterShiftType[];
	canManagePolicy: boolean;
	canReadAchievements: boolean;
};
export type RosterCenterPolicyWrite = RosterCenterScope & {
	policy: RosterCenterPolicy;
};
export type RosterCenterDraftWrite = RosterCenterWindow & {
	revision: number;
	entries: RosterEntry[];
	eventName?: string;
};
export type RosterCenterPublish = RosterCenterWindow & { revision: number };

export type RosterAdjustment=HrScope&{id:string;userId:string;userName:string;shiftId:string;shiftVersion:number;date:string;
 originalStart:string;originalEnd:string;start:string;end:string;status:'PENDING'|'APPROVED_FOR_REVIEW'|'REJECTED'|'WITHDRAWN';
 approval:HrApproval;steps?:HrApprovalSteps;revision:number;createdAt:string};
export type RosterAdjustmentSummary=Omit<RosterAdjustment,'steps'|'shiftVersion'|'shiftId'|'approval'>&{nextApproval:'MANAGER'|'HR'|null};
