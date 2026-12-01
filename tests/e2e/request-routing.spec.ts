import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./helpers";
import { sync } from "./work-controls-helpers";

const axeSource = readFileSync(
	createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
	"utf8",
);
async function audit(page: Page) {
	await page.addScriptTag({ content: axeSource });
	const violations = await page.evaluate(async () => {
		const axe = (window as any).axe;
		const result = await axe.run(
			document.querySelector("#app-main") || document,
			{ runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
		);
		return result.violations.map(
			(item: any) =>
				`${item.id}: ${item.nodes.map((node: any) => node.target.join(" ")).join(" | ")}`,
		);
	});
	expect(violations).toEqual([]);
}

test("named department request is routed, claimed, returned with a review note and accepted after redelivery", async ({
	browser,
}) => {
	const admin = await signIn(browser, "admin@akhbar.tv", {
		serviceWorkers: "block",
		bypassCSP: true,
	});
	let sender: Awaited<ReturnType<typeof signIn>> | undefined;
	let receiver: Awaited<ReturnType<typeof signIn>> | undefined;
	try {
		const data = (await (await admin.page.request.get("/api/v1/data")).json())
			.collections;
		await sync(
			admin.page,
			["journalist@akhbar.tv", "media@akhbar.tv"].map((email) => {
				const row = data.users.find((row: any) => row.d.email === email);
				return {
					c: "users",
					id: row.id,
					op: "upsert",
					baseV: row.v,
					d: { ...row.d, stationId: "gaza" },
				};
			}),
		);
		sender = await signIn(browser, "journalist@akhbar.tv", {
			viewport: { width: 390, height: 844 },
			serviceWorkers: "block",
			bypassCSP: true,
		});
		receiver = await signIn(browser, "media@akhbar.tv", {
			serviceWorkers: "block",
			bypassCSP: true,
		});
		const title = "طلب قسم متعدد الحسابات";
		await sender.page.goto("/requests");
		await sender.page
			.getByRole("button", { name: "طلب جديد", exact: true })
			.click();
		const form = sender.page.getByRole("region", {
			name: "طلب من قسم",
			exact: true,
		});
		await form.getByRole("radio", { name: "طلب عام", exact: true }).click();
		await form.getByLabel("محطة التنفيذ", { exact: true }).selectOption("gaza");
		await form
			.getByLabel("القسم المنفذ", { exact: true })
			.selectOption("montage");
		await form.getByLabel("المستلم", { exact: true }).selectOption("usr-7");
		await form.getByLabel("العنوان *", { exact: true }).fill(title);
		await form
			.getByLabel("التفاصيل", { exact: true })
			.fill("تنفيذ المطلوب وتسليم إفادة للمراجعة");
		expect(
			await sender.page.evaluate(
				() => document.documentElement.scrollWidth <= innerWidth,
			),
		).toBe(true);
		await audit(sender.page);
		await sender.page.screenshot({
			path: test.info().outputPath("request-form-390.png"),
			fullPage: true,
		});
		await form
			.getByRole("button", { name: "إرسال الطلب", exact: true })
			.click();
		await expect(form).toHaveCount(0);
		const tabs = sender.page.getByRole("combobox", {
			name: "الطلبات",
			exact: true,
		});
		if (await tabs.isVisible()) await tabs.selectOption("SENT");
		else
			await sender.page
				.getByRole("tab", { name: "طلباتي", exact: true })
				.click();
		await expect(
			sender.page.getByRole("article").filter({ hasText: title }),
		).toBeVisible();
		await receiver.page.goto("/requests");
		const received = receiver.page
			.getByRole("article")
			.filter({ hasText: title });
		await expect(received).toBeVisible();
		const requestRange = receiver.page.getByRole("group", { name: "تاريخ إنشاء الطلب", exact: true });
		await requestRange.getByLabel("من تاريخ", { exact: true }).fill("2099-01-01");
		await expect(received).toHaveCount(0);
		await receiver.page.getByRole("combobox", { name: "ترتيب الطلبات" }).selectOption("due");
		await receiver.page.getByRole("button", { name: "مسح فلاتر الطلبات" }).click();
		await expect(receiver.page.getByRole("combobox", { name: "ترتيب الطلبات" })).toHaveValue("recommended");
		await expect(received).toBeVisible();
		await received
			.getByRole("button", { name: "استلام الطلب", exact: true })
			.click();
		await expect(received.getByText(/تولّى الطلب/)).toBeVisible();
		await received
			.getByRole("button", { name: "تم الإنجاز", exact: true })
			.click();
		await receiver.page
			.getByRole("alertdialog")
			.getByRole("button", { name: "تأكيد الإنجاز", exact: true })
			.click();
		await sender.page.reload();
		await sender.page
			.getByRole("checkbox", { name: "عرض المنجز والمغلق" })
			.check();
		const sent = sender.page.getByRole("article").filter({ hasText: title });
		await expect(
			sent.getByRole("button", { name: "قبول التسليم", exact: true }),
		).toBeVisible();
		await sent.getByRole("button", { name: "إعادة فتح", exact: true }).click();
		const review = sender.page.getByRole("dialog");
		await review
			.getByLabel("ما المطلوب تعديله؟", { exact: true })
			.fill("أضف توثيق المصدر");
		await review.getByRole("button", { name: "موافق", exact: true }).click();
		await expect(
			sent.getByText("ملاحظة المراجعة: أضف توثيق المصدر"),
		).toBeVisible();
		await receiver.page.reload();
		await received
			.getByRole("button", { name: "تم الإنجاز", exact: true })
			.click();
		await receiver.page
			.getByRole("alertdialog")
			.getByRole("button", { name: "تأكيد الإنجاز", exact: true })
			.click();
		await sender.page.reload();
		await sent
			.getByRole("button", { name: "قبول التسليم", exact: true })
			.click();
		await expect(sent.getByText(/^قُبل التسليم/)).toBeVisible();
		await sender.page.setViewportSize({ width: 1440, height: 900 });
		await audit(sender.page);
		await sender.page.screenshot({
			path: test.info().outputPath("requests-1440.png"),
			fullPage: true,
		});
		await sender.page.setViewportSize({ width: 390, height: 844 });
		await audit(sender.page);
		await sender.page.screenshot({
			path: test.info().outputPath("requests-390.png"),
			fullPage: true,
		});
		expect(
			await sender.page.evaluate(
				() => document.documentElement.scrollWidth <= innerWidth,
			),
		).toBe(true);
		expect([...sender.errors, ...receiver.errors]).toEqual([]);
	} finally {
		if (receiver) await receiver.close();
		if (sender) await sender.close();
		await admin.close();
	}
});
