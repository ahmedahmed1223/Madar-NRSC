import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TaskScheduleFields } from "../../src/components/tasks/TaskScheduleFields";
import type { EditorialTask } from "../../src/types";
it("shows available open predecessors and retains existing unavailable links without exposing their titles", () => {
	const html = renderToStaticMarkup(
		createElement(TaskScheduleFields, {
			recurrence: undefined,
			onRecurrenceChange: () => {},
			dependsOnTaskIds: ["closed"],
			onDependenciesChange: () => {},
			editingId: "self",
			tasks: [
				{ id: "self", title: "SELF", status: "TODO" },
				{ id: "open", title: "OPEN", status: "TODO" },
				{ id: "closed", title: "SECRET_CLOSED", status: "COMPLETED" },
			] as EditorialTask[],
		}),
	);
	expect(html).toContain("OPEN");
	expect(html).not.toContain("SECRET_CLOSED");
	expect(html).not.toContain("SELF");
	expect(html).toContain('value="closed"');
	expect(html).toContain("بدون تكرار");
});
