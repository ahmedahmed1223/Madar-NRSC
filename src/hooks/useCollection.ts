import { useMemo, useRef, useSyncExternalStore } from "react";
import { dataStore, type DataStore } from "../services/dataStore";
import { COLLECTIONS, type CollectionName } from "../shared/collections";

/** Memoizes derived reads by the identities of their immutable source collections. */
export function collectionSelection<T>(
	store: DataStore,
	collections: readonly CollectionName[],
	read: () => T,
) {
	let sources: unknown[] | undefined;
	let value: T;
	return {
		subscribe: (notify: () => void) =>
			store.subscribe((event) => {
				if (
					event.type === "data-changed" &&
					event.collections.some((name) => collections.includes(name))
				)
					notify();
			}),
		getSnapshot: () => {
			const next = collections.map((name) =>
				store.getSnapshot(COLLECTIONS[name].storageKey, undefined),
			);
			if (
				!sources ||
				next.some((source, index) => source !== sources![index])
			) {
				sources = next;
				value = read();
			}
			return value;
		},
	};
}

/** Each consumer lists all source collections used by its derived selector. */
export function useCollection<T>(
	collections: readonly CollectionName[],
	read: () => T,
): T {
	const selector = useRef(read);
	selector.current = read;
	const key = collections.join(",");
	const selection = useMemo(
		() =>
			collectionSelection(dataStore, (key ? key.split(",") : []) as CollectionName[], () =>
				selector.current(),
			),
		[key],
	);
	return useSyncExternalStore(
		selection.subscribe,
		selection.getSnapshot,
		selection.getSnapshot,
	);
}
