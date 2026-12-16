import type { EditorialTask, NewsItem } from "../types";
import { canReviewCardStep, type ProductionCard } from "./productionCards";
import type { DeptRequest } from "./production";
import { isRequestClosed } from "./production";
import { transitionDenial } from "./newsWorkflow";
export function orderDecisions<T extends { air: number; requestedAt?: string }>(rows: T[], impact: boolean) {
	return [...rows].sort((a, b) => (impact ? a.air - b.air : 0) || (a.requestedAt || "9").localeCompare(b.requestedAt || "9"));
}
export interface ApprovalQueueItem {
	key: string;
	kind: "task" | "step" | "deadline" | "news";
	id: string;
	stepId?: string;
	title: string;
	preview: string;
	dueAt?: string;
	requestedAt?: string;
	assignee?: string;
}
export function approvalQueue(
	input: {
		tasks: EditorialTask[];
		cards: ProductionCard[];
		requests: DeptRequest[];
		news: NewsItem[];
	},
	access: {
		userId: string;
		canOpen: (screen: string) => boolean;
		can: (permission: string) => boolean;
		canManageTask: (task: EditorialTask) => boolean;
	},
): ApprovalQueueItem[] {
	const out: ApprovalQueueItem[] = [];
	if (access.canOpen("tasks"))
		for (const t of input.tasks)
			if (
				!(t as { deletedAt?: string }).deletedAt &&
				t.status === "IN_REVIEW" &&
				access.canManageTask(t)
			)
				out.push({
					key: `task:${t.id}`,
					kind: "task",
					id: t.id,
					title: t.title,
					preview: [
						t.description,
						t.deliveryNote,
						...(t.deliverables || []).map((d) => d.name),
					]
						.filter(Boolean)
						.join("\n"),
					dueAt: t.dueDate,
					requestedAt: t.statusHistory?.slice().reverse().find(change => change.status === 'IN_REVIEW')?.at || t.createdAt,
					assignee: t.assigneeName || t.assignedToName,
				});
	if (access.canOpen("cards"))
		for (const c of input.cards)
			if (!c.deletedAt)
				for (const s of c.steps)
					if (
						s.status === "IN_REVIEW" &&
						canReviewCardStep(c, s, access.userId)
					)
						out.push({
							key: `step:${c.id}:${s.id}`,
							kind: "step",
							id: c.id,
							stepId: s.id,
							title: `${c.title} — ${s.title || s.type}`,
							preview: [c.brief, s.note].filter(Boolean).join("\n"),
							dueAt: s.dueAt,
							requestedAt: c.log?.slice().reverse().find(change => change.stepId === s.id && change.toStatus === 'IN_REVIEW')?.at || c.updatedAt || c.createdAt,
							assignee: s.assigneeName,
						});
	if (access.canOpen("requests"))
		for (const r of input.requests)
			if (
				!r.deletedAt &&
				!isRequestClosed(r.status) &&
				r.requesterId === access.userId &&
				r.proposedDueAt
			)
				out.push({
					key: `deadline:${r.id}`,
					kind: "deadline",
					id: r.id,
					title: r.title,
					preview: [r.details, `الموعد المقترح: ${r.proposedDueAt}`]
						.filter(Boolean)
						.join("\n"),
					dueAt: r.proposedDueAt,
					requestedAt: r.updatedAt || r.createdAt,
					assignee: r.assigneeName,
				});
	if (access.canOpen("news"))
		for (const n of input.news)
			if (
				!n.deletedAt &&
				n.status === "UNDER_REVIEW" &&
				(!transitionDenial(access.can, access.userId, n, "APPROVED") ||
					!transitionDenial(access.can, access.userId, n, "NEEDS_REVISION"))
			)
				out.push({
					key: `news:${n.id}`,
					kind: "news",
					id: n.id,
					title: n.title,
					preview: [n.summary, n.content].filter(Boolean).join("\n"),
					assignee: n.authorName,
					requestedAt: n.updatedAt || n.createdAt,
				});
	return out.sort(
		(a, b) =>
			(a.dueAt || "9").localeCompare(b.dueAt || "9") ||
			a.title.localeCompare(b.title, "ar"),
	);
}
