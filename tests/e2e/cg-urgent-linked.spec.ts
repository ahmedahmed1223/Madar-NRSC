import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

for (const identityMode of ['linked', 'service'] as const) {
  test(identityMode + ' urgent controls review the tracked scene, invalidate stale reviews and stop a known cycle', async ({ browser }) => {
    const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    try {
      const requests: Record<string, unknown>[] = [];
      let stale = false;
      let metadataRead = 0;
      let rejectTimer = false;
      let onlyManual = false;
      let rejectInspection = false;
      let run: { id: string; state: string; step: number; stepCount: number } | undefined;
      let scene = { layer: 7, key: 'Urgent', name: 'قالب البث', at: Date.now() - 1000, hideAt: 0, source: 'Web', by: 'Operator' };
      const fields = [
        { name: 'Title', label: 'عنوان القالب', required: true, maxLength: 150, lastKnownValue: 'نص الجسر الأول' },
        { name: 'Caption', label: 'الوصف', required: false, maxLength: null, lastKnownValue: 'قيمة لا تتغير' },
      ];
      await page.route(/\/api\/v1\/cg(?:\/|$)/, async route => {
        const path = new URL(route.request().url()).pathname;
        const body = route.request().postDataJSON() as Record<string, unknown> | null;
        if (path === '/api/v1/cg') return route.fulfill({ json: {
          canEdit: true, canAir: true, canConfigure: true,
          stations: [{ id: 'gaza', name: 'غزة', configured: true, allowAir: true, modules: ['urgent'], identityMode }],
        } });
        if (path.endsWith('/identity')) return route.fulfill({ json: { username: 'Operator', permissions: { urgent: 'air' }, airEnabled: true } });
        if (path.endsWith('/urgent')) return route.fulfill({ json: { page: 0, pageCount: 1, total: 1, revision: 1,
          items: [{ id: 'stored', title: 'اسم محرر في الجدول', state: 'ready' }],
        } });
        if (path.endsWith('/urgent/playback')) {
          if (body?.action === 'stop') {
            requests.push(body);
            run = undefined;
          }
          return route.fulfill({ json: { run } });
        }
        if (path.endsWith('/urgent/manual') && onlyManual) return route.fulfill({ json: { live: { itemId: 'stored', layer: 7, review: 'manual-scene' } } });
        if (path.endsWith('/on-air')) return route.fulfill({ json: {
          layer: 7, templateKey: 'Urgent', tracked: onlyManual ? null : { ...scene, source: ++metadataRead % 2 ? 'Web' : 'Cinegy' }, lastReadAt: Date.now(), freshUntil: Date.now() + (stale ? -1 : 30_000),
        } });
        if (path.endsWith('/exit-timer')) {
          if (body?.action === 'inspectExit' && rejectTimer) return route.fulfill({
            status: 409, json: { code: 'live_timer_stale', error: 'live_timer_stale' },
          });
          if (body?.action === 'inspectExit') return route.fulfill({ json: { plan: { layer: 7, templateKey: 'Urgent', choices: [15], currentHideAt: scene.hideAt } } });
          if (body) requests.push(body);
          if (body?.action === 'previewExit') return route.fulfill({ json: { plan: { layer: 7, templateKey: 'Urgent', review: 'timer-review', proposedHideAt: Date.now() + 15_000 } } });
          scene = { ...scene, hideAt: Date.now() + 15_000 };
          return route.fulfill({ json: { hideAt: scene.hideAt } });
        }
        if (path.endsWith('/text')) {
          if (body && body.action !== 'inspect') requests.push(body);
          if (body?.action === 'apply') {
            fields[0].lastKnownValue = (body.values as Record<string, string>).Title;
            return route.fulfill({ json: { accepted: true, plan: null } });
          }
          if (rejectInspection && body?.action === 'inspect') return route.fulfill({
            status: 409, json: { code: 'live_text_unverified', error: 'المشهد غير مؤكد' },
          });
          return route.fulfill({ json: { accepted: body?.action === 'apply', plan: { layer: 7, templateKey: 'Urgent', fields,
            changes: [{ name: 'Title', label: 'عنوان القالب', value: 'نص مصحح' }], review: 'text-review',
          } } });
        }
        if (path.endsWith('/removal')) {
          if (body) requests.push(body);
          return route.fulfill({ json: { sent: body?.action === 'apply', preview: { layer: 7, operation: body?.operation, templateKey: 'Urgent',
            review: 'removal-review', expiresAt: Date.now() + 15_000,
          } } });
        }
        return route.fulfill({ json: {} });
      });

      await page.goto('/breaking');
      const air = page.getByRole('region', { name: 'حالة العواجل على الهواء' });
      await expect(air.getByText('قالب البث', { exact: true })).toBeVisible();
      const verification = air.getByRole('status', { name: 'تأكيد حالة الهواء' });
      await expect(verification).toContainText('مؤكّدة من الجسر');
      await expect(verification.locator('time')).toHaveAttribute('datetime', /^\d{4}-/);
      await expect(air.getByText('نص الجسر الأول', { exact: true })).toBeVisible();
      await page.getByRole('checkbox', { name: 'اختيار اسم محرر في الجدول' }).check();
      await expect(air.getByText('اسم محرر في الجدول')).toHaveCount(0);
      await air.getByRole('button', { name: 'تصحيح النص على الهواء' }).click();
      const text = page.getByRole('dialog', { name: 'تصحيح النص على الهواء' });
      await expect(text.getByText('الطبقة 7 · قالب البث', { exact: true })).toBeVisible();
      await expect(text.getByText('المحطة المستهدفة · غزة', { exact: true })).toBeVisible();
      await expect(text.getByRole('paragraph').filter({ hasText: /^نص الجسر الأول$/ })).toBeVisible();
      await expect(text.getByRole('textbox', { name: 'عنوان القالب', exact: true })).toHaveValue('نص الجسر الأول');
      await text.getByRole('textbox', { name: 'عنوان القالب', exact: true }).fill('نص مصحح');
      await text.getByRole('button', { name: 'مراجعة التصحيح' }).click();
      await text.getByRole('button', { name: 'تأكيد تصحيح النص' }).click();
      await expect(text).toHaveCount(0);
      await expect(air.getByText('نص مصحح', { exact: true })).toBeVisible();

      rejectTimer = true;
      await air.getByRole('button', { name: 'مؤقت خروج العاجل' }).click();
      const timer = page.getByRole('dialog', { name: 'مؤقت خروج العاجل' });
      await expect(timer.getByRole('alert')).toContainText('تغيّر العرض أو المؤقّت');
      rejectTimer = false;
      await timer.getByRole('button', { name: 'إعادة الفحص' }).click();
      await timer.getByRole('button', { name: 'مراجعة المؤقّت' }).click();
      await timer.getByRole('button', { name: 'تأكيد المؤقّت' }).click();
      await expect(air.getByRole('timer', { name: 'الوقت المتبقي للخروج' })).toBeVisible();
      await page.reload();
      await expect(air.getByRole('timer', { name: 'الوقت المتبقي للخروج' })).toBeVisible();

      stale = true;
      await expect(air.getByText('القراءة قديمة', { exact: true })).toBeVisible();
      await expect(air.getByRole('timer', { name: 'الوقت المتبقي للخروج' })).toHaveCount(0);
      await expect(air.getByText(/بانتظار التحقق من الخروج/)).toBeVisible();
      await air.getByRole('button', { name: 'تصحيح النص على الهواء' }).click();
      await expect(text.locator('time[datetime="' + new Date(scene.at).toISOString() + '"]')).toBeVisible();
      await expect(text.locator('time[datetime="' + new Date(scene.hideAt).toISOString() + '"]')).toBeVisible();
      await page.keyboard.press('Escape');
      await air.getByRole('button', { name: 'إخفاء العاجل', exact: true }).click();
      const hide = page.getByRole('button', { name: 'تأكيد الإخفاء' });
      await expect(hide).toBeVisible();
      scene = { ...scene, name: 'مشهد بديل', at: scene.at + 1000, hideAt: 0 };
      await expect(air.getByText('مشهد بديل', { exact: true })).toBeVisible();
      await expect(hide).toHaveCount(0);
      await expect(air.getByRole('timer', { name: 'الوقت المتبقي للخروج' })).toHaveCount(0);

      await air.getByRole('button', { name: 'إنهاء العاجل بحركة القالب' }).click();
      await page.getByRole('button', { name: 'تأكيد الإنهاء' }).click();
      rejectInspection = true;
      await air.getByRole('button', { name: 'تصحيح النص على الهواء', exact: true }).click();
      await expect(air.getByText('تعذّر التحقق من هوية المشهد الحالي في الجسر.')).toBeVisible();
      await expect(air.getByRole('button', { name: 'تحديث حالة العرض', exact: true })).toBeEnabled();
      run = { id: 'cycle-11', state: 'playing', step: 0, stepCount: 2 };
      const stop = air.getByRole('button', { name: 'إيقاف الدورة', exact: true });
      await expect(stop).toBeEnabled();
      await stop.click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'تأكيد', exact: true }).click();
      await expect.poll(() => requests.at(-1)).toEqual({ action: 'stop', runId: 'cycle-11' });
      await expect(air.getByText('قيد العرض', { exact: true })).toHaveCount(0);
      await expect(stop).toBeDisabled();
      expect(requests).toEqual([
        { action: 'preview', values: { Title: 'نص مصحح' } },
        { action: 'apply', values: { Title: 'نص مصحح' }, review: 'text-review' },
        { action: 'previewExit', seconds: 15 },
        { action: 'applyExit', seconds: 15, review: 'timer-review' },
        { action: 'preview', operation: 'hide' },
        { action: 'preview', operation: 'exit' },
        { action: 'apply', operation: 'exit', review: 'removal-review' },
        { action: 'stop', runId: 'cycle-11' },
      ]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      onlyManual = true;
      fields[0].lastKnownValue = 'نص الجسر الأول';
      await air.getByRole('button', { name: 'تحديث حالة العرض' }).click();
      await expect(air.getByText('اسم محرر في الجدول', { exact: true })).toBeVisible();
      rejectInspection = false;
      await air.getByRole('button', { name: 'تصحيح النص على الهواء' }).click();
      await expect(page.getByRole('textbox', { name: 'عنوان القالب', exact: true })).toHaveValue('نص الجسر الأول');
      await page.keyboard.press('Escape');
      await expect(text).toHaveCount(0);
      await air.getByRole('button', { name: 'مؤقت خروج العاجل' }).click();
      await expect(page.getByRole('button', { name: 'مراجعة المؤقّت' })).toBeEnabled();
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
}
