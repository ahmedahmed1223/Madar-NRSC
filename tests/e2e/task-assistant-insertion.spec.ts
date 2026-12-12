import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const keep = 'متابعة المقابلات. <b>نص عادي</b>';
const skip = 'فقرة غير مختارة';
const last = 'تجهيز المحاور\nللمراجعة';

async function setAssistant(page: Page, mode: 'everyone' | 'disabled' = 'everyone') {
  const { collections } = await (await page.request.get('/api/v1/data')).json();
  const settings = collections.settings[0];
  const response = await page.request.post('/api/v1/data/sync', {
    headers: { 'X-NRCS-Client': 'web' },
    data: { ops: [{ c: 'settings', id: settings.id, op: 'upsert', baseV: settings.v,
      d: { ...settings.d, moduleAccess: { ...settings.d.moduleAccess, aiWorkspace: { mode } } } }] },
  });
  expect((await response.json()).results).toMatchObject([{ ok: true }]);
}

async function savedReply(page: Page) {
  const effects: string[] = [];
  await page.route('**/api/v1/ai-workspace/**/generate*', route => { effects.push('generate'); return route.abort(); });
  await page.route('**/api/v1/work-log/entries*', route => {
    if (route.request().method() !== 'GET') { effects.push('save work log'); return route.abort(); }
    return route.continue();
  });
  await page.route('**/api/v1/data/sync', route => {
    for (const op of route.request().postDataJSON().ops) {
      if (op.c === 'tasks' || op.c === 'personalTasks') effects.push(op.c);
    }
    return route.continue();
  });
  await page.route('**/api/v1/ai-workspace/threads/*/turns*', route => route.fulfill({ json: {
    data: [{ id: 'reply', input: 'اقتراح مسودة', output: [keep, skip, last].join('\n\n'), createdAt: Date.now(), state: 'complete' }],
  } }));
  const launcher = page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ });
  const dock = page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
  const insert = dock.getByRole('button', { name: 'استخدام الرد في المحرر' });
  const review = page.getByRole('dialog', { name: /^مراجعة / });
  const apply = review.getByRole('button', { name: 'إدراج في المسودة', exact: true });
  const choose = (index: number) => review.getByRole('checkbox', { name: 'اختيار الفقرة ' + index });
  const open = async () => {
    await launcher.click();
    await dock.getByRole('button', { name: 'إنشاء محادثة جديدة' }).click();
    await expect(dock.getByText(keep)).toBeVisible();
  };
  return { effects, launcher, dock, insert, review, apply, choose, open };
}

test('assignment details require explicit paragraphs, support replacement and undo, and cannot be assigned by insertion', async ({ browser }) => {
  const { page } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    await setAssistant(page);
    const ai = await savedReply(page);
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'معالج التكليف', exact: true }).click();
    await page.getByRole('radio', { name: 'الوضع الحر' }).check();
    await page.locator('#task-title-input').fill('تكليف خاص لا يرسل');
    const field = page.locator('#task-desc-textarea');
    const original = 'بداية النص المحدد نهاية';
    await field.fill(original);
    await field.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(6, 17));
    await ai.open();
    await ai.insert.click();
    await expect(ai.review).toContainText('تكليف خاص لا يرسل');
    await expect(ai.apply).toBeDisabled();
    await ai.choose(1).check();
    await ai.review.getByRole('radio', { name: 'استبدال النص المحدد' }).check();
    const preview = ai.review.getByRole('region', { name: 'التفاصيل والتوجيهات بعد الإدراج' });
    await expect(preview.locator('p')).toHaveText('بداية ' + keep + ' نهاية');
    await expect(preview.locator('b')).toHaveCount(0);
    await expect(preview.locator('ins')).toHaveText(keep);
    await expect(ai.review.locator('del')).toHaveText('النص المحدد');
    await expect(field).toHaveValue(original);
    expect(await ai.review.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await ai.apply.press('Enter');
    await expect(field).toHaveValue('بداية ' + keep + ' نهاية');
    await page.getByRole('button', { name: 'تراجع عن إدراج المساعد' }).click();
    await expect(field).toHaveValue(original);
    await ai.launcher.click();
    await ai.insert.click();
    await ai.choose(3).check();
    await ai.review.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(field).toHaveValue(original);
    await page.getByRole('button', { name: 'التالي', exact: true }).click();
    await expect(field).toHaveCount(0);
    await ai.launcher.click();
    await expect(ai.dock.getByText(keep)).toBeVisible();
    await expect(ai.insert).toHaveCount(0);
    expect(ai.effects).toEqual([]);
  } finally { await page.context().close(); }
});

