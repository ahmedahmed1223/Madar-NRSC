import fs from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import { openNav, openSettingsSection, signIn } from './helpers';

const axeSource = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const HEADERS = { 'X-NRCS-Client': 'web' };

async function setTheme(page: Page, mode: 'light' | 'dark') {
  if ((page.viewportSize()?.width ?? 640) < 640) await page.locator('#workspace-account-button').click();
  const appearance = page.getByRole('button', { name: /^المظهر/ });
  await appearance.click();
  const menu = page.getByRole('menu', { name: 'المظهر' });
  await menu.getByRole('menuitemradio', { name: mode === 'dark' ? /ليلي/ : /نهاري/ }).click();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
    .toBe(mode === 'dark');
}

async function runAxeAndOverflowCheck(page: Page, contextLabel: string, targetSelector = '#app-main') {
  await page.waitForTimeout(250);
  const hasAxe = await page.evaluate(() => Boolean((window as unknown as { axe?: unknown }).axe));
  if (!hasAxe) {
    await page.addScriptTag({ content: axeSource });
  }
  const violations = await page.evaluate(async (sel) => {
    const axe = (window as unknown as { axe: { run: (ctx: Element | Document, opts: object) => Promise<{ violations: Array<{ id: string; nodes: Array<{ target: string[] }> }> }> } }).axe;
    const root = document.querySelector(sel) || document;
    const result = await axe.run(root, {
      runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
    });
    return result.violations.map(
      (item) => `${item.id}: ${item.nodes.map((node) => node.target.join(' ')).join(' | ')}`,
    );
  }, targetSelector);
  expect(violations, `WCAG 2.2 AA violations on ${contextLabel}`).toEqual([]);

  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    overflow.scrollWidth,
    `Horizontal overflow on ${contextLabel} (scrollWidth=${overflow.scrollWidth}, innerWidth=${overflow.innerWidth})`,
  ).toBeLessThanOrEqual(overflow.innerWidth + 1);
}

