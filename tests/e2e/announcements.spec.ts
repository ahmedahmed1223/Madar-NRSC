import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { signIn } from "./helpers";

async function expectNoAxeViolations(
	page: import("@playwright/test").Page,
	scope = "#app-main",
) {
	await page.addScriptTag({ url: "/axe-test.js" });
	const results = await page
		.locator(scope)
		.evaluate(async (element) =>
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

test("an administrator publishes a broadcast announcement, a recipient acknowledges it, and history persists", async ({
	browser,
}) => {
	const writer = await signIn(browser, "admin@akhbar.tv", {
		viewport: { width: 1440, height: 1000 },
	});
	const recipient = await signIn(browser, "editor@akhbar.tv", {
		viewport: { width: 390, height: 900 },
	});
	const title = `تعميم اختبار ${Date.now()}`;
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
		await recipient.page.goto("/announcements");
		await writer.page.goto("/announcements");
		await expectNoAxeViolations(writer.page);
		await writer.page
			.getByRole("button", { name: "تعميم جديد", exact: true })
			.click();
		await writer.page.getByLabel("العنوان").fill(title);
		await writer.page
			.getByLabel("نص التعميم")
			.fill("يرجى مراجعة هذا التعميم وتأكيد الاطلاع.");
		await writer.page.getByRole("button", { name: "نشر للجميع" }).click();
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
		await expect(alert).toContainText(
			"يرجى مراجعة هذا التعميم وتأكيد الاطلاع.",
		);
		await recipient.page.screenshot({
			path: "test-results/announcements-mobile-390.png",
			fullPage: true,
		});
		await expectNoAxeViolations(recipient.page, "[role=alertdialog]");
		await alert.getByRole("button", { name: "تم الاطلاع" }).click();
		await expect(alert).toHaveCount(0);

		await recipient.page.reload();
		await expect(recipient.page.getByRole("alertdialog")).toHaveCount(0);
		await recipient.page.goto("/announcements");
		await expect(recipient.page.getByText(/اطلعت في/)).toBeVisible();
		await writer.page.reload();
		await expect(writer.page.getByText(/اطلع 1 من/)).toBeVisible();
		await expectNoAxeViolations(writer.page);
		expect(recipient.errors).toEqual([]);
		expect(writer.errors).toEqual([]);
	} finally {
		await recipient.page.context().close();
		await writer.page.context().close();
	}
});
