import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('a long local dictation remains intact when a configured limit prevents submission', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const read = async () => (await (await admin.page.request.get('/api/v1/data')).json()).collections.settings[0];
  const original = (await read()).d.fieldBreakingLineLimit;
  async function change(fieldBreakingLineLimit?: number) {
    const row = await read();
    const response = await admin.page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [{ c: 'settings', id: row.id, op: 'upsert', baseV: row.v, d: { ...row.d, fieldBreakingLineLimit } }] },
    });
    expect((await response.json()).results[0].ok).toBe(true);
  }
  try {
    await change(400);
    const { page, close } = await signIn(browser, 'reporter@akhbar.tv', { serviceWorkers: 'block' });
    try {
      const text = 'مادة تجريبية طويلة من المراسل للتحقق من دقة الإملاء. '.repeat(10).trim();
      await page.addInitScript(transcript => {
        class LocalRecognition {
          static async available() { return 'available'; }
          onresult?: (event: unknown) => void;
          onend?: () => void;
          start() {
            for (const isFinal of [false, true]) {
              const part = isFinal ? transcript : transcript.slice(0, 35);
              this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: part }], { isFinal })] });
            }
            this.onend?.();
          }
        }
        Object.defineProperty(window, 'SpeechRecognition', { value: LocalRecognition });
      }, text);
      await page.goto('/news/new?breaking=1');
      const quick = page.getByRole('form', { name: 'خبر عاجل', exact: true });
      const line = quick.getByLabel('سطر واحد', { exact: true });
      await quick.getByLabel('العنوان', { exact: true }).fill('اختبار الإملاء دون اقتصاص');
      await quick.getByRole('button', { name: 'إملاء صوتي' }).click();
      await quick.getByRole('button', { name: 'بدء الإملاء على الجهاز' }).click();
      await quick.getByRole('button', { name: 'إدراج في العاجل' }).click();
      await expect(line).toHaveValue(text);
      await expect(quick.getByRole('alert').filter({ hasText: '400' })).toBeVisible();
      await quick.getByRole('button', { name: 'إرسال العاجل للمراجعة' }).click();
      await expect(line).toBeFocused();
      await expect(line).toHaveValue(text);
      await line.fill(text.slice(0, 400));
      await expect(line).toHaveAttribute('aria-invalid', 'false');
    } finally { await close(); }
  } finally {
    try { await change(original); } finally { await admin.close(); }
  }
});
