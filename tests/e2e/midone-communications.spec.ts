import { expect, test, type Locator, type Page } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

async function matchesThemeColor(locator: Locator, token: string) {
  return locator.evaluate((node, name) => {
    const probe = document.createElement('span');
    probe.style.backgroundColor = `var(${name})`;
    document.body.appendChild(probe);
    const equal = getComputedStyle(node).backgroundColor === getComputedStyle(probe).backgroundColor;
    probe.remove();
    return equal;
  }, token);
}

async function fits(page: Page, width: number) {
  await page.setViewportSize({ width, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
}

test('Midone communication workspaces keep navigation, filters, editing dialogs and resource controls usable', async ({ browser }, info) => {
  test.setTimeout(180_000);
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1366, height: 844 }, serviceWorkers: 'block',
    beforeNavigate: async tab => { await tab.addInitScript(() => localStorage.setItem('nrcs-ui-style', 'midone')); },
  });
  try {
    const note = 'ملاحظة اختبار التنسيق الطويل ووسوم العمل التحريري';
    const response = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'personalNotes', op: 'upsert', id: 'midone-comms-note', d: {
        title: note, body: 'مرجع للمناوبة القادمة', pinned: true, labels: ['مراجعة'],
      } }] },
    });
    expect((await response.json()).results[0]).toMatchObject({ ok: true });

    await page.goto('/messages');
    const filters = page.getByRole('group', { name: 'تصفية المحادثات' });
    const channels = filters.getByRole('button', { name: 'القنوات', exact: true });
    await channels.click();
    await expect(channels).toHaveAttribute('aria-pressed', 'true');
    await expect.configure({ soft: true }).poll(() => matchesThemeColor(channels, '--midone-tab-bg'), { message: 'tinted rather than solid inbox filter' }).toBe(true);
    await page.screenshot({ path: info.outputPath('messages-wide.png') });
    await page.goto('/messages/general');
    const log = page.getByRole('log', { name: 'الرسائل', exact: true });
    await expect(log).toBeVisible();
    expect.soft(await matchesThemeColor(log, '--midone-ground'), 'conversation stream uses workspace ground').toBe(true);
    await fits(page, 320);
    const composer = page.getByLabel('نص الرسالة', { exact: true });
    await expect(composer).toBeVisible();
    await composer.fill('مسودة اختبار محلية بلا إرسال');
    await expect(page.getByRole('button', { name: 'إرسال', exact: true })).toBeEnabled();
    await composer.clear();
    await page.screenshot({ path: info.outputPath('thread-phone.png') });
    await page.getByRole('button', { name: 'العودة إلى المحادثات' }).click();
    await expect(filters).toBeVisible();

    await page.goto('/personal-notes');
    const list = page.getByRole('list', { name: 'قائمة الملاحظات' });
    await expect(list.getByRole('button', { name: note, exact: true })).toBeVisible();
    const current = page.getByRole('group', { name: 'عرض حالة الملاحظات' }).getByRole('button', { name: /^الحالية/ });
    expect.soft(await matchesThemeColor(current, '--midone-tab-bg'), 'tinted current notes filter').toBe(true);
    await list.getByRole('button', { name: note, exact: true }).click();
    const title = page.getByPlaceholder('عنوان الملاحظة');
    await expect(title).toHaveValue(note);
    await expect(page.getByRole('button', { name: 'حفظ الملاحظة' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('notes-editor-phone.png') });
    await page.keyboard.press('Escape');
    await expect(title).toBeHidden();
    await fits(page, 1366);
    await page.screenshot({ path: info.outputPath('notes-wide.png') });

    await page.goto('/announcements');
    const announcements = page.getByRole('region', { name: 'سجل التعاميم' });
    await expect(announcements).toBeVisible();
    const announceSearch = announcements.getByRole('searchbox', { name: 'البحث في التعاميم' });
    await announceSearch.fill('عبارة لا توجد في التعاميم للاختبار');
    await expect(announcements.getByText('لا توجد نتائج تطابق البحث.')).toBeVisible();
    await announceSearch.clear();
    const archive = announcements.getByRole('button', { name: 'عرض المؤرشف' });
    await archive.click();
    await expect(announcements.getByRole('button', { name: 'إخفاء المؤرشف' })).toHaveAttribute('aria-pressed', 'true');
    await fits(page, 320);
    await page.screenshot({ path: info.outputPath('announcements-phone.png') });

    await page.goto('/guests');
    const guestFilters = page.getByRole('group', { name: 'تصفية دليل الضيوف' });
    await expect(guestFilters.getByRole('searchbox', { name: 'البحث في دليل الضيوف' })).toBeVisible();
    expect.soft(await guestFilters.getByLabel('لغة الضيف').count(), 'language and specialty filters form one working group').toBe(1);
    await page.getByRole('button', { name: 'إضافة ضيف جديد', exact: true }).click();
    const guestName = page.locator('#guest-fullname-input');
    await expect(guestName).toBeFocused();
    await expect(page.getByRole('button', { name: 'حفظ في الأرشيف' })).toBeInViewport();
    await page.screenshot({ path: info.outputPath('guest-editor-phone.png') });
    await page.keyboard.press('Escape');
    await expect(guestName).toBeHidden();
    await fits(page, 768);
    await page.screenshot({ path: info.outputPath('guests-tablet.png') });

    await page.goto('/bookings');
    const kinds = page.getByRole('group', { name: 'نوع المورد' });
    const chosen = kinds.getByRole('button', { pressed: true });
    await expect(chosen).toBeVisible();
    expect.soft(await matchesThemeColor(chosen, '--midone-tab-bg'), 'tinted resource filter').toBe(true);
    const next = page.getByRole('button', { name: 'اليوم التالي', exact: true });
    const date = page.getByLabel('اليوم', { exact: true });
    const previous = await date.inputValue();
    await next.click();
    await expect(date).not.toHaveValue(previous);
    await page.getByRole('button', { name: 'اليوم السابق', exact: true }).click();
    await expect(date).toHaveValue(previous);
    await fits(page, 320);
    await page.getByRole('button', { name: 'حجز جديد', exact: true }).click();
    await expect(page.getByLabel('الغرض', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'احجز', exact: true })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('booking-editor-phone.png') });
    await page.keyboard.press('Escape');
    await fits(page, 1366);
    await page.screenshot({ path: info.outputPath('bookings-wide.png') });

    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'تفضيلات هذا الجهاز');
    await page.getByLabel('المظهر', { exact: true }).selectOption('dark');
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.goto('/messages/general');
    await expect(log).toBeVisible();
    expect.soft(await matchesThemeColor(log, '--midone-ground'), 'dark conversation stream').toBe(true);
    await page.screenshot({ path: info.outputPath('thread-dark.png') });
    expect(errors).toEqual([]);
  } finally { await close(); }
});
