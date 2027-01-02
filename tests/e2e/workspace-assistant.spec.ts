import fs from "node:fs";
import { createRequire } from "node:module";
import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

const assistant = "**/api/v1/workspace-assistant";
const name = "مساعد مساحة العمل";
const reportQuestion = "ما إنجازاتي هذا الأسبوع؟";

test("reads local achievements in the unified composer without using a provider", async ({ browser }) => {
	test.skip(process.env.WORKSPACE_ASSISTANT_ENABLED !== "true", "Requires isolated assistant fixture.");
	const { page, close } = await signIn(browser, "admin@akhbar.tv", { serviceWorkers: "block" });
	try {
		const external: string[] = [];
		await page.route("**/api/v1/ai-workspace/generation*", route => route.fulfill({json: {data: {
			enabled: true, allowedModels: ["local"], defaultModel: "local", requestKey: "synthetic",
		}}}));
		await page.route(/\/ai-workspace\/.*\/(?:review|generate)$/, route => {
			external.push(route.request().url());
			return route.abort();
		});
		await page.locator(".aiw-launcher").click();
		const dock = page.locator(".aiw-dock");
		await dock.getByRole("button", { name: "خيارات المحادثة" }).click();
		await dock.getByRole("checkbox", { name: "محادثة مؤقتة" }).check();
		await dock.getByLabel("اكتب رسالة مؤقتة").fill("كيف أستخدم هذه الشاشة؟");
		const send = dock.getByRole("button", { name:"إرسال", exact:true });
		await send.click();
		await expect(dock.getByRole("list", {name:"نتائج الدليل"}).getByRole("link")).toHaveAttribute("href", "/guide/screen-dashboard");
		await dock.getByLabel("اكتب رسالة مؤقتة").fill("كيف أضيف إنجاز");
		await dock.getByLabel("اكتب رسالة مؤقتة").press("Enter");
		await expect(dock.getByRole("article",{name:"سؤالك"})).toHaveText("كيف أضيف إنجاز");
		await expect(dock.getByRole("status",{name:"إجابة مدار"})).toContainText("حفظ الدفعة");
		const instructions = dock.getByRole("list", {name:"نتائج الدليل"});
		await expect(instructions.getByRole("link")).toHaveAttribute("href", "/guide/screen-work-log");
		await expect(instructions).toContainText("حفظ الدفعة");
		await expect(instructions.getByRole("button",{name:"إنشاء سجل عمل"})).toBeVisible();
		await dock.getByLabel("اكتب رسالة مؤقتة").fill("لو سمحت، وين إعدادات المحطات؟");
		await send.click();
		await expect(instructions.getByRole("link")).toHaveAttribute("href", "/guide/screen-settings");
		await expect(instructions).toContainText("مجموعات المحطات");
		await dock.getByLabel("اكتب رسالة مؤقتة").fill(reportQuestion);
		await send.click();
		const link = dock.getByRole("link", { name: "فتح سجل العمل" });
		await expect(link).toBeVisible();
		await expect(link).toHaveAttribute("href", "/work-log");
		for (const [question, path] of [
			["كم عدد النشرات هذا الشهر؟", "/bulletins"],
			["كم عدد طلبات الأقسام اليوم؟", "/requests"],
			["كم عدد إجازاتي هذا الأسبوع؟", "/my-roster"],
			["كم مناوبة عندي هالأسبوع؟", "/my-roster"],
			["تقرير نشاط المستخدمين هذا الشهر", "/reports/management"],
		]) {
			await dock.getByLabel("اكتب رسالة مؤقتة").fill(question);
			await send.click();
			await expect(dock.locator('a[href="' + path + '"]')).toBeVisible();
		}
		expect(external).toEqual([]);
		await page.context().setOffline(true);
		await expect(dock.locator('a[href="/reports/management"]')).toHaveCount(0);
	} finally { await page.context().setOffline(false); await close(); }
});

