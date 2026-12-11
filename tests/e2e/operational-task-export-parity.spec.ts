import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { formatTaskReportDuration } from '../../src/services/operationalTaskExport';
import { signIn } from './helpers';

const entered = '2024-01-06T10:00:00.000Z';
const deadline = '2024-01-12T17:40:00.000Z';
const reason = 'سبب اختبار مرئي';
const masked = 'نص داخلي لا يدخل التقرير';
const title = 'مراجعة مهمة أرشيفية';
const station = 'gaza';
const stages = [
	{ title: 'مهمة متأخرة لم تبدأ', code: 'TODO', label: 'مطلوبة' },
	{ title: 'مهمة متأخرة قيد العمل', code: 'IN_PROGRESS', label: 'قيد التنفيذ' },
] as const;

for (const reader of ['admin', 'journalist']) {
	test('CSV and print match the reviewed operational report: ' + reader, async ({ browser }) => {
		const { page, close } = await signIn(browser, reader + '@akhbar.tv', {
			viewport: reader === 'admin' ? { width: 1440, height: 900 } : { width: 390, height: 844 },
			serviceWorkers: 'block',
		});
		try {
			let rechecks = 0;
			const canSeeReason = reader === 'admin';
			await page.route('**/api/v1/data/operational-task-summary?*', route => {
				const query = new URL(route.request().url()).searchParams;
				expect(query.get('station')).toBe(station);
				expect(query.get('from')).toBe('2024-01-01');
				expect(query.get('to')).toBe('2024-01-31');
				rechecks++;
				return route.fulfill({ json: { data: {
					scope: { stationId: station, attribution: 'explicit-task-station-only', timeZoneSource: 'system' },
					report: {
						unit: 'tasks', asOf: new Date().toISOString(), timeZone: 'Asia/Gaza', stationDay: '2026-12-08',
						sourceComplete: canSeeReason, openByStage: { TODO: 1, IN_PROGRESS: 1, IN_REVIEW: 0, BLOCKED: 3 },
						exceptions: { total: 5, rows: [{
							taskId: 'fixture-visible', title, path: '/tasks/fixture-visible', stage: 'BLOCKED', flags: ['blocked', 'overdue'],
							stageEnteredAt: entered, dueDate: deadline, blockedReason: canSeeReason ? reason : undefined,
							internalOnly: masked,
						}, ...stages.map(({ code, title }) => ({
							taskId: 'fixture-' + code, title, path: '/tasks/fixture-' + code,
							stage: code, flags: ['overdue'], stageEnteredAt: null, dueDate: deadline,
						}))] },
						completedTiming: { from: '2024-01-01', to: '2024-01-31', sampleSize: 1,
							coverage: canSeeReason ? { datedTotal: 1, missingTiming: 0, ratio: 1 } : undefined,
							elapsedSeconds: { p50: 120, p95: 120 }, activeSeconds: { p50: 65, p95: 65 },
							waitingSeconds: { p50: 55, p95: 55 }, reviewSeconds: { p50: 35, p95: 35 }, blockedSeconds: { p50: 20, p95: 20 } },
					},
				} } });
			});
			await page.goto('/reports');
			const panel = page.getByRole('region', { name: 'تشغيل المهام حسب المحطة' });
			await panel.getByRole('combobox', { name: 'محطة تقرير المهام' }).selectOption(station);
			await panel.getByLabel('من تاريخ', { exact: true }).fill('2024-01-01');
			await panel.getByLabel('إلى تاريخ', { exact: true }).fill('2024-01-31');
			await panel.getByRole('button', { name: 'عرض تقرير المهام' }).click();
			const row = panel.getByRole('link', { name: title }).locator('..');
			await expect(row).toBeVisible();
			await expect(panel.getByText(/تُعرض أول [3٣] مهمة فقط/)).toBeVisible();
			for (const stage of stages) {
				const visible = panel.getByRole('link', { name: stage.title, exact: true }).locator('..');
				await expect(visible).toContainText('الحالة: ' + stage.label);
				await expect(visible).toContainText('متأخرة');
			}
			const since = await row.locator('time').first().innerText();
			const due = await row.locator('time').last().innerText();
			const elapsed = await panel.getByRole('row', { name: /من بدء العمل إلى الإكمال/ }).getByRole('cell').first().innerText();
			const timings = [
				['من بدء العمل إلى الإكمال', { p50: 120, p95: 120 }],
				['وقت العمل الفعلي', { p50: 65, p95: 65 }],
				['وقت انتظار التنفيذ', { p50: 55, p95: 55 }],
				['وقت المراجعة', { p50: 35, p95: 35 }],
				['وقت التعطل', { p50: 20, p95: 20 }],
			] as const;
			for (const [label, values] of timings) {
				const measuredRow = panel.getByRole('row', { name: new RegExp(label) });
				await expect(measuredRow).toContainText(formatTaskReportDuration(values.p50));
			}
			await expect(row).not.toContainText(masked);
			if (!canSeeReason) await expect(row).not.toContainText(reason);
			const [file] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'تصدير تقرير المهام CSV' }).click()]);
			const filePath = await file.path();
			expect(filePath).not.toBeNull();
			const csv = await readFile(filePath!, 'utf8');
			expect.soft(csv).toContain('"في الحالة منذ (ISO)"');
			expect.soft(csv).toContain(entered);
			expect.soft(csv).toContain(deadline);
			expect.soft(csv).toContain('"عدد الاستثناءات المتاحة","5"');
			expect.soft(csv).toContain('"عدد الصفوف المصدّرة","3"');
			for (const stage of stages) expect.soft(csv).toContain(`"${stage.title}","${stage.label}","متأخرة"`);
			expect.soft(csv).not.toMatch(/TODO|IN_PROGRESS/);
			for (const [label, values] of timings)
				expect.soft(csv).toContain(`"${label}","${values.p50}","${values.p95}"`);
			expect.soft(csv).toContain(title);
			expect.soft(csv).not.toContain(masked);
			if (canSeeReason) expect.soft(csv).toContain(reason);
			else expect.soft(csv).not.toContain(reason);

			await panel.getByRole('button', { name: 'معاينة طباعة تقرير المهام' }).click();
			const print = page.frameLocator('iframe[title^="معاينة المستند — تقرير تشغيل المهام"]');
			const printed = print.getByRole('row', { name: new RegExp(title) });
			await expect(printed).toBeVisible();
			expect.soft(await printed.innerText()).toContain(since);
			expect.soft(await printed.innerText()).toContain(due);
			expect.soft(await print.getByRole('row', { name: /من بدء العمل إلى الإكمال/ }).innerText()).toContain(elapsed);
			for (const [label, values] of timings)
				await expect.soft(print.getByRole('row', { name: new RegExp(label) })).toContainText(formatTaskReportDuration(values.p50));
			expect.soft(await print.getByRole('row', { name: /عدد الاستثناءات المتاحة/ }).innerText()).toMatch(/[5٥]/);
			expect.soft(await print.getByRole('row', { name: /عدد الصفوف المصدّرة/ }).innerText()).toMatch(/[3٣]/);
			for (const stage of stages) {
				const printedStatus = print.getByRole('row', { name: new RegExp(stage.title) });
				await expect.soft(printedStatus.getByRole('cell', { name: stage.label, exact: true })).toBeVisible();
				await expect.soft(printedStatus.getByRole('cell', { name: 'متأخرة', exact: true })).toBeVisible();
			}
			await expect.soft(print.locator('body')).not.toContainText(masked);
			if (!canSeeReason) await expect.soft(print.locator('body')).not.toContainText(reason);
			expect(rechecks).toBeGreaterThanOrEqual(3);
		} finally { await close(); }
	});
}
