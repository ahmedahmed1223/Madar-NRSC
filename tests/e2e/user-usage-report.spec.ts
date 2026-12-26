import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

test("administrator can customize and export the user activity report with scoped navigation", async ({
	browser,
}, info) => {
	const session = await signIn(browser, "admin@akhbar.tv", {
		serviceWorkers: "block",
		beforeNavigate: async (p) => {
			await p.addInitScript(() =>
				localStorage.setItem("nrcs-ui-style", "midone"),
			);
		},
	});
	try {
		const p = session.page;
		await p.goto("/reports");
		await p
			.getByRole("navigation", { name: "أقسام التقارير" })
			.getByRole("button", { name: "نشاط المستخدمين", exact: true })
			.click();
		await expect(p).toHaveURL(/\/reports\/user-usage$/);
		const report = p.getByTestId("user-usage-report-loaded");
		await expect(report).toBeVisible();
		const customize = p.getByRole("region", { name: "تخصيص التقرير" });
		await customize.getByLabel("عنوان التقرير").fill("تقرير إداري اختبار");
		await expect(
			report.getByRole("heading", { name: "تقرير إداري اختبار" }),
		).toBeVisible();
		await customize.getByLabel("ترتيب التفاعل مع النظام").uncheck();
		await expect(
			report.getByRole("heading", { name: "ترتيب التفاعل مع النظام" }),
		).toHaveCount(0);
		await customize.getByLabel("اسم القالب").fill("قالب اصطناعي");
		await customize.getByRole("button", { name: "حفظ القالب محليًا" }).click();
		await expect(
			customize.getByRole("combobox", { name: "القوالب المحفوظة" }),
		).not.toHaveValue("");
		for (const width of [320, 390, 768, 1440]) {
			await p.setViewportSize({ width, height: 900 });
			expect(
				await p
					.locator("#app-main")
					.evaluate((node) => node.scrollWidth - node.clientWidth),
			).toBeLessThanOrEqual(2);
			await p.screenshot({
				path: info.outputPath("usage-report-" + width + ".png"),
			});
		}
		await p.reload();
		await expect(
			customize.getByRole("option", { name: "قالب اصطناعي" }),
		).toBeAttached();
		await customize
			.getByRole("combobox", { name: "القوالب المحفوظة" })
			.selectOption({ label: "قالب اصطناعي" });
		await expect(customize.getByLabel("عنوان التقرير")).toHaveValue(
			"تقرير إداري اختبار",
		);
		await expect(report).toBeVisible();
		const download = p.waitForEvent("download");
		await report.getByRole("button", { name: "Word", exact: true }).click();
		const file = await download;
		expect(file.suggestedFilename()).toMatch(/\.docx$/);
		await report.getByRole("button", { name: "PDF", exact: true }).click();
		await expect(p.getByRole("dialog")).toBeVisible();
		const frame = p.frameLocator('iframe[title^="معاينة المستند"]');
		await expect(
			frame.getByRole("heading", { name: "تقرير إداري اختبار", exact: true }),
		).toBeVisible();
		await expect(
			frame.getByRole("heading", {
				name: "ترتيب التفاعل مع النظام",
				exact: true,
			}),
		).toHaveCount(0);
		await expect(frame.locator(".madar-brand img")).toBeVisible();
		await expect
			.poll(() =>
				frame
					.locator(".madar-brand img")
					.evaluate((img: HTMLImageElement) => img.naturalWidth),
			)
			.toBeGreaterThan(0);

		expect(session.errors).toEqual([]);
	} finally {
		await session.close();
	}
});

test("restricted user cannot access the named activity report API or navigation", async ({
	browser,
}) => {
	const session = await signIn(browser, "journalist@akhbar.tv", {
		serviceWorkers: "block",
	});
	try {
		const p = session.page;
		await p.goto("/reports/user-usage");
		await expect(
			p.getByRole("button", { name: "نشاط المستخدمين", exact: true }),
		).toHaveCount(0);
		await expect(p.getByTestId("user-usage-report-loaded")).toHaveCount(0);
		const r = await p.request.get(
			"/api/v1/reports/user-usage?from=2026-12-01&to=2026-12-26",
		);
		expect(r.status()).toBe(403);
	} finally {
		await session.close();
	}
});