for (const width of [320, 390, 768, 1366]) {
	test("shows scoped report metrics as RTL text and discards unsafe source URLs at " + width, async ({ browser }) => {
		const { page, close } = await signIn(browser, "editor@akhbar.tv", {
			serviceWorkers: "block", viewport: {width, height: width === 320 ? 610 : 844},
		});
		try {
			await page.evaluate(theme => localStorage.setItem("nrcs-theme", theme), [390, 768].includes(width) ? "dark" : "light");
			let unsafe = false;
			await page.route(assistant, route => {
				if (route.request().method() === "GET") return route.fulfill({ json: {success: true, available: true} });
				const headers = route.request().headers();
				return route.fulfill({json: {success: true, scope: {userId: headers["x-nrcs-assistant-actor"], dbId: headers["x-nrcs-assistant-database"]},
					data: {kind: "assistant-report", state: "complete", totals: { counted: 4, pending: 2, returned: 1 },
						days:[{date:"2026-12-05", counted:1}, {date:"2026-12-08", counted:3}],
						source: {title: "إنجازاتي", path: unsafe ? "javascript:alert(1)" : "/work-log", scope: unsafe ? "<img src=x>" + "س".repeat(250) : "سجلي الشخصي",
							from: "2026-12-05", to: "2026-12-11", zone: "Asia/Beirut", note: "المعلّق والمعاد خارج العدد."}}}});
			});
			await page.reload();
			await page.getByRole("button", {name, exact: true}).click();
			const panel = page.getByRole("region", {name});
			const ask = panel.getByRole("button", {name: reportQuestion});
			await ask.click();
			const report = panel.getByRole("region", {name: "إنجازاتي"});
			await expect(report.getByRole("row", {name: /إنجازات محتسبة/})).toContainText("4");
			await expect(report.getByRole("link")).toHaveAttribute("href", "/work-log");
			const days = report.getByRole("list", {name:"الإنجازات حسب اليوم"});
			await expect(days.getByRole("listitem")).toHaveCount(2);
			await expect(days.locator("meter").first()).toHaveAttribute("value", "1");
			await expect(days.locator("meter").first()).toHaveAttribute("max", "3");
			await expect(report).toHaveCSS("direction", "rtl");
			const capture = process.env.WORKSPACE_ASSISTANT_CAPTURE_DIR;
			if (capture) await report.screenshot({path: capture + "/achievements-" + width + ".png"});
			unsafe = true;
			await ask.click();
			await expect(report).toContainText("<img src=x>");
			expect(await report.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
			await expect(report.locator("a,img")).toHaveCount(0);
			await page.route(assistant, route => {
				const headers = route.request().headers();
				return route.fulfill({json:{success:true, scope:{userId:headers["x-nrcs-assistant-actor"], dbId:headers["x-nrcs-assistant-database"]},
					data:{kind:"guide-results",matches:[{id:"tasks",path:"javascript:alert(1)",title:"<img src=x>",text:"[إعدادات](javascript:alert(1))"}]}}});
			});
			await panel.getByRole("button", {name:"كيف أستخدم هذه الشاشة؟"}).click();
			const results = panel.getByRole("list", {name:"نتائج الدليل"});
			await expect(results).toContainText("<img src=x>");
			await expect(results.locator("a,img")).toHaveCount(0);
		} finally { await close(); }
	});
}
const axe = fs.readFileSync(
	createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
	"utf8",
);

for (const width of [390, 1440])
	test(`dashboard assistant uses checks and linked facts at ${width}px`, async ({
		browser,
	}) => {
		const { page, close } = await signIn(browser, "editor@akhbar.tv", {
			serviceWorkers: "block",
			bypassCSP: true,
		});
		try {
			await page.setViewportSize({ width, height: 844 });
			await page.evaluate(
				(theme) => localStorage.setItem("nrcs-theme", theme),
				width === 390 ? "dark" : "light",
			);
			await page.route(assistant, async (route) => {
				if (route.request().method() === "GET")
					return route.fulfill({ json: { success: true, available: true } });
				const input = route.request().postDataJSON();
				expect(input).toEqual({ question: "مهامي اليوم" });
				return route.fulfill({
					json: {
						success: true,
						scope: {
							userId: route.request().headers()["x-nrcs-assistant-actor"],
							dbId: route.request().headers()["x-nrcs-assistant-database"],
						},
						data: {
							kind: "my-tasks-today",
							day: "2026-12-08",
							timeZone: "Asia/Gaza",
							complete: true,
							tasks: [
								{
									id: "qa-task",
									title: "متابعة التقرير",
									path: "/tasks/qa-task",
									status: "TODO",
									dueDate: "2026-12-08",
									when: "today",
								},
							],
						},
					},
				});
			});
			await page.goto("/");
			const toggle = page.getByRole("button", { name, exact: true });
			await expect(toggle).toBeVisible({ timeout: 3500 });
			await toggle.focus();
			await page.keyboard.press("Enter");
			await expect(toggle).toHaveAttribute("aria-expanded", "true");
			const box = page.getByRole("region", { name });
			await expect(box.getByLabel("سؤالك")).toBeFocused();
			await expect(
				box.getByRole("button", { name: "لخّص تسليم الوردية" }),
			).toHaveCount(0);
			await box.getByRole("button", { name: "مهامي اليوم" }).click();
			await expect(
				box.getByRole("link", { name: "متابعة التقرير" }),
			).toHaveAttribute("href", "/tasks/qa-task");
			await expect(box.getByText("Asia/Gaza")).toBeVisible();
			await page.addScriptTag({ content: axe });
			expect(
				await box.evaluate(async (element) =>
					(
						await (window as any).axe.run(element, {
							runOnly: ["wcag2a", "wcag2aa"],
						})
					).violations.map((violation: { id: string }) => violation.id),
				),
			).toEqual([]);
			const capture = process.env.WORKSPACE_ASSISTANT_CAPTURE_DIR;
			if (capture)
				await box.screenshot({ path: `${capture}/assistant-${width}.png` });
			expect(await box.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
				true,
			);
			await box.getByLabel("سؤالك").press("Escape");
			await expect(toggle).toBeFocused();
			await expect(toggle).toHaveAttribute("aria-expanded", "false");
		} finally {
			await close();
		}
	});

test("the wait answer explains invalid station thresholds without presenting fallback numbers", async ({ browser }) => {
	const { page, close } = await signIn(browser, "admin@akhbar.tv", {
		serviceWorkers: "block", viewport: { width: 390, height: 844 },
	});
	try {
		const empty = { total: 0, known: 0, unknown: 0, p50Seconds: null, p95Seconds: null };
		await page.route(assistant, async route => {
			if (route.request().method() === "GET") return route.fulfill({ json: { success: true, available: true } });
			expect(route.request().postDataJSON()).toEqual({ question: "ملخص انتظار المهام" });
			const headers = route.request().headers();
			return route.fulfill({ json: {
				success: true, scope: { userId: headers["x-nrcs-assistant-actor"], dbId: headers["x-nrcs-assistant-database"] },
				data: {
					kind: "management-task-wait",
					source: { path: "/work-log-reports", stationName: "محطة التدريب", from: "2025-12-08", to: "2026-01-04", timeZone: "Asia/Gaza" },
					measuredAt: "2026-01-05T10:00:00Z", definition: { label: "عمر الانتظار", note: "وقت القياس" },
					byStage: { TODO: empty, IN_REVIEW: empty, BLOCKED: empty },
					forecast: { status: "insufficient", reason: "invalid-thresholds",
						minimumSample: { incomingTasks: 987, completedTasks: 876, activeDays: 17 } },
					forecastNote: "نطاق أسبوعي",
				},
			} });
		});
		await page.goto("/");
		await page.getByRole("button", { name, exact: true }).click();
		const input = page.getByRole("region", { name }).getByLabel("سؤالك");
		await input.fill("ملخص انتظار المهام");
		await input.press("Enter");
		const answer = page.getByRole("region", { name: "مؤشرات انتظار المهام" });
		await expect(answer).toContainText("تعذّر التحقق من حدود المحطة المحفوظة");
		await expect(answer).not.toContainText(/987|876|يتطلّب التوقع|يتراوح عدد المهام/);
		await expect(answer.getByRole("link", { name: /محطة التدريب/ })).toBeVisible();
	} finally { await close(); }
});

test("feature stays hidden if the server has not enabled it", async ({
	browser,
}) => {
	const { page, close } = await signIn(browser, "editor@akhbar.tv", {
		serviceWorkers: "block",
		bypassCSP: true,
	});
	try {
		await page.route(assistant, (route) =>
			route.fulfill({ status: 404, json: { code: "NOT_FOUND" } }),
		);
		const checked = page.waitForResponse((response) =>
			response.url().endsWith("/workspace-assistant"),
		);
		await page.goto("/");
		await checked;
		await expect(page.getByRole("button", { name, exact: true })).toHaveCount(
			0,
		);
	} finally {
		await close();
	}
});

test("reports unavailable source, empty results, lost connection and late disabled state separately", async ({
	browser,
}) => {
	const { page, close } = await signIn(browser, "editor@akhbar.tv", {
		serviceWorkers: "block",
		bypassCSP: true,
	});
	try {
		let outcome = "empty";
		await page.route(assistant, async (route) => {
			if (route.request().method() === "GET")
				return route.fulfill({ json: { success: true, available: true } });
			if (outcome === "denied")
				return route.fulfill({
					status: 403,
					json: { code: "ASSISTANT_SOURCE_UNAVAILABLE" },
				});
			if (outcome === "offline") return route.abort("failed");
			if (outcome === "disabled")
				return route.fulfill({ status: 404, json: { code: "NOT_FOUND" } });
			return route.fulfill({
				json: {
					success: true,
					scope: {
						userId: route.request().headers()["x-nrcs-assistant-actor"],
						dbId: route.request().headers()["x-nrcs-assistant-database"],
					},
					data: {
						kind: "my-tasks-today",
						day: "2026-12-08",
						timeZone: "UTC",
						complete: true,
						tasks: [],
					},
				},
			});
		});
		await page.goto("/");
		await page.getByRole("button", { name, exact: true }).click();
		const box = page.getByRole("region", { name });
		const ask = box.getByRole("button", { name: "مهامي اليوم" });
		await ask.click();
		await expect(
			box.getByText("لا توجد مهام مسندة إليك مستحقة اليوم أو متأخرة."),
		).toBeVisible();
		outcome = "denied";
		await ask.click();
		await expect(box.getByText("المصدر غير متاح لحسابك.")).toBeVisible();
		outcome = "offline";
		await ask.click();
		await expect(
			box.getByText("تعذّر الاتصال بالخادم. جرّب مرة أخرى."),
		).toBeVisible();
		outcome = "disabled";
		await ask.click();
		await expect(
			box.getByText("لم يعد المساعد مفعّلًا على هذا الخادم."),
		).toBeVisible();
		await expect(ask).toHaveCount(0);
		await page.getByRole("button", { name, exact: true }).click();
		await expect(page.getByRole("button", { name, exact: true })).toHaveCount(
			0,
		);
	} finally {
		await close();
	}
});

test("only a loaded published handover supplies the contextual question", async ({
	browser,
}, testInfo) => {
	const { page, close } = await signIn(browser, "journalist@akhbar.tv", {
		serviceWorkers: "block",
	});
	const id = "assistant-browser-handover";
	const headers = { "X-NRCS-Client": "web" };
	try {
		const { collections } = await (
			await page.request.get("/api/v1/data")
		).json();
		const task = collections.tasks.find(
			(row: { d: { status: string; dueDate?: string } }) =>
				["TODO", "IN_PROGRESS", "IN_REVIEW", "BLOCKED"].includes(
					row.d.status,
				) && !!row.d.dueDate,
		);
		expect(task).toBeDefined();
		const taskPath = "/tasks/" + task.id;
		const created = await page.request.post("/api/v1/shift-handovers", {
			headers,
			data: {
				id,
				schemaVersion: 1,
				departmentId: "newsroom",
				sourceDate: "2026-12-07",
				recipientDate: "2026-12-08",
				sourceShift: "EVENING",
				recipientShift: "MORNING",
				title: "تسليم اختبار المساعد",
				note: "راجِع حالة التقرير",
				references: [{ collection: "tasks", id: task.id, note: "" }],
			},
		});
		expect(created.ok()).toBe(true);
		const row = (await created.json()).row;
		if (process.env.WORKSPACE_ASSISTANT_ENABLED !== "true")
			await page.route(assistant, async (route) => {
				if (route.request().method() === "GET")
					return route.fulfill({ json: { success: true, available: true } });
				expect(route.request().postDataJSON()).toEqual({
					question: "لخّص تسليم الوردية",
					handoverId: id,
				});
				return route.fulfill({
					json: {
						success: true,
						scope: {
							userId: route.request().headers()["x-nrcs-assistant-actor"],
							dbId: route.request().headers()["x-nrcs-assistant-database"],
						},
						data: {
							kind: "handover-summary",
							source: {
								id,
								path: `/roster/handover/${id}`,
								title: "تسليم اختبار المساعد",
								note: "راجِع حالة التقرير",
								recipientDate: "2026-12-08",
								recipientShift: "MORNING",
								sourceDate: "2026-12-07",
								sourceShift: "EVENING",
								references: [
									{
										collection: "tasks",
										id: task.id,
										title: task.d.title,
										path: taskPath,
										dates: [
											{
												kind: "due",
												value: task.d.dueDate,
												precision:
													task.d.dueDate.length === 10 ? "day" : "instant",
											},
										],
									},
								],
							},
						},
					},
				});
			});
		await page.goto(`/roster/handover/${id}`);
		await expect(
			page.getByRole("button", { name: "نشر التسليم", exact: true }),
		).toBeVisible();
		await expect(page.getByRole("button", { name, exact: true })).toHaveCount(
			0,
		);
		expect(
			(
				await page.request.post(`/api/v1/shift-handovers/${id}/publish`, {
					headers,
					data: { baseV: row.v },
				})
			).ok(),
		).toBe(true);
		await page.reload();
		await page.getByRole("button", { name, exact: true }).click();
		const box = page.getByRole("region", { name });
		await box.getByRole("button", { name: "لخّص تسليم الوردية" }).click();
		await expect(
			box.getByRole("link", { name: "تسليم اختبار المساعد" }),
		).toHaveAttribute("href", `/roster/handover/${id}`);
		await expect(box.getByText("راجِع حالة التقرير")).toBeVisible();
		await expect(box.getByText("الوردية المسلّمة")).toBeVisible();
		await expect(box.getByText("الوردية المستلمة")).toBeVisible();
		await expect(box.getByRole("link", { name: task.d.title })).toHaveAttribute(
			"href",
			taskPath,
		);
		await expect(box.getByText(/موعد الاستحقاق/)).toBeVisible();
		for (const width of [390, 1440]) {
			await page.setViewportSize({ width, height: 900 });
			await expect(box.getByRole("link", { name: task.d.title })).toBeVisible();
			await box
				.getByRole("region", { name: "ملخص الوردية" })
				.screenshot({
					path: testInfo.outputPath("shift-summary-" + width + ".png"),
				});
		}
		const saved = await (
			await page.request.get(`/api/v1/shift-handovers/${id}`)
		).json();
		expect(saved.row.receipts).toEqual([]);
		await box.getByRole("link", { name: task.d.title }).click();
		await expect(page).toHaveURL((path) => path.pathname === taskPath);
	} finally {
		await close();
	}
});

for (const width of [390, 1440])
	test(`rundown assistant opens the scoped readiness source at ${width}px`, async ({
		browser,
	}) => {
		const { page, close } = await signIn(browser, "editor@akhbar.tv", {
			serviceWorkers: "block",
			bypassCSP: true,
		});
		const path = "/bulletins/bul-demo-main";
		const question = "ما الذي ينقص هذه النشرة؟";
		try {
			await page.setViewportSize({ width, height: 844 });
			await page.evaluate(
				(theme) => localStorage.setItem("nrcs-theme", theme),
				width === 390 ? "dark" : "light",
			);
			if (process.env.WORKSPACE_ASSISTANT_ENABLED !== "true") {
				await page.route(assistant, (route) => {
					if (route.request().method() === "GET")
						return route.fulfill({ json: { success: true, available: true } });
					return route.fulfill({
						json: {
							success: true,
							scope: {
								userId: route.request().headers()["x-nrcs-assistant-actor"],
								dbId: route.request().headers()["x-nrcs-assistant-database"],
							},
							data: {
								kind: "bulletin-readiness",
								source: {
									path: path + "#bulletin-readiness",
									title: "نشرة الاختبار",
								},
								timing: { estimatedSeconds: 300, plannedSeconds: 360 },
								visibleStoryCount: 4,
								issues: [
									{
										code: "APPROVAL",
										severity: "blocker",
										message: "لم يكتمل اعتماد القصة",
										count: 1,
									},
								],
							},
						},
					});
				});
			}
			await page.goto(path);
			const toggle = page.getByRole("button", { name, exact: true });
			await toggle.click({ timeout: 5000 });
			const box = page.getByRole("region", { name });
			await expect(box.getByLabel("سؤالك")).toBeFocused();
			const response = page.waitForResponse(
				(resp) =>
					resp.url().endsWith("/workspace-assistant") &&
					resp.request().method() === "POST",
			);
			await box.getByRole("button", { name: question, exact: true }).click();
			const answered = await response;
			expect(answered.ok()).toBe(true);
			expect(answered.request().postDataJSON()).toEqual({
				question,
				bulletinId: "bul-demo-main",
			});
			await expect(
				box.getByRole("heading", { name: "جاهزية النشرة" }),
			).toBeVisible();
			await expect(
				box.getByText("التقدير الأساسي للفقرات المتاحة"),
			).toBeVisible();
			await expect(
				box.getByText("للمراجعة فقط، ولا يُعدّ اعتمادًا للبث."),
			).toBeVisible();
			await expect(
				box.getByText(/مانع|تنبيه|لم تظهر نواقص|لا توجد فقرات/).first(),
			).toBeVisible();
			await page.addScriptTag({ content: axe });
			expect(
				await box.evaluate(async (element) =>
					(
						await (window as any).axe.run(element, {
							runOnly: ["wcag2a", "wcag2aa"],
						})
					).violations.map((violation: { id: string }) => violation.id),
				),
			).toEqual([]);
			expect(
				await box.evaluate(
					(element) => element.scrollWidth <= element.clientWidth,
				),
			).toBe(true);
			const source = box.getByRole("link", { name: /فتح لوحة الجاهزية/ });
			await expect(source).toHaveAttribute(
				"href",
				path + "#bulletin-readiness",
			);
			await source.focus();
			await page.keyboard.press("Enter");
			await expect(
				page.getByRole("region", { name: "جاهزية النشرة" }),
			).toBeFocused();
		} finally {
			await close();
		}
	});

test("clears rendered assistant evidence on a real authorization revision", async ({
	browser,
}) => {
	test.skip(
		process.env.WORKSPACE_ASSISTANT_ENABLED !== "true",
		"Requires the isolated enabled assistant fixture.",
	);
	const session = await signIn(browser, "admin@akhbar.tv", {
		serviceWorkers: "block",
	});
	const { page } = session;
	const headers = { "X-NRCS-Client": "web" };
	const taskId = "assistant-current-scope-fixture-task";
	const title = "عنوان المهمة قبل سحب الإسناد";
	const read = async () =>
		(await (await page.request.get("/api/v1/data")).json()).collections;
	const save = async (ops: object[]) => {
		const response = await page.request.post("/api/v1/data/sync", {
			headers,
			data: { ops },
		});
		const result = (await response.json()).results[0];
		expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
	};
	try {
		const actor = (await (await page.request.get("/api/v1/auth/me")).json())
			.user;
		await save([
			{
				c: "tasks",
				id: taskId,
				op: "upsert",
				d: {
					id: taskId,
					title,
					assigneeId: actor.id,
					status: "TODO",
					priority: "NORMAL",
					dueDate: "2000-01-01",
				},
			},
		]);
		await page.reload();
		await page.getByRole("button", { name, exact: true }).click();
		const panel = page.getByRole("region", { name });
		const ask = panel.getByRole("button", { name: "مهامي اليوم", exact: true });
		await ask.click();
		await expect(
			panel.getByRole("link", { name: title, exact: true }),
		).toHaveAttribute("href", "/tasks/" + taskId);
		await expect(panel.locator("time").first()).toHaveAttribute(
			"datetime",
			/Z$/,
		);
		const record = (await read()).tasks.find(
			(row: { id: string }) => row.id === taskId,
		);
		await save([
			{
				c: "tasks",
				id: taskId,
				op: "upsert",
				baseV: record.v,
				d: { ...record.d, assigneeId: "usr-3" },
			},
		]);
		await expect(
			panel.getByRole("link", { name: title, exact: true }),
		).toHaveCount(0);
		await expect(panel.getByRole("alert")).toContainText("اطلب الإجابة مجددًا");
		await ask.click();
		await expect(panel.getByRole("status")).toContainText(
			"أصبحت النتيجة متاحة",
		);
		await expect(
			panel.getByRole("link", { name: title, exact: true }),
		).toHaveCount(0);
	} finally {
		await session.close();
	}
});
