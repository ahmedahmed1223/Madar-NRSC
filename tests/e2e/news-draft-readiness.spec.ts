import { expect, test } from "@playwright/test";
import { stationsOf } from "../../src/shared/stations";
import { signIn } from "./helpers";

test("checks only a saved news revision and discards results for another revision", async ({
	browser,
}) => {
	const { page, close } = await signIn(browser, "admin@akhbar.tv", {
		viewport: { width: 1440, height: 900 },
		serviceWorkers: "block",
	});
	const id = "ais-news-draft-readiness";
	const headers = { "X-NRCS-Client": "web" };
	try {
		const me = (await (await page.request.get("/api/v1/auth/me")).json()).user;
		const stationId = "ais-pre-review-fixture";
		const [settings] = (
			await (await page.request.get("/api/v1/data", { headers })).json()
		).collections.settings;
		const stationWrite = await page.request.post("/api/v1/data/sync", {
			headers,
			data: {
				ops: [
					{
						c: "settings",
						id: settings.id,
						op: "upsert",
						baseV: settings.v,
						d: {
							...settings.d,
							stations: [
								...stationsOf(settings.d),
								{ id: stationId, name: "محطة الفحص التحريري" },
							],
						},
					},
				],
			},
		});
		expect((await stationWrite.json()).results[0].ok).toBe(true);
		const write = await page.request.post("/api/v1/data/sync", {
			headers,
			data: {
				ops: [
					{
						c: "news",
						id,
						op: "upsert",
						d: {
							id,
							status: "DRAFT",
							authorId: me.id,
							stationId,
							title: "مسودة الاختبار التحريري",
							summary: "ملخص تجريبي",
							content: "",
							updatedAt: new Date().toISOString(),
						},
					},
				],
			},
		});
		expect((await write.json()).results[0].ok).toBe(true);
		const read = async () =>
			(
				await (await page.request.get("/api/v1/data", { headers })).json()
			).collections.news.find((row: { id: string }) => row.id === id);
		const saved = await read();
		let external = 0;
		let stale = false;
		let denied = false;
		let checks = 0;
		await page.route("**/api/v1/ai/copilot", (route) => {
			external++;
			return route.abort();
		});
		await page.route("**/api/v1/workspace-assistant", async (route) => {
			if (route.request().method() !== "POST") {
				if (process.env.WORKSPACE_ASSISTANT_ENABLED === "true")
					return route.continue();
				return route.fulfill({ json: { available: true } });
			}
			checks++;
			expect(route.request().postDataJSON()).toEqual({
				question: "ما الذي ينقص المسودة قبل المراجعة",
				newsId: id,
			});
			const scope = {
				userId: route.request().headers()["x-nrcs-assistant-actor"],
				dbId: route.request().headers()["x-nrcs-assistant-database"],
			};
			expect(scope.userId).toBe(me.id);
			expect(scope.dbId).toBeTruthy();
			if (denied)
				return route.fulfill({
					status: 404,
					json: { code: "ASSISTANT_SOURCE_UNAVAILABLE" },
				});
			if (process.env.WORKSPACE_ASSISTANT_ENABLED === "true") {
				const response = await route.fetch();
				if (!stale) return route.fulfill({ response });
				const payload = await response.json();
				payload.data.sources[0].revision++;
				return route.fulfill({ response, json: payload });
			}
			return route.fulfill({
				json: {
					scope,
					data: {
						kind: "editorial-draft-pre-review",
						sources: [{ id, revision: saved.v + Number(stale) }],
						message: "نص الخبر لا يحقق شرط المراجعة.",
						transitionPermitted: true,
						limitation: "هذا فحص للشروط فقط.",
					},
				},
			});
		});
		await page.goto("/news/" + id);
		const open = async () => {
			await page.locator("summary").filter({ hasText: "أدوات الخبر" }).click();
			await page
				.getByRole("button", { name: "المساعد الذكي", exact: true })
				.click();
		};
		await open();
		const dialog = page.getByRole("dialog", {
			name: "المساعد التحريري الذكي لغرفة الأخبار",
		});
		const check = dialog.getByRole("button", { name: "فحص المسودة المحفوظة" });
		await check.click({ timeout: 7000 });
		await expect(
			dialog.getByText("نص الخبر لا يحقق شرط المراجعة."),
		).toBeVisible();
		expect(await read()).toMatchObject({
			v: saved.v,
			d: { status: "DRAFT", content: "" },
		});
		stale = true;
		await check.click({ timeout: 7000 });
		await expect(
			dialog.getByText(
				"تغيّرت نسخة المسودة. أعد فتح النسخة المحفوظة ثم حاول مجددًا.",
			),
		).toBeVisible();
		await expect(
			dialog.getByText("نص الخبر لا يحقق شرط المراجعة."),
		).toHaveCount(0);
		denied = true;
		await check.click({ timeout: 7000 });
		await expect(
			dialog.getByText("المسودة غير متاحة للفحص الآن."),
		).toBeVisible();
		await expect(
			dialog.getByText("نص الخبر لا يحقق شرط المراجعة."),
		).toHaveCount(0);
		await page.keyboard.press("Escape");
		await page
			.getByRole("textbox", { name: "محتوى الخبر", exact: true })
			.fill("هذا تعديل محلي لم يُحفظ.");
		await page
			.getByRole("button", { name: "المساعد الذكي", exact: true })
			.click();
		await expect(check).toHaveCount(0);
		expect(checks).toBe(3);
		expect(external).toBe(0);
		expect((await read()).v).toBe(saved.v);
	} finally {
		await close();
	}
});
