import { expect, test, type Browser } from '@playwright/test';
import { signIn } from './helpers';

const arabic = 'المراسل من مدينة غزة يوافيكم بأخبار اليوم ومستجدات المعرض الثقافي السنوي '.repeat(3).trim();
const english = 'Local reporters cover the opening of the annual cultural exhibition in the city centre. '.repeat(3).trim();

async function ticker(browser: Browser, titles: string[]) {
  const account = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
    beforeNavigate: async page => {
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
