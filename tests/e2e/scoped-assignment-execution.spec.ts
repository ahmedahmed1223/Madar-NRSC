import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('a scoped reporter confirms receipt and records a partial delivery visible to the manager', async ({ browser }, testInfo) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const headers = { 'X-NRCS-Client': 'web' };
  const userPage = admin.page;
  try {
    await userPage.goto('/users');
    await userPage.getByPlaceholder(/ابحث بالاسم/).fill('reporter@akhbar.tv');
    await userPage.getByTitle('تعديل المستخدم').first().click();
    const form = userPage.getByRole('region', { name: /تعديل حساب/ });
    await form.getByRole('checkbox', { name: 'تخصيص دور مستقل لكل مسار' }).check();
    await form.getByLabel('دور مسار الأخبار').selectOption('PREPARER');
    await form.getByRole('button', { name: 'حفظ التعديلات' }).click();
    await expect.poll(async () => {
      const { collections } = await (await userPage.request.get('/api/v1/data')).json();
      return collections.users.find((row: { id: string }) => row.id === 'usr-6')?.d.workflowRoles;
    }).toEqual({ news: 'PREPARER' });

    const editor = await signIn(browser, 'editor@akhbar.tv');
    const reporter = await signIn(browser, 'reporter@akhbar.tv');
    const read = async () => (await (await editor.page.request.get('/api/v1/data')).json()).collections;
    try {
      const otherMedia = (await read()).media[0];
      const media = { id: 'partial-coverage-video', title: 'مقطع تجريبي من التغطية' };
      const link = { label: 'ملاحظات التصوير', url: 'https://example.com/coverage-notes' };
      const storedMedia = await editor.page.request.post('/api/v1/data/sync', { headers, data: { ops: [{
        c: 'media', op: 'upsert', id: media.id, d: {
          ...media, fileName: 'fixture.mp4', mediaType: 'VIDEO', mimeType: 'video/mp4',
          url: '/fixture.mp4', tags: [], durationSeconds: 30,
        },
      }] } });
      expect((await storedMedia.json()).results[0]).toMatchObject({ ok: true });
      const title = 'تغطية عاجلة بمهلة استلام';
      const id = 'browser-receipt-assignment';
      const programmeId = 'browser-excluded-programme';
      const card = {
        id, title, kind: 'NEWS', priority: 'URGENT', status: 'OPEN',
        ownerId: 'usr-2', dueAt: new Date(Date.now() + 3_600_000).toISOString(),
        mediaIds: [media.id, otherMedia.id], links: [link], steps: [{ id: 'report-first', title: 'إفادة المراسل', type: 'gather',
          receiptMinutes: 30, status: 'TODO', complexity: 1, assigneeId: 'usr-6' },
          { id: 'report-followup', title: 'متابعة إفادة المراسل', type: 'gather', stationId: (await read()).users.find((row: { id: string }) => row.id === 'usr-6').d.stationId,
            receiptMinutes: 30, status: 'TODO', complexity: 1, dependencies: [{ stepId: 'report-first', threshold: 'PARTIAL' }] }],
      };
      const stored = await editor.page.request.post('/api/v1/data/sync', { headers, data: { ops: [
        { c: 'productionCards', id, op: 'upsert', d: card },
        { c: 'productionCards', id: programmeId, op: 'upsert', d: { ...card, id: programmeId, kind: 'PROGRAM', steps: [] } },
      ] } });
      expect((await stored.json()).results.every((result: { ok: boolean }) => result.ok)).toBe(true);

      await reporter.page.goto(`/cards/${id}`);
      await expect(reporter.page.getByRole('heading', { name: title, exact: true })).toBeVisible();
      const assignment = (await read()).productionCards.find((row: { id: string }) => row.id === id).d;
      expect(assignment.createdAt).not.toBe(card.dueAt);
      await expect(reporter.page.getByText('تاريخ الإنشاء').locator('time')).toHaveAttribute('datetime', assignment.createdAt);
      const first = reporter.page.getByTestId('card-step-report-first');
      const followup = reporter.page.getByTestId('card-step-report-followup');
      await expect(first.getByText(/يلزم تأكيد الاستلام/)).toBeVisible();
      await expect(first.getByRole('button', { name: 'بدء العمل', exact: true })).toBeDisabled();
      await followup.getByRole('button', { name: 'استلام المهمة', exact: true }).click();
      await expect(followup.getByRole('status').filter({ hasText: 'أُسندت إليك المهمة' })).toBeVisible();
      await followup.getByRole('button', { name: 'تأكيد الاستلام', exact: true }).click();
      await expect(followup.getByRole('status').filter({ hasText: 'تأكد استلام المهمة' })).toBeVisible();
      await expect(followup.getByText(/بانتظار إفادة أولية من/)).toBeVisible();
      await expect(followup.getByRole('button', { name: 'بدء العمل', exact: true })).toBeDisabled();

      await first.getByRole('button', { name: 'تأكيد الاستلام', exact: true }).click();
      await expect(first.getByRole('status').filter({ hasText: 'تأكد استلام المهمة' })).toBeVisible();
      await first.getByRole('button', { name: 'تسليم إفادة أولية', exact: true }).click();
      const form = reporter.page.getByRole('dialog', { name: 'تسليم إفادة أولية' });
      await reporter.page.setViewportSize({ width: 390, height: 844 });
      await expect(form.getByLabel('المتبقي من العمل')).toBeVisible();
      await form.getByLabel('المتبقي من العمل').fill('بانتظار تسجيل صوت الضيف');
      await form.getByRole('checkbox', { name: media.title }).check();
      await form.getByRole('checkbox', { name: link.label }).check();
      await expect(form.getByRole('checkbox', { name: otherMedia.d.title || otherMedia.d.originalName || otherMedia.d.fileName })).not.toBeChecked();
      await form.getByLabel('الإفادة والمخرجات المتاحة').fill('الإفادة الأولية جاهزة مع المادة المصورة');
      await form.getByLabel('مادة النطاق الزمني').selectOption(media.id);
      await form.getByLabel('البداية (ثانية)').fill('4');
      await form.getByLabel('النهاية (ثانية)').fill('39');
      await form.getByRole('button', { name: 'تسجيل التسليم الجزئي' }).click();
      await expect(form.getByRole('alert')).toContainText('نهاية النطاق تتجاوز مدة المادة');
      await form.getByLabel('النهاية (ثانية)').fill('12');
      await expect(form.getByRole('alert')).toHaveCount(0);
      await form.getByRole('button', { name: 'تسجيل التسليم الجزئي' }).scrollIntoViewIfNeeded();
      await expect(form).toHaveJSProperty('dir', 'rtl');
      const bounds = await form.boundingBox();
      expect(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390).toBe(true);
      await reporter.page.screenshot({ path: testInfo.outputPath('partial-390.png') });
      await reporter.page.setViewportSize({ width: 1440, height: 900 });
      await reporter.page.screenshot({ path: testInfo.outputPath('partial-1440.png') });
      await form.getByRole('button', { name: 'تسجيل التسليم الجزئي' }).click();
      await expect(first.getByRole('status').filter({ hasText: 'سُجّل التسليم الجزئي' })).toBeVisible();
      await followup.getByRole('button', { name: 'بدء العمل', exact: true }).click();
      await expect(followup.getByRole('status').filter({ hasText: 'بدأ العمل على المهمة' })).toBeVisible();

      await editor.page.goto(`/cards/${id}`);
      await expect(editor.page.getByRole('button', { name: 'تسليم إفادة أولية', exact: true })).toHaveCount(0);
      await expect(editor.page.getByText('الإفادة الأولية جاهزة مع المادة المصورة', { exact: true })).toBeVisible();
      const saved = (await read()).productionCards.find((row: { id: string }) => row.id === id).d;
      expect(saved.steps[0].receiptConfirmedAt).toBeTruthy();
      expect(saved.steps[0].status).not.toBe('DONE');
      await expect(editor.page.getByText('المتبقي: بانتظار تسجيل صوت الضيف')).toBeVisible();
      expect(saved.log).toContainEqual(expect.objectContaining({ delivery: 'PARTIAL', mediaIds: [media.id], deliveryLinks: [link], byId: 'usr-6', partial: { remaining: 'بانتظار تسجيل صوت الضيف', range: { mediaId: media.id, startSeconds: 4, endSeconds: 12 } } }));
      await reporter.page.goto(`/cards/${programmeId}`);
      const reporterData = await (await reporter.page.request.get('/api/v1/data')).json();
      expect(reporterData.collections.productionCards.some((row: { id: string }) => row.id === programmeId)).toBe(false);
      expect([...admin.errors, ...editor.errors, ...reporter.errors]).toEqual([]);
    } finally {
      if (await reporter.page.locator('dialog[open]').count()) await reporter.page.keyboard.press('Escape');
      await reporter.close();
      await editor.close();
    }
  } finally {
    await admin.close();
  }
});
