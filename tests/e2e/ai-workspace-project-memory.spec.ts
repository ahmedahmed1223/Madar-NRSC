import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('manages project memory locally, preserves edits across revision conflict, and hides writes in read-only view', async ({ browser }) => {
  test.setTimeout(120_000);
  const account = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = account;
  page.setDefaultTimeout(8_000);
  const headers = { 'X-NRCS-Client': 'web' };
  const settings = async () => (await (await page.request.get('/api/v1/data')).json()).collections.settings[0];
  const original = await settings();
  let moduleChanged = false;
  let conflictOnce = true;
  let readOnly = false;
  const generationRequests: Array<{ text: string; useProjectMemory: boolean; model: string }> = [];

  try {
    const moduleAccess = { ...original.d.moduleAccess, aiWorkspace: { mode: 'everyone' } };
    const changed = await page.request.post('/api/v1/data/sync', {
      headers,
      data: { ops: [{ c: 'settings', id: original.id, baseV: original.v, op: 'upsert', d: { ...original.d, moduleAccess } }] },
    });
    expect(changed.ok(), await changed.text()).toBe(true);
    moduleChanged = true;

    await page.route(/\/api\/v1\/ai-workspace\/projects\/[^/]+\/memory(?:\/[^/]+)?$/, async route => {
      if (route.request().method() === 'GET' && readOnly) {
        const response = await route.fetch();
        const body = await response.json();
        body.data.scopes = body.data.scopes.map((scope: { canEdit: boolean }) => ({ ...scope, canEdit: false }));
        await route.fulfill({ response, json: body });
      } else if (route.request().method() === 'POST' && conflictOnce) {
        conflictOnce = false;
        await route.fulfill({ status: 409, json: { error: 'تغيّرت ذاكرة المشروع. حدّثها قبل الحفظ.' } });
      } else {
        await route.continue();
      }
    });

    await openNav(page, 'الرئيسية');
    const launcher = page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ });
    await expect(launcher).toBeVisible();
    await launcher.click();
    const dock = page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
    await dock.getByRole('button', { name: 'المشاريع', exact: true }).click();
    const projects = dock.getByRole('region', { name: 'مشاريع مساحة الذكاء الاصطناعي' });
    await projects.getByLabel('اسم المشروع').fill('مشروع ذاكرة اصطناعي');
    const projectCreated = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/ai-workspace/projects');
    await projects.getByRole('button', { name: 'إنشاء مشروع', exact: true }).click();
    const createdProject = (await (await projectCreated).json()).data as { id: string };
    const memoryPanel = projects.getByRole('region', { name: 'ذاكرة المشروع' });
    const memory = memoryPanel.getByRole('region', { name: 'ذاكرة مشروع ذاكرة اصطناعي' });
    await expect(memory).toBeVisible();
    await expect(memoryPanel.getByText(/اختر ذاكرة المشروع في محادثة دائمة.*إلا بعد سماح الإدارة ومراجعة النص وتأكيده/)).toBeVisible();
    await expect(memory.getByText('لا توجد حقائق أو تفضيلات مسجلة.')).toBeVisible();

    const externalWrite = await page.request.post(`/api/v1/ai-workspace/projects/${createdProject.id}/memory`, {
      timeout: 8_000, headers, data: { version: 0, key: 'ملاحظة من محرر آخر', text: 'قُدّمت من جلسة أخرى.' },
    });
    expect(externalWrite.status(), await externalWrite.text()).toBe(201);

    await memoryPanel.getByLabel('عنوان موجز').fill('تفضيل العنوان');
    await memoryPanel.getByLabel('المعلومة أو التفضيل').fill('استخدم صياغة واضحة وموجزة.');
    await memoryPanel.getByRole('button', { name: 'حفظ في النطاق' }).click();
    await expect(memoryPanel.getByRole('alert')).toContainText('تغيّرت ذاكرة المشروع. حدّثها قبل الحفظ.');
    await expect(memoryPanel.getByLabel('عنوان موجز')).toHaveValue('تفضيل العنوان');
    await expect(memoryPanel.getByLabel('المعلومة أو التفضيل')).toHaveValue('استخدم صياغة واضحة وموجزة.');

    await memoryPanel.getByRole('button', { name: 'حفظ في النطاق' }).click();
    await expect(memory.getByText('تفضيل العنوان', { exact: true })).toBeVisible();
    await expect(memory.getByText('استخدم صياغة واضحة وموجزة.')).toBeVisible();
    await expect(memory.getByText('ملاحظة من محرر آخر', { exact: true })).toBeVisible();
    const localItem = memory.locator('li').filter({ hasText: 'تفضيل العنوان' });
    await localItem.getByRole('button', { name: 'إيقاف', exact: true }).click();
    await expect(localItem.getByText('متوقفة')).toBeVisible();
    const [one, two] = await page.evaluate(() => [1, 2].map(value => value.toLocaleString('ar')));
    await expect(memory.getByText(`البنود المفعّلة ${one} من ${two}`, { exact: true })).toBeVisible();

    readOnly = true;
    await memoryPanel.getByRole('button', { name: 'تحديث', exact: true }).click();
    await expect(memoryPanel.getByText('قراءة فقط', { exact: true })).toBeVisible();
    await expect(memoryPanel.getByRole('button', { name: 'تعديل' })).toHaveCount(0);
    await expect(memoryPanel.getByRole('button', { name: 'حذف' })).toHaveCount(0);
    await expect(memoryPanel.getByRole('button', { name: 'حفظ في النطاق' })).toHaveCount(0);

    await page.route(/\/api\/v1\/ai-workspace\/generation(?:\?.*)?$/, route => route.fulfill({ json: { data: {
      enabled: true, allowedModels: ['fixture-local'], defaultModel: 'fixture-local', requestKey: 'fixture-project-memory-request',
    } } }));
    await page.route(/\/api\/v1\/ai-workspace\/threads\/[^/]+\/generate\?project=/, async route => {
      generationRequests.push(route.request().postDataJSON() as { text: string; useProjectMemory: boolean; model: string });
      const frames = [
        { type: 'accepted', id: 'fixture-project-memory-turn', createdAt: Date.now(), model: 'fixture-local' },
        { type: 'delta', text: 'رد اصطناعي محلي.' },
        { type: 'complete' },
      ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('');
      await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' }, body: frames });
    });
    await projects.getByRole('button', { name: 'فتح محادثات المشروع', exact: true }).click();
    const projectDock = page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]').first();
    await projectDock.getByRole('button', { name: 'إنشاء محادثة جديدة' }).click();
    await projectDock.getByRole('button', { name: 'خيارات المحادثة' }).click();
    const projectMemoryChoice = projectDock.getByRole('checkbox', { name: /استخدام ذاكرة هذا المشروع/ });
    await expect(projectMemoryChoice).toBeVisible();
    await expect(projectMemoryChoice).not.toBeChecked();
    await projectMemoryChoice.check();
    await projectDock.getByLabel('اكتب رسالتك').fill('لخّص حقائق المشروع المختارة.');
    await projectDock.getByRole('button', { name: 'إرسال', exact: true }).click();
    await expect(projectDock.getByText('رد اصطناعي محلي.')).toBeVisible();
    expect(generationRequests).toHaveLength(1);
    expect(generationRequests[0]).toMatchObject({ text: 'لخّص حقائق المشروع المختارة.', model: 'fixture-local', useProjectMemory: true });
    expect(account.errors).toEqual([]);
  } finally {
    if (moduleChanged) {
      try {
        const current = await settings();
        await page.request.post('/api/v1/data/sync', {
          headers, timeout: 8_000,
          data: { ops: [{ c: 'settings', id: current.id, baseV: current.v, op: 'upsert', d: { ...current.d, moduleAccess: original.d.moduleAccess } }] },
        });
      } catch { /* The isolated fixture is discarded when its server exits. */ }
    }
    await account.close();
  }
});

