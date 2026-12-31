import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import JSZip from 'jszip';
import { signIn } from './helpers';

test('focus usage report filters Arabic titles, respects screen layout and exports the filtered workbook', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, bypassCSP: true });
  const { page } = admin;
  const headers = { 'X-NRCS-Client': 'web' };
  try {
    const id = 'focus-usage-browser-task';
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const user = collections.users.find((item: { d: { email: string } }) => item.d.email === 'admin@akhbar.tv');
    const write = await page.request.post('/api/v1/data/sync', { headers, data: { ops: [{
      c: 'tasks', id, op: 'upsert', d: {
        id, title: 'توثيق التغطية', status: 'TODO', priority: 'NORMAL', assigneeId: user.id,
        stationId: 'gaza', createdAt: new Date().toISOString(),
      },
    }] } });
    expect((await write.json()).results[0].ok).toBe(true);
    const create = await page.request.post('/api/v1/work-focus', { headers, data: {
      title: 'أولوية التغطية', stationIds: [], departmentIds: [], startsOn: '2020-01-01', endsOn: '2099-01-01', state: 'OPEN', priority: 'NORMAL',
    } });
    expect(create.status()).toBe(201);
    const focus = await create.json();
    const link = await page.request.post('/api/v1/work-focus/' + focus.id + '/links', { headers, data: { kind: 'tasks', recordId: id } });
    expect(link.ok()).toBe(true);

    await page.goto('/reports');
    await page.getByRole('button', { name: 'عرض كل أقسام التقارير' }).click();
    await page.getByRole('button', { name: 'تقرير استخدام المحددات', exact: true }).click();
    const report = page.getByRole('region', { name: 'استخدام المحددات', exact: true });
    await report.getByRole('searchbox', { name: 'بحث في المحددات' }).fill('اولويه');
    await report.getByRole('button', { name: 'بحث', exact: true }).click();
    const item = report.getByRole('link', { name: 'أولوية التغطية' });
    await expect(item).toHaveAttribute('href', '/work-focus/' + focus.id);
    const chart = report.getByRole('figure', { name: 'الاستخدام حسب نوع السجل' });
    await expect(chart).toContainText('مهمة');
    if (process.env.MADAR_DESIGN_CAPTURE) {
      await page.screenshot({ path: process.env.MADAR_DESIGN_CAPTURE + '-phone.png', animations: 'disabled', fullPage: true });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.screenshot({ path: process.env.MADAR_DESIGN_CAPTURE + '-desk.png', animations: 'disabled', fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
    }
    const taskBar = chart.getByRole('button', { name: /^تصفية التقرير حسب مهمة/ });
    await taskBar.focus();
    await taskBar.press('Enter');
    await expect(taskBar).toHaveAttribute('aria-pressed', 'true');
    await expect(report.getByRole('button', { name: 'إلغاء تصفية مهمة', exact: true })).toBeVisible();
    await report.getByRole('button', { name: /^فلاتر إضافية/ }).click();
    await report.getByRole('combobox', { name: 'المحطة', exact: true }).selectOption('gaza');
    await expect(report.getByRole('combobox', { name: 'نوع السجل', exact: true })).toHaveValue('tasks');
    await expect(chart).toContainText('مهمة');
    const axe = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
    await page.addScriptTag({ content: axe });
    const checkAccessibility = async () => report.evaluate(async element => {
      const { axe } = window as unknown as { axe: {
        run: (node: Element, options: { runOnly: string[] }) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }>;
      } };
      const { violations } = await axe.run(element, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] });
      return violations.map(item => ({ id: item.id, targets: item.nodes.flatMap(node => node.target) }));
    });
    await expect(report.getByRole('button', { name: 'تحديث تقرير المحددات' })).toBeEnabled();
    expect(await checkAccessibility()).toEqual([]);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: /^المظهر/ }).click();
    await page.getByRole('menuitemradio', { name: /^ليلي/ }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    expect(await checkAccessibility()).toEqual([]);
    if (process.env.MADAR_DESIGN_CAPTURE) {
      await page.screenshot({ path: process.env.MADAR_DESIGN_CAPTURE + '-dark.png', animations: 'disabled', fullPage: true });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    const download = page.waitForEvent('download');
    await report.getByRole('button', { name: 'تصدير Excel' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe('مدار-استخدام-المحددات.xlsx');
    const workbook = await JSZip.loadAsync(await readFile((await file.path())!));
    const summary = await workbook.file('xl/worksheets/sheet1.xml')!.async('string');
    const details = await workbook.file('xl/worksheets/sheet2.xml')!.async('string');
    expect(summary).toContain('غزة');
    expect(details).toContain('أولوية التغطية');
    expect(details).toContain('rightToLeft="1"');
    await report.getByRole('button', { name: 'طباعة الصفحة' }).click();
    const preview = page.getByRole('dialog', { name: 'معاينة الطباعة' });
    await expect(preview).toBeVisible();
    await expect(preview.frameLocator('iframe').getByText('أولوية التغطية', { exact: true })).toBeVisible();
    await preview.getByRole('button', { name: 'إغلاق', exact: true }).click();

    await item.click();
    await expect(page).toHaveURL(new RegExp('/work-focus/' + focus.id + '$'));
    await expect(page.getByRole('button',{name:'مؤشرات الإنتاج ومراحل التنفيذ',exact:true})).toHaveCount(0);
    await page.goto('/production-center');
    await expect(page.getByRole('heading',{name:'مركز الإنتاج',exact:true})).toBeVisible();
    const topic=page.getByRole('combobox',{name:'محدد العمل (اختياري)'});
    await expect(topic.locator('option[value="'+focus.id+'"]')).toHaveCount(1);
    await page.setViewportSize({width:1440,height:900});
    await page.getByRole('heading',{name:'مركز الإنتاج',exact:true}).scrollIntoViewIfNeeded();
    await expect(page.getByRole('group',{name:'طريقة عرض الإنتاج'})).toBeVisible();
    await page.screenshot({path:test.info().outputPath('production-center-overview.png'),animations:'disabled',fullPage:true});
    await topic.selectOption(focus.id);
    const [evidence]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/production-center'&&new URL(r.url()).searchParams.get('topic')===focus.id),page.getByRole('button',{name:'عرض النتائج',exact:true}).click()]);
    expect(evidence.ok()).toBe(true);
    await expect(page.getByRole('heading',{name:/قيد الإعداد والتنفيذ/})).toBeVisible();
    await expect(page.getByText('المسؤول: '+user.d.fullName,{exact:true})).toBeVisible();
    await page.getByRole('heading',{name:'مركز الإنتاج',exact:true}).scrollIntoViewIfNeeded();
    await page.screenshot({path:test.info().outputPath('production-center-topic.png'),animations:'disabled',fullPage:true});
    await page.setViewportSize({width:390,height:844});
    await page.getByRole('button',{name:'العناصر',exact:true}).click();
    await expect(page.getByRole('link',{name:'توثيق التغطية'})).toHaveAttribute('href','/tasks/'+id);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.getByRole('link',{name:'توثيق التغطية'}).scrollIntoViewIfNeeded();
    await page.screenshot({path:test.info().outputPath('production-center-phone.png'),animations:'disabled',fullPage:true});
    expect(admin.errors).toEqual([]);
  } finally {
    await admin.close();
  }
});