test('two work-log drafts keep separate targets and a manual edit invalidates undo', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  let staff: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    await setAssistant(admin.page);
    staff = await signIn(browser, 'journalist@akhbar.tv', { serviceWorkers: 'block' });
    const { page } = staff;
    const ai = await savedReply(page);
    await page.goto('/work-log');
    const add = page.getByRole('button', { name: 'إضافة إنجاز', exact: true });
    await add.click();
    await add.click();
    const summaries = page.getByLabel('ملخص الإنجاز *', { exact: true });
    await summaries.first().fill('قيد أول');
    await summaries.last().fill('قيد ثان');
    await ai.open();
    await expect(ai.insert).toHaveCount(0);
    await ai.dock.getByTitle('تصغير', { exact: true }).click();
    await page.getByRole('button', { name: 'اختيار ملخص الإنجاز للمساعد' }).last().click();
    await ai.launcher.click();
    await ai.insert.click();
    await expect(ai.review).toContainText('إنجاز 2');
    await ai.choose(3).check();
    await ai.choose(1).check();
    const expected = 'قيد ثان ' + keep + ' تجهيز المحاور للمراجعة';
    await expect(ai.review.getByRole('region', { name: 'ملخص الإنجاز بعد الإدراج' }).locator('p')).toHaveText(expected);
    await ai.apply.click();
    await expect(summaries.first()).toHaveValue('قيد أول');
    await expect(summaries.last()).toHaveValue(expected);
    const undo = page.getByRole('button', { name: 'تراجع عن إدراج المساعد' });
    await expect(undo).toBeVisible();
    await summaries.last().fill('تعديل مستقل');
    await expect(undo).toHaveCount(0);
    await expect(summaries.first()).toHaveValue('قيد أول');

    await ai.launcher.click();
    await ai.insert.click();
    await ai.choose(1).check();
    await expect(ai.apply).toBeEnabled();
    const reset = page.waitForResponse(async response => response.url().includes('/api/v1/data/changes?') &&
      response.ok() && (await response.json()).reset === true);
    await setAssistant(admin.page, 'disabled');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await reset;
    await expect(ai.review).toHaveCount(0);
    await expect(ai.launcher).toHaveCount(0);
    await expect(summaries.first()).toHaveValue('قيد أول');
    await expect(summaries.last()).toHaveValue('تعديل مستقل');
    expect(ai.effects).toEqual([]);
  } finally {
    await staff?.page.context().close();
    await admin.page.context().close();
  }
});

test('private task notes respect the field limit and undo without saving the task', async ({ browser }) => {
  const { page } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    await setAssistant(page);
    const ai = await savedReply(page);
    await page.goto('/personal-tasks');
    await page.getByRole('button', { name: 'مهمة شخصية جديدة', exact: true }).click();
    const notes = page.locator('#personal-task-notes');
    const limit = Number(await notes.getAttribute('maxlength'));
    await notes.fill('ن'.repeat(limit));
    await ai.open();
    await ai.insert.click();
    await ai.choose(1).check();
    await expect(ai.review.getByRole('alert')).toContainText('تجاوز النص الحد');
    await expect(ai.apply).toBeDisabled();
    await ai.review.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await notes.fill('ملاحظة خاصة');
    await ai.launcher.click();
    await ai.insert.click();
    await ai.choose(3).check();
    await ai.apply.click();
    await expect(notes).toHaveValue('ملاحظة خاصة\n\n' + last);
    await page.getByRole('button', { name: 'تراجع عن إدراج المساعد' }).click();
    await expect(notes).toHaveValue('ملاحظة خاصة');

    // A late form refresh must invalidate the exact text being reviewed.
    await ai.launcher.click();
    await ai.insert.click();
    await ai.choose(1).check();
    await expect(ai.apply).toBeEnabled();
    await notes.evaluate(field => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(field, 'نسخة أحدث من الحقل');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(ai.apply).toBeDisabled();
    await expect(ai.review.getByRole('alert')).toContainText('تغيّر الحقل');
    await ai.review.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await expect(notes).toHaveValue('نسخة أحدث من الحقل');
    expect(ai.effects).toEqual([]);
  } finally { await page.context().close(); }
});
