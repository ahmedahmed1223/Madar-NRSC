import { expect, test } from '@playwright/test';
import { expectTextContrast } from './theme-contrast';
import { openNav, openSettingsSection, signIn } from './helpers';

test('keeps private drafts through presentation changes and navigation while leaving the air screen clear', async ({ browser }, info) => {
  const admin = await signIn(browser, 'admin@akhbar.tv');
  const editor = await signIn(browser, 'editor@akhbar.tv');
  const producer = await signIn(browser, 'producer@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const headers = { 'X-NRCS-Client': 'web' };
  const getSettings = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections.settings[0];
  const initial = await getSettings();
  const setModule = async (value: { mode: 'everyone' | 'disabled' } | undefined) => {
    const row = await getSettings();
    const moduleAccess = { ...row.d.moduleAccess, aiWorkspace: value };
    const result = await admin.page.request.post('/api/v1/data/sync', {
      headers, data: { ops: [{ c: 'settings', id: row.id, baseV: row.v, op: 'upsert', d: { ...row.d, moduleAccess } }] },
    });
    expect(result.ok(), await result.text()).toBe(true);
    expect((await result.json()).results[0]).toMatchObject({ ok: true });
  };
  const launcher = (account: typeof editor) => account.page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ });
  let changed = false;
  try {
    await setModule({ mode: 'disabled' });
    changed = true;
    await expect(launcher(editor)).toHaveCount(0);
    await setModule({ mode: 'everyone' });
    await expect(launcher(editor)).toBeVisible();
    await launcher(editor).focus();
    await expect(launcher(editor)).not.toHaveClass(/aiw-launcher-positioned/);
    await editor.page.keyboard.press('Alt+ArrowUp');
    await expect(launcher(editor)).toHaveClass(/aiw-launcher-positioned/);
    const before = await launcher(editor).boundingBox();
    await editor.page.keyboard.press('Alt+ArrowUp');
    expect((await launcher(editor).boundingBox())?.y).toBeLessThan(before!.y);
    await launcher(editor).click();
    const dock = editor.page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
    await dock.getByRole('button', { name: 'إنشاء محادثة جديدة' }).click();
    const input = dock.getByLabel('اكتب رسالتك');
    const draft = 'مسودة اختبار تظهر عبر الصفحات والأجهزة.';
    await expect(input).toBeEnabled();
    await input.fill(draft);
    await dock.getByRole('button', { name: 'ملء الشاشة', exact: true }).click();
    await expect(input).toHaveValue(draft);
    await dock.getByTitle('تصغير', { exact: true }).click();
    // Wait for the lazy news page itself, not just the persistent assistant.
    // A reload while WebKit starts this fetch can abort the navigation's first read.
    const pageFilters = editor.page.waitForResponse(r => r.url().endsWith('/api/v1/saved-news-filters') && r.request().method() === 'GET');
    await openNav(editor.page, 'الأخبار');
    const filters = await pageFilters;
    expect(filters.status()).toBe(200);
    await filters.finished();
    await launcher(editor).click();
    await expect(input).toHaveValue(draft);
    await dock.getByRole('button', { name: 'حفظ المسودة', exact: true }).click();
    await expect(dock.getByRole('button', { name: 'حفظ المسودة', exact: true })).toHaveCount(0);
    const { data: threads } = await (await editor.page.request.get('/api/v1/ai-workspace/threads')).json();
    expect(threads).toHaveLength(1);
    expect((await producer.page.request.get('/api/v1/ai-workspace/threads/' + threads[0].id + '/draft')).status()).toBe(404);
    await editor.page.reload();
    await launcher(editor).click();
    const openHistory = dock.getByRole('button', { name: 'عرض قائمة المحادثات' });
    if (await openHistory.isVisible()) await openHistory.click();
    await dock.getByRole('button', { name: 'محادثة جديدة', exact: true }).click();
    await expect(input).toHaveValue(draft);
    const secondDevice = await signIn(browser, 'editor@akhbar.tv');
    try {
      const path = '/api/v1/ai-workspace/threads/' + threads[0].id + '/draft';
      const editElsewhere = async (text: string, reconnect = true) => {
        const { data: current } = await (await secondDevice.page.request.get(path)).json();
        const saved = await secondDevice.page.request.put(path, { headers, data: { version: current.version, text } });
        expect(saved.ok(), await saved.text()).toBe(true);
        if (reconnect) await editor.page.evaluate(() => window.dispatchEvent(new Event('online')));
      };
      await editElsewhere('نسخة من جهاز ثان');
      await expect(input).toHaveValue('نسخة من جهاز ثان');
      await input.fill('نص قيد التحرير');
      await editElsewhere('نسخة مختلفة');
      await dock.getByText('مقارنة بالنسخة المحفوظة').click();
      await expect(dock.getByText('نسخة مختلفة', { exact: true })).toBeVisible();
      await expect(input).toHaveValue('نص قيد التحرير');
      await dock.getByRole('button', { name: 'متابعة تحرير نصي' }).click();
      expect((await (await secondDevice.page.request.get(path)).json()).data.text).toBe('نسخة مختلفة');
      await dock.getByRole('button', { name: 'حفظ المسودة', exact: true }).click();
      await expect(dock.getByRole('button', { name: 'حفظ المسودة', exact: true })).toHaveCount(0);
      expect((await (await secondDevice.page.request.get(path)).json()).data.text).toBe('نص قيد التحرير');
      await input.fill('تعديل محلي آخر');
      await editElsewhere('اعتماد النسخة المحفوظة', false);
      const conflict = editor.page.waitForResponse(r => r.url().endsWith(path) && r.request().method() === 'PUT');
      await dock.getByRole('button', { name: 'حفظ المسودة', exact: true }).click();
      expect((await conflict).status()).toBe(409);
      await expect(input).toHaveValue('تعديل محلي آخر');
      await dock.getByRole('button', { name: 'استبدال نصي بالمحفوظ' }).click();
      await expect(input).toHaveValue('اعتماد النسخة المحفوظة');
    } finally { await secondDevice.close(); }
    await editor.page.goto('/on-air');
    await expect(editor.page.locator('main')).toBeAttached();
    await expect(launcher(editor)).toHaveCount(0);
    await expect(dock).toHaveCount(0);
    await expect(launcher(producer)).toBeVisible();
    for (const mode of ['مبسّط', 'احترافي']) {
      await producer.page.getByRole('button', { name: 'فتح القائمة الرئيسية', exact: true }).click();
      const nav = producer.page.getByRole('dialog', { name: 'القائمة الرئيسية' });
      await nav.getByRole('button', { name: mode, exact: true }).click();
      await nav.getByRole('button', { name: 'مساعد مدار', exact: true }).click();
      const assistant = producer.page.getByRole('dialog', { name: 'مساحة مساعد مدار' });
      await expect(assistant).toBeVisible();
      if (mode === 'مبسّط') {
        await assistant.getByRole('button', { name: 'إغلاق مساحة المساعد' }).click();
        await expect(launcher(producer)).toBeInViewport({ ratio: 1 });
      }
    }
    const mobileDock = producer.page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
    await expect(mobileDock).toBeVisible();
    const history = mobileDock.locator('#aiw-thread-history');
    await expect(history).toBeHidden();
    const create = mobileDock.getByRole('button', { name: 'إنشاء محادثة جديدة', exact: true });
    await expect(create).toBeVisible();
    await mobileDock.getByRole('button', { name: 'عرض قائمة المحادثات' }).click();
    await expect(history).toBeVisible();
    await expect(create).toHaveCount(1);
    await expect(mobileDock.getByText('لا توجد محادثات هنا بعد.')).toBeVisible();
    await mobileDock.getByRole('button', { name: 'إنشاء محادثة جديدة' }).click();
    await expect(mobileDock.getByLabel('اكتب رسالتك')).toBeEnabled();
    await expect(history).toBeHidden();
    const rect = await mobileDock.boundingBox();
    expect(rect!.x).toBeGreaterThanOrEqual(0);
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(390);
    const modes = mobileDock.getByRole('navigation', { name: 'مساحات المساعد' });
    await expect.poll(() => modes.evaluate(section => section.scrollWidth - section.clientWidth)).toBeLessThanOrEqual(1);
    await producer.page.setViewportSize({ width: 320, height: 800 });
    await expect.poll(() => modes.evaluate(section => section.scrollWidth - section.clientWidth)).toBeLessThanOrEqual(1);
    await producer.page.setViewportSize({ width: 390, height: 844 });
    await producer.page.evaluate(() => document.documentElement.classList.add('dark'));
    const darkState = await producer.page.evaluate(() => {
      const mark = document.querySelector('.aiw-mark');
      const send = document.querySelector('.aiw-composer-footer button[type="submit"]');
      return {
        viewportWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        brand: mark ? getComputedStyle(mark).backgroundColor : null,
        markText: mark ? getComputedStyle(mark).color : null,
        sendBackground: send ? getComputedStyle(send).backgroundColor : null,
        sendText: send ? getComputedStyle(send).color : null,
        sendOpacity: send ? getComputedStyle(send).opacity : null,
      };
    });
    expect(darkState.documentWidth).toBeLessThanOrEqual(darkState.viewportWidth);
    expect(darkState.brand).toBe('rgb(16, 42, 67)');
    expect(darkState.markText).toBe('rgb(255, 255, 255)');
    expect(darkState.sendOpacity).toBe('1');
    await expectTextContrast(mobileDock.locator('.aiw-search input'), '::placeholder');
    await expectTextContrast(mobileDock.locator('.aiw-composer textarea'), '::placeholder');
    await producer.page.screenshot({ path: info.outputPath('ai-workspace-mobile-dark.png'), animations: 'disabled' });
    await producer.page.screenshot({ path: info.outputPath('ai-workspace-mobile.png'), animations: 'disabled' });
    expect(editor.errors).toEqual([]);
    expect(producer.errors).toEqual([]);
  } finally {
    if (changed) await setModule(initial.d.moduleAccess?.aiWorkspace);
    await Promise.all([admin.close(), editor.close(), producer.close()]);
  }
});

