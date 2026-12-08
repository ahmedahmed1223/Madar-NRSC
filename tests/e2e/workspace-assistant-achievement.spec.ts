import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

test("a real completed task can open a review draft without submitting an achievement", async ({
	browser,
}) => {
	test.skip(
		process.env.WORKSPACE_ASSISTANT_ENABLED !== "true",
		"Requires an enabled isolated workspace-assistant server",
	);
	const { page, close } = await signIn(browser, "admin@akhbar.tv", {
		serviceWorkers: "block",
		viewport: { width: 390, height: 844 },
	});
	try {
		const me = (await (await page.request.get("/api/v1/auth/me")).json()).user;
		const id = "assistant-achievement-browser";
		const title = "إعداد تقرير تجريبي";
		const result = await page.request.post("/api/v1/data/sync", {
			headers: { "X-NRCS-Client": "web" },
			data: {
				ops: [
					{
						c: "tasks",
						id,
						op: "upsert",
						d: {
							id,
							title,
							status: "COMPLETED",
							priority: "NORMAL",
							assigneeId: me.id,
						},
					},
				],
			},
		});
		const data = await result.json();
		expect(data.results[0]).toMatchObject({ ok: true });
		await page.goto("/tasks/" + id);
		const drawer = page.getByTestId("task-detail-drawer");
		if (!(await drawer.isVisible()))
			await page.getByRole("button", { name: title, exact: true }).click();
		await expect(drawer).toBeVisible();
		await drawer
			.getByRole("button", { name: "مساعد مساحة العمل", exact: true })
			.click();
		const preview = drawer.getByRole("region", { name: "مساعد مساحة العمل" });
		const savedRequests: string[] = [];
		page.on("request", (request) => {
			if (
				request.method() === "POST" &&
				request.url().includes("/work-log/entries")
			)
				savedRequests.push(request.url());
		});
		await preview
			.getByRole("button", { name: "جهّز مسودة إنجاز", exact: true })
			.click();
		await expect(
			preview.getByRole("heading", { name: "معاينة مسودة إنجاز" }),
		).toBeVisible();
		await expect(
			preview.getByText(title, { exact: true }).first(),
		).toBeVisible();
		await expect(
			preview.getByText("لم تُحفظ هذه المسودة.", { exact: false }),
		).toBeVisible();
		expect(savedRequests).toEqual([]);
	} finally {
		await close();
	}
});
