import type { DeptRequest } from "./production";
import type { User } from "../types";
import { allDepartments, departmentIdOf, departmentMemberStation, type Department } from "./departments";

type RequestActor = Pick<User, "id" | "departmentId" | "department" | "stationId">;

/** Cooperation permits sending a request, not claiming another station's shared queue. */
function belongsToExecutionDesk(
	request: DeptRequest,
	actor: RequestActor,
	departments: readonly Department[] = allDepartments(),
): boolean {
	if (departmentIdOf(actor, departments) !== request.departmentId) return false;
	// Older requests have no execution station. Their requester's station is only a scope check.
	if (!request.stationId) return true;
	if (actor.stationId) return actor.stationId === request.stationId;
	const desk = departments.find(d => d.id === request.departmentId);
	const inherited = desk && departmentMemberStation(undefined, desk, departments);
	if (inherited) return inherited === request.stationId;
	// An unplaced legacy employee keeps explicitly assigned work, never a whole station queue.
	return request.addressedToId === actor.id || request.assigneeId === actor.id;
}
export function requestDestinationStation(
	request: Pick<DeptRequest, "stationId" | "requesterId">,
	requester?: Pick<User, "stationId">,
): string | undefined {
	return request.stationId || requester?.stationId;
}
export function mayReadDepartmentRequest(
	request: DeptRequest,
	actor: RequestActor,
	canManage: boolean,
	stations: ReadonlySet<string>,
	destinationStation?: string,
	departments?: readonly Department[],
): boolean {
	if (request.requesterId === actor.id) return true;
	const stationId = request.stationId || destinationStation;
	if (stationId && !stations.has(stationId)) return false;
	if (canManage) return true;
	if (!belongsToExecutionDesk(request, actor, departments)) return false;
	return (
		!request.addressedToId ||
		request.addressedToId === actor.id ||
		request.assigneeId === actor.id
	);
}
export function mayHandleDepartmentRequest(
	request: DeptRequest,
	actor: RequestActor,
	canManage: boolean,
	stations: ReadonlySet<string>,
	destinationStation?: string,
	departments?: readonly Department[],
): boolean {
	const stationId = request.stationId || destinationStation;
	if (stationId && !stations.has(stationId)) return false;
	if (canManage) return true;
	return (
		belongsToExecutionDesk(request, actor, departments) &&
		(!request.addressedToId || request.addressedToId === actor.id) &&
		(!request.assigneeId ||
			request.assigneeId === actor.id ||
			request.status === "OPEN")
	);
}
