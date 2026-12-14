import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { enterWorkspace, signIn } from './helpers';
import type { FollowDesk, FollowRule } from '../../src/shared/followRules';

const endpoint = '/api/v1/follow-rules';

test('a personal rule requires a fresh preview and can be paused, resumed and archived on mobile', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
    viewport: { width: 390, height: 844 }, serviceWorkers: 'block',
  });
  const name = 'متابعة المعرض ' + randomUUID().slice(0, 8);
  try {
    await page.goto('/tasks');
    await enterWorkspace(page);
    await page.getByRole('button', { name: 'أتمتة المهام', exact: true }).click();
    const desk = page.getByRole('region', { name: 'قواعد المتابعة' });
    await desk.getByRole('button', { name: 'كلمة مفتاحية' }).click();
    await desk.getByLabel('اسم القاعدة').fill(name);
    const source = desk.getByRole('combobox', { name: 'مصدر المتابعة', exact: true });
    await source.selectOption('news');
    const phrase = desk.getByLabel('الكلمة أو العبارة');
    const preview = desk.getByRole('button', { name: 'معاينة القاعدة' });
    const activate = desk.getByRole('button', { name: 'تأكيد التفعيل' });
    await phrase.fill('معرض الكتاب');
    await preview.click();
    await expect(activate).toBeVisible();
    await phrase.fill('معرض الكتاب الدولي');
    await expect(activate).toHaveCount(0);
    await preview.click();
    await activate.click();
    const saved = desk.getByRole('article', { name, exact: true });
    await expect(saved).toContainText('معرض الكتاب الدولي');
    await saved.getByRole('button', { name: 'إيقاف مؤقت' }).click();
    await expect(saved).toContainText('متوقفة');
    await saved.getByRole('button', { name: 'استئناف' }).click();
    await expect(saved).toContainText('نشطة');
    await saved.getByRole('button', { name: 'أرشفة' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'تأكيد الأرشفة' }).click();
    await expect(desk).toHaveAttribute('aria-busy', 'false');
    await expect(saved).toHaveCount(0);
    const state: FollowDesk = (await (await page.request.get(endpoint + '?scope=personal')).json()).data;
    expect(state.rules.some(item => item.name === name)).toBe(false);
    expect(await desk.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(errors).toEqual([]);
  } finally { await close(); }
});

test('switching scope removes the private preview and reviews a versioned system request', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const pending: FollowRule = {
    id: 'waiting', name: 'متابعة التغطية', scope: 'system', trigger: 'keyword', sourceId: 'news',
    condition: 'المعرض', action: 'notify', stationId: 'gaza', recipientId: 'colleague',
    version: 4, state: 'pending', ownerName: 'محرر تجريبي', canApprove: true, canManage: false,
    hits: 0, sourceLabel: 'الأخبار',
  };
  const desk: FollowDesk = {
    scopes: ['personal', 'team', 'system'], stations: [{ id: 'gaza', label: 'غزة' }],
    users: [{ id: 'colleague', label: 'محرر المناوبة', stationId: 'gaza' },
      { id: 'other', label: 'موظف آخر', stationId: 'gaza', assignable: false },
      { id: 'another-station', label: 'محطة أخرى', stationId: 'beirut', assignable: true }],
    sources: {
      news: [], keyword: [{ id: 'news', label: 'الأخبار' }], folder: [], message: [],
      reply: [{ id: 'question', label: 'هل وصل التقرير؟', userIds: ['colleague'] }],
      x: [], telegram: [], youtube: [], whatsapp: [],
    }, rules: [],
  };
  const sent: unknown[] = [];
  let failTeamOnce = true;
  try {
    await page.route('**/api/v1/follow-rules**', route => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === 'GET') {
        if (url.searchParams.get('scope') === 'team' && failTeamOnce) {
          failTeamOnce = false;
          return route.fulfill({ status: 503, json: { message: 'يرجى إعادة التحديث' } });
        }
        const rules = url.searchParams.get('scope') === 'system' ? [pending] : [];
        return route.fulfill({ json: { data: { ...desk, rules } } });
      }
      if (url.pathname === endpoint + '/preview') {
        return route.fulfill({ json: { data: { matches: 1, examples: ['مطابقة خاصة'] } } });
      }
      sent.push([url.pathname, request.postDataJSON()]);
      Object.assign(pending, { canApprove: false, state: 'active', version: 5 });
      return route.fulfill({ json: { data: pending } });
    });
    await page.goto('/tasks');
    await enterWorkspace(page);
    await page.getByRole('button', { name: 'أتمتة المهام', exact: true }).click();
    const panel = page.getByRole('region', { name: 'قواعد المتابعة' });
    await panel.getByRole('button', { name: 'ردّ على رسالة' }).click();
    await panel.getByLabel('اسم القاعدة').fill('الرد على التقرير');
    await panel.getByRole('combobox', { name: 'مصدر المتابعة' }).selectOption('question');
    const responder = panel.getByRole('combobox', { name: 'الشخص المنتظر ردّه' });
    await expect(responder.getByRole('option', { name: 'موظف آخر' })).toHaveCount(0);
    await responder.selectOption('colleague');
    await panel.getByRole('button', { name: 'معاينة القاعدة' }).click();
    await expect(panel.getByText('مطابقة خاصة')).toBeVisible();
    await panel.getByRole('button', { name: 'أتمتة الفريق' }).click();
    await expect(panel.getByRole('alert')).toBeVisible();
    await panel.getByRole('button', { name: 'تحديث القواعد' }).click();
    const recipient = panel.getByRole('combobox', { name: 'المستلم' });
    await expect(recipient).toBeVisible();
    await expect(recipient.getByRole('option', { name: 'محرر المناوبة' })).toHaveCount(1);
    await expect(recipient.getByRole('option', { name: /موظف آخر|محطة أخرى/ })).toHaveCount(0);
    await expect(panel.getByLabel('اسم القاعدة')).toHaveValue('');
    await expect(panel.getByText('مطابقة خاصة')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'تأكيد التفعيل' })).toHaveCount(0);
    await panel.getByRole('button', { name: 'أتمتة النظام' }).click();
    const request = panel.getByRole('article', { name: pending.name });
    await expect(request).toContainText('بانتظار الاعتماد');
    await request.getByRole('button', { name: 'اعتماد', exact: true }).click();
    const confirmation = page.getByRole('alertdialog');
    await expect(confirmation).toContainText('محرر المناوبة');
    await confirmation.getByRole('button', { name: 'تأكيد الاعتماد' }).click();
    await expect(request).toContainText('نشطة');
    expect(sent).toEqual([[endpoint + '/waiting', { version: 4, action: 'approve' }]]);
  } finally { await close(); }
});