test('the assistant starts in the header and preserves custom positions clear of navigation', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 1280, height: 720 } });
  const button = page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ });
  try {
    await expect(button).toBeInViewport({ ratio: 1 });
    const start = (await button.boundingBox())!;
    await expect(page.locator('.workspace-topbar #workspace-ai-entry .aiw-launcher')).toBeVisible();
    expect(start.y + start.height).toBeLessThanOrEqual((await page.locator('.workspace-topbar').boundingBox())!.height);
    const rail = page.locator('#workspace-navigation');
    const gap = async () => {
      const box = (await button.boundingBox())!;
      return (await rail.boundingBox())!.x - box.x - box.width;
    };
    await page.mouse.move(start.x + 12, start.y + 12);
    await page.mouse.down();
    await page.mouse.move(1250, 470, { steps: 6 });
    await page.mouse.up();
    await expect(button).toHaveClass(/aiw-launcher-positioned/);
    expect((await button.boundingBox())!.x).toBeGreaterThan(500);
    expect(await gap()).toBeGreaterThan(0);
    await button.press('Alt+ArrowRight');
    expect(await gap()).toBeGreaterThan(0);
    await page.setViewportSize({ width: 1050, height: 700 });
    await expect.poll(gap).toBeGreaterThan(0);
    await page.reload();
    await expect(button).toBeVisible();
    await expect(button).toHaveClass(/aiw-launcher-positioned/);
    await expect.poll(gap).toBeGreaterThan(0);
    expect((await button.boundingBox())!.x).toBeGreaterThan(500);
    await button.press('Alt+Home');
    await expect(button).not.toHaveClass(/aiw-launcher-positioned/);
    await page.reload();
    await expect(page.locator('.workspace-topbar #workspace-ai-entry .aiw-launcher:not(.aiw-launcher-positioned)')).toBeVisible();
  } finally { await close(); }
});

