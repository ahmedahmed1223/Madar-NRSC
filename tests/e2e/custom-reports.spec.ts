import { expect, test } from "@playwright/test";
import { signIn, stationDay } from "./helpers";
import { readFile } from "node:fs/promises";
import { TASK_STATUS_LABELS } from "../../src/shared/labels";

test("builds, saves and reopens a scoped custom task report with genuine values and exports only a fresh snapshot", async ({
	browser,
}, info) => {
	const { page, errors } = await signIn(browser, "admin@akhbar.tv", {
		viewport: { width: 390, height: 844 },
		// The denied export below must reach page.route, even after reloading the app.
		serviceWorkers: "block",
		beforeNavigate: async (p) => {
			await p.addInitScript(() =>
				localStorage.setItem("nrcs-ui-style", "midone"),
			);
		},
	});
	try {
		const ops = ["gaza", "beirut"].map((station) => ({
			c: "tasks",
			op: "upsert",
			id: "custom-report-fixture-" + station,
			d: {
				id: "custom-report-fixture-" + station,
				title: "اختبار تقرير مخصص",
				stationId: station,
				status: "TODO",
				priority: "NORMAL",
			},
		}));
		const saved = await page.request.post("/api/v1/data/sync", {
			headers: { "X-NRCS-Client": "web" },
			data: { ops },
		});
		expect(
			(await saved.json()).results.map((x: { ok: boolean }) => x.ok),
		).toEqual([true, true]);
		const day = await stationDay(page);
		const url =
			"/api/v1/data/operational-task-summary?" +
			new URLSearchParams({ station: "gaza", from: day, to: day });
		const expected = (await (await page.request.get(url)).json()).data.report
			.openByStage.TODO;
		expect(expected).toBeGreaterThan(0);
		await page.goto("/reports");
		await page.getByRole("button", { name: "عرض كل أقسام التقارير" }).click();
		await page.getByRole("searchbox", { name: "بحث في التقارير" }).fill("المخصصة");
		await expect(
			page.getByRole("button", { name: "منشئ التقارير المخصصة" }),
		).toBeVisible();
		await page.getByRole("button", { name: "منشئ التقارير المخصصة" }).click();
		const builder = page.getByRole("region", { name: "منشئ التقارير المخصصة" });
		await builder.getByLabel("نوع التقرير").selectOption("task-open");
		await builder.getByLabel("المحطة", { exact: true }).selectOption("gaza");
		await builder.getByRole("button", { name: "عرض التقرير المخصص" }).click();
		const result = builder.getByRole("region", {
			name: "نتائج التقرير المخصص",
		});
		const row = result
			.getByRole("row")
			.filter({ hasText: TASK_STATUS_LABELS.TODO });
		await expect(row).toBeVisible();
		await expect(result).toBeFocused();
		await expect(row.getByRole("cell").last()).toHaveText(
			new Intl.NumberFormat("ar").format(expected),
		);
		await expect(result).toContainText("الحالة الحالية");
		await builder.getByLabel("اسم القالب").fill("نطاق اختبار غزة");
		await builder
			.getByRole("button", { name: "حفظ القالب على هذا الجهاز" })
			.click();
		await expect(
			builder
				.getByLabel("القوالب المحفوظة")
				.locator("option", { hasText: "نطاق اختبار غزة" }),
		).toHaveCount(1);
		await page.reload();
		await expect(
			page.getByRole("button", { name: "منشئ التقارير المخصصة" }),
		).toBeVisible();
		await page.getByRole("button", { name: "منشئ التقارير المخصصة" }).click();
		await builder
			.getByLabel("القوالب المحفوظة")
			.selectOption({ label: "نطاق اختبار غزة" });
		await builder.getByRole("button", { name: "استخدام القالب" }).click();
		await expect(builder.getByLabel("نوع التقرير")).toHaveValue("task-open");
		await expect(builder.getByLabel("المحطة", { exact: true })).toHaveValue(
			"gaza",
		);
		await expect(result).toHaveCount(0);
		await builder.getByRole("button", { name: "عرض التقرير المخصص" }).click();
		await expect(row).toBeVisible();
		const download = page.waitForEvent("download");
		await builder
			.getByRole("button", { name: "تصدير التقرير المخصص CSV" })
			.click();
		const csv = await readFile((await (await download).path())!, "utf8");
		expect(csv).toContain(TASK_STATUS_LABELS.TODO);
		expect(csv).toContain(String(expected));
		await expect(builder).toBeVisible();
		await builder.getByRole("button", { name: "معاينة الطباعة" }).click();
		const dialog = page.getByRole("dialog", { name: "معاينة الطباعة" });
		await expect(dialog).toBeVisible();
		await expect(
			dialog.getByText("المهام المفتوحة الآن", { exact: true }),
		).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		for (const width of [320, 390, 768, 1440]) {
			await page.setViewportSize({ width, height: 900 });
			expect(
				await page.evaluate(
					() => document.documentElement.scrollWidth - innerWidth,
				),
			).toBeLessThanOrEqual(1);
			await page.screenshot({
				path: info.outputPath("custom-report-" + width + ".png"),
			});
		}
		// A new denied server response must clear the old result and never export it.
		await page.route("**/api/v1/data/operational-task-summary?*", (r) =>
			r.fulfill({ status: 403, json: { success: false, error: "غير متاح" } }),
		);
		let downloads = 0;
		page.on("download", () => downloads++);
		await builder
			.getByRole("button", { name: "تصدير التقرير المخصص CSV" })
			.click();
		await expect(builder.getByRole("alert")).toContainText(
			"لم يعد التقرير متاحًا",
		);
		await expect(result).toHaveCount(0);
		expect(downloads).toBe(0);
		expect(errors).toEqual([]);
	} finally {
		await page.context().close();
	}
});

