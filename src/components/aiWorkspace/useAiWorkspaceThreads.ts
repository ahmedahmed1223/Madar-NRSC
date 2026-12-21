import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, apiFetch } from "../../services/http";
import { confirmDialog } from "../../services/dialogs";
import {
	type AiWorkspaceDraft,
	type AiWorkspaceThread,
	aiWorkspaceDraftSchema,
	aiWorkspaceThreadSchema,
} from "../../shared/aiWorkspace";

type ThreadState = "active" | "archived";
type ListResponse = { data: AiWorkspaceThread[]; canReview?: boolean };
type ThreadResponse = { data: AiWorkspaceThread };
type DraftResponse = { data: AiWorkspaceDraft };

export function draftAfterSave(
	latestText: string,
	submittedText: string,
	savedText: string,
) {
	return latestText === submittedText
		? { text: savedText, dirty: false }
		: { text: latestText, dirty: true };
}

export function withAiProjectScope(path: string, projectId?: string) {
	if (!projectId) return path;
	return `${path}${path.includes("?") ? "&" : "?"}project=${encodeURIComponent(projectId)}`;
}

export function shouldLoadAiThreadDraft(
	currentThreadId: string | null,
	requestedThreadId: string | null,
	hydrated: boolean,
) {
	return currentThreadId !== requestedThreadId || !hydrated;
}

function scopedKey(userId: string, dbScope: string) {
	return `madar-ai-workspace:create:${encodeURIComponent(userId)}:${encodeURIComponent(dbScope)}`;
}
function readPending(key: string): { requestId: string; title: string } | null {
	try {
		const value = JSON.parse(sessionStorage.getItem(key) || "null");
		return value &&
			typeof value.requestId === "string" &&
			typeof value.title === "string"
			? value
			: null;
	} catch {
		return null;
	}
}

export interface UseAiWorkspaceThreadsResult {
	canReview?: boolean;
	threads: AiWorkspaceThread[];
	state: ThreadState;
	query: string;
	setState: (state: ThreadState) => void;
	setQuery: (query: string) => void;
	loading: boolean;
	error: string | null;
	refresh: (options?: {
		state?: ThreadState;
		query?: string;
	}) => Promise<AiWorkspaceThread[]>;
	create: (title: string) => Promise<AiWorkspaceThread | null>;
	rename: (
		thread: AiWorkspaceThread,
		title: string,
	) => Promise<AiWorkspaceThread | null>;
	setArchived: (
		thread: AiWorkspaceThread,
		archived: boolean,
	) => Promise<AiWorkspaceThread | null>;
	draft: string;
	draftThreadId: string | null;
	setDraft: (text: string) => void;
	clearSentInput: (threadId: string | null, text: string) => boolean;
	discardDraft: () => void;
	draftVersion: number;
	draftDirty: boolean;
	draftLoading: boolean;
	draftSaving: boolean;
	draftFailed: boolean;
	draftError: string | null;
	incoming: AiWorkspaceDraft | null;
	checkDraft: () => Promise<void>;
	resolveDraft: (choice: "saved" | "mine") => void;
	loadDraft: (
		threadId: string | null,
		options?: { discard?: boolean },
	) => Promise<void>;
	saveDraft: () => Promise<boolean>;
}

