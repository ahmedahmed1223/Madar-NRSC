import { expect, test, type Page } from "@playwright/test";
import { openSettingsSection, signIn } from "./helpers";

const base = "/api/v1/aq-tasks/settings";
async function openDraft(page: Page) {
	await page.goto("/settings");
	await openSettingsSection(page, "التخزين");
	await page.getByRole("tab", { name: "اتصال الخدمات" }).click();
	await page.getByText("ربط AQ Tasks", { exact: true }).click();
	return page.getByRole("group", { name: "ربط AQ Tasks" });
}

test("saves only a draft, recovers a conflicting edit and reopens on a phone without horizontal overflow", async ({
	browser,
}) => {
	const admin = await signIn(browser, "admin@akhbar.tv", {
		viewport: { width: 1440, height: 900 },
	});
	const { page } = admin;
	const external: string[] = [];
	page.on("request", (req) => {
		if (new URL(req.url()).hostname.endsWith(".aq-fixture.invalid"))
			external.push(req.url());
	});
	try {
		const form = await openDraft(page);
		const options = form.getByRole("combobox", { name: "المحطة", exact: true });
		await expect(options).toBeVisible();
		const initial = await (await page.request.get(base)).json();
		const station = initial.draft?.stationId ?? initial.stations[0].id;
		if (!initial.draft) {
			await options.selectOption(station);
			await form
				.getByRole("textbox", { name: "معرّف الاتصال" })
				.fill("aq-browser-training");
		}
		await form
			.getByRole("textbox", { name: "نطاق روابط AQ Tasks" })
			.fill("https://new.aq-fixture.invalid");
		await form
			.getByRole("button", { name: "حفظ المسودة", exact: true })
			.click();
		await expect(
			form.getByRole("status").filter({ hasText: "لم يُفعَّل استقبال الدفعات" }),
		).toBeVisible();
		await expect(options).toBeDisabled();
		const current = (await (await page.request.get(base)).json()).draft;
		const competing = await page.request.put(base + "/" + station, {
			headers: { "X-NRCS-Client": "web" },
			data: {
				revision: current.revision,
				connectionId: current.connectionId,
				origin: "https://competing.aq-fixture.invalid",
			},
		});
		expect(competing.ok()).toBe(true);
		await form
			.getByRole("textbox", { name: "نطاق روابط AQ Tasks" })
			.fill("https://stale.aq-fixture.invalid");
		await form
			.getByRole("button", { name: "حفظ المسودة", exact: true })
			.click();
		await expect(form.getByRole("alert")).toContainText("تغيّرت المسودة");
		await form
			.getByRole("button", { name: "تحميل آخر نسخة بدل تعديلاتي" })
			.click();
		await expect(
			form.getByRole("textbox", { name: "نطاق روابط AQ Tasks" }),
		).toHaveValue("https://competing.aq-fixture.invalid");

		await page.setViewportSize({ width: 390, height: 844 });
		const phone = await openDraft(page);
		await expect(
			phone.getByRole("textbox", { name: "نطاق روابط AQ Tasks" }),
		).toHaveValue("https://competing.aq-fixture.invalid");
		expect(
			await page.evaluate(
				() => document.documentElement.scrollWidth <= window.innerWidth,
			),
		).toBe(true);
		await expect(
			phone.getByRole("button", { name: /تشغيل|تفعيل|اختبار/ }),
		).toHaveCount(0);
		expect(external).toEqual([]);
	} finally {
		await admin.close();
	}
});