test('standalone WORK_EXECUTOR completes news-linked task with gates, work/upload, comments, and operations card with broadcast modules disabled', async ({ browser }) => {
  test.setTimeout(120_000);
  const admin = await signIn(browser, 'admin@akhbar.tv');
  try {
    // 1. Admin enables completion gates via TaskWorkflowSettings UI
    await openNav(admin.page, 'الإعدادات');
    await openSettingsSection(admin.page, 'قوائم الإنتاج');
    const panel = admin.page.getByRole('region', { name: 'سير عمل المهام والتكليفات' });
    await expect(panel).toBeVisible();
    await panel.getByRole('checkbox', { name: 'اشتراط المراجعة قبل إكمال المهمة' }).setChecked(true);
    await panel.getByRole('checkbox', { name: 'اشتراط إكمال قائمة التحقق قبل التسليم' }).setChecked(true);
    await panel.getByRole('checkbox', { name: 'اشتراط مخرج أو ملاحظة تسليم' }).setChecked(true);
    const saveRules = panel.getByRole('button', { name: 'حفظ قواعد سير العمل' });
    if (await saveRules.isEnabled()) {
      await saveRules.click();
      await expect(panel.getByRole('status')).toHaveText('حُفظت قواعد سير العمل');
    }

    // 2. Admin seeds custom task category, template, WORK_EXECUTOR role, news-linked task, operations card,
    //    assigns WORK_EXECUTOR to usr-6 (reporter@akhbar.tv), and disables news/programmes/bulletins/media modules.
    const bootstrapRes = await admin.page.request.get('/api/v1/data');
    expect(bootstrapRes.ok()).toBe(true);
    const bootstrap = await bootstrapRes.json();
    const settingsRow = bootstrap.collections.settings?.[0];
    const currentSettings = settingsRow?.d || {};
    const existingNews = bootstrap.collections.news?.[0]?.d;
    const reporterRow = bootstrap.collections.users.find((u: { id: string }) => u.id === 'usr-6');
    expect(reporterRow, 'seeded reporter account usr-6 must exist').toBeTruthy();

    const customCategory = {
      id: 'cat-ops-qa',
      name: 'عمليات ميدانية',
      color: 'emerald',
      weight: 2,
    };
    const customTemplate = {
      id: 'tpl-ops-qa',
      name: 'قالب تجهيز ميداني',
      title: 'تجهيز ملف تسليم تشغيلي',
      description: 'تحقق من البنود وارفع ملف التسليم النهائي.',
      categoryId: customCategory.id,
      priority: 'HIGH',
      dueOffsetHours: 12,
      checklist: ['مراجعة البيانات التشغيلية', 'التأكد من جودة المخرج النهائي'],
    };

    const workExecutorRole = {
      id: 'role-work-executor-e2e',
      roleCode: 'WORK_EXECUTOR',
      nameAr: 'منفّذ مهام وتكليفات — مقيّد بعمله',
      nameEn: 'Work Executor',
      description: 'استلام وإنجاز المهام والتكليفات المسندة إليه مباشرة',
      color: '#059669',
      badgeBg: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      badgeText: 'منفّذ مهام وتكليفات — مقيّد بعمله',
      isSystemRole: false,
      permissions: ['work.assigned_only', 'tasks.view', 'cards.view', 'cards.work', 'requests.create', 'handover.view'],
      screens: ['cards', 'requests', 'tasks'],
    };

    const taskId = 'task-standalone-e2e-1';
    const taskTitle = 'تسليم تقرير تشغيلي مرتبط بخبر محجوب';
    const newsTitle = existingNews?.title || 'خبر رئيسي مرتبط بالسياق';
    const newsId = existingNews?.id || 'news-context-e2e';
    const linkedTask = {
      id: taskId,
      title: taskTitle,
      description: 'أكمل بنود قائمة التحقق وارفع ملف التسليم ثم أرسل للمراجعة.',
      status: 'TODO',
      priority: 'HIGH',
      assigneeId: 'usr-6',
      assigneeName: reporterRow.d.fullName,
      creatorId: 'usr-1',
      creatorName: 'مدير النظام',
      dueDate: new Date(Date.now() + 6 * 3_600_000).toISOString(),
      categoryId: customCategory.id,
      relatedEntityType: 'NEWS',
      relatedEntityId: newsId,
      relatedEntityTitle: newsTitle,
      contextSnapshot: {
        kind: 'NEWS',
        title: newsTitle,
        subtitle: 'سياق إخباري للقراءة فقط',
        excerpt: 'ملخص آمن للخبر يظهر للمنفذ دون الحاجة لصلاحية وحدة الأخبار.',
      },
      checklist: [
        { id: 'chk-1', text: 'مراجعة البيانات التشغيلية', done: false },
        { id: 'chk-2', text: 'التأكد من جودة المخرج النهائي', done: false },
      ],
    };

    const cardId = 'card-ops-standalone-e2e-1';
    const cardTitle = 'تكليف تشغيلي مستقل لتنسيق الميدان';
    const opsCard = {
      id: cardId,
      title: cardTitle,
      kind: 'OPERATIONS',
      priority: 'URGENT',
      status: 'OPEN',
      ownerId: 'usr-1',
      dueAt: new Date(Date.now() + 8 * 3_600_000).toISOString(),
      steps: [
        {
          id: 'step-ops-1',
          title: 'تنفيذ الخطوة التشغيلية الأولى',
          type: 'ops_execute',
          status: 'TODO',
          complexity: 1,
          assigneeId: 'usr-6',
        },
      ],
    };

    const setupSync = await admin.page.request.post('/api/v1/data/sync', {
      headers: HEADERS,
      data: {
        ops: [
          { c: 'roles', id: workExecutorRole.id, op: 'upsert', d: workExecutorRole },
          {
            c: 'users',
            id: 'usr-6',
            op: 'upsert',
            baseV: reporterRow.v,
            d: {
              ...reporterRow.d,
              role: 'VIEWER',
              customRoleId: workExecutorRole.id,
              customPermissions: [],
            },
          },
          { c: 'tasks', id: taskId, op: 'upsert', d: linkedTask },
          { c: 'productionCards', id: cardId, op: 'upsert', d: opsCard },
          {
            c: 'settings',
            id: 'singleton',
            op: 'upsert',
            baseV: settingsRow?.v,
            d: {
              ...currentSettings,
              taskCategories: [...(currentSettings.taskCategories || []), customCategory],
              taskTemplates: [...(currentSettings.taskTemplates || []), customTemplate],
              moduleAccess: {
                ...(currentSettings.moduleAccess || {}),
                news: { mode: 'disabled' },
                programmes: { mode: 'disabled' },
                bulletins: { mode: 'disabled' },
                media: { mode: 'disabled' },
              },
            },
          },
        ],
      },
    });
    expect(setupSync.ok()).toBe(true);
    const setupBody = await setupSync.json();
    expect(
      setupBody.results.every((r: { ok: boolean }) => r.ok),
      `Setup sync failed: ${JSON.stringify(setupBody.results)}`,
    ).toBe(true);

    // 3. Sign in as the restricted WORK_EXECUTOR (reporter@akhbar.tv)
    const executor = await signIn(browser, 'reporter@akhbar.tv');
    try {
      // Verify sidebar shows ONLY work screens and hides disabled broadcast modules
      const nav = executor.page.locator('aside nav');
      await expect(nav).toContainText('المهام');
      await expect(nav).toContainText('التكليفات');
      await expect(nav).not.toContainText('الأخبار');
      await expect(nav).not.toContainText('البرامج');
      await expect(nav).not.toContainText('النشرات');
      await expect(nav).not.toContainText('مكتبة الوسائط');

      // Verify Work-First Dashboard operational metrics & CTA
      await expect(executor.page.getByText('مهام مفتوحة')).toBeVisible();
      await expect(executor.page.getByText('تكليفات جارية')).toBeVisible();
      await expect(executor.page.getByText('أُنجز اليوم')).toBeVisible();
      await expect(executor.page.getByRole('button', { name: 'متابعة مهامي المفتوحة' })).toBeVisible();

      // Open Tasks view and click the assigned task to open TaskDetailDrawer
      await executor.page.getByRole('button', { name: 'متابعة مهامي المفتوحة' }).click();
      await expect(executor.page).toHaveURL(url => url.pathname === '/tasks' && url.searchParams.get('queue') === 'mine');
      await expect(executor.page.getByRole('group', { name: 'نطاق قائمة المهام' })).toBeVisible();
      await executor.page.getByRole('button', { name: 'التفاصيل والتسليم: ' + taskTitle, exact: true }).click({ timeout: 10_000 });

      const drawer = executor.page.getByTestId('task-detail-drawer');
      await expect(drawer).toBeVisible();

      // Verify safe read-only contextSnapshot badge with NO clickable dead link
      const contextBadge = drawer.getByTestId('work-context-badge');
      await expect(contextBadge).toBeVisible();
      await expect(contextBadge).toContainText(newsTitle);
      await expect(drawer.getByRole('button', { name: 'فتح المصدر' })).toHaveCount(0);

      // Start execution -> IN_PROGRESS
      await drawer.getByRole('button', { name: 'بدء التنفيذ الآن' }).click();
      await expect(drawer.getByRole('button', { name: 'إرسال للمراجعة' })).toBeVisible();

      // Attempt to submit for review BEFORE finishing checklist & deliverable -> gate blocks it
      await expect(drawer.getByTestId('task-completion-gates')).toBeVisible();
      await drawer.getByRole('button', { name: 'إرسال للمراجعة' }).click();
      await expect(drawer.getByRole('alert')).toContainText('قائمة التحقق');

      // Check off both checklist items (controlled async checkboxes update after sync)
      const chk1 = drawer.getByRole('checkbox', { name: 'مراجعة البيانات التشغيلية' });
      await chk1.click();
      await expect(chk1).toBeChecked();
      const chk2 = drawer.getByRole('checkbox', { name: 'التأكد من جودة المخرج النهائي' });
      await chk2.click();
      await expect(chk2).toBeChecked();

      // Upload a deliverable file via /api/v1/work/upload (must succeed even with media module disabled!)
      // Use the visible control so Playwright waits for checklist saves.
      const [fileChooser] = await Promise.all([
        executor.page.waitForEvent('filechooser', { timeout: 15_000 }),
        drawer.getByRole('button', { name: 'رفع ملف تسليم', exact: true }).and(drawer.locator('button')).click(),
      ]);
      const uploadResponsePromise = executor.page.waitForResponse(
        (res) => res.url().includes('/api/v1/work/upload') && res.request().method() === 'POST',
        { timeout: 15_000 },
      );
      await fileChooser.setFiles({
        name: 'deliverable-report.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Final operational deliverable content', 'utf8'),
      });
      const uploadResponse = await uploadResponsePromise;
      expect(uploadResponse.status()).toBe(201);
      await expect(drawer.getByText('deliverable-report.txt')).toBeVisible();

      // Enter & save deliveryNote
      await drawer.locator('#drawer-delivery-note').fill('تم تنفيذ جميع البنود وإرفاق التقرير النهائي للمراجعة.');
      await drawer.getByRole('button', { name: 'حفظ ملاحظة التسليم' }).click();
      await expect(drawer.getByRole('button', { name: 'حفظ ملاحظة التسليم' })).toBeDisabled();

      // Post a comment in CommentThread
      await drawer.getByLabel('تعليق جديد').fill('التقرير جاهز للمراجعة النهائية.');
      await drawer.getByRole('button', { name: 'إرسال', exact: true }).click();
      await expect(drawer.getByText('التقرير جاهز للمراجعة النهائية.')).toBeVisible();

      // Completion gates are now satisfied -> submit for review
      await expect(drawer.getByTestId('task-completion-gates')).toHaveCount(0);
      await drawer.getByRole('button', { name: 'إرسال للمراجعة' }).click();
      await expect(drawer.getByText('قيد المراجعة').first()).toBeVisible();

      // Close drawer and progress the operations-track assignment card
      await drawer.getByRole('button', { name: 'إغلاق تفاصيل المهمة' }).click();
      await expect(drawer).toHaveCount(0);

      await executor.page.goto(`/cards/${cardId}`);
      await expect(executor.page.getByRole('heading', { name: cardTitle, exact: true })).toBeVisible();
      await executor.page.getByRole('button', { name: 'بدء العمل', exact: true }).click();
      await expect(executor.page.getByRole('status').filter({ hasText: 'بدأ العمل على المهمة' })).toBeVisible();
      await executor.page.getByRole('button', { name: 'تم الإنجاز', exact: true }).click();
      const finishDialog = executor.page.getByRole('dialog').or(executor.page.locator('form').filter({ hasText: 'تم الإنجاز' })).first();
      if (await finishDialog.isVisible().catch(() => false)) {
        const confirmBtn = finishDialog.getByRole('button', { name: /تأكيد|حفظ|تسجيل|تم الإنجاز/ }).first();
        if (await confirmBtn.isVisible().catch(() => false)) {
          await confirmBtn.click();
        }
      }

      const verifyData = await (await executor.page.request.get('/api/v1/data')).json();
      const savedTask = verifyData.collections.tasks.find((r: { id: string }) => r.id === taskId)?.d;
      expect(savedTask?.status).toBe('IN_REVIEW');
      expect(savedTask?.deliverables?.length).toBeGreaterThanOrEqual(1);
      expect(savedTask?.deliveryNote).toContain('التقرير النهائي');

      expect(executor.errors).toEqual([]);
    } finally {
      await executor.close();
    }
    expect(admin.errors).toEqual([]);
  } finally {
    await admin.close();
  }
});

