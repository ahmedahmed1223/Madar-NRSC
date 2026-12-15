import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

async function mockAir(page: Page, titleValue = 'عنوان العاجل', caption = 'التفاصيل') {
  const state = {
    title: titleValue, caption, rejected: false, override: '', failReadback: false, conflictAt: '',
    commands: [] as { action: string; values?: Record<string, string>; review?: string }[],
  };
  const scene = { layer: 7, key: 'Urgent', name: 'قالب العاجل', at: Date.now() - 500, hideAt: 0, source: 'Web', by: 'Operator' };
  await page.route(/\/api\/v1\/cg(?:\/|$)/, route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/cg') return route.fulfill({ json: {
      canEdit: true, canAir: true, canConfigure: true,
      stations: [{ id: 'gaza', name: 'غزة', configured: true, allowAir: true, modules: ['urgent'], identityMode: 'linked' }],
    } });
    if (path.endsWith('/identity')) return route.fulfill({ json: { username: 'Operator', permissions: { urgent: 'air' }, airEnabled: true } });
    if (path.endsWith('/urgent')) return route.fulfill({ json: { page: 0, pageCount: 1, total: 0, revision: 3, items: [] } });
    if (path.endsWith('/on-air')) return route.fulfill({ json: {
      layer: 7, templateKey: 'Urgent', tracked: scene, lastReadAt: Date.now(), freshUntil: Date.now() + 30_000,
    } });
    if (!path.endsWith('/urgent/layers/7/text')) return route.fulfill({ json: {} });
    const command = route.request().postDataJSON();
    state.commands.push(command);
    if (command.action === state.conflictAt) {
      return route.fulfill({ status: 409, json: { code: 'live_text_conflict', error: 'تعذّر عزل الحقول' } });
    }
    if (command.action === 'apply') {
      state.title = state.override || command.values.Title;
      return route.fulfill({ json: { accepted: true, plan: null } });
    }
    if (state.failReadback && state.commands.some(c => c.action === 'apply')) {
      return route.fulfill({ status: 409, json: { code: 'live_text_unverified' } });
    }
    if (state.rejected && command.action === 'preview') {
      return route.fulfill({ status: 400, json: { code: 'live_text_too_long', error: 'النص طويل' } });
    }
    const fields = [
      { name: 'Title', label: 'العنوان', lastKnownValue: state.title, maxLength: 300, required: true },
      { name: 'Caption', label: 'الوصف', lastKnownValue: state.caption, maxLength: null, required: true },
    ];
    const preview = command.action === 'preview';
    return route.fulfill({ json: { accepted: null, plan: {
      layer: 7, templateKey: 'Urgent', fields, review: preview ? 'text-token' : null,
      changes: preview ? [{ name: 'Title', label: 'العنوان', value: command.values.Title }] : null,
    } } });
  });
  await page.goto('/breaking');
  const panel = page.getByRole('region', { name: 'حالة العواجل على الهواء' });
  const dialog = page.getByRole('dialog', { name: 'تصحيح النص على الهواء' });
  const title = dialog.getByRole('textbox', { name: 'العنوان', exact: true });
  await panel.getByRole('button', { name: 'تصحيح النص على الهواء' }).click();
  await expect(title).toBeVisible();
  return { state, panel, dialog, title };
}

test('on-air isolation refusal retains the patch and invalidates confirmation without replay', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { state, dialog, title, panel } = await mockAir(page);
    const edited = 'تصحيح لم يصل إلى الهواء';
    const preview = dialog.getByRole('button', { name: 'مراجعة التصحيح' });
    const apply = dialog.getByRole('button', { name: 'تأكيد تصحيح النص' });
    await title.fill(edited);
    state.conflictAt = 'preview';
    await preview.click();
    await expect(dialog.getByText(/تعذّر عزل/)).toBeVisible();
    await expect(title).toHaveValue(edited);
    await expect(apply).toHaveCount(0);
    state.conflictAt = 'apply';
    await preview.click();
    await apply.click();
    await expect(dialog.getByText(/تعذّر عزل/)).toBeVisible();
    await expect(title).toHaveValue(edited);
    await expect(apply).toHaveCount(0);
    const onAir = panel.getByLabel('نص العاجل المعروض', { exact: true });
    await expect(onAir.getByText('عنوان العاجل', { exact: true })).toBeVisible();
    await expect(onAir).not.toContainText(edited);
    state.conflictAt = '';
    await preview.click();
    await expect(apply).toBeVisible();
    expect(state.commands.filter(c => c.action !== 'inspect').map(c => c.action)).toEqual(['preview', 'preview', 'apply', 'preview']);
  } finally { await close(); }
});

test('on-air correction preserves a mixed-language patch, skips untouched fields and reads the bridge back', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { state, panel, dialog, title } = await mockAir(page);
    const edited = 'عاجل من newsroom عبر Jordan';
    state.override = 'نص أبلغ عنه الجسر بعد التصحيح';
    await title.fill(edited);
    await expect(title).toHaveValue(edited);
    await dialog.getByRole('button', { name: 'مراجعة التصحيح' }).click();
    await dialog.getByRole('button', { name: 'تأكيد تصحيح النص' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByText(state.override, { exact: true })).toBeVisible();
    await expect(panel.getByText(/يختلف عن التصحيح/)).toBeVisible();
    expect(state.commands.slice(-3)).toEqual([
      { action: 'preview', values: { Title: edited } },
      { action: 'apply', values: { Title: edited }, review: 'text-token' },
      { action: 'inspect' },
    ]);
  } finally { await close(); }
});

test('a shortened bridge excerpt is never submitted and an untouched blank required field does not block a patch', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { state, dialog, title } = await mockAir(page, 'س'.repeat(160) + '...', '');
    await expect(title).toHaveValue('');
    await expect(dialog.getByText(/معاينة مختصرة/)).toBeVisible();
    await title.fill('النص الكامل البديل');
    await dialog.getByRole('button', { name: 'مراجعة التصحيح' }).click();
    await expect(dialog.getByRole('button', { name: 'تأكيد تصحيح النص' })).toBeVisible();
    expect(state.commands.at(-1)).toEqual({ action: 'preview', values: { Title: 'النص الكامل البديل' } });
  } finally { await close(); }
});

test('rejected correction keeps the draft and uncertain readback never displays the proposed title as confirmed', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const { state, panel, dialog, title } = await mockAir(page);
    state.rejected = true;
    await title.fill('التصحيح قبل الاختصار');
    const preview = dialog.getByRole('button', { name: 'مراجعة التصحيح' });
    await preview.click();
    await expect(dialog.getByRole('alert')).toContainText('النص طويل');
    await expect(title).toHaveValue('التصحيح قبل الاختصار');
    state.rejected = false;
    state.failReadback = true;
    await title.fill('نص أقصر');
    await preview.click();
    await dialog.getByRole('button', { name: 'تأكيد تصحيح النص' }).click();
    await expect(panel.getByText(/تعذّرت قراءة النص بعد التصحيح/)).toBeVisible();
    await expect(panel.getByText('نص أقصر', { exact: true })).toHaveCount(0);
    state.failReadback = false;
    await panel.getByRole('button', { name: 'تحديث حالة العرض' }).click();
    await expect(panel.getByText('نص أقصر', { exact: true })).toBeVisible();
    expect(state.commands.filter(command => command.action === 'apply')).toHaveLength(1);
  } finally { await close(); }
});
