import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

for (const theme of ["light", "dark"] as const)
test(`shows exact-station task exceptions and no fabricated durations on mobile or desktop (${theme})`, async ({
	browser,
}, testInfo) => {
	const { page, errors, close } = await signIn(browser, "admin@akhbar.tv", {
		viewport: { width: 390, height: 844 },
	});
	try {
		const rows = [
			{
				station: "gaza",
				id: `ops-gaza-review-${theme}`,
				title: `استكمال تقرير المحطة الأولى (${theme})`,
			},
			{
				station: "beirut",
				id: `ops-beirut-review-${theme}`,
				title: `استكمال تقرير المحطة الثانية (${theme})`,
			},
		];
		const response = await page.request.post("/api/v1/data/sync", {
			headers: { "X-NRCS-Client": "web" },
			data: {
				ops: rows.map((row) => ({
					c: "tasks",
					op: "upsert",
					id: row.id,
					d: {
						id: row.id,
						title: row.title,
						stationId: row.station,
						status: "TODO",
						priority: "NORMAL",
						dueDate: "2024-01-02",
					},
				})),
			},
		});
		expect(response.ok()).toBe(true);
		expect(
			(await response.json()).results.map((item: { ok: boolean }) => item.ok),
		).toEqual([true, true]);
		await page.addInitScript((value) => localStorage.setItem("nrcs-theme", value), theme);
		await page.goto("/reports");
		const panel = page.getByRole("region", { name: "تشغيل المهام حسب المحطة" });
		const station = panel.getByRole("combobox", { name: "محطة تقرير المهام" });
		await expect(station).toBeVisible();
		await station.selectOption("gaza");
		await panel.getByLabel("من تاريخ", { exact: true }).fill("2024-01-01");
		await panel.getByLabel("إلى تاريخ", { exact: true }).fill("2024-01-31");
		const submit = panel.getByRole("button", { name: "عرض تقرير المهام" });
		await submit.focus();
		await expect(submit).toBeFocused();
		await submit.press("Enter");
		await expect(
			panel.getByRole("link", { name: rows[0].title }),
		).toBeVisible();
		const ages = panel.getByRole("region", { name: "العمر في الحالة الحالية" });
		await expect(ages.getByRole("table")).toBeVisible();
		await expect(ages.getByRole("columnheader", { name: "مدة غير معروفة" })).toBeVisible();
		await expect(ages.getByRole("rowheader", { name: "مطلوبة" })).toBeVisible();
		await expect(ages.getByText("لا يقيس وقت العمل الفعلي")).toBeVisible();
		expect(await ages.evaluate((node) => getComputedStyle(node).direction)).toBe("rtl");
		expect(await ages.getByRole("table").evaluate((el) => el.scrollWidth <= el.closest("section")!.clientWidth)).toBe(true);
		await expect(panel.getByRole("link", { name: rows[1].title })).toHaveCount(
			0,
		);
		await expect(
			panel.getByText("لا توجد مدة موثقة تُحتسب لهذه الفترة."),
		).toBeVisible();
		const completedTiming = panel.getByRole("region", { name: "مدد المهام المكتملة" });
		await expect(completedTiming.getByText("لا توجد مدة موثقة تُحتسب لهذه الفترة.")).toBeVisible();
		await expect(completedTiming.getByText("٠ ثانية", { exact: true })).toHaveCount(0);
		await expect(completedTiming.getByRole("table")).toHaveCount(0);
		await expect(panel.getByText("آخر تحديث:", { exact: false })).toBeVisible();
		expect(
			await panel.evaluate((node) => node.scrollWidth <= node.clientWidth),
		).toBe(true);
		await panel.screenshot({
			path: testInfo.outputPath("task-report-mobile.png"),
		});

		await station.selectOption("beirut");
		await expect(ages).toHaveCount(0);
		await expect(panel.getByRole("link", { name: rows[0].title })).toHaveCount(
			0,
		);
		await submit.click();
		await expect(
			panel.getByRole("link", { name: rows[1].title }),
		).toBeVisible();
		await expect(panel.getByRole("link", { name: rows[0].title })).toHaveCount(
			0,
		);
		await expect(
			panel.getByRole("region", { name: "تقارير إنجاز العمل" }),
		).toHaveCount(0);
		await expect(
			page.getByRole("region", { name: "تقارير إنجاز العمل" }),
		).toBeVisible();
		await page.setViewportSize({ width: 1440, height: 900 });
		await expect(ages.getByRole("table")).toBeVisible();
		expect(
			await panel.evaluate((node) => node.scrollWidth <= node.clientWidth),
		).toBe(true);
		await panel.screenshot({
			path: testInfo.outputPath("task-report-desktop.png"),
		});
		await panel.getByRole("link", { name: rows[1].title }).click();
		await expect(page).toHaveURL(new RegExp(`/tasks/${rows[1].id}$`));
		expect(errors).toEqual([]);
	} finally {
		await close();
	}
});