test('the mobile assistant remains reachable when the phone rotates with the panel open', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'producer@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const launcher = page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ });
  const dock = page.locator('.aiw-dock');
  try {
    await expect(launcher).toBeInViewport({ ratio: 1 });
    const header = page.locator('.workspace-topbar');
    const mobileNav = page.locator('.workspace-mobile-nav');
    const start = (await launcher.boundingBox())!;
    expect(start.y + start.height).toBeLessThanOrEqual((await header.boundingBox())!.height);
    await launcher.press('Alt+ArrowUp');
    await expect(launcher).toHaveClass(/aiw-launcher-positioned/);
    const moved = (await launcher.boundingBox())!;
    expect(moved.y).toBeGreaterThan((await header.boundingBox())!.height);
    expect(moved.y + moved.height).toBeLessThan((await mobileNav.boundingBox())!.y);
    await launcher.click();
    await expect(dock).toBeVisible();
    await page.setViewportSize({ width: 844, height: 390 });
    await dock.getByRole('button', { name: 'تصغير مساحة المساعد' }).click();
    await expect(launcher).toBeInViewport({ ratio: 1 });
    await launcher.click();
    await dock.getByRole('button', { name: 'إغلاق مساحة المساعد' }).click();
    await expect(launcher).toBeInViewport({ ratio: 1 });
    await page.reload();
    await expect(launcher).toBeInViewport({ ratio: 1 });
  } finally { await close(); }
});

