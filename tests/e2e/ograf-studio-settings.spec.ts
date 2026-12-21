import { expect, test } from '@playwright/test';
import { openSettingsSection, signIn } from './helpers';

test('station admin can approve and download a verified native package only after the policy changes', async ({ browser }) => {
  const owner = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  let designer: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const { collections } = await (await owner.page.request.get('/api/v1/data')).json();
    const row = collections.users.find((user: { id: string }) => user.id === 'usr-4');
    const update = await owner.page.request.post('/api/v1/data/sync', { headers: { 'X-NRCS-Client': 'web' }, data: {
      ops: [{ c: 'users', id: row.id, op: 'upsert', baseV: row.v, d: { ...row.d, stationId: 'gaza',
        departmentId: 'newsroom', role: 'ADMIN', customPermissions: ['media.view', 'media.graphics_approve', 'media.upload'] } }],
    } });
    expect((await update.json()).results).toMatchObject([{ ok: true }]);
    designer = await signIn(browser, row.d.email, { serviceWorkers: 'block' });
    const { page } = designer;
    const title = 'شارة فحص المكتبة';
    await page.goto('/media/graphics-studio');
    await page.getByRole('button', { name: 'مسودة جرافيك جديدة' }).click();
    await page.getByRole('textbox', { name: 'اسم القالب' }).fill(title);
    await page.getByRole('button', { name: 'حفظ المسودة', exact: true }).click();
    await page.getByRole('button', { name: 'إرسال المراجعة المحفوظة للتصديق' }).click();
    await expect(page.getByText(/نجح التصديق/)).toBeVisible();
    const own = page.getByRole('button', { name: /شارة فحص المكتبة.*من تصميمك/ });
    await expect(own).toHaveCount(0);
    await owner.page.goto('/settings');
    await openSettingsSection(owner.page, 'استوديو OGraf');
    const policy = owner.page.getByRole('checkbox', { name: 'اشتراط مراجع آخر لاعتماد القالب' });
    const save = owner.page.getByRole('button', { name: 'حفظ إعدادات الاستوديو' });
    await expect(policy).toBeChecked();
    await policy.uncheck();
    await save.click();
    await expect(owner.page.getByText(/حُفظت إعدادات OGraf/)).toBeVisible();
    await page.getByRole('button', { name: 'تحديث قائمة الجرافيك' }).click();
    await own.click();
    await page.getByRole('button', { name: 'اعتماد قالبي بعد الفحص' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'اعتماد القالب', exact: true }).click();
    await expect(page.getByText(/شارة فحص المكتبة.*اعتماد ذاتي/)).toBeVisible();
    await policy.check();
    await save.click();
    await expect(save).toBeDisabled();
    await page.reload();
    const link = page.getByRole('link', { name: 'تنزيل حزمة ' + title });
    const [file] = await Promise.all([page.waitForEvent('download'), link.click()]);
    expect(file.suggestedFilename()).toBe('madar-template.zip');
    expect(await file.failure()).toBeNull();
    expect(designer.errors).toEqual([]);
  } finally {
    await designer?.close();
    await owner.close();
  }
});

test('admin changes only the review policy with no external editor or worker configured', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
  const { page } = admin;
  const state = { revision: 2, enabled: false, certificationEnabled: false, studioUrl: '', allowedOrigins: [],
    workerStatus: 'unconfigured', requireIndependentReview: true };
  const writes: unknown[] = [];
  try {
    await page.route('**/api/v1/graphics-studio/settings', async route => {
      if (route.request().method() === 'PUT') {
        const data = route.request().postDataJSON();
        writes.push(data);
        state.requireIndependentReview = data.requireIndependentReview;
        state.revision++;
      }
      return route.fulfill({ json: state });
    });
    await page.goto('/settings');
    await openSettingsSection(page, 'استوديو OGraf');
    const section = page.getByRole('region', { name: 'استوديو OGraf' });
    const policy = section.getByRole('checkbox', { name: 'اشتراط مراجع آخر لاعتماد القالب' });
    const save = section.getByRole('button', { name: 'حفظ إعدادات الاستوديو' });
    await expect(policy).toBeChecked();
    await policy.uncheck();
    await expect(section.getByText(/يمكن لمدير النظام/)).toBeVisible();
    await section.getByRole('button', { name: 'إلغاء التغييرات' }).click();
    await expect(policy).toBeChecked();
    await expect(save).toBeDisabled();
    await policy.uncheck();
    await save.click();
    await expect(section.getByText(/حُفظت إعدادات OGraf/)).toBeVisible();
    await section.getByRole('button', { name: 'تحديث الحالة' }).click();
    await expect(policy).not.toBeChecked();
    await policy.check();
    await save.click();
    await expect(section.getByText(/حُفظت إعدادات OGraf/)).toBeVisible();
    expect(writes).toEqual([{ revision: 2, requireIndependentReview: false }, { revision: 3, requireIndependentReview: true }]);
    expect(admin.errors).toEqual([]);
  } finally {
    await admin.close();
  }
});

