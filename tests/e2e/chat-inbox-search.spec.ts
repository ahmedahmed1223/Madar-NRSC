import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('mobile messaging organizes a conversation privately and searches its shared content', async ({ browser }, testInfo) => {
  const { page, close, errors } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await page.addInitScript(() => {
      const contexts: AudioContext[] = [];
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
        const context = new AudioContext();
        contexts.push(context);
        const oscillator = context.createOscillator();
        const output = context.createMediaStreamDestination();
        oscillator.connect(output);
        oscillator.start();
        await context.resume();
        return output.stream;
      } });
    });
    await page.goto('/messages/general');
    const thread = page.getByRole('region', { name: 'محادثة عام', exact: true });
    const list = page.getByRole('navigation', { name: 'المحادثات' });
    const organize = thread.getByLabel('تنظيم المحادثة', { exact: true });
    const text = 'راجعت عفيفة نص أحمد https://example.com/assignment';
    await thread.getByLabel('نص الرسالة').fill(text);
    await thread.getByRole('button', { name: 'إرسال', exact: true }).click();
    const original = thread.locator('[data-chat-message]').filter({ hasText: text });
    await expect(original).toBeVisible();
    await original.getByRole('button', { name: 'حفظ الرسالة', exact: true }).click();
    await expect(original.getByRole('button', { name: 'إزالة الرسالة من المحفوظة' })).toHaveAttribute('aria-pressed', 'true');

    await thread.getByRole('button', { name: 'البحث في المحادثة' }).click();
    const search = page.getByRole('dialog', { name: 'البحث والمحتوى المشترك' });
    await search.getByRole('searchbox').fill('عفيفه إحمد');
    await search.getByRole('button', { name: 'بحث', exact: true }).click();
    await expect(search.getByRole('list', { name: 'نتائج المحادثة' })).toContainText(text);
    await search.getByRole('button', { name: 'الروابط', exact: true }).click();
    await expect(search.getByRole('link', { name: 'https://example.com/assignment' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('shared-links-mobile.png'), animations: 'disabled' });
    await search.getByRole('button', { name: 'إغلاق', exact: true }).click();

    await thread.getByRole('button', { name: 'ملاحظة صوتية', exact: true }).click();
    const voice = page.getByRole('dialog', { name: 'ملاحظة صوتية', exact: true });
    await voice.getByRole('button', { name: 'تسجيل ملاحظة صوتية', exact: true }).click();
    await expect(voice.getByRole('status')).toContainText('1 ثانية', { timeout: 7_000 });
    await voice.getByRole('button', { name: 'إيقاف التسجيل', exact: true }).click();
    await expect(voice.getByLabel('معاينة الملاحظة الصوتية')).toBeVisible();
    await voice.getByRole('button', { name: 'إرفاق التسجيل', exact: true }).click();
    await expect(thread.getByText('جاهز', { exact: true })).toBeVisible();
    await thread.getByRole('button', { name: 'إرسال', exact: true }).click();
    const player = thread.getByRole('log').getByLabel('مرفق صوتي');
    await expect(player).toBeVisible();
    const voiceFile = await page.request.get((await player.getAttribute('src'))!);
    expect(voiceFile.headers()['content-type']).toMatch(/^audio\//);

    await organize.click();
    await thread.getByRole('button', { name: 'تثبيت المحادثة', exact: true }).click();
    await thread.getByRole('button', { name: 'العودة إلى المحادثات' }).click();
    await expect(list.getByRole('heading', { name: 'المثبّتة', exact: true })).toBeVisible();
    await list.getByRole('button', { name: /^الرسائل المحفوظة/ }).click();
    const saved = page.getByRole('dialog', { name: 'الرسائل المحفوظة', exact: true });
    await expect(saved.getByRole('list')).toContainText(text);
    await saved.getByRole('button', { name: 'إزالة من المحفوظة', exact: true }).click();
    await expect(saved.getByText('لا رسائل محفوظة متاحة.')).toBeVisible();
    await saved.getByRole('button', { name: 'إغلاق', exact: true }).click();
    await list.getByRole('button', { name: 'مباشرة', exact: true }).click();
    await expect(list.getByRole('button', { name: /^عام/ })).toHaveCount(0);
    await list.getByRole('button', { name: 'القنوات', exact: true }).click();
    await list.getByRole('button', { name: /^عام/ }).click();
    await organize.click();
    await thread.getByRole('button', { name: 'أرشفة المحادثة', exact: true }).click();
    await expect(list.getByRole('button', { name: /^عام/ })).toHaveCount(0);
    await list.getByRole('button', { name: /^المؤرشفة/ }).click();
    await expect(list.getByRole('button', { name: /^عام/ })).toBeVisible();

    const second = await signIn(browser, 'editor@akhbar.tv');
    try {
      await second.page.goto('/messages');
      const synced = second.page.getByRole('navigation', { name: 'المحادثات' });
      await synced.getByRole('button', { name: /^المؤرشفة/ }).click();
      await expect(synced.getByRole('button', { name: /^عام/ })).toBeVisible();
    } finally {
      await second.close();
    }
    await list.getByRole('button', { name: /^عام/ }).click();
    await organize.click();
    await thread.getByRole('button', { name: 'إعادة إلى المحادثات', exact: true }).click();
    await thread.getByRole('button', { name: 'العودة إلى المحادثات' }).click();
    await list.getByRole('button', { name: 'الكل', exact: true }).click();
    await expect(list.getByRole('button', { name: /^عام/ })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.setViewportSize({ width: 320, height: 760 });
    await list.getByRole('button', { name: /^عام/ }).click();
    const composer = thread.getByLabel('نص الرسالة', { exact: true });
    const bottomBar = page.getByRole('navigation', { name: 'التنقل السفلي السريع' });
    await expect.poll(async () => (await composer.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(160);
    await expect.poll(async () => {
      const urgent = await thread.getByLabel(/رسالة عاجلة/).boundingBox();
      const bar = await bottomBar.boundingBox();
      return !!urgent && !!bar && urgent.y + urgent.height <= bar.y;
    }).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});
