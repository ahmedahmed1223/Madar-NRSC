import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const stationA = 'c05-a';
const stationB = 'c05-b';
const suffix = Date.now().toString(36);
const fixture = [
	{ id: 'task-c05-a-' + suffix, stationId: stationA, title: 'مادة التشغيل الخاصة بالموقع الأول' },
	{ id: 'task-c05-b-' + suffix, stationId: stationB, title: 'مادة التشغيل الخاصة بالموقع الثاني' },
	{ id: 'task-c05-b-extra-' + suffix, stationId: stationB, title: 'تكليف آخر للموقع الثاني' },
];
const reason = 'سبب تعطّل المادة للاختبار';
const from = '2024-01-01';
const to = '2024-01-31';
const api = '/api/v1/data/operational-task-summary';
const route = '**' + api + '?*';

type Row = { id: string; v: number; d: Record<string, unknown> };
const data = async (page: Page) => (await (await page.request.get('/api/v1/data')).json()).collections;
const write = async (page: Page, ops: unknown[]) => {
	const response = await page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: { ops } });
	expect(response.ok()).toBe(true);
	expect((await response.json()).results).toEqual(ops.map(() => expect.objectContaining({ ok: true })));
};
const put = (c: string, row: Row, values: Record<string, unknown>) => ({
	c, op: 'upsert', id: row.id, baseV: row.v, d: { ...row.d, ...values },
});
const projected = (page: Page, station: string) => page.request.get(api, { params: { from, to, station } });
type TraceWindow = Window & { csvBlobs?: Promise<string>[] };
const num = (value: number) => new Intl.NumberFormat('ar').format(value);

