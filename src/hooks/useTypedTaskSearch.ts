import { useEffect, useRef, useState } from "react";
import { dataStore } from "../services/dataStore";
import { ApiError } from "../services/http";
import {
	sameTaskLauncherHit,
	TASK_LAUNCHER_QUERY_LENGTH,
	type TaskLauncherHit,
	taskLauncherHit,
} from "../shared/taskLauncherSearch";

const NO_HITS: TaskLauncherHit[] = [];
const TIMEOUT_MS = 4_000;
const REVALIDATE_MS = 10_000;

export function useTypedTaskSearch(
	enabled: boolean,
	query: string,
	userId: string,
	dbId: string | null,
) {
	const [verified, setVerified] = useState<{
		query: string;
		userId: string;
		dbId: string;
		hits: TaskLauncherHit[];
		unavailable: boolean;
	} | null>(null);
	const pick = useRef<(hit: TaskLauncherHit, onOpen: () => void) => void>(
		() => {},
	);
	const retry = useRef(() => {});
	const rendered = useRef({ enabled, userId, dbId, query });
	rendered.current = { enabled, userId, dbId, query };
	useEffect(() => {
		if (
			!enabled ||
			!dbId ||
			query.length < 2 ||
			query.length > TASK_LAUNCHER_QUERY_LENGTH
		)
			return;
		let active: AbortController | null = null;
		let click: AbortController | null = null;
		let timer: number | undefined;
		let stopped = false;
		const current = () => {
			const now = rendered.current;
			return (
				!stopped &&
				now.enabled &&
				now.userId === userId &&
				now.dbId === dbId &&
				now.query === query &&
				dataStore.workspaceDatabase(userId) === dbId &&
				dataStore.syncState().browserOnline &&
				document.visibilityState !== "hidden"
			);
		};
		const fence = () => {
			active?.abort();
			click?.abort();
			active = click = null;
			window.clearTimeout(timer);
			setVerified(null);
		};
		const refresh = async () => {
			fence();
			if (!current()) return;
			const request = (active = new AbortController());
			const finish = (hits: TaskLauncherHit[], unavailable = false) => {
				if (active !== request || !current()) return;
				setVerified({ query, userId, dbId, hits, unavailable });
				timer = window.setTimeout(() => {
					void refresh();
				}, REVALIDATE_MS);
			};
			const deadline = window.setTimeout(() => {
				request.abort();
				finish(NO_HITS, true);
			}, TIMEOUT_MS);
			try {
				const hits = await dataStore.searchTasksForLauncher(
					userId,
					query,
					request.signal,
				);
				if (!request.signal.aborted) finish(hits);
			} catch (error) {
				if (!request.signal.aborted) {
					// Refused scopes stay indistinguishable from an empty result.
					const unavailable =
						!(error instanceof ApiError) ||
						error.status === 408 ||
						error.status === 429 ||
						error.status >= 500;
					finish(NO_HITS, unavailable);
				}
			} finally {
				window.clearTimeout(deadline);
			}
		};
		pick.current = (hit, onOpen) => {
			if (!current()) return;
			click?.abort();
			const request = (click = new AbortController());
			const deadline = window.setTimeout(() => request.abort(), TIMEOUT_MS);
			void (async () => {
				try {
					const stillClick = () =>
						!request.signal.aborted && click === request && current();
					const opened = await dataStore.openTypedLauncherTask(
						userId,
						hit,
						request.signal,
						stillClick,
						onOpen,
					);
					if (!opened && stillClick()) void refresh();
				} catch {
					if (!request.signal.aborted && click === request && current())
						void refresh();
				} finally {
					window.clearTimeout(deadline);
				}
			})();
		};
		const recheck = () => {
			void refresh();
		};
		retry.current = recheck;
		const unsubscribe = dataStore.subscribe((event) => {
			if (event.type === "storage-warning") fence();
			if (
				event.type === "server-revision" ||
				(event.type === "data-changed" &&
					event.collections.some(
						(name) =>
							name === "tasks" ||
							name === "settings" ||
							name === "roles" ||
							name === "users",
					))
			) {
				recheck();
			}
		});
		window.addEventListener("online", recheck);
		window.addEventListener("offline", fence);
		document.addEventListener("visibilitychange", recheck);
		timer = window.setTimeout(recheck, 180);
		return () => {
			stopped = true;
			fence();
			pick.current = () => {};
			retry.current = () => {};
			unsubscribe();
			window.removeEventListener("online", recheck);
			window.removeEventListener("offline", fence);
			document.removeEventListener("visibilitychange", recheck);
		};
	}, [enabled, query, userId, dbId]);
	const ready =
		enabled &&
		!!dbId &&
		verified?.query === query &&
		verified.userId === userId &&
		verified.dbId === dbId &&
		dataStore.workspaceDatabase(userId) === dbId &&
		dataStore.syncState().browserOnline;
	return {
		hits: ready ? verified.hits : NO_HITS,
		unavailable: ready && verified.unavailable,
		pending:
			enabled &&
			!ready &&
			!!dbId &&
			query.length >= 2 &&
			query.length <= TASK_LAUNCHER_QUERY_LENGTH &&
			dataStore.syncState().browserOnline,
		retry: () => { if (ready && verified.unavailable) retry.current(); },
		open: (hit: TaskLauncherHit, onOpen: () => void) => {
			if (ready && !verified.unavailable) pick.current(hit, onOpen);
		},
	};
}
