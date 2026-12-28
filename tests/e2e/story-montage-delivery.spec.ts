import { expect, test } from '@playwright/test';
import type { EntityRow } from '../../src/shared/collections';
import type { DeptRequest } from '../../src/shared/production';
import { signIn } from './helpers';
import { fitsViewport, sync } from './work-controls-helpers';

test('the bulletin editor sends graphic text only, revises the claimed request and reviews the delivered video', async ({ browser }, info) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  let editor: Awaited<ReturnType<typeof signIn>> | undefined;
  let montage: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const bulletinId = 'bul-montage', storyId = 'bst-montage';
    const slug = 'حصاد النشرة المحلية';
    const script = 'مقدمة المذيع الخاصة بالنشرة';
    const notes = 'توجيه خاص بالمخرج';
    const first = 'العنوان الأول (Gaza 12)\n\n  سطر ثانٍ\n';
    const revised = 'العنوان المعدّل\n\n  القدس  12:45 (UTC+2)\n';
    const pastDate = new Date(Date.now() - 2 * 86400_000).toISOString().slice(0, 10);
    const snapshot = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections;
    const initial = await snapshot();
    await sync(admin.page, [
      ...['usr-2', 'usr-7'].map(id => {
        const row = initial.users.find((user: EntityRow) => user.id === id);
        return { c: 'users', op: 'upsert', id, baseV: row.v, d: { ...row.d, stationId: 'gaza' } };
      }),
      { c: 'bulletins', op: 'upsert', id: bulletinId, d: { ...initial.bulletins[0].d,
        id: bulletinId, title: 'نشرة التسليم', editorId: 'usr-2', date: pastDate, stationId: 'gaza', status: 'PLANNING' } },
      { c: 'bulletinStories', op: 'upsert', id: storyId, d: {
        id: storyId, bulletinId, slug, type: 'READER', status: 'DRAFT', rank: 1000, script, directorNotes: notes,
      } },
    ]);
    const requests = async (): Promise<DeptRequest[]> => (await snapshot()).requests
      .map((row: EntityRow) => row.d).filter((r: DeptRequest) => r.storyCopy?.storyId === storyId);

    editor = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 1366, height: 768 } });
    const sender = editor.page;
    await sender.goto('/bulletins/' + bulletinId);
    const openStory = () => sender.getByRole('button', { name: 'فتح ' + slug, exact: true }).click();
    await openStory();
    const form = sender.getByTestId('story-editor');
    const copy = form.locator('#story-montage-graphic-text');
    const saveAndReopen = async (text: string) => {
      await form.getByRole('button', { name: 'حفظ', exact: true }).click();
      await expect(form).toBeHidden();
      await openStory();
      await expect(copy).toHaveValue(text);
      await expect(form.locator('#story-script')).toHaveValue(script);
    };
    await form.getByRole('button', { name: 'إضافة نص الجرافيك للمونتاج' }).click();
    await copy.fill(first);
    const sendTo = form.getByRole('button', { name: 'إرسال إلى…', exact: true });
    await expect(sendTo).toBeDisabled();
    await saveAndReopen(first);
    await sendTo.click();
    const destination = form.getByRole('group', { name: 'تسليم نص الشاشة فقط' });
    await destination.getByLabel('نوع الطلب').selectOption('MONTAGE');
    await destination.getByLabel('قسم التنفيذ').selectOption('montage');
    await destination.getByLabel('المستلم').selectOption('usr-7');
    await destination.getByRole('button', { name: 'إرسال الطلب', exact: true }).click();
    const follow = form.getByRole('link', { name: 'متابعة الطلب' });
    await expect(follow).toBeVisible();
    await expect.poll(requests).toMatchObject([{ status: 'OPEN', type: 'MONTAGE', stationId: 'gaza', addressedToId: 'usr-7',
      details: first, storyCopy: { bulletinId, storyId, revision: 1 } }]);
    const [request] = await requests();
    expect(JSON.stringify(request)).not.toContain(script);
    expect(JSON.stringify(request)).not.toContain(notes);
    await expect(follow).toHaveAttribute('href', '/requests/' + request.id);
    const closeStory = () => form.getByRole('button', { name: 'إغلاق', exact: true }).click();
    await closeStory();
    const rundown = sender.getByTestId('bulletin-rundown');
    const filter = rundown.getByRole('combobox', { name: 'نص الجرافيك', exact: true });
    const badge = rundown.getByRole('button', { name: /^مونتاج · / });
    await expect(badge).toContainText('لم يُستلم');
    await filter.selectOption('LATE');
    await expect(badge).toContainText('متأخر');
    await filter.selectOption('OPEN');
    await expect(badge).toBeVisible();

    montage = await signIn(browser, 'media@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    const receiver = montage.page;
    await receiver.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writeText: async (text: string) => { document.documentElement.dataset.copied = text; },
      } });
    });
    await receiver.goto('/requests');
    const card = receiver.getByRole('article').filter({ hasText: slug });
    const graphic = card.getByRole('region', { name: 'نص الجرافيك', exact: true });
    const checkCopy = async (text: string) => {
      await expect(graphic).toBeVisible();
      expect(await graphic.textContent()).toContain(text);
      await graphic.getByRole('button', { name: 'نسخ نص الجرافيك' }).click();
      await expect.poll(() => receiver.evaluate(() => document.documentElement.dataset.copied)).toBe(text);
    };
    const deliver = card.getByRole('button', { name: 'إرفاق مادة وتسليمها' });
    await checkCopy(first);
    await expect(card).not.toContainText(script);
    await expect(card).not.toContainText(notes);
    await expect(deliver).toHaveCount(0);
    await card.getByRole('button', { name: 'استلام الطلب', exact: true }).click();
    await expect(deliver).toBeEnabled();
    await expect.poll(requests).toMatchObject([{ id: request.id, status: 'ACCEPTED', assigneeId: 'usr-7',
      storyCopy: { acknowledgedRevision: 1 } }]);
    await expect(badge).toHaveCount(0);
    await filter.selectOption('ALL');
    await expect(badge).toContainText('قيد التنفيذ');
    await openStory();
    await copy.fill(revised);
    const update = form.getByRole('button', { name: 'إرسال التحديث', exact: true });
    await expect(update).toBeDisabled();
    await saveAndReopen(revised);
    expect((await requests())[0].details).toBe(first);
    await update.click();
    await expect.poll(requests).toMatchObject([{ id: request.id, status: 'ACCEPTED', assigneeId: 'usr-7',
      details: revised, storyCopy: { revision: 2 } }]);
    await expect(follow).toHaveAttribute('href', '/requests/' + request.id);
    await closeStory();
    await filter.selectOption('REVIEW');
    await expect(badge).toHaveCount(0);
    await filter.selectOption('UPDATED');
    await expect(badge).toContainText('تحديث بانتظار الاطلاع');
    await badge.scrollIntoViewIfNeeded();
    await sender.screenshot({ path: info.outputPath('rundown-updated-1366.png') });
    const acknowledge = card.getByRole('button', { name: 'تأكيد استلام النص المحدّث', exact: true });
    await expect(acknowledge).toBeEnabled();
    await checkCopy(revised);
    await expect(deliver).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'تم الإنجاز', exact: true })).toHaveCount(0);
    await fitsViewport(receiver);
    await expect(receiver.locator('.app-toast-stack').getByRole('status')).toHaveCount(0, { timeout: 12_000 });
    await card.screenshot({ path: info.outputPath('revised-copy-390.png') });
    await acknowledge.click();
    await expect(deliver).toBeEnabled();
    await expect.poll(requests).toMatchObject([{ id: request.id, storyCopy: { acknowledgedRevision: 2 } }]);
    await expect(badge).toHaveCount(0);
    await filter.selectOption('REVIEW');
    await expect(badge).toHaveCount(0);
    await deliver.click();
    const picker = receiver.getByRole('dialog', { name: 'اختيار مادة التسليم' });
    await picker.getByRole('button', { name: /economic_summit_highlights_package|حصاد اليوم الأول/ }).click();
    await picker.getByRole('button', { name: 'متابعة التسليم' }).click();
    await receiver.getByRole('alertdialog').getByRole('button', { name: 'تأكيد الإنجاز' }).click();
    await expect.poll(requests).toMatchObject([{ id: request.id, status: 'DONE', resultMediaId: 'med-4' }]);
    await expect(badge).toContainText('بانتظار المراجعة');
    await badge.click();
    await expect(sender).toHaveURL(url => url.pathname === '/requests/' + request.id);
    await expect(sender.getByRole('article')).toContainText('بانتظار المراجعة');
    await sender.getByRole('article').getByRole('button', { name: 'قبول التسليم' }).click();
    await expect.poll(requests).toMatchObject([{ id: request.id, reviewAccepted: true, reviewedById: 'usr-2' }]);
    expect([...editor.errors, ...montage.errors]).toEqual([]);
  } finally {
    await montage?.close();
    await editor?.close();
    await admin.close();
  }
});
