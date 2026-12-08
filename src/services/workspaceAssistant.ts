import type { answerMadarAssistant } from "../server/assistantRead";
import { ApiError, apiFetch } from "./http";

const endpoint = "/api/v1/workspace-assistant";

export type WorkspaceAnswer = Exclude<
	ReturnType<typeof answerMadarAssistant>,
	{ kind: "unavailable" }
>;
export type WorkspaceAssistantFailure =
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
		handoverId?: string;
		bulletinId?: string;
		taskId?: string;
		templateId?: string;
	},
	signal: AbortSignal,
) {
	const response = await apiFetch<{ data: WorkspaceAnswer }>(endpoint, {
		method: "POST",
		json: { question, ...context },
		signal,
		cache: "no-store",
	});
	if (!response?.data)
		throw new ApiError(500, "Invalid workspace assistant response");
	return response.data;
}

export function workspaceAssistantFailure(
	error: unknown,
): WorkspaceAssistantFailure {
	if (!(error instanceof ApiError)) return "connection";
	if (error.code === "ASSISTANT_SOURCE_UNAVAILABLE" || error.status === 403)
		return "forbidden";
	if (error.status === 404) return "disabled";
	if (error.status === 429) return "rate-limited";
	return "request";
}
