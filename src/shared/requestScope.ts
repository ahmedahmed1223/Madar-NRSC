import type { DeptRequest } from "./production";
import type { User } from "../types";
import { departmentIdOf } from "./departments";
export function requestDestinationStation(
	request: Pick<DeptRequest, "stationId" | "requesterId">,
	requester?: Pick<User, "stationId">,
): string | undefined {
	return request.stationId || requester?.stationId;
}
export function mayReadDepartmentRequest(
	request: DeptRequest,
	actor: Pick<User, "id" | "departmentId" | "department">,
	canManage: boolean,
	stations: ReadonlySet<string>,
	destinationStation?: string,
): boolean {
	if (request.requesterId === actor.id) return true;
	if (destinationStation && !stations.has(destinationStation)) return false;
	if (canManage) return true;
	if (departmentIdOf(actor) !== request.departmentId) return false;
	return (
		!request.addressedToId ||
		request.addressedToId === actor.id ||
		request.assigneeId === actor.id
	);
}
export function mayHandleDepartmentRequest(
	request: DeptRequest,
	actor: Pick<User, "id" | "departmentId" | "department">,
	canManage: boolean,
	stations: ReadonlySet<string>,
	destinationStation?: string,
): boolean {
	if (destinationStation && !stations.has(destinationStation)) return false;
	if (canManage) return true;
	return (
		departmentIdOf(actor) === request.departmentId &&
		(!request.addressedToId || request.addressedToId === actor.id) &&
		(!request.assigneeId ||
			request.assigneeId === actor.id ||
			request.status === "OPEN")
	);
}
