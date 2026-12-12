import { expect, test } from "@playwright/test";
import { stationsOf } from "../../src/shared/stations";
import { signIn } from "./helpers";

test("the forecast shortcut requests four closed station weeks and leaves manual periods editable", async ({ browser }) => {
	const { page, close } = await signIn(browser, "admin@akhbar.tv", {
		viewport: { width: 390, height: 844 }, serviceWorkers: "block", timezoneId: "America/Los_Angeles",
	});
	const station = "c06-calendar-test";
	try {
		const { id, d, v } = (await (await page.request.get("/api/v1/data")).json()).collections.settings[0];
		const seed = await page.request.post("/api/v1/data/sync", {
			headers: { "X-NRCS-Client": "web" }, data: { ops: [{
				c: "settings", id, op: "upsert", baseV: v, d: {
					...d, defaultTimezone: "Asia/Gaza",
					stations: [...stationsOf(d), { id: station, name: "محطة اختبار التقويم" }],
				},
			}] },
		});
		expect((await seed.json()).results).toEqual([expect.objectContaining({ ok: true })]);
		await page.goto("/reports");
		const panel = page.getByRole("region", { name: "تشغيل المهام حسب المحطة" });
		const select = panel.getByLabel("محطة تقرير المهام");
		await select.selectOption(station);
		const read = () => page.waitForResponse(response =>
			response.url().includes("/operational-task-summary?") && response.status() === 200);
		const first = read();
		await panel.getByRole("button", { name: "عرض تقرير المهام" }).click();
		const snapshot = (await (await first).json()).data;
		expect(snapshot.stationWarnings.forecast.reason).toBe("closed-four-week-window-required");
		const day = new Date(snapshot.report.stationDay + "T00:00:00Z");
		const lastSunday = day.getTime() - (day.getUTCDay() || 7) * 86_400_000;
		const from = new Date(lastSunday - 27 * 86_400_000).toISOString().slice(0, 10);
		const to = new Date(lastSunday).toISOString().slice(0, 10);
		const shortcut = panel.getByRole("button", { name: "عرض آخر أربعة أسابيع مكتملة للتوقع" });
		await expect(shortcut).toBeVisible();
		await expect(panel).toContainText(from);
		await expect(panel).toContainText(to);
		expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
		const request = read();
		await shortcut.press("Enter");
		const reply = await request;
		expect(Object.fromEntries(new URL(reply.url()).searchParams)).toEqual({ station, from, to });
		expect((await reply.json()).data.stationWarnings.forecast.reason).toBe("insufficient-sample");
		await expect(shortcut).toHaveCount(0);
		await expect(panel.getByLabel("من تاريخ", { exact: true })).toHaveValue(from);
		const end = panel.getByLabel("إلى تاريخ", { exact: true });
		await expect(end).toHaveValue(to);
		await expect(panel.getByText(/العينة المرصودة أقل من الحد المعتمد/)).toBeVisible();
		await expect(panel.getByText(/العبء المتوقع بعد/)).toHaveCount(0);
		await page.setViewportSize({ width: 1440, height: 900 });
		await end.fill(from);
		await expect(panel.getByRole("group", { name: "تصدير تقرير المهام الحالي" })).toHaveCount(0);
		await panel.getByRole("button", { name: "عرض تقرير المهام" }).click();
		await expect(shortcut).toBeVisible();
		await select.selectOption("gaza");
		await expect(shortcut).toHaveCount(0);
	} finally { await close(); }
});