test('only explicit hiding removes the mobile launcher and the menu can restore it', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'producer@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const launcher = page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ });
  const assistant = page.getByRole('dialog', { name: 'مساحة مساعد مدار' });
  try {
    await launcher.click();
    await assistant.getByRole('button', { name: 'خيارات المحادثة' }).click();
    await assistant.getByRole('button', { name: 'إخفاء زر المساعد العائم' }).click();
    await expect(assistant).not.toBeVisible();
    await expect(launcher).toHaveCount(0);
    await page.reload();
    await page.getByRole('button', { name: 'فتح القائمة الرئيسية', exact: true }).click();
    const entry = page.getByRole('dialog', { name: 'القائمة الرئيسية' }).getByRole('button', { name: 'مساعد مدار', exact: true });
    await expect(entry).toBeVisible();
    await expect(page.locator('.aiw-launcher')).toHaveCount(0);
    await entry.click();
    await assistant.getByRole('button', { name: 'إغلاق مساحة المساعد' }).click();
    await expect(launcher).toBeInViewport({ ratio: 1 });
    const intercom = page.getByRole('button', { name: /^المحادثة الداخلية/ });
    await intercom.click();
    const drawer = page.getByRole('dialog', { name: 'المحادثة الداخلية بين الأقسام' });
    await expect(drawer).toBeVisible();
    await expect(launcher).not.toBeVisible();
    await page.keyboard.press('Escape');
    await expect(drawer).not.toBeVisible();
    await expect(launcher).toBeInViewport({ ratio: 1 });
  } finally { await close(); }
});

test('Midone launcher stays docked or safely movable across navigation and style changes', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
    beforeNavigate: async page => { await page.addInitScript(() => localStorage.setItem('nrcs-ui-style', 'midone')); },
  });
  const button = page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ });
  const reset = page.getByRole('button', { name: 'إرساء مساعد مدار في الشريط' });
  const docked = page.locator('.workspace-topbar #workspace-ai-entry .aiw-launcher:not(.aiw-launcher-positioned)');
  try {
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'midone');
    await expect(docked).toBeVisible();
    await button.focus();
    await button.press('Alt+ArrowDown');
    await expect(button).toHaveClass(/aiw-launcher-positioned/);
    await expect(reset).toBeVisible();
    for (let step = 0; step < 20; step++) await button.press('Alt+ArrowDown');
    const box = (await button.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(844 - 72 + 1);
    await reset.click();
    await expect(docked).toBeVisible();
    await expect(reset).toHaveCount(0);
    await openNav(page, 'الأخبار');
    await expect(docked).toBeVisible();
    await openNav(page, 'الإعدادات');
    await openSettingsSection(page, 'تفضيلات هذا الجهاز');
    const style = page.getByLabel('نمط الواجهة', { exact: true });
    await style.selectOption('modern');
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'modern');
    await expect(docked).toBeVisible();
    await style.selectOption('midone');
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'midone');
    await expect(docked).toBeVisible();
    await page.setViewportSize({ width: 768, height: 700 });
    await expect(docked).toBeInViewport({ ratio: 1 });
    expect(errors).toEqual([]);
  } finally { await close(); }
});
