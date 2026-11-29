import { describe, expect, it } from "vitest";
import { resolveMediaDrop } from "../../src/components/media/mediaFolderDrop";
describe("media folder drops", () => {
	const assets = [
		{ id: "a", ownerId: "owner" },
		{ id: "b", ownerId: "other" },
	];
	it("rejects malformed, stale, unauthorized and cross-station selections atomically", () => {
		const resolve = (payload: string) =>
			resolveMediaDrop(
				payload,
				assets,
				(a) => a.ownerId === "owner",
				(a) => a.id !== "a",
			);
		expect(resolve("bad")).toEqual([]);
		expect(resolve('["missing"]')).toEqual([]);
		expect(resolve('["a", "b"]')).toEqual([]);
		expect(resolve('["a"]')).toEqual([]);
	});
	it("deduplicates authorized selections using actual records", () => {
		expect(
			resolveMediaDrop(
				'["a","a"]',
				assets,
				() => true,
				() => true,
			),
		).toEqual([assets[0]]);
	});
});
