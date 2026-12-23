import { visitScreen } from './ux-navigation';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('mobile desk keeps populated and selected filters visible when empty queues collapse', async ({ browser }, info) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await visitScreen(page, '/news');
    const desk = page.getByRole('group', { name: 'فرز المسؤوليات' });
    const toggle = desk.getByRole('button', { name: /الفلاتر الفارغة/ });
    const incoming = desk.getByRole('button', { name: /وارد الميدان/ });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(incoming).toBeHidden();
    await expect(desk.getByRole('button', { name: /غير مسند/ })).toBeVisible();
    await expect(page.locator('[data-news-id]').first()).toBeInViewport();
    await page.screenshot({ path: info.outputPath('news.png'), animations: 'disabled' });
    await toggle.click();
    await incoming.click();
    await toggle.click();
    await expect(incoming).toHaveAttribute('aria-pressed', 'true');
    await incoming.click();
    await expect(incoming).toBeHidden();
    await page.setViewportSize({ width: 1366, height: 768 });
    await expect(incoming).toBeVisible();
    await expect(toggle).toBeHidden();
  } finally { await close(); }
});

test('changing the review stage clears the previous desk shortcut and keeps the full queue available', async ({ browser }, info) => {
  const { page, close, errors } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 1440, height: 900 } });
  try {
    const id = 'ed-review-shortcut';
    const title = 'افتتاح مكتب الخدمات البلدية في المدينة';
    const response = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'news', op: 'upsert', id, d: {
        id, title, content: 'هذه مادة تجريبية كاملة عن افتتاح مكتب الخدمات الجديد في المدينة بمشاركة الجهات المعنية.',
        priority: 'NORMAL', status: 'UNDER_REVIEW', keywords: [], workflowLogs: [],
      } }] },
    });
    expect((await response.json()).results[0]).toMatchObject({ ok: true });
    await visitScreen(page, '/news');
    const desk = page.getByRole('group', { name: 'فرز المسؤوليات' });
    const decision = desk.getByRole('button', { name: /بانتظار القرار/ });
    const stages = page.getByRole('group', { name: 'مرحلة مراجعة الخبر' });
    await decision.click();
    await expect(stages.getByRole('button', { name: /بانتظار القرار/ })).toHaveAttribute('aria-pressed', 'true');
    await stages.getByRole('button', { name: /كل المراجعات/ }).click();
    await page.screenshot({ path: info.outputPath('review.png'), animations: 'disabled' });
    await expect(page.getByRole('region', { name: 'طابور مراجعة الأخبار' })).toContainText(title);
    await expect(decision).toHaveAttribute('aria-pressed', 'false');
    await decision.click();
    await decision.click();
    await expect(page.getByRole('tab', { name: /^الكل/ })).toHaveAttribute('aria-selected', 'true');
    expect(errors).toEqual([]);
  } finally { await close(); }
});
