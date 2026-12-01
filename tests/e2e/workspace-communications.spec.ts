import { expect, test, type Page } from "@playwright/test";
import { openNav, signIn } from "./helpers";
import { stepTypesOf } from "../../src/shared/productionCards";

const H = { "X-NRCS-Client": "web" };
const rows = async (page: Page, collection: string) =>
	(await (await page.request.get("/api/v1/data")).json()).collections[
		collection
	] || [];
async function openGroup(page: Page, name: string) {
	await openNav(page, "المراسلات");
	await page
		.getByRole("navigation", { name: "المحادثات" })
		.getByRole("button", { name: new RegExp(name) })
		.click();
	await page.getByRole("button", { name: "إعدادات المجموعة وأعضاؤها" }).click();
}
async function createWorkLink(page: Page) {
	await page
		.getByRole("button", { name: "رابط استلام ملف لهذا العمل", exact: true })
		.click();
	await page
		.getByRole("button", { name: "إنشاء رابط الرفع", exact: true })
		.click();
	const input = page.getByRole("textbox", { name: "رابط المشاركة" });
	await expect(input).toHaveValue(/\/intake#/);
	return input.inputValue();
}

test("group owner delegates rename, members cannot promote themselves, and ownership transfers through settings", async ({
	browser,
}) => {
	const owner = await signIn(browser, "admin@akhbar.tv");
	const manager = await signIn(browser, "journalist@akhbar.tv");
	const member = await signIn(browser, "reporter@akhbar.tv");
	const name = "مجموعة مراجعة صلاحيات الاتصال";
	try {
		await openNav(owner.page, "المراسلات");
		await owner.page
			.getByRole("button", { name: "مجموعة جديدة", exact: true })
			.click();
		await owner.page.getByLabel("اسم المجموعة *").fill(name);
		const search = owner.page.getByRole("searchbox", { name: "بحث عن زميل" });
		for (const colleague of ["طارق الهاشمي", "ليلى النجار"]) {
			await search.fill(colleague);
			await owner.page
				.getByRole("checkbox", { name: new RegExp(`^${colleague}`) })
				.check();
		}
		await search.fill("");
		await owner.page
			.getByRole("checkbox", { name: "تفويض طارق الهاشمي بالإشراف" })
			.check();
		await owner.page
			.getByRole("button", { name: "إنشاء المجموعة", exact: true })
			.click();
		await expect
			.poll(
				async () =>
					(await rows(owner.page, "conversations")).find(
						(row: any) => row.d.name === name,
					)?.d.adminIds,
			)
			.toEqual(["usr-3"]);
		await member.page.reload();
		await openGroup(member.page, name);
		await expect(member.page.getByLabel("اسم المجموعة *")).toHaveCount(0);
		await expect(
			member.page.getByRole("checkbox", { name: /تفويض/ }),
		).toHaveCount(0);
		await member.page
			.getByRole("button", { name: "إغلاق", exact: true })
			.click();
		await manager.page.reload();
		await openGroup(manager.page, name);
		await expect(
			manager.page.getByRole("checkbox", { name: /تفويض/ }),
		).toHaveCount(0);
		await expect(
			manager.page.getByRole("combobox", { name: "مالك المجموعة" }),
		).toHaveCount(0);
		await manager.page.getByLabel("اسم المجموعة *").fill(name + " المعدلة");
		await manager.page
			.getByRole("button", { name: "حفظ", exact: true })
			.click();
		const renameConfirmation = manager.page.getByRole("alertdialog", { name: "تأكيد التغييرات" });
		await expect(renameConfirmation).toContainText(name + " المعدلة");
		await renameConfirmation.getByRole("button", { name: "إلغاء", exact: true }).click();
		await expect(manager.page.getByLabel("اسم المجموعة *")).toHaveValue(name + " المعدلة");
		await manager.page.getByRole("button", { name: "حفظ", exact: true }).click();
		await renameConfirmation.getByRole("button", { name: "تأكيد التغييرات", exact: true }).click();
		await expect
			.poll(
				async () =>
					(await rows(owner.page, "conversations")).find(
						(row: any) => row.d.name === name + " المعدلة",
					)?.d.name,
			)
			.toBe(name + " المعدلة");
		const row = (await rows(member.page, "conversations")).find(
			(item: any) => item.d.name === name + " المعدلة",
		);
		const forged = await member.page.request.post("/api/v1/data/sync", {
			headers: H,
			data: {
				ops: [
					{
						c: "conversations",
						op: "upsert",
						id: row.id,
						baseV: row.v,
						d: { ...row.d, adminIds: ["usr-3", "usr-6"] },
					},
				],
			},
		});
		expect((await forged.json()).results[0]).toMatchObject({
			ok: false,
			code: "FORBIDDEN",
		});
		await owner.page.reload();
		await openGroup(owner.page, name + " المعدلة");
		await owner.page
			.getByRole("combobox", { name: "مالك المجموعة" })
			.selectOption("usr-6");
		await owner.page.getByRole("button", { name: "حفظ", exact: true }).click();
		await owner.page.getByRole("alertdialog", { name: "تأكيد التغييرات" })
			.getByRole("button", { name: "تأكيد التغييرات", exact: true }).click();
		await expect
			.poll(
				async () =>
					(await rows(owner.page, "conversations")).find(
						(item: any) => item.id === row.id,
					)?.d.ownerId,
			)
			.toBe("usr-6");
		await member.page.reload();
		await openGroup(member.page, name + " المعدلة");
		await expect(
			member.page.getByRole("button", { name: "حذف المجموعة", exact: true }),
		).toBeVisible();
		await expect(
			member.page.getByRole("combobox", { name: "مالك المجموعة" }),
		).toHaveValue("usr-6");
		await member.page
			.getByRole("button", { name: "إلغاء", exact: true })
			.click();
		expect([...owner.errors, ...manager.errors, ...member.errors]).toEqual([]);
	} finally {
		await member.close();
		await manager.close();
		await owner.close();
	}
});

test("task and card drop links upload publicly once and voice permission failures remain recoverable", async ({
	browser,
}) => {
	const admin = await signIn(browser, "admin@akhbar.tv");
	const externalContext = await browser.newContext();
	const external = await externalContext.newPage();
	const externalErrors: string[] = [];
	external.on("pageerror", (error) => externalErrors.push(error.message));
	await admin.page.context().addInitScript(() => {
		Object.defineProperty(navigator, "mediaDevices", {
			configurable: true,
			value: {
				getUserMedia: () =>
					Promise.reject(new DOMException("Denied", "NotAllowedError")),
			},
		});
	});
	const taskId = "tsk-workspace-drop-e2e";
	const cardId = "crd-workspace-drop-e2e";
	try {
		const settings = (await rows(admin.page, "settings"))[0].d;
		const stepType = stepTypesOf(settings)[0].id;
		const seeded = await admin.page.request.post("/api/v1/data/sync", {
			headers: H,
			data: {
				ops: [
					{
						c: "tasks",
						op: "upsert",
						id: taskId,
						d: {
							id: taskId,
							title: "مهمة استلام ملف خارجي تجريبي",
							status: "TODO",
							priority: "NORMAL",
							assigneeId: "usr-1",
						},
					},
					{
						c: "productionCards",
						op: "upsert",
						id: cardId,
						d: {
							id: cardId,
							title: "تكليف استلام ملف خارجي تجريبي",
							kind: "OPERATIONS",
							status: "OPEN",
							priority: "NORMAL",
							ownerId: "usr-1",
							steps: [
								{
									id: "stp-drop-e2e",
									title: "تجهيز الملف",
									type: stepType,
									status: "TODO",
									assigneeId: "usr-1",
									complexity: 1,
								},
							],
						},
					},
				],
			},
		});
		expect((await seeded.json()).results.map((item: any) => item.ok)).toEqual([
			true,
			true,
		]);
		await admin.page.reload();
		for (const target of [
			{
				collection: "tasks",
				id: taskId,
				nav: "المهام",
				title: "مهمة استلام ملف خارجي تجريبي",
				file: "task-drop.pdf",
			},
			{
				collection: "productionCards",
				id: cardId,
				nav: "التكليفات",
				title: "تكليف استلام ملف خارجي تجريبي",
				file: "card-drop.pdf",
			},
		]) {
			await openNav(admin.page, target.nav);
			if (target.collection === "tasks") {
				await admin.page.getByRole("region", { name: "صندوق العمل الموحّد" })
					.getByRole("button", { name: "فتح " + target.title, exact: true }).click();
			} else {
				await admin.page.getByRole("tab", { name: /^كل التكليفات/ }).click();
				await admin.page.getByText(target.title, { exact: true }).first().click();
			}
			const url = await createWorkLink(admin.page);
			await external.goto(url);
			await expect(
				external.getByRole("heading", { name: "تسليم ملف للعمل" }),
			).toBeVisible();
			await external
				.locator("input[type=file]")
				.setInputFiles({
					name: target.file,
					mimeType: "application/pdf",
					buffer: Buffer.from("%PDF-1.4 communications browser test"),
				});
			await external
				.getByRole("button", { name: "رفع الملف", exact: true })
				.click();
			await expect(external.getByRole("status")).toContainText(
				"استلم مدار الملف وأرفقه بالعمل المطلوب",
			);
			await expect
				.poll(
					async () =>
						(await rows(admin.page, target.collection)).find(
							(row: any) => row.id === target.id,
						)?.d.deliverables?.[0]?.name,
				)
				.toBe(target.file);
			await expect(
				admin.page.getByRole("link", { name: target.file, exact: true }),
			).toBeVisible();
			await external.reload();
			await expect(external.getByRole("alert")).toContainText(
				"الرابط غير صالح أو انتهت صلاحيته",
			);
			await admin.page
				.getByRole("button", { name: "تسجيل ملاحظة صوتية", exact: true })
				.click();
			await expect(
				admin.page
					.getByRole("alert")
					.filter({ hasText: "تعذر فتح الميكروفون" }),
			).toBeVisible();
			await expect(
				admin.page.getByRole("button", {
					name: "تسجيل ملاحظة صوتية",
					exact: true,
				}),
			).toBeEnabled();
			if (target.collection === "tasks")
				await admin.page
					.getByRole("button", { name: "إغلاق تفاصيل المهمة" })
					.click();
		}
		expect(admin.errors).toEqual([]);
		expect(externalErrors).toEqual([]);
	} finally {
		await externalContext.close();
		await admin.close();
	}
});
