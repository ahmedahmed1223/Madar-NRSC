import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('personal help and draft chords reject collisions, survive reload and reset without clearing pins', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const launcher = page.getByRole('dialog', { name: 'البحث الموحد' });
  const help = page.getByRole('dialog', { name: 'اختصارات لوحة المفاتيح والإنتاج السريع' });
  const draft = page.locator('#news-headline-input');
  const manager = async () => {
    await page.getByRole('button', { name: 'البحث السريع (Ctrl + K)', exact: true }).click();
    await launcher.getByRole('button', { name: 'إدارة الاختصارات', exact: true }).click();
  };
  const helpChoice = launcher.getByRole('combobox', { name: 'فتح دليل الاختصارات', exact: true });
  const draftChoice = launcher.getByRole('combobox', { name: 'فتح مسودة خبر جديدة', exact: true });
  try {
    await manager();
    await launcher.getByRole('combobox', { name: 'الشاشة', exact: true }).selectOption('my-roster');
    await launcher.getByRole('button', { name: 'تثبيت «جدول دوامي»', exact: true }).click();
    await helpChoice.selectOption('Digit6');
    await draftChoice.selectOption('Digit6');
    await expect(launcher.getByRole('status').filter({ hasText: /مستخدم بالفعل/ })).toBeVisible();
    await expect(draftChoice).toHaveValue('');
    await draftChoice.selectOption('Digit7');
    await page.reload();
    await expect(page.locator('main')).toBeVisible();
    await manager();
    await expect(helpChoice).toHaveValue('Digit6');
    await expect(draftChoice).toHaveValue('Digit7');
    const query = launcher.getByRole('combobox', { name: /بحث في الأخبار/ });
    await query.fill('نص قيد الكتابة');
    await query.press('Control+Shift+Digit6');
    await expect(query).toHaveValue('نص قيد الكتابة');
    await expect(help).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(launcher).toHaveCount(0);
    // A native modal has an implicit dialog role; a button is not an editing target.
    await page.evaluate(() => {
      const dialog = document.createElement('dialog');
      dialog.id = 'native-keyboard-guard';
      const button = document.createElement('button');
      button.textContent = 'إغلاق نافذة الاختبار الأصلية';
      dialog.append(button);
      document.body.append(dialog);
      dialog.showModal();
    });
    const nativeButton = page.getByRole('button', { name: 'إغلاق نافذة الاختبار الأصلية', exact: true });
    await expect(nativeButton).toBeFocused();
    await page.keyboard.press('Control+Shift+Digit6');
    await page.keyboard.press('Control+Shift+Digit7');
    await expect(page.getByText('اختصارات لوحة المفاتيح والإنتاج السريع', { exact: true })).toHaveCount(0, { timeout: 4_000 });
    await expect(draft).toHaveCount(0);
    await expect(nativeButton).toBeFocused();
    await page.locator('#native-keyboard-guard').evaluate(dialog => (dialog as HTMLDialogElement).close());
    // The still-mounted but closed dialog must not block a chord.
    await page.keyboard.press('Shift+Slash');
    await expect(help).toHaveCount(0);
    await page.keyboard.press('Control+Shift+Digit6');
    await expect(help).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(help).toHaveCount(0);

    const initial = page.url();
    await page.evaluate(() => {
      const input = document.createElement('input');
      input.setAttribute('aria-label', 'اختبار الكتابة خارج القائمة');
      document.querySelector('main')?.prepend(input);
      input.focus();
    });
    const plain = page.getByRole('textbox', { name: 'اختبار الكتابة خارج القائمة' });
    await plain.fill('تحرير عربي');
    await plain.press('Control+Shift+Digit6');
    await expect(plain).toHaveValue('تحرير عربي');
    await expect(help).toHaveCount(0);
    await plain.evaluate(node => node.remove());
    await page.keyboard.press('Control+Alt+n');
    await expect(draft).toHaveCount(0);
    await page.keyboard.press('Control+Shift+Digit7');
    await expect(draft).toBeVisible();
    await page.goto(initial);
    await expect(page.locator('main')).toBeVisible();

    await manager();
    await launcher.getByRole('button', { name: 'استعادة مفاتيحي الافتراضية', exact: true }).click();
    await expect(helpChoice).toHaveValue('');
    await expect(draftChoice).toHaveValue('');
    await expect(launcher.getByText('اختصاراتي المثبّتة')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(launcher).toHaveCount(0);
    await page.keyboard.press('Control+Shift+Digit6');
    await expect(help).toHaveCount(0);
    await page.keyboard.press('Shift+Slash');
    await expect(help).toBeVisible();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+Alt+n');
    await expect(draft).toBeVisible();
  } finally {
    await page.evaluate(() => document.querySelector<HTMLDialogElement>('#native-keyboard-guard[open]')?.close());
    await close();
  }
});

