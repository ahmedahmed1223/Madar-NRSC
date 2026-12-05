import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

const focusButton = 'المحددات المرتبطة';

test('a news draft shows its own work focuses after the server confirms the save', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  try {
    await openNav(page, 'الأخبار');
    await page.getByRole('button', { name: 'إنشاء خبر جديد', exact: true }).click();
    await expect(page.getByRole('button', { name: focusButton, exact: true })).toHaveCount(0);
    const title = 'خبر لاختبار ربط المحددات ' + Date.now();
    await page.locator('#news-headline-input').fill(title);
    await page.locator('#news-body-editor [contenteditable="true"]').fill('مسودة خبر لاختبار الربط بعد تأكيد الحفظ.');
    await page.getByRole('button', { name: 'حفظ كمسودة', exact: true }).click();

    let id: string | undefined;
    await expect.poll(async () => {
      const { collections } = await (await page.request.get('/api/v1/data')).json();
      id = collections.news.find((row: { id: string; d: { title: string } }) => row.d.title === title)?.id;
      return id;
    }).toBeTruthy();

    const [links] = await Promise.all([
      page.waitForResponse(response =>
        new URL(response.url()).pathname === '/api/v1/work-focus/records/news/' + encodeURIComponent(id!) &&
        response.request().method() === 'GET'),
      page.getByRole('button', { name: focusButton, exact: true }).click(),
    ]);
    expect(links.ok()).toBe(true);
    await expect(page.locator('#news-headline-input')).toHaveValue(title);
  } finally {
    await close();
  }
});

test('an original bulletin-story link opens its work focuses and keeps edits in place', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv');
  const storyPage = page.locator('#form-page-root');
  try {
    const { collections } = await (await page.request.get('/api/v1/data')).json();
    const bulletin = collections.bulletins.find((row: { id: string }) =>
      collections.bulletinStories.some((story: { d: { bulletinId: string } }) => story.d.bulletinId === row.id));
    const story = collections.bulletinStories.find((row: { d: { bulletinId: string } }) => row.d.bulletinId === bulletin.id);
    const bulletinPath = '/bulletins/' + encodeURIComponent(bulletin.id);
    await page.goto(bulletinPath + '?story=' + encodeURIComponent(story.id));
    await expect(storyPage.getByRole('heading', { name: 'قصة: ' + story.d.slug, exact: true })).toBeVisible();
    const editor = page.getByTestId('story-editor');
    const script = editor.locator('textarea').first();
    await script.fill('نص لم يُحفظ بعد');
    const [links] = await Promise.all([
      page.waitForResponse(response =>
        new URL(response.url()).pathname === '/api/v1/work-focus/records/bulletinStories/' + encodeURIComponent(story.id) &&
        response.request().method() === 'GET'),
      storyPage.getByRole('button', { name: focusButton, exact: true }).click(),
    ]);
    expect(links.ok()).toBe(true);
    await expect(script).toHaveValue('نص لم يُحفظ بعد');
    await storyPage.getByRole('button', { name: 'رجوع', exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expect(page).toHaveURL(url => url.pathname === bulletinPath && url.search === '');
  } finally {
    const back = storyPage.getByRole('button', { name: 'رجوع', exact: true });
    if (await back.isVisible()) await back.click();
    await close();
  }
});