test('TasksView (UNIFIED/KANBAN/TIMELINE), TaskDetailDrawer, and TaskWorkflowSettings pass WCAG 2.2 AA and overflow checks in light, dark, and 390x844 mobile viewports', async ({ browser }) => {
  test.setTimeout(180_000);
  const { page, errors, close } = await signIn(browser, 'admin@akhbar.tv', {
    bypassCSP: true,
    viewport: { width: 1440, height: 900 },
  });
  try {
    // Ensure at least one rich task exists so Kanban, Timeline, Unified, and Drawer render full UI
    const taskId = 'task-a11y-e2e-1';
    const taskTitle = 'مهمة فحص إمكانية الوصول والاستجابة';
    const syncRes = await page.request.post('/api/v1/data/sync', {
      headers: HEADERS,
      data: {
        ops: [
          {
            c: 'tasks',
            id: taskId,
            op: 'upsert',
            d: {
              id: taskId,
              title: taskTitle,
              description: 'مهمة اختبار للتحقق من تباين الألوان وسهولة الوصول في الوضعين النهاري والليلي.',
              status: 'IN_PROGRESS',
              priority: 'HIGH',
              assigneeId: 'usr-1',
              assigneeName: 'مدير النظام',
              creatorId: 'usr-1',
              creatorName: 'مدير النظام',
              dueDate: new Date(Date.now() + 3 * 3_600_000).toISOString(),
              checklist: [
                { id: 'a11y-chk-1', text: 'التحقق من تباين النص', done: true },
                { id: 'a11y-chk-2', text: 'التحقق من العرض على الجوال', done: false },
              ],
            },
          },
        ],
      },
    });
    expect(syncRes.ok()).toBe(true);

    const viewports: Array<{ name: string; width: number; height: number; themes: Array<'light' | 'dark'> }> = [
      { name: 'desktop', width: 1440, height: 900, themes: ['light', 'dark'] },
      { name: 'mobile-390x844', width: 390, height: 844, themes: ['light', 'dark'] },
    ];

    for (const vp of viewports) {
      const ctx = await signIn(browser, 'admin@akhbar.tv', {
        bypassCSP: true,
        viewport: { width: vp.width, height: vp.height },
      });
      try {
        for (const theme of vp.themes) {
          await ctx.page.goto('/tasks');
          await expect(ctx.page.locator('#app-main')).toBeVisible();
          await setTheme(ctx.page, theme);

          // Scan KANBAN, TIMELINE, UNIFIED tabs
          for (const tabLabel of ['لوحة', 'الجدول الزمني', 'عملي الموحّد'] as const) {
            await ctx.page.getByRole('button', { name: tabLabel, exact: true }).click();
            await runAxeAndOverflowCheck(ctx.page, `${vp.name}/${theme}/TasksView:${tabLabel}`);
          }

          // Open TaskDetailDrawer and scan it
          await ctx.page.getByRole('button', { name: 'لوحة', exact: true }).click();
          const card = ctx.page.locator('[data-task-id="' + taskId + '"]');
          await card.getByRole('button', { name: taskTitle, exact: true }).click();
          const drawer = ctx.page.getByTestId('task-detail-drawer');
          await expect(drawer).toBeVisible();
          await runAxeAndOverflowCheck(ctx.page, `${vp.name}/${theme}/TaskDetailDrawer`, '[data-testid="task-detail-drawer"]');
          await drawer.getByRole('button', { name: 'إغلاق تفاصيل المهمة' }).click();
          await expect(drawer).toHaveCount(0);

          // Scan TaskWorkflowSettings in Settings -> قوائم الإنتاج
          await ctx.page.goto('/settings');
          await openSettingsSection(ctx.page, 'قوائم الإنتاج');
          await expect(ctx.page.getByRole('region', { name: 'سير عمل المهام والتكليفات' })).toBeVisible();
          await runAxeAndOverflowCheck(ctx.page, `${vp.name}/${theme}/TaskWorkflowSettings`);
        }
        expect(ctx.errors).toEqual([]);
      } finally {
        await ctx.close();
      }
    }

    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});
