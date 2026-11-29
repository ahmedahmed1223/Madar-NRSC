import { expect, it } from "vitest";
import { collectionSelection } from "../../src/hooks/useCollection";
import { DataStore } from "../../src/services/dataStore";
import { COLLECTIONS } from "../../src/shared/collections";

it("keeps derived results stable and notifies only declared source collections", async () => {
	const store = new DataStore(
		async () => ({ rev: 1, collections: { tasks: [], news: [] } }) as never,
		false,
	);
	await store.start("test");
	let reads = 0;
	let notices = 0;
	const selection = collectionSelection(store, ["tasks"], () => {
		reads++;
		return [...store.getSnapshot<any[]>(COLLECTIONS.tasks.storageKey, [])];
	});
	const unsubscribe = selection.subscribe(() => notices++);
	const first = selection.getSnapshot();
	expect(selection.getSnapshot()).toBe(first);
	store.set(COLLECTIONS.news.storageKey, [{ id: "news" }]);
	expect(selection.getSnapshot()).toBe(first);
	expect(notices).toBe(0);
	store.set(COLLECTIONS.tasks.storageKey, [{ id: "task" }]);
	expect(notices).toBe(1);
	expect(selection.getSnapshot()).toEqual([{ id: "task" }]);
	expect(selection.getSnapshot()).not.toBe(first);
	expect(reads).toBe(2);
	unsubscribe();
	store.stop();
});
