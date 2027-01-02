import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { DEFAULT_STATIONS } from "../../src/shared/stations";
import { signIn } from "./helpers";

async function expectNoAxeViolations(
	page: import("@playwright/test").Page,
	scope: string,
) {
	await page.addScriptTag({ url: "/axe-test.js" });
	const results = await page.locator(scope).evaluate(async (element) =>
		(window as any).axe.run(element, {
			runOnly: {
				type: "tag",
				values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
			},
		}),
	);
	expect(
		results.violations.map((issue: any) => ({
			id: issue.id,
			impact: issue.impact,
			nodes: issue.nodes.length,
		})),
	).toEqual([]);
}

test("a targeted rich announcement reaches its station, tracks open and acknowledgement, and reports recipients", async ({
	browser,
}) => {
	// Serve axe through the test route, not the service worker's HTML fallback.
	const writer = await signIn(browser, "admin@akhbar.tv", {
		serviceWorkers: "block",
		viewport: { width: 1440, height: 1000 },
	});
	const recipient = await signIn(browser, "editor@akhbar.tv", {
		serviceWorkers: "block",
		viewport: { width: 390, height: 900 },
	});
	const title = `تعميم محطة ${Date.now()}`;
	const headers = { "X-NRCS-Client": "web" };
	try {
		for (const page of [writer.page, recipient.page]) {
			await page.route("**/axe-test.js", (route) =>
				route.fulfill({
					status: 200,
					contentType: "application/javascript",
					body: readFileSync("node_modules/axe-core/axe.min.js", "utf8"),
				}),
			);
		}
		const initialData = await (
			await writer.page.request.get("/api/v1/data")
		).json();
		const recipientRow = initialData.collections.users.find(
			(row: any) => row.d.email === "editor@akhbar.tv",
		);
		const recipientUser = recipientRow.d;
		const settingsRow = initialData.collections.settings[0];
		const stations = settingsRow.d.stations ?? DEFAULT_STATIONS;
		const station =
			stations.find((row: any) => row.id === recipientUser.stationId) ??
			stations[0];
		expect(station).toBeTruthy();
		const setup = await writer.page.request.post("/api/v1/data/sync", {
			headers,
			data: {
				ops: [
					{
						c: "settings",
						op: "upsert",
						id: settingsRow.id,
						baseV: settingsRow.v,
						d: { ...settingsRow.d, stations },
					},
					{
						c: "users",
						op: "upsert",
						id: recipientRow.id,
						baseV: recipientRow.v,
						d: { ...recipientUser, stationId: station.id },
					},
				],
			},
		});
		expect(setup.ok()).toBe(true);
		recipientUser.stationId = station.id;
		await writer.page.reload();
		await recipient.page.reload();
		const recipientRequests: string[] = [];
		recipient.page.on("request", (request) => {
			if (request.url().includes("/api/v1/announcements/"))
				recipientRequests.push(
					`${request.method()} ${new URL(request.url()).pathname}`,
				);
		});

		await recipient.page.goto("/announcements");
		await writer.page.goto("/announcements");
		await expectNoAxeViolations(writer.page, "#app-main");
		await writer.page
			.getByRole("button", { name: "تعميم جديد", exact: true })
			.click();
		await writer.page.getByLabel("العنوان").fill(title);
		await writer.page.getByLabel("محطات محددة").check();
		await writer.page.getByLabel(new RegExp(station.name)).check();
		await writer.page
			.getByRole("button", { name: "عرض وتحرير شيفرة HTML" })
			.click();
		await writer.page
			.getByRole("textbox", { name: "شيفرة HTML لنص التعميم" })
			.fill(
				'<p>يرجى <strong>مراجعة هذا التعميم</strong> وتأكيد الاطلاع.</p><p><a href="https://example.com">تفاصيل إضافية</a></p>',
			);
		await writer.page
			.getByRole("button", { name: "العودة إلى المحرر المرئي" })
			.click();
		await writer.page.getByRole("button", { name: "معاينة التعميم" }).click();
		await expect(
			writer.page.getByRole("region", { name: "معاينة التعميم" }),
		).toContainText("مراجعة هذا التعميم");
		const preview = writer.page.getByRole("region", { name: "معاينة التعميم" });
		await expect(preview).toContainText("شريط المتابعة");
		await expect(preview).toContainText(station.name);
		await expect(preview).toContainText("مدة العرض");
		await writer.page
			.getByRole("button", { name: "نشر للجمهور المحدد" })
			.click();
		await expect(writer.page.getByText(/سيظهر التعميم للجمهور التالي/)).toContainText(station.name);
		await writer.page.getByRole("button", { name: "العودة للتحرير" }).click();
		await expect(writer.page.getByLabel("العنوان")).toHaveValue(title);
		await writer.page.getByRole("button", { name: "نشر للجمهور المحدد" }).click();
		await writer.page.getByRole("button", { name: "تأكيد النشر", exact: true }).click();
		await expect(writer.page.getByText(title, { exact: true })).toBeVisible();
		await expect(writer.page.getByRole("alertdialog")).toHaveCount(0);
		await writer.page.screenshot({
			path: "test-results/announcements-desktop-1440.png",
			fullPage: true,
		});

		const alert = recipient.page.getByRole("alertdialog", {
			name: "تعميم إداري جديد",
		});
		await expect(alert).toBeVisible({ timeout: 10000 });
		await expect(alert.locator("strong")).toHaveText("مراجعة هذا التعميم");
		await expect
			.poll(() => recipientRequests.some((item) => item.includes("/view")))
			.toBe(true);
		await recipient.page.screenshot({
			path: "test-results/announcements-mobile-390.png",
			fullPage: true,
		});
		await expectNoAxeViolations(recipient.page, "[role=alertdialog]");
		await alert.getByRole("button", { name: "قراءة النص كاملاً" }).click();
		await expect
			.poll(() => recipientRequests.some((item) => item.includes("/open")))
			.toBe(true);
		await alert.getByRole("button", { name: "تم الاطلاع" }).click();
		await expect(alert).toHaveCount(0);
		await expect
			.poll(() => recipientRequests.some((item) => item.includes("/ack")))
			.toBe(true);

		await recipient.page.reload();
		await expect(recipient.page.getByRole("alertdialog")).toHaveCount(0);
		await recipient.page.goto("/announcements");
		await expect(recipient.page.getByText(/أكدت الاطلاع/)).toBeVisible();
		await writer.page.reload();
		await writer.page.getByRole("button", { name: "تقرير الاطلاع" }).click();
		const report = writer.page.getByRole("dialog", { name: /تقرير الاطلاع/ });
		await expect(report).toBeVisible();
		await expect(report).toContainText(recipientUser.fullName);
		await expect(report).toContainText("فتح 1");
		await expect(report).toContainText("أكد الاطلاع");
		await expectNoAxeViolations(writer.page, "[role=dialog]");
		// Recheck the first frame even when the runner has already finished the entrance.
		await report.evaluate((element) => {
			const dialog = element as HTMLElement;
			dialog.style.animationName = "none";
			void dialog.offsetHeight;
			dialog.style.animationPlayState = "paused";
			dialog.style.removeProperty("animation-name");
		});
		await expectNoAxeViolations(writer.page, "[role=dialog]");
		await report.evaluate((element) =>
			(element as HTMLElement).style.removeProperty("animation-play-state"),
		);
		const downloadPromise = writer.page.waitForEvent("download");
		await report.getByRole("button", { name: "تنزيل CSV" }).click();
		expect((await downloadPromise).suggestedFilename()).toContain(".csv");
		expect(recipient.errors).toEqual([]);
		expect(writer.errors).toEqual([]);
	} finally {
		await recipient.page.context().close();
		await writer.page.context().close();
	}
});
