import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('each colleague sets their own alerts: channels, watch words, quiet hours', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'journalist@akhbar.tv');
  await page.getByRole('button', { name: /^الإشعارات/ }).click();
  await page.getByRole('button', { name: 'كل الإشعارات وإعدادات التنبيه' }).click();
  await expect(page.getByRole('heading', { name: 'تنبيهاتي' })).toBeVisible();
  await page.getByLabel('المواد العاجلة وكلمات المتابعة — الجهاز').check();
  await page.getByText('نبّهني فور وصول مادة عاجلة').click();
  await page.getByLabel('كلمة متابعة').fill('أوبك');
  await page.getByLabel('كلمة متابعة').press('Enter');
  await page.getByLabel('بداية ساعات الهدوء').fill('23:00');
  await page.getByLabel('نهاية ساعات الهدوء').fill('06:00');
  await page.getByRole('button', { name: 'حفظ الإعدادات' }).click();
  await expect(page.getByText('حُفظت إعدادات تنبيهاتك')).toBeVisible();
  // Saved on the server: still there after signing in again elsewhere.
  const again = await signIn(browser, 'journalist@akhbar.tv');
  await again.page.getByRole('button', { name: /^الإشعارات/ }).click();
  await again.page.getByRole('button', { name: 'كل الإشعارات وإعدادات التنبيه' }).click();
  await expect(again.page.getByRole('button', { name: 'حذف أوبك' })).toBeVisible();
  await expect(again.page.getByLabel('بداية ساعات الهدوء')).toHaveValue('23:00');
  await again.close();
  expect(errors).toEqual([]);
  await close();
});

