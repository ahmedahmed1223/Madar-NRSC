import { describe, expect, it } from "vitest";
import { approvalQueue } from "../../src/shared/approvalQueue";
const input = { tasks: [], cards: [], requests: [], news: [] };
const access = {
	userId: "reviewer",
	canOpen: () => true,
	can: () => true,
	canManageTask: () => true,
};
describe("approval queue authorization", () => {
	it("includes only manager tasks under review, and respects disabled source screens", () => {
		const tasks = [
			{ id: "yes", title: "yes", status: "IN_REVIEW" },
			{ id: "no", title: "no", status: "TODO" },
		] as Parameters<typeof approvalQueue>[0]["tasks"];
		expect(approvalQueue({ ...input, tasks }, access).map((i) => i.id)).toEqual(
			["yes"],
		);
		expect(
			approvalQueue(
				{ ...input, tasks },
				{ ...access, canManageTask: () => false },
			),
		).toEqual([]);
		expect(
			approvalQueue({ ...input, tasks }, { ...access, canOpen: () => false }),
		).toEqual([]);
	});
	it("only offers the configured reviewer a card step decision", () => {
		const cards = [
			{
				id: "c",
				title: "c",
				status: "OPEN",
				steps: [
					{ id: "s", status: "IN_REVIEW", reviewerId: "reviewer" },
					{ id: "other", status: "IN_REVIEW", reviewerId: "other" },
				],
			},
		] as Parameters<typeof approvalQueue>[0]["cards"];
		expect(
			approvalQueue({ ...input, cards }, access).map((i) => i.stepId),
		).toEqual(["s"]);
	});
	it("only offers the original requester a proposed deadline", () => {
		const requests = [
			{
				id: "r",
				title: "r",
				status: "OPEN",
				requesterId: "other",
				proposedDueAt: "2026-11-29T10:00:00Z",
			},
		] as Parameters<typeof approvalQueue>[0]["requests"];
		expect(approvalQueue({ ...input, requests }, access)).toEqual([]);
		expect(
			approvalQueue({ ...input, requests }, { ...access, userId: "other" }),
		).toHaveLength(1);
	});
});
