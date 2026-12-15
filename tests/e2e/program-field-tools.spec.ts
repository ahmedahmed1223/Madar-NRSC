import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('episode field icons open the right programme tools and apply reviewed drafts only', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'producer@akhbar.tv', { serviceWorkers: 'block' });
  try {
    const calls: string[] = [];
    const idea = 'ترشيد استهلاك المياه';
    const polished = 'مُقَدِّمةٌ تَجريبيّةٌ';
    await page.route(/\/api\/v1\/ai\/status(?:\?.*)?$/, route => route.fulfill({ json: {
      success: true, configured: true, defaultProvider: 'gemini', providers: [{ id: 'gemini', model: 'fixture' }],
    } }));
    await page.route('**/api/v1/ai/copilot**', route => {
      const { mode, workspace } = route.request().postDataJSON();
      calls.push(workspace + '/' + mode);
      if (mode === 'IDEAS') return route.fulfill({ json: {
        success: true, data: { type: mode, suggestions: [{ title: idea, reason: 'مقترح تحريري' }] },
      } });
      const data = { type: mode, polishedContent: '<p>' + polished + '</p>', breathWarnings: [], diacriticNotes: [] };
      return route.fulfill({ contentType: 'text/event-stream', body: 'data: ' + JSON.stringify({ type: 'result', data }) + '\n\n' });
    });
    await page.goto('/episodes/ep-101?stage=plan');
    const nav = page.getByRole('navigation', { name: 'خطوات إعداد الحلقة' });
    const brief = page.getByRole('region', { name: 'ملخص الحلقة' });
    const toggle = brief.getByRole('button', { name: /ملخص الحلقة/ });
    await expect(toggle).toBeVisible();
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    const field = brief.locator('#brief-idea');
    await field.fill('فكرة أولية');
    const helper = page.getByRole('dialog', { name: 'المساعد الذكي لإعداد الحلقة' });
    await brief.getByRole('button', { name: 'اقتراح فكرة للحلقة' }).click();
    await expect(helper.getByRole('button', { name: 'أفكار وزوايا', pressed: true })).toBeVisible();
    expect(calls).toEqual([]);
    await helper.getByRole('button', { name: 'توليد المقترحات' }).click();
    const append = helper.getByRole('button', { name: 'إضافة إلى مسودة الحقل' });
    await expect(append).toBeVisible();
    await expect(field).toHaveValue('فكرة أولية');
    await append.click();
    await expect(field).toHaveValue('فكرة أولية\n' + idea);
    for (const [section, label, option] of [
      [/أسئلة الحوارات/, 'اقتراح أسئلة وأفكار', 'أسئلة المقابلة'],
      [/الضيوف والحجز/, 'اقتراح ضيوف بالذكاء الاصطناعي', 'ضيوف مقترحون'],
    ] as const) {
      await nav.getByRole('button', { name: section }).click();
      await page.getByRole('button', { name: label }).click();
      await expect(helper.getByRole('button', { name: option, pressed: true })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(helper).toBeHidden();
    }
    await nav.getByRole('button', { name: /سكريبت المقدمة/ }).click();
    const script = page.locator('#intro-script-textarea');
    const polish = page.getByRole('button', { name: 'تهيئة مقدمة الحلقة للتلقين' });
    const panel = page.getByRole('dialog', { name: 'مساعد نص المذيع' });
    await script.fill('مقدمة تجريبية');
    for (const [width, height] of [[390, 844], [820, 1180], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await polish.scrollIntoViewIfNeeded();
      await expect(polish).toBeInViewport();
      await page.screenshot({ path: info.outputPath('episode-tools-' + width + '.png') });
      await polish.click();
      await expect(panel.getByRole('button', { name: 'تشكيل للتلقين', pressed: true })).toBeVisible();
      await expect(panel.getByRole('button', { name: 'توليد العناوين والشارات' })).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      if (width !== 1366) await page.keyboard.press('Escape');
    }
    expect(calls).toEqual(['programmes/IDEAS']);
    await panel.getByRole('button', { name: 'توليد المقترحات' }).click();
    await expect(panel.getByRole('region', { name: 'نتيجة التشكيل والتلقين' })).toBeVisible();
    await expect(script).toHaveValue('مقدمة تجريبية');
    await panel.getByRole('button', { name: /تطبيق صياغة التلقين/ }).click();
    await expect(script).toHaveValue(polished);
    await page.getByRole('button', { name: 'تراجع عن تعديل النص' }).click();
    await expect(script).toHaveValue('مقدمة تجريبية');
    expect(calls).toEqual(['programmes/IDEAS', 'programmes/PROMPTER_POLISH']);
  } finally { await close(); }
});
