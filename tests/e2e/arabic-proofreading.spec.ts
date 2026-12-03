import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('mobile proofreading applies only the visible findings and keeps the ignored spelling', async ({ browser }) => {
  const { page } = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/news/new');
    const body = page.getByRole('textbox', { name: 'محتوى الخبر', exact: true });
    await body.fill('عفيفه وإحمد في النشره  أثناء المراجعه');
    const trigger = page.getByRole('button', { name: 'تدقيق (3)', exact: true });
    await trigger.click();
    const panel = page.getByRole('dialog', { name: 'التدقيق اللغوي' });
    await panel.getByRole('combobox', { name: 'نوع التدقيق' }).selectOption('spelling');
    const ignore = panel.getByRole('listitem').filter({ hasText: '«المراجعه» تُكتب' }).getByRole('button', { name: 'تجاهل' });
    await ignore.click();
    await panel.getByRole('button', { name: 'إظهار المتجاهلة' }).click();
    await expect(panel.getByRole('listitem')).toHaveCount(2);
    await ignore.click();
    await panel.getByRole('button', { name: /إصلاح المعروض/ }).click();
    await expect(panel).toHaveCount(0);
    await expect(body).toHaveText('عفيفه وإحمد في النشرة أثناء المراجعه');
    expect(await body.textContent()).toMatch(/النشرة\s{2}أثناء/);
    await expect(page.getByRole('button', { name: /تدقيق \(\d\)/ })).toBeFocused();
  } finally {
    await page.context().close();
  }
});
