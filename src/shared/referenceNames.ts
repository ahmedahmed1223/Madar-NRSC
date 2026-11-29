import type { CollectionName } from "./collections";

export const REFERENCE_FIELDS: Partial<
	Record<CollectionName, readonly [CollectionName, string, string, string][]>
> = {
	news: [
		["categories", "categoryId", "categoryName", "nameAr"],
		["sources", "sourceId", "sourceName", "name"],
	],
	stories: [["categories", "categoryId", "categoryName", "nameAr"]],
	wires: [["sources", "sourceId", "sourceName", "name"]],
	programs: [["programTypes", "typeId", "typeName", "nameAr"]],
};

/** Resolve current labels by ID; missing references retain their saved label. */
export function resolveReferenceNames<T>(
	collection: CollectionName,
	data: T,
	lookup: (collection: CollectionName, id: string) => any,
): T {
	let next: any = data;
	for (const [target, foreignKey, label, name] of REFERENCE_FIELDS[
		collection
	] || []) {
		const id = (data as any)?.[foreignKey];
		const reference = typeof id === "string" ? lookup(target, id) : undefined;
		if (
			reference &&
			!reference.deletedAt &&
			typeof reference[name] === "string" &&
			reference[name] !== next[label]
		)
			next = { ...next, [label]: reference[name] };
	}
	return next;
}
