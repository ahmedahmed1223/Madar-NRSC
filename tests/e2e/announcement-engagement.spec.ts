import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { signIn } from "./helpers";

const base = "/api/v1/announcements";
const poll = ["قبل اجتماع التحرير", "بعد اجتماع التحرير"];

async function publish(page: Page, kind: "poll" | "suggestion", title: string, question: string) {
	await page.goto("/announcements");
	await page.getByRole("button", { name: "تعميم جديد", exact: true }).click();
	await page.getByLabel("العنوان").fill(title);
	await page.getByRole("button", { name: "عرض وتحرير شيفرة HTML" }).click();
	await page.getByRole("textbox", { name: "شيفرة HTML لنص التعميم" }).fill("<p>شاركنا رأيك لتنسيق جدول المناوبات.</p>");
	await page.getByRole("button", { name: "العودة إلى المحرر المرئي" }).click();
	await page.getByRole("combobox", { name: "نوع التفاعل" }).selectOption(kind);
	await page.getByLabel("سؤال التفاعل").fill(question);
	if (kind === "poll") {
		await expect(page.getByRole("radio", { name: "نافذة منبثقة" })).toBeChecked();
		await page.getByLabel("الخيار 1", { exact: true }).fill(poll[0]);
		await page.getByLabel("الخيار 2", { exact: true }).fill(poll[1]);
		await page.getByRole("button", { name: "بعد يوم", exact: true }).click();
		await page.getByRole("button", { name: "معاينة التعميم" }).click();
		const preview = page.getByRole("region", { name: "معاينة التعميم" });
		await expect(preview).toContainText(question);
		await expect(preview).toContainText(poll[1]);
		await page.getByLabel("سؤال التفاعل").scrollIntoViewIfNeeded();
		await page.screenshot({ path: "test-results/announcement-poll-composer.png" });
	} else {
		await page.getByRole("radio", { name: "إشعار فقط" }).check();
	}
	await page.getByRole("button", { name: "نشر للجميع" }).click();
	const published = page.waitForResponse(res => res.url().endsWith(base) && res.request().method() === "POST");
	await page.getByRole("button", { name: "تأكيد النشر", exact: true }).click();
	const response = await published;
	expect(response.ok()).toBe(true);
	const { row } = await response.json();
	expect(row).toMatchObject({ title, interaction: { kind, question }, presentation: kind === "poll" ? "popup" : "inbox" });
	await expect(page.getByText(title, { exact: true })).toBeVisible();
	return row.id as string;
}