test('own verified templates require explicit server eligibility and a separate confirmation', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = admin;
  const { user } = await (await page.request.get('/api/v1/auth/me')).json();
  const item = { id: 'test-template', revision: 1, ownerId: user.id, name: 'قالب النشرة' };
  let candidate: { id: string; draftId: string; state: string } | undefined;
  const approved: unknown[] = [];
  let eligible = false;
  try {
    await page.route('**/api/v1/graphics-studio/drafts**', async route => {
      const path = new URL(route.request().url()).pathname.split('/drafts')[1];
      if (path.endsWith('/certification-candidates')) {
        if (route.request().method() === 'POST') {
          candidate = { ...item, draftId: path.split('/')[1], state: 'verified_evidence' };
          eligible = true;
          return route.fulfill({ status: 201, json: candidate });
        }
        return route.fulfill({ json: { items: candidate ? [candidate] : [] } });
      }
      if (route.request().method() === 'PUT') return route.fulfill({ json: {
        id: path.slice(1), revision: 1, name: item.name, state: 'draft',
      } });
      if (path === '/review-queue') return route.fulfill({ json: { items: approved.length ? [] : [item], canSelfApprove: eligible } });
      if (path === '/review/' + user.id + '/' + item.id) {
        if (route.request().method() === 'POST') {
          approved.push(route.request().postDataJSON());
          if (candidate) candidate.state = 'approved';
        }
        return route.fulfill({ json: { ...candidate, packageSha256: 'a'.repeat(64) } });
      }
      if (path === '/library' && approved.length) return route.fulfill({ json: {
        items: [{ ...item, reviewedByName: user.fullName, selfApproved: true }],
      } });
      return route.fulfill({ json: { items: [] } });
    });
    await page.goto('/media/graphics-studio');
    await expect(page.getByText('لا توجد مراجعات تنتظر قرارك.')).toBeVisible();
    await page.getByRole('button', { name: 'مسودة جرافيك جديدة' }).click();
    await page.getByRole('textbox', { name: 'اسم القالب' }).fill(item.name);
    await page.getByRole('button', { name: 'حفظ المسودة', exact: true }).click();
    await page.getByRole('button', { name: 'إرسال المراجعة المحفوظة للتصديق' }).click();
    await page.getByRole('button', { name: /قالب النشرة.*من تصميمك/ }).click();
    await expect(page.getByRole('button', { name: 'إعادة للتعديل' })).toHaveCount(0);
    const approve = page.getByRole('button', { name: 'اعتماد قالبي بعد الفحص' });
    await approve.click();
    const confirmation = page.getByRole('alertdialog');
    await expect(confirmation).toContainText('من تصميمك');
    await confirmation.getByRole('button', { name: 'إلغاء', exact: true }).click();
    expect(approved).toEqual([]);
    await approve.click();
    await confirmation.getByRole('button', { name: 'اعتماد القالب', exact: true }).click();
    await expect(page.getByText(/قالب النشرة.*اعتماد ذاتي/)).toBeVisible();
    await expect(page.getByText('اعتُمد القالب وأضيف إلى مكتبة القسم.')).toBeVisible();
    expect(approved).toEqual([{ revision: 1, packageSha256: 'a'.repeat(64) }]);
    expect(admin.errors).toEqual([]);
  } finally {
    await admin.close();
  }
});

test('OGraf settings preserve edits on refresh and require explicit save or discard', async ({ browser }) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = admin;
  const origin = 'https://studio.example.org';
  let state = { revision: 1, enabled: true, certificationEnabled: false, studioUrl: origin + '/',
    allowedOrigins: [origin], workerStatus: 'offline' };
  const writes: unknown[] = [];
  try {
    await page.route('**/api/v1/graphics-studio/settings', async route => {
      if (route.request().method() === 'PUT') {
        const data = route.request().postDataJSON();
        writes.push(data);
        if (data.revision !== state.revision) return route.fulfill({ status: 409, json: { error: 'conflict' } });
        state = { ...state, ...data, revision: state.revision + 1 };
      }
      return route.fulfill({ json: state });
    });
    await page.goto('/settings');
    await openSettingsSection(page, 'استوديو OGraf');
    const section = page.getByRole('region', { name: 'استوديو OGraf' });
    const input = section.getByLabel('عنوان محرّر OGraf');
    const certify = section.getByRole('checkbox', { name: 'السماح بإرسال القوالب للفحص المعزول' });
    const save = section.getByRole('button', { name: 'حفظ إعدادات الاستوديو' });
    await expect(certify).toBeDisabled();
    await input.fill('https://different.example.org/');
    await expect(save).toBeDisabled();
    await section.getByRole('button', { name: 'إلغاء التغييرات' }).click();
    await expect(input).toHaveValue(origin + '/');
    await input.fill(origin + '/editor');
    state.workerStatus = 'ready';
    await section.getByRole('button', { name: 'تحديث الحالة' }).click();
    await expect(certify).toBeEnabled();
    await expect(input).toHaveValue(origin + '/editor');
    await certify.check();
    expect(writes).toEqual([]);
    await save.click();
    await expect(section.getByText(/حُفظت إعدادات OGraf/)).toBeVisible();
    expect(writes).toEqual([{ revision: 1, enabled: true, certificationEnabled: true, studioUrl: origin + '/editor' }]);
    await page.setViewportSize({ width: 390, height: 844 });
    await section.getByRole('checkbox', { name: 'إتاحة المحرّر الخارجي للمصمّمين' }).uncheck();
    await expect(certify).not.toBeChecked();
    state.revision++;
    await save.click();
    await expect(section.getByRole('alert')).toContainText('تعذّر الحفظ');
    await expect(save).toBeDisabled();
    await section.getByRole('button', { name: 'تحميل آخر نسخة بدل تعديلاتي' }).click();
    await expect(certify).toBeChecked();
    await expect(save).toBeDisabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(admin.errors).toEqual([]);
  } finally {
    await admin.close();
  }
});
