import { expect, test, type Browser } from '@playwright/test';
import { signIn } from './helpers';

const arabic = 'المراسل من مدينة غزة يوافيكم بأخبار اليوم ومستجدات المعرض الثقافي السنوي '.repeat(3).trim();
const english = 'Local reporters cover the opening of the annual cultural exhibition in the city centre. '.repeat(3).trim();

async function ticker(browser: Browser, titles: string[], style: 'modern' | 'midone' = 'modern') {
  const account = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
    beforeNavigate: async page => {
      await page.addInitScript(value => localStorage.setItem('nrcs-ui-style', value), style);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.route('**/api/v1/announcements', route => route.fulfill({ json: { rows: [] } }));
      await page.route('**/api/v1/data', async route => {
        const response = await route.fetch();
        const data = await response.json();
        data.collections.news = [];
        data.collections.notifications = [];
        data.collections.wires = titles.map((title, index) => {
          const id = 'wire-motion-' + index;
          const date = new Date(Date.now() - 60000 * (index + 1)).toISOString();
          return { c: 'wires', id, v: 1, p: index, d: {
            id, sourceId: 'src-test', sourceName: 'مراسل تجريبي', title,
            summary: '', publishedAt: date, fetchedAt: date,
          } };
        });
        await route.fulfill({ response, json: data });
      });
    },
  });
  const strip = account.page.getByRole('region', { name: 'شريط المتابعة' });
  const story = strip.locator('.follow-story');
  const window = story.locator('.follow-window');
  const offset = () => window.evaluate(el => el.scrollLeft);
  return { ...account, strip, story, window, offset };
}

test('only clipped headlines travel from the reading edge, hold past rotation, and pause in place', async ({ browser }) => {
  const { page, close, strip, story, offset, errors } = await ticker(browser, [arabic, english, 'عنوان قصير']);
  try {
    await page.mouse.move(30, 500);
    await expect(story).toHaveText(arabic);
    await expect.poll(offset).toBeLessThan(-10);
    const pause = strip.getByRole('button', { name: 'إيقاف الشريط مؤقتًا' });
    const resume = strip.getByRole('button', { name: 'استئناف الشريط' });
    await pause.click();
    await page.mouse.move(30, 500);
    const frozen = await offset();
    await page.waitForTimeout(350);
    expect(await offset()).toBe(frozen);
    await resume.click();
    await page.mouse.move(30, 500);
    await expect.poll(offset).toBeLessThan(frozen - 10);
    const next = strip.getByRole('button', { name: 'العنوان التالي' });
    await next.click();
    await page.mouse.move(30, 500);
    await expect(story).toHaveText(english);
    await expect.poll(offset).toBeGreaterThan(10);
    // The default eight seconds expire before this title can be read on a phone.
    await page.waitForTimeout(8200);
    await expect(story).toHaveText(english);
    await next.click();
    await page.mouse.move(30, 500);
    await expect(story).toHaveText('عنوان قصير');
    await page.waitForTimeout(2000);
    expect(await offset()).toBe(0);
    expect(await story.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('one headline adapts to resizing, manual reading and reduced motion without widening the page', async ({ browser }) => {
  const title = arabic.slice(0, 88);
  const { page, close, strip, story, window, offset, errors } = await ticker(browser, [title]);
  try {
    await expect(story).toHaveText(title);
    await page.mouse.move(30, 500);
    const pause = strip.getByRole('button', { name: 'إيقاف الشريط مؤقتًا' });
    await expect(pause).toBeVisible();
    await expect.poll(offset).toBeLessThan(-5);
    await page.setViewportSize({ width: 1600, height: 900 });
    await expect(pause).toHaveCount(0);
    await expect.poll(offset).toBe(0);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 360, height: 800 });
    await expect.poll(() => window.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(20);
    await page.waitForTimeout(2000);
    expect(await offset()).toBe(0);
    await story.press('End');
    expect(await offset()).toBeLessThan(-15);
    await story.press('Home');
    expect(await offset()).toBe(0);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await strip.getByRole('button', { name: 'استئناف الشريط' }).click();
    await page.mouse.move(30, 500);
    await expect.poll(offset).toBeLessThan(-5);
    await window.dispatchEvent('pointerdown', { pointerType: 'touch' });
    await expect(strip.getByRole('button', { name: 'استئناف الشريط' })).toBeVisible();
    expect(await strip.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('Midone mobile keeps six ticker controls and reads the complete Arabic and English headline', async ({ browser }) => {
  const { page, close, strip, story, window, offset, errors } = await ticker(browser, [arabic, english], 'midone');
  try {
    await expect(page.locator('html')).toHaveAttribute('data-ui-style', 'midone');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const width of [320, 360, 390, 639]) {
      await page.setViewportSize({ width, height: 844 });
      const prev = strip.getByRole('button', { name: 'العنوان السابق' });
      const next = strip.getByRole('button', { name: 'العنوان التالي' });
      const history = strip.getByRole('button', { name: 'آخر عناوين الشريط' });
      const settings = strip.getByRole('button', { name: 'إعدادات شريط المتابعة' });
      const fold = strip.getByRole('button', { name: 'طي شريط المتابعة' });
      for (const control of [prev, next, history, settings, fold]) {
        await expect(control).toBeVisible({ timeout: 2500 });
        const rect = await control.boundingBox();
        expect(rect!.width).toBeGreaterThanOrEqual(44);
        expect(rect!.height).toBeGreaterThanOrEqual(44);
      }
      expect(await strip.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await expect(story).toHaveText(arabic);
      await expect.poll(() => window.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(20);
      await story.press('End');
      expect(await offset()).toBeLessThan(-15);
      await story.press('Home');
      expect(await offset()).toBe(0);
      await expect(strip.getByRole('button', { name: 'استئناف الشريط' })).toBeVisible();
      await next.click();
      await expect(story).toHaveText(english);
      await story.press('End');
      expect(await offset()).toBeGreaterThan(15);
      await story.press('Home');
      expect(await offset()).toBe(0);
      await prev.click();
      await expect(story).toHaveText(arabic);
      await history.click();
      const recent = page.getByRole('dialog', { name: 'آخر عناوين الشريط' });
      await expect(recent).toBeVisible();
      await expect(recent.getByRole('listitem')).toHaveCount(2);
      await page.keyboard.press('Escape');
      await expect(recent).toBeHidden();
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await strip.getByRole('button', { name: 'استئناف الشريط' }).click();
    await page.mouse.move(30, 500);
    await expect.poll(offset).toBeLessThan(-5);
    await strip.getByRole('button', { name: 'إيقاف الشريط مؤقتًا' }).click();
    await page.mouse.move(30, 500);
    const frozen = await offset();
    await page.waitForTimeout(300);
    expect(await offset()).toBe(frozen);
    expect(errors).toEqual([]);
  } finally { await close(); }
});
