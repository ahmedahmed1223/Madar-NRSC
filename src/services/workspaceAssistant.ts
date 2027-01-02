import type { answerMadarAssistant } from "../server/assistantRead";
import { ApiError, apiFetch } from "./http";
import { authClient } from "./authClient";
import { dataStore, type DataStoreEvent } from "./dataStore";

const endpoint = "/api/v1/workspace-assistant";
type AssistantScope = { userId: string; dbId: string };

export function currentWorkspaceAssistantScope(): AssistantScope | undefined {
	const userId = authClient.getSession()?.user.id;
	const dbId = userId && dataStore.workspaceDatabase(userId);
	return userId && dbId && dataStore.syncState().browserOnline
		? { userId, dbId }
		: undefined;
}

export function observeWorkspaceAssistantInvalidation(
	subscribe: (listener: (event: DataStoreEvent) => void) => () => void,
	invalidate: () => void,
	onlyStaticGuide?: () => boolean,
) {
	return subscribe((event) => {
		if (
			(event.type === "server-revision" && !(event.sameAccess && onlyStaticGuide?.())) ||
			event.type === "storage-warning" ||
			(event.type === "sync-status" &&
				(!event.online || event.browserOnline === false))
		)
			invalidate();
	});
}

export type WorkspaceAnswer = Exclude<
	ReturnType<typeof answerMadarAssistant>,
	{ kind: "unavailable" }
>;
export type WorkspaceAssistantFailure =
	| "stale"
	| "forbidden"
	| "disabled"
	| "rate-limited"
	| "connection"
	| "request";

export async function workspaceAssistantAvailable(signal: AbortSignal) {
	try {
		const response = await apiFetch<{ available?: boolean }>(endpoint, {
			signal,
			cache: "no-store",
		});
		return response?.available === true;
	} catch {
		// A server with no capability (including an older server or an offline start)
		// must not advertise an action that cannot be used.
		return false;
	}
}

export async function askWorkspaceAssistant(
	question: string,
	context: {
		screen?: string;
		handoverId?: string;
		bulletinId?: string;
		newsId?: string;
		taskId?: string;
		templateId?: string;
		episodeId?: string;
	},
	signal: AbortSignal,
) {
	const scope = currentWorkspaceAssistantScope();
	if (!scope)
		throw new ApiError(
			409,
			"Missing assistant scope",
			"ASSISTANT_SCOPE_CHANGED",
		);
	const response = await apiFetch<{
		data: WorkspaceAnswer;
		scope?: AssistantScope;
	}>(endpoint, {
		method: "POST",
		json: { question, ...context },
		headers: {
			"X-NRCS-Assistant-Actor": scope.userId,
			"X-NRCS-Assistant-Database": scope.dbId,
		},
		signal,
		cache: "no-store",
	});
	if (!response?.data)
		throw new ApiError(500, "Invalid workspace assistant response");
	const active = currentWorkspaceAssistantScope();
	if (
		signal.aborted ||
		active?.userId !== scope.userId ||
		active.dbId !== scope.dbId ||
		response.scope?.userId !== scope.userId ||
		response.scope.dbId !== scope.dbId
	) {
		throw new ApiError(
			409,
			"Changed assistant scope",
			"ASSISTANT_SCOPE_CHANGED",
		);
	}
	return response.data;
}

export function workspaceAssistantFailure(
	error: unknown,
): WorkspaceAssistantFailure {
	if (!(error instanceof ApiError)) return "connection";
	if (error.code === "ASSISTANT_SCOPE_CHANGED") return "stale";
	if (error.code === "ASSISTANT_SOURCE_UNAVAILABLE" || error.status === 403)
		return "forbidden";
	if (error.status === 404) return "disabled";
	if (error.status === 429) return "rate-limited";
	return "request";
}