test("exports just the reviewed task report and refuses after permission changes", async ({
	browser,
}) => {
	const { page, close } = await signIn(browser, "admin@akhbar.tv");
	const api = "**/api/v1/data/operational-task-summary?*";
	try {
		await page.goto("/reports");
		const panel = page.getByRole("region", { name: "تشغيل المهام حسب المحطة" });
		await panel
			.getByRole("combobox", { name: "محطة تقرير المهام" })
			.selectOption("gaza");
		await panel.getByLabel("من تاريخ", { exact: true }).fill("2024-01-01");
		await panel.getByLabel("إلى تاريخ", { exact: true }).fill("2024-01-31");
		await panel.getByRole("button", { name: "عرض تقرير المهام" }).click();
		const controls = panel.getByRole("group", {
			name: "تصدير تقرير المهام الحالي",
		});
		const csv = controls.getByRole("button", {
			name: "تصدير تقرير المهام CSV",
		});
		const preview = controls.getByRole("button", {
			name: "معاينة طباعة تقرير المهام",
		});
		const [file] = await Promise.all([
			page.waitForEvent("download"),
			csv.click(),
		]);
		expect(file.suggestedFilename()).toBe(
			"تشغيل المهام - غزة - 2024-01-01 - 2024-01-31.csv",
		);

		await preview.click();
		const dialog = page.getByRole("dialog", { name: "معاينة الطباعة" });
		await expect(dialog).toBeVisible();
		await expect(
			dialog.getByText("تقرير تشغيل المهام حسب المحطة"),
		).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);

		await page.route(api, (route) =>
			route.fulfill({ status: 403, json: { error: "لم يعد مسموحًا" } }),
		);
		await csv.click();
		await expect(panel.getByRole("alert")).toContainText("لم يُصدّر شيء");
		await expect(controls).toHaveCount(0);
	} finally {
		await close();
	}
});

test("distinguishes measured tasks, a missing duration, and incomplete coverage", async ({ browser }) => {
	const { page, close } = await signIn(browser, "admin@akhbar.tv", {
		viewport: { width: 390, height: 844 },
	});
	try {
		await page.route("**/api/v1/data/operational-task-summary?*", async (route) => {
			const to = new URL(route.request().url()).searchParams.get("to");
			if (to === "2024-02-03")
				return route.fulfill({ status: 403, json: { error: "لم يعد مسموحًا" } });
			const response = await route.fetch();
			const json = await response.json();
			const report = json.data.report;
			const timing = report.completedTiming;
			timing.sampleSize = to === "2024-01-31" ? 2 : 0;
			if (to === "2024-01-31") timing.coverage = { datedTotal: 4, missingTiming: 2, ratio: 0.5 };
			else if (to === "2024-02-01") timing.coverage = { datedTotal: 0, missingTiming: 0, ratio: null };
			else {
				delete timing.coverage;
				report.sourceComplete = false;
			}
			await route.fulfill({ response, json });
		});

		await page.goto("/reports");
		const panel = page.getByRole("region", { name: "تشغيل المهام حسب المحطة" });
		const timing = panel.getByRole("region", { name: "مدد المهام المكتملة" });
		await panel.getByRole("combobox", { name: "محطة تقرير المهام" }).selectOption("gaza");
		await panel.getByLabel("من تاريخ", { exact: true }).fill("2024-01-01");
		const showUntil = async (date: string) => {
			await panel.getByLabel("إلى تاريخ", { exact: true }).fill(date);
			await expect(timing).toHaveCount(0);
			await panel.getByRole("button", { name: "عرض تقرير المهام" }).click();
		};

		await showUntil("2024-01-31");
		await expect(timing).toContainText(/[2٢] من أصل [4٤] مهمة لها تاريخ إكمال/);
		await expect(timing).toContainText(/لم يمكن قياس مدة [2٢] مهمة\./);
		await expect(timing.getByRole("table")).toBeVisible();
		expect(await timing.evaluate((el) => getComputedStyle(el).direction)).toBe("rtl");
		expect(await timing.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
		await page.setViewportSize({ width: 1440, height: 900 });
		expect(await timing.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

		await showUntil("2024-02-01");
		await expect(timing).toContainText("لا توجد مهام لها تاريخ إكمال موثّق ضمن الفترة.");
		await expect(timing.getByRole("table")).toHaveCount(0);
		await showUntil("2024-02-02");
		await expect(timing).toContainText("لا تتوفر أعداد التغطية الكاملة لهذه الفترة.");
		await expect(timing).not.toContainText("من أصل");
		await showUntil("2024-02-03");
		await expect(panel.getByRole("alert")).toContainText("هذا التقرير غير متاح للمحطة المحددة بحسابك.");
		await expect(timing).toHaveCount(0);
	} finally {
		await close();
	}
});
