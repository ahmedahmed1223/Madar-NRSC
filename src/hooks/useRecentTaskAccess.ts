import { useEffect, useRef, useState } from "react";
import { dataStore } from "../services/dataStore";
import type { RecentEntry } from "../shared/commandPalette";

const VALID_FOR_MS = 10_000;
const LOOKUP_TIMEOUT_MS = 4_000;
type RecentList = { owner: string | null; entries: RecentEntry[] };
type Verified = {
	recent: RecentList;
	key: string;
	titles: ReadonlyMap<string, string>;
	checking: boolean;
};
type Access = { open: (id: string, check: (title: string) => boolean) => void };
const EMPTY_TITLES: ReadonlyMap<string, string> = new Map();

/** Recent task entries are local references, not grants or authorized title snapshots. */
export function useRecentTaskAccess(
	enabled: boolean,
	recent: RecentList,
	key: string | null,
	userId: string,
	dbId: string | null,
) {
	const [verified, setVerified] = useState<Verified | null>(null);
	const access = useRef<Access | null>(null);

	useEffect(() => {
		if (!enabled || !key || recent.owner !== key || !dbId) return;
		const ids = recent.entries
			.filter((entry) => entry.kind === "task")
			.map((entry) => entry.id);
		if (!ids.length) return;
		let request: AbortController | null = null;
		let click: AbortController | null = null;
		let expiry: number | undefined;
		const current = () =>
			dataStore.workspaceDatabase(userId) === dbId &&
			dataStore.syncState().browserOnline &&
			document.visibilityState !== "hidden";
		const fence = () => {
			request?.abort();
			click?.abort();
			request = null;
			click = null;
			window.clearTimeout(expiry);
			setVerified(null);
		};
		const read = async (id: string, controller: AbortController) => {
			try {
				const task = await dataStore.readTaskNotificationReference(
					userId,
					id,
					controller.signal,
				);
				return !controller.signal.aborted && current() && task?.title?.trim()
					? task.title
					: null;
			} catch {
				return null;
			}
		};
		const refresh = async () => {
			fence();
			if (!current()) return;
			const active = (request = new AbortController());
			const titles = new Map<string, string>();
			const publish = (checking: boolean) =>
				setVerified({ recent, key, titles: new Map(titles), checking });
			const timeout = window.setTimeout(() => {
				active.abort();
				if (request === active && current()) {
					publish(false);
					expiry = window.setTimeout(() => {
						void refresh();
					}, VALID_FOR_MS);
				}
			}, LOOKUP_TIMEOUT_MS);
			const isCurrent = () =>
				!active.signal.aborted && request === active && current();
			try {
				await Promise.all(
					ids.map(async (id) => {
						const title = await read(id, active);
						if (!title || !isCurrent()) return;
						titles.set(id, title);
						publish(true);
					}),
				);
				if (!isCurrent()) return;
				publish(false);
				expiry = window.setTimeout(() => {
					void refresh();
				}, VALID_FOR_MS);
			} finally {
				window.clearTimeout(timeout);
			}
		};
		access.current = {
			open: (id, check) => {
				if (!current() || !ids.includes(id)) return;
				click?.abort();
				const active = (click = new AbortController());
				const timeout = window.setTimeout(
					() => active.abort(),
					LOOKUP_TIMEOUT_MS,
				);
				void read(id, active)
					.then((title) => {
						if (active.signal.aborted || click !== active || !current()) return;
						if (!title || !check(title)) void refresh();
					})
					.finally(() => window.clearTimeout(timeout));
			},
		};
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
			)
				void refresh();
		});
		const recheck = () => {
			void refresh();
		};
		window.addEventListener("offline", fence);
		window.addEventListener("online", recheck);
		document.addEventListener("visibilitychange", recheck);
		void refresh();
		return () => {
			fence();
			access.current = null;
			unsubscribe();
			window.removeEventListener("offline", fence);
			window.removeEventListener("online", recheck);
			document.removeEventListener("visibilitychange", recheck);
		};
	}, [enabled, recent, key, userId, dbId]);

	const ready =
		enabled &&
		verified?.recent === recent &&
		verified.key === key &&
		dataStore.workspaceDatabase(userId) === dbId &&
		dataStore.syncState().browserOnline;
	return {
		titles: ready ? verified.titles : EMPTY_TITLES,
		checking: ready
			? verified.checking
			: enabled &&
				recent.owner === key &&
				recent.entries.some((entry) => entry.kind === "task") &&
				dataStore.syncState().browserOnline,
		open: (id: string, check: (title: string) => boolean) => {
			if (ready) access.current?.open(id, check);
		},
	};
}
