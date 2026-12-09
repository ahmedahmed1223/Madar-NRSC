import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const api = '/api/v1/work-log';
const web = { 'X-NRCS-Client': 'web' };

test('an offline achievement with a required attachment stays a draft until its owner completes it', async ({ browser }) => {
  const manager = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const templateId = 'offline-required-evidence';
  const attachment = 'المرفق المطلوب';
  const subject = 'إنجاز ميداني محفوظ قبل إضافة المرفق';
  const summary = 'ملاحظات محلية تبقى عند إعادة الفتح';
  let staff: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const configured = await manager.page.request.put(api + '/configuration', { headers: web, data: {
      departmentId: 'newsroom', graceDays: 2, requireApproval: false, templates: [{
        id: templateId, title: 'إنجاز بمرفق إلزامي', titleFieldId: 'subject', reviewRequired: false,
        fields: [
          { id: 'subject', label: 'عنوان الإنجاز الميداني', kind: 'text', required: true },
          { id: 'result', label: 'ملخص الإنجاز', kind: 'text', required: true },
          { id: 'evidence', label: attachment, kind: 'attachment', required: true },
        ],
      }],
    } });
    expect(configured.status()).toBe(200);
    staff = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const { page } = staff;
    const context = page.context();
    const prepared = await page.request.get(api + '?metadataOnly=1&offlineReferences=1');
    expect(prepared.ok()).toBe(true);
    const { userId, dbId, configuration } = await prepared.json();
    expect(configuration).toMatchObject({ departmentId: 'newsroom', templates: [expect.objectContaining({ id: templateId })] });
    const source = await page.request.get(api + '/sources?kind=media');
    expect(source.ok()).toBe(true);
    const [allowed] = (await source.json()).rows as { id: string; title: string }[];
    expect(allowed).toEqual(expect.objectContaining({ id: expect.any(String), title: expect.any(String) }));
    const posts: { offline?: { id: string; dbId: string; userId: string; departmentId: string }; entries: unknown[] }[] = [];
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === api + '/entries') posts.push(request.postDataJSON());
    });
    const canonical = async () => {
      const response = await page.request.get(api);
      expect(response.ok()).toBe(true);
      return ((await response.json()).entries as { templateId: string; values: Record<string, string> }[])
        .filter(entry => entry.templateId === templateId && entry.values.subject === subject);
    };
    const panel = page.getByRole('dialog', { name: 'مساحة العمل دون اتصال', exact: true });
    const tabs = panel.getByRole('combobox', { name: 'أقسام العمل دون اتصال' });
    const begin = panel.getByRole('button', { name: 'تسجيل إنجاز', exact: true });
    const save = panel.getByRole('button', { name: 'حفظ الإنجاز على الجهاز', exact: true });
    const title = panel.getByRole('textbox', { name: 'عنوان الإنجاز الميداني *', exact: true });
    const result = panel.getByRole('textbox', { name: 'ملخص الإنجاز *', exact: true });
    const picker = panel.getByRole('combobox', { name: attachment + ' *', exact: true });
    const openWorkspace = async () => {
      await page.getByRole('button', { name: 'سجل العمل دون اتصال', exact: true }).click();
      const prepare = panel.getByRole('button', { name: 'تجهيز السجل', exact: true });
      const open = panel.getByRole('button', { name: 'فتح السجل', exact: true });
      await expect(tabs.or(prepare).or(open)).toBeVisible();
      if (await prepare.isVisible()) await prepare.click();
      if (await open.isVisible()) await open.click();
      await tabs.selectOption('achievements');
    };
    const local = panel.getByRole('region', { name: 'الإنجازات على الجهاز' });
    const draftRow = local.locator('li').filter({ hasText: subject });

    await page.goto('/work-log');
    await openWorkspace();
    await context.setOffline(true);
    await begin.click();
    await title.fill(subject);
    await result.fill(summary);
    await expect(panel.getByText(attachment + ' · يُستكمل عند الاتصال', { exact: true })).toBeVisible();
    await expect(picker).toHaveCount(0);
    await save.click();
    await expect(panel.getByRole('status').filter({ hasText: 'أكمل حقل «' + attachment + '»' })).toBeVisible();
    await expect(draftRow.getByText('مسودة محلية', { exact: true })).toBeVisible();
    await context.setOffline(false);
    await expect(panel.getByText('متصل بالشبكة', { exact: true })).toBeVisible();
    expect(posts).toEqual([]);
    expect(await canonical()).toEqual([]);

    await page.reload();
    await openWorkspace();
    await expect(draftRow.getByText('مسودة محلية', { exact: true })).toBeVisible();
    await draftRow.getByRole('button', { name: 'مراجعة الإنجاز', exact: true }).click();
    await expect(title).toHaveValue(subject);
    await expect(result).toHaveValue(summary);
    await expect(picker).toHaveValue('');
    await picker.selectOption(allowed.id);
    await expect(picker).toHaveValue(allowed.id);

    // Another interruption before Save must keep the already selected reference.
    await context.setOffline(true);
    await expect(picker).toHaveCount(0);
    await save.click();
    await expect(draftRow.getByText('بانتظار المزامنة', { exact: true })).toBeVisible();
    expect(posts).toEqual([]);
    expect(await canonical()).toEqual([]);
    await context.setOffline(false);
    await expect(panel.getByRole('status').filter({ hasText: 'أكّد الخادم حفظ 1 من الإنجازات.' })).toBeVisible();
    await expect(draftRow).toHaveCount(0);
    const values = { subject, result: summary, evidence: allowed.id };
    expect(posts).toEqual([expect.objectContaining({
      offline: { id: expect.any(String), dbId, userId, departmentId: 'newsroom' },
      entries: [expect.objectContaining({ templateId, values })],
    })]);
    expect(await canonical()).toEqual([expect.objectContaining({ employeeId: userId, values })]);
  } finally {
    await staff?.page.context().setOffline(false).catch(() => {});
    await Promise.all([manager.page.context().close(), staff?.page.context().close()]);
  }
});