test('two real station scopes: reviewed CSV and print agree and a revoked role cannot export its old snapshot', async ({ browser }) => {
	const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
	const initial = await data(admin.page);
	const stations = [
		{ id: 'gaza', name: 'غزة', isMain: true },
		{ id: stationA, name: 'الموقع الأول', linkedIds: [stationB] },
		{ id: stationB, name: 'الموقع الثاني', linkedIds: [] },
	];
	const editor = (initial.users as Row[]).find(row => row.d.email === 'editor@akhbar.tv')!;
	await write(admin.page, [
		put('settings', initial.settings[0], { stations }),
		put('users', editor, { role: 'STATION_MANAGER', stationId: stationA, customRoleId: undefined }),
		...fixture.map(row => ({ c: 'tasks', op: 'upsert', id: row.id, d: {
			...row, status: 'TODO', priority: 'NORMAL', dueDate: '2024-01-05',
		} })),
	]);
	const tasks = (await data(admin.page)).tasks as Row[];
	await write(admin.page, [
		put('tasks', tasks.find(task => task.id === fixture[1].id)!, { status: 'BLOCKED', blockedReason: reason }),
	]);
	const reader = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block' });
	const page = reader.page;
	let release = () => {};
	try {
		await page.addInitScript(() => {
			const trace = window as TraceWindow;
			const csvBlobs: Promise<string>[] = [];
			trace.csvBlobs = csvBlobs;
			const create = URL.createObjectURL.bind(URL);
			URL.createObjectURL = (file) => {
				if (file instanceof Blob && file.type.startsWith('text/csv')) csvBlobs.push(file.text());
				return create(file);
			};
		});
		await page.goto('/reports');
		const panel = page.getByRole('region', { name: 'تشغيل المهام حسب المحطة' });
		const station = panel.getByRole('combobox', { name: 'محطة تقرير المهام' });
		await panel.getByLabel('من تاريخ', { exact: true }).fill(from);
		await panel.getByLabel('إلى تاريخ', { exact: true }).fill(to);
		for (const [key, shown, hidden] of [
			[stationA, fixture.slice(0, 1), fixture.slice(1)],
			[stationB, fixture.slice(1), fixture.slice(0, 1)],
		] as const) {
			await station.selectOption(key);
			await panel.getByRole('button', { name: 'عرض تقرير المهام' }).click();
			const raw = await projected(page, key);
			expect(raw.status()).toBe(200);
			expect(raw.headers()['cache-control']).toBe('no-store');
			const body = (await raw.json()).data;
			expect(body.report.exceptions.total).toBe(shown.length);
			expect(body.report.exceptions.rows.map((row: { taskId: string }) => row.taskId).sort()).toEqual(shown.map(row => row.id).sort());
			if (key === stationB) expect(body.report.exceptions.rows.find((row: { taskId: string }) => row.taskId === fixture[1].id).flags).toEqual(['blocked', 'overdue']);
			await expect(panel.getByRole('heading', { name: 'الاستثناءات الآن (' + num(shown.length) + ')' })).toBeVisible();
			for (const row of shown) await expect(panel.getByRole('link', { name: row.title, exact: true })).toHaveCount(1);
			for (const row of hidden) await expect(panel.getByRole('link', { name: row.title, exact: true })).toHaveCount(0);
			const [file] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'تصدير تقرير المهام CSV' }).click()]);
			expect(file.suggestedFilename()).toContain(key === stationA ? 'الموقع الأول' : 'الموقع الثاني');
			const csv = await page.evaluate(async () => (await (window as TraceWindow).csvBlobs?.at(-1)) ?? '');
			expect(csv).toContain('"عدد الاستثناءات المتاحة","' + shown.length + '"');
			expect(csv).toContain('"عدد الصفوف المصدّرة","' + shown.length + '"');
			for (const row of shown) expect(csv.split(row.title)).toHaveLength(2);
			for (const row of hidden) expect(csv).not.toContain(row.title);
			if (key === stationB) expect(csv).toContain('معطّلة، متأخرة');

			await panel.getByRole('button', { name: 'معاينة طباعة تقرير المهام' }).click();
			const print = page.frameLocator('iframe[title^="معاينة المستند — تقرير تشغيل المهام"]');
			await expect(print.getByRole('row', { name: new RegExp('عدد الاستثناءات المتاحة.*' + num(shown.length)) })).toBeVisible();
			for (const row of shown) await expect(print.getByRole('row', { name: new RegExp(row.title) })).toHaveCount(1);
			for (const row of hidden) await expect(print.getByRole('row', { name: new RegExp(row.title) })).toHaveCount(0);
			await page.keyboard.press('Escape');
			await expect(page.getByRole('dialog', { name: 'معاينة الطباعة' })).toHaveCount(0);
		}

		// Hold only the real export recheck, then change server authority. No mock response.
		let reached = () => {};
		const recheck = new Promise<void>(resolve => { reached = resolve; });
		const allow = new Promise<void>(resolve => { release = resolve; });
		await page.route(route, async request => { reached(); await allow; await request.continue(); }, { times: 1 });
		const downloads: string[] = [];
		page.on('download', file => downloads.push(file.suggestedFilename()));
		await panel.getByRole('button', { name: 'معاينة طباعة تقرير المهام' }).click();
		await recheck;
		const current = (await data(admin.page)).settings[0] as Row;
		await write(admin.page, [put('settings', current, { stations: stations.map(row => ({ ...row, linkedIds: [] })) })]);
		const denied = await projected(page, stationB);
		expect(denied.status()).toBe(404);
		expect(JSON.stringify(await denied.json())).not.toContain(fixture[1].title);
		expect((await projected(page, stationA)).status()).toBe(200);
		release();
		await expect(panel.getByRole('link', { name: fixture[1].title, exact: true })).toHaveCount(0);
		await expect(panel.getByRole('group', { name: 'تصدير تقرير المهام الحالي' })).toHaveCount(0);
		await expect(page.getByRole('dialog', { name: 'معاينة الطباعة' })).toHaveCount(0);
		expect(downloads).toEqual([]);
		expect(await page.evaluate(() => (window as TraceWindow).csvBlobs?.length)).toBe(2);
	} finally {
		release();
		await reader.close();
		await admin.close();
	}
});
