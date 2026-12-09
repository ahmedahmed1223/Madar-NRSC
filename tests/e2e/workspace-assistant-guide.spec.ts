import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

test("workspace guide returns a readable linked source and no result for unindexed admin procedures", async ({
	browser,
}) => {
	test.skip(
		process.env.WORKSPACE_ASSISTANT_ENABLED !== "true",
		"Requires an enabled isolated workspace-assistant server",
	);
	const { page, close } = await signIn(browser, "editor@akhbar.tv", {
		serviceWorkers: "block",
		viewport: { width: 390, height: 844 },
	});
	try {
		await page.goto("/");
		await page
			.getByRole("button", { name: "مساعد مساحة العمل", exact: true })
			.click();
		const panel = page.getByRole("region", { name: "مساعد مساحة العمل" });
		const input = panel.getByLabel("سؤالك");
		await panel.getByRole("button", { name: "ابحث في الدليل" }).click();
		await expect(input).toBeFocused();
		await expect(input).toHaveValue("دليل ");
		await input.press("Enter");
		await expect(
			panel.getByText("اكتب موضوعًا بعد كلمة «دليل»", { exact: false }),
		).toBeVisible();
		await input.fill("دليل استعادة النسخ الاحتياطي");
		await input.press("Enter");
		await expect(
			panel.getByText("لم أجد نتيجة في الدليل المتاح لحسابك.", {
				exact: false,
			}),
		).toBeVisible();
		await input.fill("دليل التحقق بخطوتين");
		await input.press("Enter");
		const match = panel.getByRole("link", { name: "البدء في استخدام النظام" });
		await expect(match).toHaveAttribute("href", "/help/getting-started");
		await match.click();
		await expect(page).toHaveURL(/\/help\/getting-started$/);
		await expect(
			page.getByRole("heading", {
				name: "البدء في استخدام النظام",
				exact: true,
			}),
		).toBeVisible();
	} finally {
		await close();
	}
});
