import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { signIn, stationDay } from "./helpers";
test("quality reads real task exceptions, scopes station choices, refreshes export authorization, and adapts to screen size", async ({
	browser,
}, info) => {
	const admin = await signIn(browser, "admin@akhbar.tv", {
		serviceWorkers: "block",
		beforeNavigate: async (p) => {
			await p.addInitScript(() =>
				localStorage.setItem("nrcs-ui-style", "midone"),
			);
		},
	});
	try {
		const p = admin.page,
			day = await stationDay(p);
		const old = new Date(Date.parse(day + "T00:00:00Z") - 86400000)
			.toISOString()
			.slice(0, 10);
		const collections = (await (await p.request.get("/api/v1/data")).json())
			.collections;
		const editor = collections.users.find(
			(r: any) => r.d.email === "editor@akhbar.tv",
		);
		const wrote = await p.request.post("/api/v1/data/sync", {
			headers: { "X-NRCS-Client": "web" },
			data: {
				ops: [
					{
						c: "users",
						id: editor.id,
						baseV: editor.v,
						op: "upsert",
						d: {
							...editor.d,
							role: "STATION_MANAGER",
							stationId: "gaza",
							stationScopeIds: ["gaza"],
						},
					},
					...["gaza", "beirut"].map((station) => ({
						c: "tasks",
						id: `quality-${station}`,
						op: "upsert",
						d: {
							id: `quality-${station}`,
							title: `QA ${station}`,
							stationId: station,
							status: "TODO",
							priority: "NORMAL",
							dueDate: old,
							...(station === "gaza" ? { assigneeId: editor.id } : {}),
						},
					})),
				],
			},
		});
		expect((await wrote.json()).results.every((r: any) => r.ok)).toBe(true);
		const expected = (
			await (
				await p.request.get("/api/v1/data/operational-task-summary", {
					params: { station: "gaza", from: day, to: day },
				})
			).json()
		).data.report;
		await p.goto("/reports");
		await p
			.getByRole("button", { name: "الرقابة والجودة", exact: true })
			.click();
		const q = p.getByRole("region", { name: "الرقابة والجودة" });
		await q.getByLabel("المحطة", { exact: true }).selectOption("gaza");
		await q.getByLabel("من تاريخ", { exact: true }).fill(day);
		await q.getByLabel("إلى تاريخ", { exact: true }).fill(day);
		await q.getByRole("button", { name: "عرض تقرير الجودة" }).click();
		const results = q.getByRole("region", { name: "نتائج الرقابة والجودة" });
		await expect(results).toBeVisible();
		await expect(
			results.getByTestId("quality-exceptions").locator("dd"),
		).toHaveText(new Intl.NumberFormat("ar").format(expected.exceptions.total));
		const over = expected.exceptions.rows.filter((r: any) =>
			r.flags.includes("overdue"),
		).length;
		expect(over).toBeGreaterThan(0);
		await expect(
			results.getByTestId("quality-overdue").locator("dd"),
		).toContainText(new Intl.NumberFormat("ar").format(over));
		for (const width of [320, 390, 768, 1440]) {
			await p.setViewportSize({ width, height: 900 });
			expect(
				await p.evaluate(
					() => document.documentElement.scrollWidth - innerWidth,
				),
			).toBeLessThanOrEqual(1);
			await p.screenshot({ path: info.outputPath(`quality-${width}.png`) });
		}
		const [dl] = await Promise.all([
			p.waitForEvent("download"),
			q.getByRole("button", { name: "تصدير تقرير الجودة CSV" }).click(),
		]);
		const csv = await readFile((await dl.path())!, "utf8");
		expect(csv).toContain(`"مهام تحتاج متابعة","${expected.exceptions.total}"`);
		await q.getByRole("button", { name: "الالتزام وأسباب التعطل" }).click();
		await q.getByRole("button", { name: "عرض تقرير الجودة" }).click();
		await expect(results.getByTestId("quality-onTime")).toBeVisible();
		await p.route("**/api/v1/data/operational-summary?*", (r) =>
			r.fulfill({ status: 403, json: { error: "غير متاح" } }),
		);
		let downloads = 0;
		p.on("download", () => downloads++);
		await q.getByRole("button", { name: "تصدير تقرير الجودة CSV" }).click();
		await expect(q.getByRole("alert")).toBeVisible();
		await expect(results).toHaveCount(0);
		expect(downloads).toBe(0);
		const scoped = await signIn(browser, "editor@akhbar.tv", {
			serviceWorkers: "block",
		});
		try {
			await scoped.page.goto("/reports");
			await scoped.page.evaluate(() =>
				localStorage.setItem("nrcs-ui-style", "midone"),
			);
			await scoped.page.evaluate(() =>
				localStorage.setItem("nrcs-theme", "dark"),
			);
			await scoped.page.reload();
			await scoped.page
				.getByRole("button", { name: "الرقابة والجودة", exact: true })
				.click();
			const s = scoped.page.getByRole("region", { name: "الرقابة والجودة" });
			await expect(
				s
					.getByLabel("المحطة", { exact: true })
					.locator('option[value="beirut"]'),
			).toHaveCount(0);
			expect(
				(
					await scoped.page.request.get(
						"/api/v1/data/operational-task-summary",
						{ params: { station: "beirut", from: day, to: day } },
					)
				).status(),
			).toBe(404);
			await s.getByRole("button", { name: "عرض تقرير الجودة" }).click();
			await expect(
				s.getByRole("region", { name: "نتائج الرقابة والجودة" }),
			).toBeVisible();
			await expect(scoped.page.locator("html")).toHaveClass(/dark/);
			await scoped.page.screenshot({
				path: info.outputPath("quality-dark-1440.png"),
			});
		} finally {
			await scoped.page.context().close();
		}
		const trainee = await signIn(browser, "trainee@akhbar.tv", {
			serviceWorkers: "block",
		});
		try {
			await trainee.page.goto("/reports");
			await expect(
				trainee.page.getByRole("button", {
					name: "الرقابة والجودة",
					exact: true,
				}),
			).toHaveCount(0);
		} finally {
			await trainee.page.context().close();
		}
	} finally {
		await admin.page.context().close();
	}
});

