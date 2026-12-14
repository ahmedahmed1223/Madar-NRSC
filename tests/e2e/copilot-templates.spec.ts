import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import type { AiWorkspaceMemoryItem } from '../../src/shared/aiWorkspaceMemory';

test('anchor templates are private drafts until an explicit use and generate', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 1440, height: 900 }, serviceWorkers: 'block',
  });
  try {
    const source = 'وصل المشاركون إلى القمة الاقتصادية اليوم.';
    const instruction = 'دقّق النص دون تغيير الأرقام.';
    const id = 'ai-memory-' + 'a'.repeat(64);
    const generated: unknown[] = [];
    const writes: string[] = [];
    let version = 0;
    let item: AiWorkspaceMemoryItem | undefined;
    await page.route(/\/api\/v1\/ai\/status(?:\?.*)?$/, route => route.fulfill({ json: {
      defaultProvider: 'openai', providers: [{ id: 'openai', model: 'test-openai' }],
    } }));
    await page.route('**/api/v1/ai/copilot', route => {
      generated.push(route.request().postDataJSON());
      return route.fulfill({ json: { success: true, data: {
        type: 'PROOFREAD', notes: [], correctionsCount: 1, polishedContent: '<p>مقترح قيد المراجعة</p>',
      } } });
    });
    await page.route('**/api/v1/ai-workspace/memory**', route => {
      const request = route.request();
      const method = request.method();
      if (method !== 'GET') {
        writes.push(request.postData() ?? '');
        const body = request.postDataJSON();
        if (body.version !== version) return route.fulfill({ status: 409 });
        version++;
        const now = new Date().toISOString();
        if (method === 'POST') item = {
          id, template: body.template, copilotMode: body.copilotMode, title: body.title, text: body.text,
          enabled: true, createdAt: now, updatedAt: now,
        };
        else if (!request.url().endsWith('/' + id) || !item) return route.fulfill({ status: 404 });
        else if (method === 'PATCH') item = { ...item, title: body.title, text: body.text };
        else if (method === 'DELETE') item = undefined;
      }
      return route.fulfill({ json: { data: { version, items: item ? [item] : [] } } });
    });
    await page.goto('/bulletins/bul-demo-main');
    await page.getByRole('button', { name: 'فتح القمة الاقتصادية', exact: true }).click();
    const editor = page.getByTestId('story-editor');
    const script = editor.locator('#story-script');
    await script.fill(source);
    await editor.getByRole('button', { name: 'مساعد نص المذيع', exact: true }).click();
    const panel = page.getByRole('dialog', { name: 'مساعد نص المذيع' });
    const click = (name: string) => panel.getByRole('button', { name, exact: true }).click();
    const guidance = panel.getByLabel('توجيه تحريري اختياري');
    await click('التدقيق الأسلوبي');
    await panel.getByText('إدارة قوالبي · التدقيق الأسلوبي', { exact: true }).click();
    await click('قالب جديد');
    await panel.getByLabel('اسم القالب').fill('التدقيق');
    await panel.getByLabel('تعليمات القالب').fill('صحّح الترقيم.');
    await click('حفظ القالب');
    await click('تعديل القالب');
    await panel.getByLabel('اسم القالب').fill('التدقيق مع حفظ الأرقام');
    await panel.getByLabel('تعليمات القالب').fill(instruction);
    await click('حفظ القالب');
    await expect(panel.getByText(instruction, { exact: true })).toBeVisible();
    await expect(guidance).toHaveValue('');
    await click('استخدام القالب');
    await expect(guidance).toHaveValue(instruction);
    await click('مقدمة المذيع');
    await expect(panel.getByText('لا توجد قوالب لهذا الوضع.')).toBeVisible();
    await expect(guidance).toHaveValue('');
    await click('التدقيق الأسلوبي');
    await panel.getByLabel('قوالب الوضع الحالي').selectOption({ label: 'التدقيق مع حفظ الأرقام' });
    await click('حذف القالب');
    await click('تأكيد حذف القالب');
    await expect(panel.getByText('حُذف القالب.')).toBeVisible();
    expect(writes).toHaveLength(3);
    expect(writes.join('')).not.toContain(source);
    expect(generated).toEqual([]);
    await expect(guidance).toHaveValue(instruction);
    await click('توليد المقترحات');
    await expect.poll(() => generated.length).toBe(1);
    expect(generated[0]).toMatchObject({ mode: 'PROOFREAD', instruction, content: source });
    expect(generated[0]).not.toHaveProperty('template');
    await expect(script).toHaveValue(source);
    expect(errors).toEqual([]);
  } finally { await close(); }
});
