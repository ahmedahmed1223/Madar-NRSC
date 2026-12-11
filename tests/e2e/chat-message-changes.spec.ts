import { expect, test } from '@playwright/test';
import { dmChannel } from '../../src/shared/chat';
import { openSettingsSection, signIn } from './helpers';

test('sender edits then withdraws a delivered message, and the administrator can disable both', async ({ browser }) => {
  const sender = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const recipient = await signIn(browser, 'reporter@akhbar.tv', { serviceWorkers: 'block' });
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = sender;
  try {
    const senderId = (await (await page.request.get('/api/v1/auth/me')).json()).user.id;
    const recipientId = (await (await recipient.page.request.get('/api/v1/auth/me')).json()).user.id;
    const channel = dmChannel(senderId, recipientId);
    const path = '/messages/' + encodeURIComponent(channel);
    await page.goto(path);
    const composer = page.getByLabel('نص الرسالة');
    const send = async (text: string) => {
      await composer.fill(text);
      await page.getByRole('button', { name: 'إرسال', exact: true }).click();
      const row = page.locator('[data-chat-message]').filter({ hasText: text });
      await expect(row.getByRole('img', { name: 'وصلت إلى خادم مدار' })).toBeVisible();
      return row.getAttribute('data-chat-message');
    };
    const id = await send('رسالة للتعديل والحذف');
    expect(id).toBeTruthy();
    const row = page.locator('[data-chat-message="' + id + '"]');
    await row.getByRole('button', { name: 'إجراءات الرسالة' }).click();
    const menu = page.getByRole('dialog', { name: 'إجراءات الرسالة' });
    await menu.getByRole('button', { name: 'تعديل الرسالة', exact: true }).click();
    const edit = page.getByRole('dialog', { name: 'تعديل الرسالة', exact: true });
    await edit.getByRole('textbox', { name: 'نص الرسالة بعد التعديل' }).fill('نص مصحح');
    await edit.getByRole('button', { name: 'حفظ تعديل الرسالة' }).click();
    await expect(row).toContainText('نص مصحح');
    await expect(row.getByText('معدّلة', { exact: true })).toBeVisible();

    await recipient.page.goto(path);
    const recipientRow = recipient.page.locator('[data-chat-message="' + id + '"]');
    await expect(recipientRow).toContainText('نص مصحح');
    await recipientRow.getByRole('button', { name: 'إجراءات الرسالة' }).click();
    const recipientMenu = recipient.page.getByRole('dialog', { name: 'إجراءات الرسالة' });
    await expect(recipientMenu.getByRole('button', { name: 'تعديل الرسالة' })).toHaveCount(0);
    await expect(recipientMenu.getByRole('button', { name: 'حذف للجميع' })).toHaveCount(0);
    await recipient.page.keyboard.press('Escape');

    await row.getByRole('button', { name: 'إجراءات الرسالة' }).click();
    await menu.getByRole('button', { name: 'حذف للجميع' }).click();
    const confirmation = page.getByRole('dialog', { name: 'حذف الرسالة للجميع؟' });
    await confirmation.getByRole('button', { name: 'رجوع' }).click();
    await expect(menu).toContainText('نص مصحح');
    await menu.getByRole('button', { name: 'حذف للجميع' }).click();
    await confirmation.getByRole('button', { name: 'تأكيد حذف الرسالة' }).click();
    await expect(row.getByText('حُذفت الرسالة', { exact: true })).toBeVisible();
    await expect(recipientRow).not.toContainText('نص مصحح');
    await expect(recipientRow.getByText('حُذفت الرسالة', { exact: true })).toBeVisible();

    const otherId = await send('رسالة بعد تعطيل التعديل');
    await admin.page.goto('/settings');
    await openSettingsSection(admin.page, 'حالة النظام');
    const policy = admin.page.getByRole('form', { name: 'سياسة المراسلات' });
    const minutes = policy.getByRole('spinbutton', { name: 'مهلة تعديل أو حذف الرسالة بعد الإرسال' });
    await expect(minutes).toHaveValue('30');
    await minutes.fill('0');
    await policy.getByRole('button', { name: 'حفظ سياسة المراسلات' }).click();
    await expect(policy.getByRole('status').filter({ hasText: 'حُفظت سياسة المراسلات' })).toBeVisible();
    await page.reload();
    await page.locator('[data-chat-message="' + otherId + '"]').getByRole('button', { name: 'إجراءات الرسالة' }).click();
    await expect(menu.getByRole('button', { name: 'تعديل الرسالة' })).toHaveCount(0);
    await expect(menu.getByRole('button', { name: 'حذف للجميع' })).toHaveCount(0);
    expect(sender.errors).toEqual([]);
  } finally {
    await sender.page.context().close();
    await recipient.page.context().close();
    await admin.page.context().close();
  }
});