test("a named poll response can change without acknowledging and the latest answer appears in the report and CSV", async ({ browser }) => {
	test.setTimeout(100_000);
	const writer = await signIn(browser, "admin@akhbar.tv");
	const reader = await signIn(browser, "editor@akhbar.tv", { viewport: { width: 390, height: 844 } });
	try {
		const title = `تنسيق المناوبة ${Date.now()}`;
		const question = "متى يناسبك تسليم المناوبة؟";
		const user = (await (await reader.page.request.get("/api/v1/auth/me")).json()).user;
		const id = await publish(writer.page, "poll", title, question);
		const reportState = async () => (await (await writer.page.request.get(`${base}/${id}/report`)).json()).data;
		const alert = reader.page.getByRole("alertdialog", { name: "تعميم إداري جديد" });
		await expect(alert).toContainText(question, { timeout: 22000 });
		await expect.poll(async () => (await reportState()).displayed).toBe(1);
		await alert.getByRole("radio", { name: poll[0] }).check();
		await reader.page.screenshot({ path: "test-results/announcement-poll-mobile.png" });
		await alert.getByRole("button", { name: "إرسال الإجابة" }).click();
		await expect(alert.getByRole("status").filter({ hasText: "حُفظت إجابتك" })).toBeVisible();
		const first = await reportState();
		expect(first).toMatchObject({ responded: 1, acknowledged: 0 });
		expect(first.recipients).toContainEqual(expect.objectContaining({
			userId: user.id, response: expect.objectContaining({ answer: poll[0] }),
		}));
		await reader.page.setViewportSize({ width: 844, height: 390 });
		await alert.getByRole("radio", { name: poll[1] }).check();
		await alert.getByRole("button", { name: "تحديث الإجابة" }).click();
		await expect(alert.getByRole("status").filter({ hasText: "حُفظت إجابتك" })).toBeVisible();
		await reader.page.screenshot({ path: "test-results/announcement-poll-landscape.png" });
		expect(await alert.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
		await reader.page.reload();
		await expect(alert.getByRole("radio", { name: poll[1] })).toBeChecked();
		expect(await reportState()).toMatchObject({ displayed: 1, responded: 1, acknowledged: 0 });
		await alert.getByRole("button", { name: "تم الاطلاع" }).click();
		await expect(alert).toHaveCount(0);
		expect(await reportState()).toMatchObject({ displayed: 1, responded: 1, acknowledged: 1 });

		await writer.page.reload();
		const article = writer.page.getByRole("article").filter({ hasText: title });
		await article.getByRole("button", { name: "تقرير الاطلاع" }).click();
		const report = writer.page.getByRole("dialog", { name: /تقرير الاطلاع/ });
		const line = report.getByRole("listitem").filter({ hasText: user.fullName });
		await expect(line).toContainText(poll[1]);
		await expect(line).not.toContainText(poll[0]);
		await expect(line).toContainText("من أول ظهور إلى التأكيد");
		await writer.page.screenshot({ path: "test-results/announcement-poll-report.png" });
		const download = writer.page.waitForEvent("download");
		await report.getByRole("button", { name: "تنزيل CSV" }).click();
		const csv = await readFile(await (await download).path(), "utf8");
		expect(csv).toContain("من أول ظهور إلى التأكيد (ثانية)");
		const exported = csv.split(/\r?\n/).find(row => row.includes(user.fullName));
		expect(exported).toContain(poll[1]);
		expect(exported).not.toContain(poll[0]);
		expect([...writer.errors, ...reader.errors]).toEqual([]);
	} finally {
		await reader.page.context().close();
		await writer.page.context().close();
	}
});

test("an inbox suggestion opens from its notification link without an alert and persists the reply", async ({ browser }) => {
	const writer = await signIn(browser, "admin@akhbar.tv");
	const reader = await signIn(browser, "editor@akhbar.tv", { viewport: { width: 390, height: 844 } });
	try {
		const title = `اقتراح للمناوبة ${Date.now()}`;
		const question = "كيف نحسّن تسليم المناوبة؟";
		const answer = "أقترح مشاركة قائمة المهام قبل الاجتماع.";
		const id = await publish(writer.page, "suggestion", title, question);
		const { collections } = await (await reader.page.request.get("/api/v1/data")).json();
		const notice = collections.notifications.find((row: { d: { message: string } }) => row.d.message === title);
		expect(notice?.d.linkUrl).toBe(`/announcements/${encodeURIComponent(id)}`);
		await reader.page.goto(notice.d.linkUrl);
		const detail = reader.page.getByRole("dialog", { name: title });
		await expect(detail).toContainText(question);
		await expect(reader.page.getByRole("alertdialog")).toHaveCount(0);
		await detail.getByRole("textbox", { name: "إجابتك" }).fill(answer);
		await detail.getByRole("button", { name: "إرسال الإجابة" }).click();
		await expect(detail.getByText(/حُفظت إجابتك/)).toBeVisible();
		await reader.page.screenshot({ path: "test-results/announcement-suggestion-mobile.png" });
		await reader.page.goto(notice.d.linkUrl);
		await expect(detail.getByRole("textbox", { name: "إجابتك" })).toHaveValue(answer);
		await expect(reader.page.getByRole("alertdialog")).toHaveCount(0);
		const { data } = await (await writer.page.request.get(`${base}/${id}/report`)).json();
		expect(data).toMatchObject({ responded: 1, acknowledged: 0 });
		expect(data.recipients).toContainEqual(expect.objectContaining({ response: expect.objectContaining({ answer }) }));
		expect([...writer.errors, ...reader.errors]).toEqual([]);
	} finally {
		await reader.page.context().close();
		await writer.page.context().close();
	}
});