test('the saved draft chord cannot outlive the editor permission or use other workspace preferences', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const editor = await signIn(browser, 'editor@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = editor;
  const launcher = page.getByRole('dialog', { name: 'البحث الموحد' });
  const help = page.getByRole('dialog', { name: 'اختصارات لوحة المفاتيح والإنتاج السريع' });
  const draft = page.locator('#news-headline-input');
  const manager = async () => {
    await page.getByRole('button', { name: 'البحث السريع (Ctrl + K)', exact: true }).click();
    await launcher.getByRole('button', { name: 'إدارة الاختصارات', exact: true }).click();
  };
  const draftChoice = launcher.getByRole('combobox', { name: 'فتح مسودة خبر جديدة', exact: true });
  const headers = { 'X-NRCS-Client': 'web' };
  const readEditor = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections.users
    .find((row: { d: { email: string } }) => row.d.email === 'editor@akhbar.tv');
  const updatePermissions = async (permissions: string[]) => {
    const row = await readEditor();
    const response = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops: [{
      c: 'users', id: row.id, baseV: row.v, op: 'upsert', d: { ...row.d, customPermissions: permissions },
    }] } });
    expect((await response.json()).results[0]).toMatchObject({ ok: true });
  };
  let previous: string[] | undefined;
  try {
    const initial = page.url();
    await manager();
    await draftChoice.selectOption('Digit7');
    await page.keyboard.press('Escape');
    await expect(launcher).toHaveCount(0);
    // A setting for another database or account must not replace the local help default.
    const { user } = await (await page.request.get('/api/v1/auth/me')).json();
    const { dbId } = await (await page.request.get('/api/v1/data')).json();
    await page.evaluate(({ userId, databaseId }) => {
      for (const pair of [[databaseId, 'other-user'], ['other-database', userId]]) {
        const key = 'nrcs-personal-keyboard-v1:' + JSON.stringify(pair);
        localStorage.setItem(key, '{"help":"Digit6"}');
        window.dispatchEvent(new StorageEvent('storage', { key, storageArea: localStorage }));
      }
    }, { userId: user.id, databaseId: dbId });
    await page.keyboard.press('Control+Shift+Digit6');
    await expect(help).toHaveCount(0);
    await page.keyboard.press('Shift+Slash');
    await expect(help).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(help).toHaveCount(0);
    await page.keyboard.press('Control+Shift+Digit7');
    await expect(draft).toBeVisible();
    await page.goto(initial);

    previous = (await readEditor()).d.customPermissions || [];
    await updatePermissions([...previous, '!news.create']);
    await expect.poll(async () => (await readEditor()).d.customPermissions).toContain('!news.create');
    await manager();
    await expect(draftChoice).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(launcher).toHaveCount(0);
    await page.keyboard.press('Control+Shift+Digit7');
    await page.keyboard.press('Control+Alt+n');
    await expect(draft).toHaveCount(0);
    await expect(page).toHaveURL(initial);
  } finally {
    if (previous) await updatePermissions(previous);
    await editor.page.context().close();
    await admin.page.context().close();
  }
});