test('تنبيهاتي shows read, unread and older notifications only to their recipient', async ({ browser }) => {
  const editor = await signIn(browser, 'editor@akhbar.tv');
  const reporter = await signIn(browser, 'reporter@akhbar.tv', { viewport: { width: 390, height: 900 } });
  try {
    const { user } = await (await reporter.page.request.get('/api/v1/auth/me')).json();
    const now = Date.now();
    const notices = Array.from({ length: 26 }, (_, index) => ({
      id: 'alerts-history-' + index,
      userId: user.id,
      title: 'إشعار سجل التنبيهات ' + (index + 1),
      message: 'تنبيه داخل مساحة العمل',
      type: 'SYSTEM',
      category: index === 2 ? 'assignment' : 'news',
      urgent: index === 2,
      linkUrl: index === 1 || index === 2 ? '/help' : undefined,
      isRead: false,
      createdAt: new Date(now - index * 1000).toISOString(),
    }));
    const response = await editor.page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: notices.map(notice => ({ c: 'notifications', op: 'upsert', id: notice.id, d: notice })) },
    });
    expect((await response.json()).results.map((result: { ok: boolean }) => result.ok)).toEqual(notices.map(() => true));

    const page = reporter.page;
    await page.getByRole('button', { name: /^الإشعارات/ }).click();
    await page.getByRole('button', { name: 'كل الإشعارات وإعدادات التنبيه' }).click();
    const history = page.getByRole('region', { name: 'الإشعارات والتنبيهات', exact: true });
    const newest = history.getByText(notices[0].title, { exact: true });
    const oldest = history.getByText(notices[25].title, { exact: true });
    await expect(newest).toBeVisible();
    await expect(oldest).toHaveCount(0);
    const details = history.getByRole('region', { name: 'تفاصيل الإشعار' });
    const openDetails = history.getByRole('listitem').filter({ has: page.getByText(notices[0].title, { exact: true }) })
      .getByRole('button', { name: 'التفاصيل', exact: true });
    await openDetails.click();
    await expect(details).toContainText(notices[0].message);
    await expect(details).toContainText('غير مقروء');
    for (const width of [320, 768, 1366, 390]) {
      await page.setViewportSize({ width, height: width === 320 ? 610 : 844 });
      await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), width === 320 || width === 1366);
      await expect(details).toBeVisible();
      await expect(history.getByRole('region', { name: 'قائمة الإشعارات' })).toHaveCount(width >= 768 ? 1 : 0);
      expect(await history.evaluate(node => node.scrollWidth <= node.clientWidth && getComputedStyle(node).direction === 'rtl')).toBe(true);
      await details.evaluate(node => node.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: 'test-results/notice-detail-' + width + '.png' });
    }
    await details.getByRole('button', { name: 'العودة للقائمة' }).click();
    await expect(openDetails).toBeFocused();
    const list = history.getByRole('region', { name: 'قائمة الإشعارات' });
    await openDetails.click();
    await expect(history.getByRole('button', { name: 'تحديد التنبيهات العادية كمقروءة' })).toHaveCount(0);
    await history.getByRole('button', { name: 'إدارة الإشعارات', exact: true }).click();
    await expect(details).toHaveCount(0);
    await expect(list.getByRole('checkbox', { name: 'تحديد الإشعار ' + notices[0].title, exact: true })).toBeVisible();
    await history.getByRole('button', { name: 'إنهاء إدارة الإشعارات' }).click();
    await openDetails.click();
    await history.getByRole('button', { name: /^بانتظار تأكيد الاطلاع/ }).click();
    await expect(details).toHaveCount(0);
    await expect(list.getByText(notices[2].title, { exact: true })).toBeVisible();
    await expect(newest).toHaveCount(0);
    await history.getByRole('button', { name: 'عرض كل الإشعارات', exact: true }).click();
    const search = history.getByRole('searchbox', { name: 'بحث في الإشعارات' });
    await search.fill('اشعار سجل التنبيهات 26');
    await expect(oldest).toBeVisible();
    await expect(newest).toHaveCount(0);
    await search.fill('مطابقة غير موجودة');
    await expect(history.getByRole('status')).toHaveText('لا إشعارات تطابق البحث.');
    await search.clear();
    await history.getByRole('button', { name: 'عرض المزيد من الإشعارات' }).click();
    await expect(oldest).toBeVisible();
    await history.getByRole('listitem').filter({ has: page.getByText(notices[0].title, { exact: true }) })
      .getByRole('button', { name: 'تحديد كمقروء', exact: true }).click();
    await expect.poll(async () => {
      const { collections } = await (await page.request.get('/api/v1/data')).json();
      return collections.notifications.find((row: { id: string }) => row.id === notices[0].id)?.d.isRead;
    }).toBe(true);
    await history.getByRole('button', { name: 'غير المقروءة', exact: true }).click();
    await expect(newest).toHaveCount(0);
    await history.getByRole('button', { name: 'الكل', exact: true }).click();
    await expect(newest).toBeVisible();

    for (const index of [2, 1]) {
      if (index === 1) {
        const row = list.getByRole('listitem').filter({ has: page.getByText(notices[index].title, { exact: true }) });
        await row.getByRole('button', { name: 'تأجيل لساعة' }).click();
        await history.getByRole('button', { name: 'المؤجّلة', exact: true }).click();
        await expect(row.locator('time')).toHaveAttribute('datetime', notices[index].createdAt);
        await expect(row.getByRole('button', { name: 'إلغاء التأجيل: ' + notices[index].title })).toBeVisible();
      }
      await list.getByRole('listitem').filter({ has: page.getByText(notices[index].title, { exact: true }) })
        .getByRole('button', { name: 'التفاصيل', exact: true }).click();
      await expect(details).toContainText('غير مقروء');
      if (index === 1) await expect(details).toContainText('مؤجّل');
      else await expect(details).toContainText('يتطلب إقرار القراءة');
      await details.getByRole('button', { name: 'فتح المصدر' }).click();
      await expect(page).toHaveURL(/\/help$/);
      if (index === 2) await page.goto('/alerts');
    }
    await expect.poll(async () => {
      const { collections } = await (await page.request.get('/api/v1/data')).json();
      return [1, 2].map(index => collections.notifications.find((row: { id: string }) => row.id === notices[index].id)?.d.isRead);
    }).toEqual([true, false]);

    await editor.page.goto('/alerts');
    const otherHistory = editor.page.getByRole('region', { name: 'الإشعارات والتنبيهات', exact: true });
    await expect(otherHistory).toBeVisible();
    await expect(otherHistory.getByText(notices[0].title, { exact: true })).toHaveCount(0);
  } finally {
    await reporter.close();
    await editor.close();
  }
});