test("uses bounded news dates and selected metrics, treats unmeasured task timing as unavailable, and denies trainee", async ({
	browser,
}) => {
	const { page } = await signIn(browser, "admin@akhbar.tv");
	try {
		await page.goto("/reports");
		await expect(
			page.getByRole("button", { name: "منشئ التقارير المخصصة" }),
		).toBeVisible();
		await page.getByRole("button", { name: "منشئ التقارير المخصصة" }).click();
		const b = page.getByRole("region", { name: "منشئ التقارير المخصصة" });
		await b.getByLabel("نوع التقرير").selectOption("news-station");
		await b.getByLabel("من تاريخ", { exact: true }).fill("2024-01-01");
		await b.getByLabel("إلى تاريخ", { exact: true }).fill("2024-01-31");
		await b.getByRole("checkbox", { name: "منشورة", exact: true }).uncheck();
		await b.getByRole("button", { name: "عرض التقرير المخصص" }).click();
		await expect(b.getByRole("status")).toContainText("لا توجد نتائج");
		await b.getByLabel("نوع التقرير").selectOption("task-duration");
		await b.getByLabel("المحطة", { exact: true }).selectOption("gaza");
		await b.getByLabel("من تاريخ", { exact: true }).fill("2024-01-01");
		await b.getByLabel("إلى تاريخ", { exact: true }).fill("2024-01-31");
		await b.getByRole("button", { name: "عرض التقرير المخصص" }).click();
		await expect(
			b.getByRole("row").filter({ hasText: "زمن الدورة" }),
		).toContainText("غير متاح");
		await b.getByLabel("نوع التقرير").selectOption("operations-status");
		await b.getByRole("button", { name: "عرض التقرير المخصص" }).click();
		await expect(
			b.getByRole("region", { name: "نتائج التقرير المخصص" }),
		).toContainText("مكتملة");
	} finally {
		await page.context().close();
	}
	const trainee = await signIn(browser, "trainee@akhbar.tv");
	try {
		await trainee.page.goto("/reports");
		await expect(
			trainee.page.getByRole("button", { name: "منشئ التقارير المخصصة" }),
		).toHaveCount(0);
		expect(
			(await trainee.page.request.get("/api/v1/reports/news")).status(),
		).toBe(403);
	} finally {
		await trainee.page.context().close();
	}
});