test('creates a permanent programme from an episode and binds only that programme to a separate episode project', async ({ browser }) => {
  const account = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const { page } = account;
  const headers = { 'X-NRCS-Client': 'web' };
  const settings = async () => (await (await page.request.get('/api/v1/data')).json()).collections.settings[0];
  const original = await settings();
  const changeModules = async (row: typeof original, moduleAccess: typeof original.d.moduleAccess) => {
    const changed = await page.request.post('/api/v1/data/sync', {
      headers, data: { ops: [{ c: 'settings', id: row.id, baseV: row.v, op: 'upsert', d: { ...row.d, moduleAccess } }] },
    });
    expect(changed.ok(), await changed.text()).toBe(true);
  };
  try {
    await changeModules(original, { ...original.d.moduleAccess, aiWorkspace: { mode: 'everyone' }, programmeAi: { mode: 'everyone' } });
    await page.goto('/episodes/ep-101');
    await page.getByRole('button', { name: /^فتح مساحة الذكاء الاصطناعي/ }).click();
    const dock = page.locator('.aiw-dock[aria-label="مساحة مساعد مدار"]');
    await dock.getByRole('button', { name: 'المشاريع', exact: true }).click();
    const projects = dock.getByRole('region', { name: 'مشاريع مساحة الذكاء الاصطناعي' });
    const create = async (name: string) => {
      await projects.getByLabel('اسم المشروع').fill(name);
      const response = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/ai-workspace/projects');
      await projects.getByRole('button', { name: 'إنشاء مشروع', exact: true }).click();
      const result = await response;
      expect(result.status(), await result.text()).toBe(201);
      return (await result.json()).data;
    };
    const binding = projects.getByRole('combobox', { name: 'ربط المشروع' });
    await expect(binding).toHaveValue('episode');
    await binding.selectOption('programme');
    const parent = await create('ذاكرة البرنامج الدائمة');
    expect(parent.programId).toBe('prg-1');
    expect(parent.episodeId).toBeUndefined();
    await expect(binding).toHaveValue('episode');
    await projects.getByRole('combobox', { name: /مشروع البرنامج المرتبط/ }).selectOption({ label: parent.title });
    const episode = await create('إعداد الحلقة الحالية');
    expect(episode).toMatchObject({ programId: 'prg-1', episodeId: 'ep-101', parentProjectId: parent.id });
    await expect(projects.getByRole('region', { name: 'ذاكرة المشروع' }).getByText(/ذاكرة البرنامج الدائمة/)).toBeVisible();
    const list = projects.getByRole('region', { name: 'قائمة المشاريع' });
    const children = list.getByRole('list', { name: 'حلقات ' + parent.title });
    const episodeButton = children.getByRole('button', { name: 'فتح ' + episode.title, exact: true });
    await expect(episodeButton).toBeVisible();
    const search = list.getByRole('searchbox');
    await search.fill('الحلقة الحالية');
    await expect(list.getByRole('button', { name: 'فتح ' + parent.title, exact: true })).toBeVisible();
    await expect(episodeButton).toBeVisible();
    const detail = projects.getByRole('region', { name: 'تفاصيل المشروع المحدد' });
    const source = detail.getByRole('region', { name: 'مصادر تعليمات الحلقة' });
    await expect(source).toContainText(parent.title);
    await detail.getByRole('combobox', { name: /مشروع البرنامج المرتبط/ }).selectOption('');
    await expect(source).toContainText('تغيير الارتباط لم يُحفظ');
    await expect(episodeButton).toBeVisible();
    await detail.getByRole('button', { name: 'حفظ بيانات المشروع' }).click();
    await expect(source).toContainText('لم تُربط الحلقة بمشروع برنامج');
    await expect(children).toHaveCount(0);
    await expect(list.getByRole('button', { name: 'فتح ' + episode.title, exact: true })).toBeVisible();
    await expect(list.getByRole('button', { name: 'فتح ' + parent.title, exact: true })).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await search.fill('');
    await expect(list.getByRole('button', { name: 'فتح ' + parent.title, exact: true })).toBeVisible();
    expect(await list.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    expect(account.errors).toEqual([]);
  } finally {
    try { await changeModules(await settings(), original.d.moduleAccess); }
    finally { await account.close(); }
  }
});