/** Thread index and explicitly saved text draft only. No provider or message-generation calls. */
export function useAiWorkspaceThreads(
	userId: string,
	dbScope: string,
	enabled = true,
	projectId?: string,
): UseAiWorkspaceThreadsResult {
	const [threads, setThreads] = useState<AiWorkspaceThread[]>([]);
	const [canReview, setCanReview] = useState(false);
	const [state, setState] = useState<ThreadState>("active");
	const [query, setQuery] = useState("");
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [draft, setDraft] = useState("");
	const [draftThreadId, setDraftThreadId] = useState<string | null>(null);
	const [draftVersion, setDraftVersion] = useState(0);
	const [draftDirty, setDraftDirty] = useState(false);
	const [draftLoading, setDraftLoading] = useState(false);
	const [draftSaving, setDraftSaving] = useState(false);
	const [draftFailed, setDraftFailed] = useState(false);
	const [draftError, setDraftError] = useState<string | null>(null);
	const [incoming, setIncoming] = useState<AiWorkspaceDraft | null>(null);
	const draftRef = useRef({
		threadId: null as string | null,
		version: 0,
		text: "",
	});
	const draftTextRef = useRef("");
	const draftDirtyRef = useRef(false);
	const draftHydratedRef = useRef(false);
	const draftSavingRef = useRef(false);
	const scopeRef = useRef(JSON.stringify([userId, dbScope, projectId ?? null]));
	const draftSequence = useRef(0);
	const sequence = useRef(0);
	const pendingCreate = useRef<{
		key: string;
		requestId: string;
		title: string;
	} | null>(null);
	const key = scopedKey(userId, JSON.stringify([dbScope, projectId ?? null]));
	useEffect(() => {
		const nextScope = JSON.stringify([userId, dbScope, projectId ?? null]);
		if (scopeRef.current === nextScope) return;
		scopeRef.current = nextScope;
		setDraftThreadId(null);
		draftSequence.current++;
		draftRef.current = { threadId: null, version: 0, text: "" };
		draftTextRef.current = "";
		draftDirtyRef.current = false;
		draftHydratedRef.current = false;
		setDraft("");
		setDraftVersion(0);
		setIncoming(null);
		setDraftDirty(false);
		setDraftFailed(false);
		setDraftError(null);
	}, [userId, dbScope, projectId]);

	const refresh = useCallback(
		async (options?: { state?: ThreadState; query?: string }) => {
			const current = ++sequence.current;
			if (!enabled || !userId || !dbScope) {
				setCanReview(false);
				setThreads([]);
				setLoading(false);
				return [];
			}
			setLoading(true);
			setError(null);
			try {
				const requestedState = options?.state ?? state;
				const requestedQuery = options?.query ?? query;
				const params = new URLSearchParams({ state: requestedState });
				if (requestedQuery.trim()) params.set("q", requestedQuery.trim());
				const response = await apiFetch<ListResponse>(
					withAiProjectScope(
						`/api/v1/ai-workspace/threads?${params}`,
						projectId,
					),
				);
				const rows = Array.isArray(response?.data)
					? response.data.flatMap((row) => {
							const parsed = aiWorkspaceThreadSchema.safeParse(row);
							return parsed.success ? [parsed.data] : [];
						})
					: [];
				if (current === sequence.current) setThreads(rows);
				if (current === sequence.current) setCanReview(response?.canReview === true && !projectId);
				return rows;
			} catch (cause) {
				if (current === sequence.current) setCanReview(false);
				if (current === sequence.current)
					setError(
						cause instanceof Error ? cause.message : "تعذّر تحميل المحادثات.",
					);
				return [];
			} finally {
				if (current === sequence.current) setLoading(false);
			}
		},
		[userId, dbScope, state, query, enabled, projectId],
	);
	useEffect(() => {
		void refresh();
		return () => {
			sequence.current++;
		};
	}, [refresh]);

	const loadDraft = useCallback(
		async (threadId: string | null, options?: { discard?: boolean }) => {
			if (!enabled) {
				draftSequence.current++;
				return;
			}
			if (
				!shouldLoadAiThreadDraft(
					draftRef.current.threadId,
					threadId,
					draftHydratedRef.current,
				)
			)
				return;
			if (
				draftDirtyRef.current &&
				draftRef.current.threadId !== threadId &&
				!options?.discard
			) {
				setDraftError(
					"احفظ المسودة الحالية أو تجاهلها قبل الانتقال إلى محادثة أخرى.",
				);
				return;
			}
			const current = ++draftSequence.current;
			setIncoming(null);
			setDraftThreadId(threadId);
			draftRef.current = { threadId, version: 0, text: "" };
			draftTextRef.current = "";
			draftDirtyRef.current = false;
			draftHydratedRef.current = false;
			setDraftError(null);
			setDraftFailed(false);
			setDraftDirty(false);
			setDraft("");
			setDraftVersion(0);
			if (!threadId) {
				draftRef.current = { threadId: null, version: 0, text: "" };
				draftHydratedRef.current = true;
				setDraft("");
				setDraftVersion(0);
				setDraftLoading(false);
				return;
			}
			setDraftLoading(true);
			try {
				const response = await apiFetch<DraftResponse>(
					withAiProjectScope(
						`/api/v1/ai-workspace/threads/${encodeURIComponent(threadId)}/draft`,
						projectId,
					),
				);
				const saved = aiWorkspaceDraftSchema.parse(response?.data);
				if (current !== draftSequence.current) return;
				draftRef.current = {
					threadId,
					version: saved.version,
					text: saved.text,
				};
				draftTextRef.current = saved.text;
				draftHydratedRef.current = true;
				setDraftFailed(false);
				setDraft(saved.text);
				setDraftVersion(saved.version);
			} catch (cause) {
				if (current === draftSequence.current) {
					setDraftFailed(true);
					setDraftError(
						cause instanceof Error
							? cause.message
							: "تعذّر تحميل مسودة المحادثة.",
					);
				}
			} finally {
				if (current === draftSequence.current) setDraftLoading(false);
			}
		},
		[enabled, userId, dbScope, projectId],
	);

	const changeDraft = useCallback((text: string) => {
		if (!draftHydratedRef.current && draftRef.current.threadId) return;
		draftTextRef.current = text;
		draftHydratedRef.current = true;
		draftDirtyRef.current = text !== draftRef.current.text;
		setDraftFailed(false);
		setDraft(text);
		setDraftDirty(draftDirtyRef.current);
		setDraftError(null);
	}, []);
	// A returning device may have a newer draft. Compare versions without
	// clearing the composer or applying replies from a previous scope.
	const checkDraft = useCallback(async () => {
		const base = draftRef.current;
		const ticket = draftSequence.current;
		if (!enabled || !base.threadId || !draftHydratedRef.current || draftSavingRef.current) return;
		try {
			const data = await apiFetch<DraftResponse>(
				withAiProjectScope("/api/v1/ai-workspace/threads/" + encodeURIComponent(base.threadId) + "/draft", projectId),
			);
			const saved = aiWorkspaceDraftSchema.parse(data.data);
			if (ticket !== draftSequence.current || base !== draftRef.current || draftSavingRef.current || saved.version <= base.version) return;
			if (draftDirtyRef.current && draftTextRef.current !== saved.text) {
				setIncoming(current => current && current.version >= saved.version ? current : saved);
				return;
			}
			draftRef.current = { ...base, ...saved };
			draftTextRef.current = saved.text;
			draftDirtyRef.current = false;
			setDraft(saved.text);
			setDraftDirty(false);
			setDraftVersion(saved.version);
			setIncoming(null);
			setDraftError(null);
		} catch {
			// Keep the local edit and its version. The next save still checks it.
		}
	}, [enabled, projectId]);
	const resolveDraft = (choice: "mine" | "saved") => {
		if (!incoming || draftSavingRef.current) return;
		draftRef.current = { ...draftRef.current, ...incoming };
		setDraftVersion(incoming.version);
		setIncoming(null);
		setDraftError(null);
		const text = choice === "saved" ? incoming.text : draftTextRef.current;
		draftTextRef.current = text;
		draftDirtyRef.current = text !== incoming.text;
		setDraftDirty(draftDirtyRef.current);
		setDraft(text);
	};
	const discardDraft = useCallback(() => {
		draftRef.current = { ...draftRef.current, text: "" };
		draftTextRef.current = "";
		draftDirtyRef.current = false;
		setDraft("");
		setDraftDirty(false);
		setDraftError(null);
	}, []);
	const saveDraft = useCallback(async () => {
		const base = draftRef.current;
		const scopeSnapshot = scopeRef.current;
		const textToSave = draftTextRef.current;
		if (incoming || !base.threadId || !draftHydratedRef.current || textToSave.length > 12_000 || draftSavingRef.current)
			return false;
		draftSavingRef.current = true;
		setDraftSaving(true);
		setDraftError(null);
		try {
			const response = await apiFetch<DraftResponse>(
				withAiProjectScope(
					`/api/v1/ai-workspace/threads/${encodeURIComponent(base.threadId)}/draft`,
					projectId,
				),
				{
					method: "PUT",
					json: { version: base.version, text: textToSave },
				},
			);
			const saved = aiWorkspaceDraftSchema.parse(response?.data);
			if (
				scopeRef.current !== scopeSnapshot ||
				draftRef.current.threadId !== base.threadId
			)
				return false;
			draftRef.current = {
				threadId: base.threadId,
				version: saved.version,
				text: saved.text,
			};
			setIncoming(null);
			const result = draftAfterSave(
				draftTextRef.current,
				textToSave,
				saved.text,
			);
			const newerTextExists = result.dirty;
			draftTextRef.current = result.text;
			setDraft(result.text);
			setDraftVersion(saved.version);
			draftDirtyRef.current = newerTextExists;
			setDraftDirty(newerTextExists);
			return !newerTextExists;
		} catch (cause) {
			if (scopeRef.current !== scopeSnapshot || draftRef.current.threadId !== base.threadId) return false;
			if (cause instanceof ApiError && cause.status === 409) {
				draftSavingRef.current = false;
				await checkDraft();
				if (scopeRef.current !== scopeSnapshot || draftRef.current !== base) return false;
			}
			setDraftError(
				cause instanceof Error
					? cause.message
					: "تعذّر حفظ المسودة. بقي نصك محفوظًا في المحرر.",
			);
			return false;
		} finally {
			draftSavingRef.current = false;
			setDraftSaving(false);
		}
	}, [projectId, incoming, checkDraft]);

	const create = useCallback(
		async (title: string) => {
			const normalized = title.trim() || "محادثة جديدة";
			const pending = readPending(key);
			const cached = pendingCreate.current;
			const operation =
				pending?.title === normalized
					? pending
					: cached?.key === key && cached.title === normalized
						? { requestId: cached.requestId, title: cached.title }
						: { requestId: crypto.randomUUID(), title: normalized };
			pendingCreate.current = { key, ...operation };
			try {
				sessionStorage.setItem(key, JSON.stringify(operation));
			} catch {
				/* idempotency still applies for the request */
			}
			setLoading(true);
			setError(null);
			try {
				const path = withAiProjectScope("/api/v1/ai-workspace/threads", projectId);
				const openingScope = scopeRef.current;
				let response: ThreadResponse;
				try {
					response = await apiFetch<ThreadResponse>(path, { method: "POST", json: operation });
				} catch (error) {
					if (!(error instanceof ApiError) || error.code !== "AI_SUPERVISION_NOTICE" || projectId) throw error;
					const confirmed = await confirmDialog({ title: "المحادثة خاضعة للإشراف", message: error.message,
						confirmLabel: "فهمت، إنشاء المحادثة", cancelLabel: "إلغاء", focusCancel: true });
					if (!confirmed || openingScope !== scopeRef.current) return null;
					response = await apiFetch<ThreadResponse>(path, {
						method: "POST", json: { ...operation, supervisionAcknowledged: "notice-v1" },
					});
				}
				const thread = aiWorkspaceThreadSchema.parse(response?.data);
				pendingCreate.current = null;
				try {
					sessionStorage.removeItem(key);
				} catch {
					/* storage may be unavailable */
				}
				await refresh();
				return thread;
			} catch (cause) {
				setError(
					cause instanceof Error
						? cause.message
						: "تعذّر إنشاء المحادثة. يمكنك إعادة المحاولة بأمان.",
				);
				return null;
			} finally {
				setLoading(false);
			}
		},
		[key, projectId, refresh],
	);

	const update = useCallback(
		async (
			thread: AiWorkspaceThread,
			patch: { title?: string; state?: ThreadState },
		) => {
			setLoading(true);
			setError(null);
			try {
				const response = await apiFetch<ThreadResponse>(
					withAiProjectScope(
						`/api/v1/ai-workspace/threads/${encodeURIComponent(thread.id)}`,
						projectId,
					),
					{ method: "PATCH", json: { version: thread.version, ...patch } },
				);
				const updated = aiWorkspaceThreadSchema.parse(response?.data);
				await refresh();
				return updated;
			} catch (cause) {
				setError(
					cause instanceof Error
						? cause.message
						: "تعذّر حفظ التغيير. أعد تحميل القائمة قبل المحاولة.",
				);
				return null;
			} finally {
				setLoading(false);
			}
		},
		[projectId, refresh],
	);

	return {
		threads,
		canReview,
		state,
		query,
		setState,
		setQuery,
		loading,
		error,
		refresh,
		create,
		rename: (thread, title) => update(thread, { title }),
		setArchived: (thread, archived) =>
			update(thread, { state: archived ? "archived" : "active" }),
		draft,
		draftThreadId,
		setDraft: changeDraft,
		clearSentInput: (threadId: string | null, text: string) => {
			const base = draftRef.current;
			// A saved draft has its own lifecycle. Never erase it, a concurrent
			// incoming version or a question typed while the answer was streaming.
			if (!threadId || base.threadId !== threadId || base.text || base.version !== draftVersion ||
				!draftHydratedRef.current || draftSavingRef.current || draftTextRef.current !== text) return false;
			changeDraft("");
			return true;
		},
		discardDraft,
		incoming,
		checkDraft,
		resolveDraft,
		draftVersion,
		draftDirty,
		draftLoading,
		draftSaving,
		draftFailed,
		draftError,
		loadDraft,
		saveDraft,
	};
}
