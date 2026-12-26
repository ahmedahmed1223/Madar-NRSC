import { expect, test, type Locator } from '@playwright/test';
import { signIn } from './helpers';

// Verify layout before Playwright can scroll an obscured button into view.
async function hitTarget(control: Locator) {
  return control.evaluate(el => {
    const box = el.getBoundingClientRect();
    const center = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return box.left >= -1 && box.top >= -1 && box.right <= innerWidth + 1 &&
      box.bottom <= innerHeight + 1 && !!center && el.contains(center);
  });
}

for (const viewport of [{ width: 320, height: 640 }, { width: 390, height: 844 }]) {
  test(`phone assistant keeps a readable conversation and reachable controls at ${viewport.width}px`, async ({ browser }, info) => {
    const { page, errors, close } = await signIn(browser, 'producer@akhbar.tv', { viewport, serviceWorkers: 'block' });
    try {
      const now = new Date().toISOString();
      const thread = { id: 'ai-thread-' + 'd'.repeat(64), title: 'متابعة التغطية الميدانية', version: 1,
        state: 'active', createdAt: now, updatedAt: now };
      const output = 'ابدأ بمراجعة البيان الرسمي، ثم طابق توقيت الصور مع إفادة المراسل.\n\n' +
        'اتفق مع المونتير على مدة التقرير، واترك وقتًا لمراجعة العنوان قبل تسليم النشرة.';
      const turns = [{ id: 'ai-turn-' + 'e'.repeat(64), input: 'كيف أراجع التقرير قبل التسليم؟',
        output, state: 'complete', createdAt: Date.now() }];
      await page.route('**/api/v1/ai-workspace/threads**', route => {
        const path = new URL(route.request().url()).pathname;
        const data = path.endsWith('/turns') ? turns : path.endsWith('/draft') ? { text: '', version: 0 }
          : route.request().method() === 'POST' ? thread : [thread];
        return route.fulfill({ json: { data } });
      });
      await page.route('**/api/v1/ai-workspace/generation*', route => route.fulfill({ json: { data: {
        enabled: true, allowedModels: [], defaultModel: null, requestKey: 'local-test', remoteContext: true,
        remoteRoutes: [{ provider: 'openai', model: 'fixture', webSearch: true }],
      } } }));
      await page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ }).click();
      const dock = page.getByRole('dialog', { name: 'مساحة مساعد مدار' });
      await dock.getByRole('button', { name: 'إنشاء محادثة جديدة', exact: true }).click();
      const pane = dock.locator('.aiw-messages');
      const input = dock.getByLabel('اكتب رسالتك');
      const send = dock.getByRole('button', { name: 'إرسال', exact: true });
      const history = dock.getByRole('button', { name: 'عرض قائمة المحادثات' });
      const options = dock.getByRole('button', { name: 'خيارات المحادثة' });
      await expect(pane).toContainText('اتفق مع المونتير');
      const draft = 'حضّر لي قائمة بالخطوات المتبقية.';
      await input.fill(draft);
      await expect(send).toBeEnabled();
      await page.screenshot({ path: info.outputPath(`assistant-${viewport.width}.png`), animations: 'disabled' });
      const readingHeight = await pane.evaluate(el => el.clientHeight);
      console.log({ viewport, readingHeight });
      expect.soft(readingHeight).toBeGreaterThanOrEqual(Math.ceil(viewport.height * 0.35));
      for (const el of [dock, pane, dock.locator('.aiw-composer')]) {
        expect.soft(await el.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
      }
      for (const control of [history, options, input, send]) expect.soft(await hitTarget(control), control.toString()).toBe(true);
      await history.click();
      await expect(dock.locator('#aiw-thread-history')).toBeVisible();
      await dock.getByRole('button', { name: 'إخفاء قائمة المحادثات' }).click();
      await options.click();
      await expect(dock.getByLabel('المزوّد والنموذج')).toBeVisible();
      await options.click();
      await expect(input).toHaveValue(draft);
      await expect.poll(() => hitTarget(send)).toBe(true);
      expect(errors).toEqual([]);
    } finally { await close(); }
  });
}