test("quality editorial and work-log views match their authorized live aggregate, including empty periods", async ({
	browser,
}) => {
	const manager = await signIn(browser, "admin@akhbar.tv", {
		serviceWorkers: "block",
	});
	try {
		const p = manager.page;
		await p.goto("/reports");
		await p
			.getByRole("button", { name: "الرقابة والجودة", exact: true })
			.click();
		const q = p.getByRole("region", { name: "الرقابة والجودة" }),
			results = q.getByRole("region", { name: "نتائج الرقابة والجودة" });
		const ar = new Intl.NumberFormat("ar", { maximumFractionDigits: 2 });
		await q.getByRole("button", { name: "رقابة التحرير" }).click();
		await q.getByLabel("المحطة", { exact: true }).selectOption("gaza");
		await q.getByLabel("من تاريخ", { exact: true }).fill("2024-01-01");
		await q.getByLabel("إلى تاريخ", { exact: true }).fill("2024-01-31");
		const [news] = await Promise.all([
			p.waitForResponse(
				(r) => r.url().includes("/api/v1/reports/news?") && r.ok(),
			),
			q.getByRole("button", { name: "عرض تقرير الجودة" }).click(),
		]);
		const n = (await news.json()).data;
		await expect(
			results.getByTestId("quality-review").locator("dd"),
		).toHaveText(ar.format(n.totals.review));
		await expect(
			results.getByTestId("quality-approvalMinutes").locator("dd"),
		).toHaveText(
			n.avgApprovalMinutes === null
				? "غير متاح"
				: ar.format(n.avgApprovalMinutes),
		);
		await q.getByRole("button", { name: "رقابة سجل العمل" }).click();
		await q.getByLabel("المحطة", { exact: true }).selectOption("gaza");
		const [work] = await Promise.all([
			p.waitForResponse((r) => r.url().includes("/api/v1/work-log?") && r.ok()),
			q.getByRole("button", { name: "عرض تقرير الجودة" }).click(),
		]);
		const w = await work.json();
		expect(w.canReport).toBe(true);
		await expect(
			results.getByTestId("quality-returned").locator("dd"),
		).toHaveText(ar.format(w.report.totals.returned));
		await expect(
			results.getByTestId("quality-counted").locator("dd"),
		).toHaveText(ar.format(w.report.totals.counted));
		expect(manager.errors).toEqual([]);
	} finally {
		await manager.page.context().close();
	}
});
