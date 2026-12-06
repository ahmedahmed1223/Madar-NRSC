import { expect, test } from "@playwright/test";
import { signIn, openSettingsSection } from "./helpers";
import { sync } from "./work-controls-helpers";

test("edits template and field category scopes and preserves an unsaved delivery note on field save", async ({
	browser,
}) => {
	const { page, close } = await signIn(browser, "admin@akhbar.tv");
	const bootstrap = async () => (await page.request.get("/api/v1/data")).json();
	const initial = await bootstrap();
	const settings = initial.collections.settings[0];
	const me = (await (await page.request.get("/api/v1/auth/me")).json()).user;
	const taskId = `workspace-draft-${Date.now()}`;
	try {
		await sync(page, [
			{
				c: "settings",
				id: settings.id,
				op: "upsert",
				baseV: settings.v,
				d: {
					...settings.d,
					taskCustomFields: [
						{ id: "workspace_detail", label: "تفصيل التجربة", kind: "text" },
					],
				},
			},
			{
				c: "tasks",
				id: taskId,
				op: "upsert",
				d: {
					title: "تجربة المسودة",
					assigneeId: me.id,
					status: "TODO",
					priority: "NORMAL",
					categoryId: "general",
					dueDate: new Date(Date.now() + 86400000).toISOString(),
				},
			},
		]);
		await page.goto("/settings");
		await openSettingsSection(page, "قوائم الإنتاج");
		await page.getByRole("tab", { name: /^القوالب/ }).click();
		const template = page
			.getByRole("textbox", { name: /^اسم القالب / })
			.first();
		await template.fill("قالب قابل للتحرير");
		await page
			.getByRole("button", { name: "حفظ القوالب", exact: true })
			.click();
		const review = page.getByRole("alertdialog", { name: "تأكيد التغييرات" });
		await expect(review).toContainText("قالب قابل للتحرير");
		await review.getByRole("button", { name: "تأكيد التغييرات", exact: true }).click();
		await expect(
			page.getByRole("status").filter({ hasText: "حُفظت قوالب المهام" }),
		).toBeVisible();
		await page.getByRole("tab", { name: /^الحقول المخصصة/ }).click();
		await page
			.getByLabel("اسم الحقل تفصيل التجربة", { exact: true })
			.fill("تفصيل معدّل");
		await page
			.getByLabel("تصنيفات الحقل تفصيل معدّل", { exact: true })
			.selectOption(["general"]);
		await page
			.getByRole("button", { name: "حفظ الحقول المخصصة", exact: true })
			.click();
		await expect(review).toContainText("تفصيل معدّل");
		await review.getByRole("button", { name: "تأكيد التغييرات", exact: true }).click();
		await expect(
			page.getByRole("status").filter({ hasText: "حُفظت الحقول المخصصة" }),
		).toBeVisible();
		await page.goto(`/tasks/${taskId}`);
		await page
			.getByRole("button", {
				name: "التفاصيل والتسليم: تجربة المسودة",
				exact: true,
			})
			.click();
		const drawer = page.getByRole("dialog");
		await drawer
			.getByLabel("ملخص ما تم إنجازه / ملاحظات التسليم", { exact: true })
			.fill("ملاحظة لم أحفظها بعد");
		await drawer.getByLabel("تفصيل معدّل", { exact: true }).fill("قيمة محفوظة");
		await drawer
			.getByRole("button", { name: "حفظ الحقول", exact: false })
			.click();
		await expect
			.poll(
				async () =>
					(await bootstrap()).collections.tasks.find(
						(row: any) => row.id === taskId,
					)?.d.customFieldValues?.workspace_detail,
			)
			.toBe("قيمة محفوظة");
		await expect(
			drawer.getByLabel("ملخص ما تم إنجازه / ملاحظات التسليم", { exact: true }),
		).toHaveValue("ملاحظة لم أحفظها بعد");
	} finally {
		await page.goto("/settings");
		const latest = (await bootstrap()).collections.settings[0];
		await sync(page, [
			{
				c: "settings",
				id: settings.id,
				op: "upsert",
				baseV: latest.v,
				d: {
					...latest.d,
					taskCustomFields: settings.d.taskCustomFields,
					taskTemplates: settings.d.taskTemplates,
				},
			},
		]);
		await close();
	}
});

test("counts folder contents and drops native draggable media onto folders and root breadcrumbs", async ({
	browser,
}) => {
	const { page, close } = await signIn(browser, "admin@akhbar.tv");
	const bootstrap = async () => (await page.request.get("/api/v1/data")).json();
	const me = (await (await page.request.get("/api/v1/auth/me")).json()).user;
	const id = `folder-drop-${Date.now()}`;
	try {
		await sync(page, [
			{
				c: "mediaFolders",
				id,
				op: "upsert",
				d: {
					id,
					name: "وجهة السحب",
					ownerId: me.id,
					parentId: null,
					stationId: me.stationId || null,
				},
			},
			{
				c: "mediaFolders",
				id: `${id}-child`,
				op: "upsert",
				d: {
					id: `${id}-child`,
					name: "مجلد فرعي للتعداد",
					ownerId: me.id,
					parentId: id,
					stationId: me.stationId || null,
				},
			},
		]);
		const asset = (await bootstrap()).collections.media.find(
			(row: any) => !row.d.privateMessageMedia && !row.d.deletedAt,
		);
		expect(asset).toBeTruthy();
		await page.goto("/media");
		const folders = page.getByRole("region", { name: "مجلدات الوسائط" });
		const destination = folders.getByRole("button", {
			name: "وجهة السحب",
			exact: true,
		});
		await expect(destination).toContainText("0 ملف · 1 مجلد فرعي");
		const transfer = await page.evaluateHandle((assetId: string) => {
			const value = new DataTransfer();
			value.setData("application/x-madar-media-ids", JSON.stringify([assetId]));
			return value;
		}, asset.id);
		await destination.dispatchEvent("dragover", { dataTransfer: transfer });
		await destination.dispatchEvent("drop", { dataTransfer: transfer });
		await page.getByRole("alertdialog").getByRole("button", { name: "تأكيد النقل", exact: true }).click();
		await expect
			.poll(
				async () =>
					(await bootstrap()).collections.media.find(
						(row: any) => row.id === asset.id,
					)?.d.folderId,
			)
			.toBe(id);
		await expect(destination).toContainText("1 ملف · 1 مجلد فرعي");
		await destination.click();
		const root = folders.getByRole("button", { name: "المكتبة", exact: true });
		await root.dispatchEvent("drop", { dataTransfer: transfer });
		await page.getByRole("alertdialog").getByRole("button", { name: "تأكيد النقل", exact: true }).click();
		await expect
			.poll(
				async () =>
					(await bootstrap()).collections.media.find(
						(row: any) => row.id === asset.id,
					)?.d.folderId,
			)
			.toBeNull();
		await transfer.dispose();
	} finally {
		await close();
	}
});
