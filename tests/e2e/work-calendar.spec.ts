import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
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
		const result = await (window as any).axe.run(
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

test("work calendar day/week/month, manager planning, drag deadline and private ICS export use station time", async ({
	browser,
}) => {
	const session = await signIn(browser, "admin@akhbar.tv", {
		timezoneId: "America/Los_Angeles",
		serviceWorkers: "block",
		bypassCSP: true,
	});
	const { page } = session;
	try {
		const data = (await (await page.request.get("/api/v1/data")).json())
			.collections;
		const settings = data.settings[0];
		await sync(page, [
			{
				c: "settings",
				id: settings.id,
				op: "upsert",
				baseV: settings.v,
				d: { ...settings.d, defaultTimezone: "Asia/Hebron" },
			},
		]);
		await page.goto("/work-calendar");
		const calendar = page.getByRole("region", {
			name: "تقويم العمل",
			exact: true,
		});
		await expect(
			calendar.getByRole("heading", { name: "تقويم العمل", exact: true }),
		).toBeVisible();
		await calendar.getByLabel("تاريخ التقويم").fill("2035-01-06");
		await calendar.getByRole("button", { name: "يوم", exact: true }).click();
		await expect(
			calendar.locator('section[aria-label="2035-01-06"]'),
		).toHaveCount(1);
		await calendar
			.getByRole("button", { name: "إضافة موعد", exact: true })
			.click();
		await calendar
			.getByLabel("عنوان المهمة الجديدة")
			.fill("calendar private export");
		await calendar
			.getByLabel("موعد المهمة بتوقيت المحطة")
			.fill("2035-01-06T00:30");
		await calendar
			.getByRole("button", { name: "إضافة المهمة", exact: true })
			.click();
		await expect(
			calendar.getByRole("button", { name: /calendar private export/ }),
		).toBeVisible();
		const saved = (
			await (await page.request.get("/api/v1/data")).json()
		).collections.personalTasks.find(
			(row: any) => row.d.title === "calendar private export",
		);
		expect(saved.d.dueAt).toBe("2035-01-05T22:30:00.000Z");
		await calendar
			.getByLabel("بحث في تقويم العمل")
			.fill("calendar private export");
		const downloadWait = page.waitForEvent("download");
		await calendar.getByRole("button", { name: /تصدير المعروض/ }).click();
		const download = await downloadWait;
		expect(download.suggestedFilename()).toMatch(/\.ics$/);
		const exported = await readFile((await download.path())!, "utf8");
		expect(exported).toContain("SUMMARY:calendar private export");
		expect(exported).toContain("DTSTART:20350105T223000Z");
		expect(exported).not.toContain("ATTENDEE:");
		await calendar.getByLabel("بحث في تقويم العمل").fill("");
		await calendar.getByRole("button", { name: "أسبوع", exact: true }).click();
		await expect(calendar.locator('section[aria-label^="2035-"]')).toHaveCount(
			7,
		);
		await calendar.getByRole("button", { name: "شهر", exact: true }).click();
		expect(
			await calendar.locator('section[aria-label^="2035-"]').count(),
		).toBeGreaterThanOrEqual(28);
        await calendar.getByRole("button", { name: "قائمة المواعيد", exact: true }).click();
        await expect(calendar.getByRole("button", { name: "قائمة المواعيد", exact: true })).toHaveAttribute('aria-pressed', 'true');
        await expect(calendar.getByRole('button', { name: /calendar private export/ })).toBeVisible();
		await calendar.getByRole("button", { name: "أسبوع", exact: true }).click();
		await calendar.getByLabel("نوع المهمة الجديدة").selectOption("task");
		await calendar
			.getByLabel("عنوان المهمة الجديدة")
			.fill("calendar manager planned");
		await calendar.getByLabel("بداية المهمة المخططة").fill("2035-01-06T09:00");
		await calendar
			.getByLabel("موعد المهمة بتوقيت المحطة")
			.fill("2035-01-07T11:00");
		await calendar
			.getByRole("button", { name: "إضافة المهمة", exact: true })
			.click();
		const event = calendar.getByRole("button", {
			name: /calendar manager planned/,
		});
		await expect(event).toBeVisible();
		await event.dragTo(calendar.locator('section[aria-label="2035-01-08"]'));
		await expect
			.poll(async () => {
				const rows = (await (await page.request.get("/api/v1/data")).json())
					.collections.tasks;
				return rows.find(
					(row: any) => row.d.title === "calendar manager planned",
				)?.d.dueDate;
			})
			.toBe("2035-01-08T09:00:00.000Z");
		await page.setViewportSize({ width: 1440, height: 1000 });
		await calendar.getByRole("button", { name: "إغلاق", exact: true }).click();
		await page.locator("#app-main").evaluate((element) => {
			element.scrollTop = 0;
		});
		await page.evaluate(() => window.scrollTo(0, 0));
		await audit(page);
		await page.screenshot({
			path: test.info().outputPath("calendar-1440.png"),
			fullPage: true,
		});
		expect(session.errors).toEqual([]);
	} finally {
		await session.close();
	}
});

test("unified approvals preview approves a review task and returns another with a required note", async ({
	browser,
}) => {
	const session = await signIn(browser, "admin@akhbar.tv", {
		serviceWorkers: "block",
		bypassCSP: true,
	});
	const { page } = session;
	try {
		const data = (await (await page.request.get("/api/v1/data")).json())
			.collections;
		const me = data.users.find(
			(row: any) => row.d.email === "admin@akhbar.tv",
		).id;
		await sync(
			page,
			["approve", "return"].map((id) => ({
				c: "tasks",
				id: `calendar-review-${id}`,
				op: "upsert",
				d: {
					id: `calendar-review-${id}`,
					title: `calendar review ${id}`,
					description: "preview output",
					deliveryNote: "submitted output",
					priority: "NORMAL",
					status: "IN_REVIEW",
					assigneeId: me,
					creatorId: me,
					dueDate: "2035-01-07T09:00:00Z",
				},
			})),
		);
		await page.goto("/workload");
		await page
			.getByRole("button", { name: "الاعتمادات بانتظار قراري", exact: true })
			.click();
		const panel = page.getByRole("region", { name: "قائمة الاعتمادات" });
		await panel
			.getByRole("listitem")
			.filter({ hasText: "calendar review approve" })
			.getByRole("button", { name: "معاينة واتخاذ القرار" })
			.click();
		const dialog = page.getByRole("dialog");
		await expect(dialog.getByText(/submitted output/)).toBeVisible();
		let confirmWrite!: () => void;
		const holdWrite = new Promise<void>((resolve) => { confirmWrite = resolve; });
		await page.route("**/api/v1/data/sync", async (route) => {
			await holdWrite;
			await route.continue();
		}, { times: 1 });
		try {
			await dialog.getByRole("button", { name: "اعتماد", exact: true }).click();
			await expect(dialog.getByText("جارٍ تأكيد القرار مع الخادم…")).toBeVisible();
			await expect(dialog.getByRole("button", { name: "اعتماد", exact: true })).toBeDisabled();
		} finally {
			confirmWrite();
		}
		await expect(dialog).toHaveCount(0);
		await panel
			.getByRole("listitem")
			.filter({ hasText: "calendar review return" })
			.getByRole("button", { name: "معاينة واتخاذ القرار" })
			.click();
		const returnButton = dialog.getByRole("button", {
			name: "إعادة للتعديل مع الملاحظة",
		});
		await expect(returnButton).toBeDisabled();
		await dialog
			.getByLabel("ملاحظة القرار (مطلوبة للإعادة أو الرفض)")
			.fill("أضف المصدر قبل الاعتماد");
		await returnButton.click();
		await expect(dialog).toHaveCount(0);
		await expect
			.poll(async () => {
				const response = await (await page.request.get("/api/v1/data")).json();
				return response.collections.tasks.find(
					(row: any) => row.id === "calendar-review-return",
				)?.d.status;
			})
			.toBe("IN_PROGRESS");
		const rows = (await (await page.request.get("/api/v1/data")).json())
			.collections.tasks;
		expect(
			rows.find((row: any) => row.id === "calendar-review-approve").d.status,
		).toBe("COMPLETED");
		const returned = rows.find(
			(row: any) => row.id === "calendar-review-return",
		).d;
		expect(returned.status).toBe("IN_PROGRESS");
		expect(returned.deliveryNote).toContain("أضف المصدر قبل الاعتماد");
		expect(returned.deliveryNote).toContain("submitted output");
		expect(session.errors).toEqual([]);
	} finally {
		await session.close();
	}
});

test("assigned-only colleague opens Work calendar without department scope or another persons private events", async ({
	browser,
}) => {
	const admin = await signIn(browser, "admin@akhbar.tv", {
		serviceWorkers: "block",
		bypassCSP: true,
	});
	let limited: Awaited<ReturnType<typeof signIn>> | undefined;
	try {
		const data = (await (await admin.page.request.get("/api/v1/data")).json())
			.collections;
		const reporter = data.users.find(
			(row: any) => row.d.email === "reporter@akhbar.tv",
		);
		const role = {
			id: "calendar-work-role",
			roleCode: "CALENDAR_EXECUTOR",
			nameAr: "منفذ تقويم",
			nameEn: "Calendar Executor",
			description: "assigned only",
			color: "#059669",
			badgeBg: "bg-emerald-50",
			badgeText: "منفذ",
			isSystemRole: false,
			permissions: [
				"work.assigned_only",
				"tasks.view",
				"cards.view",
				"cards.work",
			],
			screens: ["tasks", "cards"],
		};
		await sync(admin.page, [
			{ c: "roles", id: role.id, op: "upsert", d: role },
			{
				c: "users",
				id: reporter.id,
				op: "upsert",
				baseV: reporter.v,
				d: {
					...reporter.d,
					role: "VIEWER",
					customRoleId: role.id,
					customPermissions: [],
				},
			},
			{
				c: "tasks",
				id: "calendar-only-mine",
				op: "upsert",
				d: {
					id: "calendar-only-mine",
					title: "calendar assigned mine",
					assigneeId: reporter.id,
					creatorId: "usr-1",
					priority: "NORMAL",
					status: "TODO",
					dueDate: "2035-01-06T08:00:00Z",
				},
			},
			{
				c: "tasks",
				id: "calendar-only-other",
				op: "upsert",
				d: {
					id: "calendar-only-other",
					title: "calendar other hidden",
					assigneeId: "usr-1",
					creatorId: "usr-1",
					priority: "NORMAL",
					status: "TODO",
					dueDate: "2035-01-06T08:00:00Z",
				},
			},
		]);
		limited = await signIn(browser, "reporter@akhbar.tv", {
			viewport: { width: 390, height: 844 },
			timezoneId: "America/Los_Angeles",
			serviceWorkers: "block",
			bypassCSP: true,
		});
		await limited.page.goto("/work-calendar");
		const calendar = limited.page.getByRole("region", {
			name: "تقويم العمل",
			exact: true,
		});
		await calendar.getByLabel("تاريخ التقويم").fill("2035-01-06");
		await calendar.getByRole("button", { name: "يوم", exact: true }).click();
		await expect(
			calendar.getByRole("button", { name: /calendar assigned mine/ }),
		).toBeVisible();
		await expect(calendar.getByText("calendar other hidden")).toHaveCount(0);
		await expect(calendar.getByText("calendar private export")).toHaveCount(0);
		await expect(calendar.getByLabel("نطاق التقويم")).toHaveCount(0);
		await expect(
			calendar.getByLabel("نوع المهمة الجديدة").locator('option[value="task"]'),
		).toHaveCount(0);
		expect(
			await limited.page.evaluate(
				() => document.documentElement.scrollWidth <= innerWidth,
			),
		).toBe(true);
		await audit(limited.page);
		await limited.page.screenshot({
			path: test.info().outputPath("calendar-390.png"),
			fullPage: true,
		});
		expect(limited.errors).toEqual([]);
	} finally {
		if (limited) await limited.close();
		await admin.close();
	}
});

test("palette opens private note and visible media folder results and working task quick-create forms", async ({
	browser,
}) => {
	const session = await signIn(browser, "admin@akhbar.tv", {
		serviceWorkers: "block",
		bypassCSP: true,
	});
	const { page } = session;
	try {
		await sync(page, [
			{
				c: "personalNotes",
				id: "calendar-palette-note",
				op: "upsert",
				d: {
					title: "palette private note",
					body: "private note body",
					pinned: false,
				},
			},
			{
				c: "mediaFolders",
				id: "calendar-palette-folder",
				op: "upsert",
				d: {
					id: "calendar-palette-folder",
					name: "palette visible folder",
					ownerId: "usr-1",
					parentId: null,
				},
			},
		]);
		await page.goto("/");
		const palette = page.getByRole("dialog", { name: "البحث الموحد" });
		const search = palette.getByRole("combobox", {
			name: "بحث في الأخبار والبرامج والحلقات والضيوف والمهام",
		});
		await page
			.getByRole("button", { name: "البحث السريع (Ctrl + K)", exact: true })
			.click();
		await search.fill("palette private note");
		await palette.getByText("palette private note", { exact: true }).click();
		await expect(
			page.getByRole("textbox", { name: "نص الملاحظة" }),
		).toHaveValue("private note body");
		await page.keyboard.press("Escape");
		await page
			.getByRole("button", { name: "البحث السريع (Ctrl + K)", exact: true })
			.click();
		await search.fill("palette visible folder");
		await palette.getByText("palette visible folder", { exact: true }).click();
		await expect(page).toHaveURL(/\/media\/folder%3Acalendar-palette-folder$/);
		await expect(
			page.getByRole("button", { name: "palette visible folder", exact: true }),
		).toBeVisible();
		await page
			.getByRole("button", { name: "البحث السريع (Ctrl + K)", exact: true })
			.click();
		await search.fill("مهمة شخصية جديدة");
		await palette.getByText("مهمة شخصية جديدة", { exact: true }).click();
		await expect(
			page.getByRole("region", { name: "مهمة شخصية جديدة", exact: true }),
		).toBeVisible();
		await page.keyboard.press("Escape");
		await page
			.getByRole("button", { name: "البحث السريع (Ctrl + K)", exact: true })
			.click();
		await search.fill("مهمة عمل جديدة");
		await expect(
			palette.getByText("مهمة عمل جديدة", { exact: true }),
		).toBeVisible();
		await palette.getByText("مهمة عمل جديدة", { exact: true }).click();
		await expect(
			page.getByRole("region", { name: "إسناد مهمة جديدة", exact: true }),
		).toBeVisible();
		expect(session.errors).toEqual([]);
	} finally {
		await session.close();
	}
});