test('manages personal notifications on mobile with confirmation, durable deletion and an updated bell count', async ({ browser }) => {
  const { page, errors, close } = await signIn(browser, 'journalist@akhbar.tv', { viewport: { width: 390, height: 900 } });
  try {
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const titles = ['تنبيه للحذف الفردي', 'تنبيه للحذف الجماعي الأول', 'تنبيه للحذف الجماعي الثاني', 'تنبيه عاجل للإقرار'];
    const notices = titles.map((title, index) => ({
      id: 'notice-delete-e2e-' + index, userId: user.id, title, message: 'اختبار إدارة الصندوق',
      type: 'SYSTEM', category: index === 0 ? 'message' : 'assignment', urgent: index === 3, isRead: false, createdAt: new Date().toISOString(),
    }));
    const seeded = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: notices.map(notice => ({ c: 'notifications', op: 'upsert', id: notice.id, d: notice })) },
    });
    expect((await seeded.json()).results.map((result: { ok: boolean }) => result.ok)).toEqual([true, true, true, true]);

    await page.goto('/alerts');
    const inbox = page.getByRole('region', { name: 'الإشعارات والتنبيهات', exact: true });
    const badge = page.getByTestId('notification-unread-count');
    const dialog = page.getByRole('alertdialog', { name: 'حذف الإشعارات' });
    const line = (title: string) => inbox.getByText(title, { exact: true });
    const select = (title: string) => inbox.getByRole('checkbox', { name: 'تحديد الإشعار ' + title, exact: true });
    const remove = (title: string) => inbox.getByRole('button', { name: 'حذف الإشعار ' + title, exact: true });
    await expect(line(titles[0])).toBeVisible();
    await expect(badge).toBeVisible();
    const unread = Number(await badge.textContent());
    await inbox.getByRole('button', { name: 'العاجلة', exact: true }).click();
    await expect(line(titles[0])).toHaveCount(0);
    await expect(line(titles[3])).toBeVisible();
    await inbox.getByRole('button', { name: 'تتطلب إجراءً' }).click();
    await expect(line(titles[3])).toBeVisible();
    await expect(line(titles[0])).toHaveCount(0);
    await inbox.getByRole('button', { name: 'الكل', exact: true }).click();
    await inbox.getByRole('listitem').filter({ hasText: titles[0] }).getByRole('button', { name: 'تأجيل لساعة' }).click();
    await expect(inbox.getByText('المؤجلة (1)', { exact: true })).toBeVisible();
    await inbox.getByRole('button', { name: 'المؤجّلة', exact: true }).click();
    await expect(line(titles[0])).toBeVisible();
    await expect(line(titles[3])).toHaveCount(0);
    await inbox.getByRole('button', { name: 'الكل', exact: true }).click();
    await page.getByRole('button', { name: /^الإشعارات/ }).click();
    const popover = page.getByRole('region', { name: 'مركز الإشعارات التحريرية' });
    await popover.getByText('المؤجلة (1)', { exact: true }).click();
    await popover.getByRole('button', { name: 'إلغاء التأجيل: ' + titles[0] }).click();
    await popover.getByRole('button', { name: 'إغلاق الإشعارات' }).click();
    await expect(inbox.getByText('المؤجلة (1)', { exact: true })).toHaveCount(0);
    await expect(line(titles[0])).toBeVisible();
    await inbox.getByRole('button', { name: 'إدارة الإشعارات', exact: true }).click();
    await expect(remove(titles[3])).toHaveCount(0);
    const categoryFilter = inbox.getByRole('combobox', { name: 'نوع الإشعار' });
    await categoryFilter.selectOption('assignment');
    await expect(line(titles[0])).toHaveCount(0);
    await expect(line(titles[3])).toBeVisible();
    await expect(inbox.getByText('يتطلب إقرار القراءة', { exact: true })).toBeVisible();
    await select(titles[1]).check();
    await select(titles[2]).check();
    await inbox.getByRole('button', { name: 'تأجيل المحدد لساعة' }).click();
    const deferred = inbox.getByText('المؤجلة (2)', { exact: true });
    await expect(deferred).toBeVisible();
    await deferred.click();
    await select(titles[1]).check();
    await select(titles[2]).check();
    await inbox.getByRole('button', { name: 'إلغاء تأجيل المحدد' }).click();
    await expect(deferred).toHaveCount(0);
    await select(titles[1]).check();
    await select(titles[2]).check();
    await inbox.getByRole('button', { name: 'تحديد المحدد كمقروء' }).click();
    await expect(inbox.getByText('تم تحديد 2 كمقروءة.', { exact: true })).toBeVisible();
    await expect(badge).toHaveText(String(unread - 2));
    await categoryFilter.selectOption('');
    await expect(line(titles[0])).toBeVisible();

    await remove(titles[0]).click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(line(titles[0])).toBeVisible();
    await expect(remove(titles[0])).toBeFocused();

    await remove(titles[0]).click();
    await dialog.getByRole('button', { name: 'حذف', exact: true }).click();
    await expect(inbox.getByText('تم حذف 1 من الإشعارات.', { exact: true })).toBeVisible();
    await expect(badge).toHaveText(String(unread - 3));
    await select(titles[1]).check();
    await select(titles[2]).check();
    await inbox.getByRole('button', { name: /حذف المحدد/ }).click();
    await dialog.getByRole('button', { name: 'حذف', exact: true }).click();
    await expect(inbox.getByText('تم حذف 2 من الإشعارات.', { exact: true })).toBeVisible();
    await expect(badge).toHaveText(String(unread - 3));

    await page.reload();
    await expect(line(titles[3])).toBeVisible();
    for (const title of titles.slice(0, 3)) await expect(line(title)).toHaveCount(0);
    await expect(badge).toHaveText(String(unread - 3));
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});
