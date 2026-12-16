import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const headers = { 'X-NRCS-Client': 'web' };
const newsId = 'ais01-news-gaza';
const episodeId = 'ais01-gaza-episode';
const wireId = 'wire-manual-ais01';
const sourceTitle = 'مادة مسجلة عن ظروف الميدان';
const newsTitle = 'تحرير تقرير ميداني عن الأمطار';
const episodeTitle = 'إعداد حلقة شبكة المراسلين';

async function openWorkspaceAddress(page: Page, path: string) {
  // Use the address handler without tearing down the document while offline preparation is running.
  await page.evaluate(address => {
    history.pushState({}, '', address);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

test('editors and producers have independent preparation screens and can resume a selected record', async ({ browser }, info) => {
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const accounts = [admin];
  try {
    const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
    const userByEmail = (email: string) => collections.users.find((row: { d: { email: string } }) => row.d.email === email);
    const { user: adminActor } = await (await admin.page.request.get('/api/v1/auth/me')).json();
    const editorRow = userByEmail('editor@akhbar.tv');
    const producerRow = userByEmail('producer@akhbar.tv');
    const previousEpisode = collections.episodes[0].d;
    const now = new Date().toISOString();
    const settingsRow = collections.settings[0];
    const apply = async (ops: object[]) => {
      const response = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops } });
      expect(response.ok(), await response.text()).toBe(true);
      for (const result of (await response.json()).results) expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    };
    await apply([
      { c: 'settings', id: settingsRow.id, baseV: settingsRow.v, op: 'upsert', d: { ...settingsRow.d, stations: [
        { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
      ] } },
      { c: 'users', id: editorRow.id, op: 'upsert', baseV: editorRow.v,
        d: { ...editorRow.d, stationId: 'gaza', customPermissions: ['!episodes.view', '!episodes.edit', '!episodes.create', '!programs.view', '!rundown.view'] } },
      { c: 'users', id: producerRow.id, op: 'upsert', baseV: producerRow.v,
        d: { ...producerRow.d, stationId: 'beirut', customPermissions: ['episodes.view', 'episodes.edit', '!news.view'] } },
    ]);
    await apply([{ c: 'wires', id: wireId, op: 'upsert', d: {
      id: wireId, sourceId: 'manual', sourceName: 'رصد ميداني تجريبي', manual: true, title: sourceTitle,
      summary: 'تفاصيل الرصد من بيانات الاختبار.', publishedAt: now, fetchedAt: now, categories: [],
      createdById: adminActor.id, createdByName: adminActor.fullName,
    } }]);
    await apply([
      { c: 'news', id: newsId, op: 'upsert', d: {
        id: newsId, slug: newsId, title: newsTitle, authorId: editorRow.id, stationId: 'gaza', wireId, sourceId: 'manual',
        status: 'DRAFT', summary: 'ملخّص خبر محفوظ للمراجعة.', content: 'نص الخبر المحفوظ في الاختبار.',
        priority: 'NORMAL', workflowLogs: [], createdAt: now, updatedAt: now,
      } },
      { c: 'news', id: 'ais01-other-station', op: 'upsert', d: {
        id: 'ais01-other-station', slug: 'ais01-other-station', title: 'تحضير خبر حصري لمحطة بيروت',
        authorId: editorRow.id, stationId: 'beirut', status: 'DRAFT', summary: 'خبر من محطة أخرى.',
        content: 'مادة تجريبية من محطة أخرى.', priority: 'NORMAL', workflowLogs: [], createdAt: now, updatedAt: now,
      } },
      { c: 'episodes', id: episodeId, op: 'upsert', d: {
        ...previousEpisode, id: episodeId, status: 'PLANNING', title: episodeTitle, producerId: producerRow.id, stationId: 'beirut',
        description: 'موجز حلقة عن تجارب العمل الميداني.', questions: [], guests: [], rundown: [],
      } },
    ]);

    const editor = await signIn(browser, 'editor@akhbar.tv', { viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    accounts.push(editor);
    await openWorkspaceAddress(editor.page, '/programmes-preparation');
    await expect(editor.page.getByRole('heading', { name: 'هذه الصفحة ليست ضمن صفحات دورك' })).toBeVisible();
    await openWorkspaceAddress(editor.page, '/news');
    await editor.page.getByRole('button', { name: 'الإعداد الذكي للأخبار' }).click();
    await expect(editor.page).toHaveURL(/\/news-preparation$/);
    await expect(editor.page.getByRole('heading', { name: 'قائمة العمل' })).toBeVisible();
    await expect(editor.page.getByRole('heading', { name: 'من أين تبدأ التغطية؟' })).toBeVisible();
    await editor.page.getByRole('button', { name: 'ابدأ من مادة واردة' }).click();
    await expect(editor.page.getByRole('heading', { name: 'المصادر والسياق' })).toBeFocused();
    await editor.page.getByRole('button', { name: 'راجع فكرة متابعة ' + sourceTitle }).click();
    const idea = editor.page.getByRole('dialog', { name: 'فكرة متابعة' });
    await expect(idea.getByRole('heading', { name: 'متابعة: ' + sourceTitle })).toBeVisible();
    await editor.page.keyboard.press('Escape');
    await editor.page.getByRole('button', { name: 'العمل المتاح لي' }).click();
    await expect(editor.page.getByRole('button', { name: /خبر حصري لمحطة بيروت/ })).toHaveCount(0);
    await editor.page.getByRole('searchbox', { name: 'ابحث في الأخبار' }).fill('الامطار');
    await editor.page.getByRole('button', { name: new RegExp(newsTitle) }).press('Enter');
    await expect(editor.page.getByRole('heading', { exact: true, name: newsTitle })).toBeVisible();
    await expect(editor.page.getByRole('link', { name: 'فتح محرر الخبر' })).toHaveAttribute('href', '/news/' + newsId);
    await editor.page.getByRole('button', { name: 'مراجعة النص' }).click();
    await expect(editor.page.getByRole('dialog', { name: 'المساعد التحريري الذكي لغرفة الأخبار' })).toBeVisible();
    await editor.page.keyboard.press('Escape');
    await editor.page.reload();
    await expect(editor.page.getByRole('heading', { exact: true, name: newsTitle })).toBeVisible();
    const searchNews = editor.page.getByRole('searchbox', { name: 'ابحث في الأخبار' });
    await searchNews.fill('exclude-preparation-target');
    await expect(editor.page.getByRole('button', { name: 'مراجعة النص' })).toHaveCount(0);
    await searchNews.fill('الامطار');
    await expect(editor.page.getByRole('button', { name: new RegExp(newsTitle) })).toHaveAttribute('aria-pressed', 'false');
    await expect(editor.page.getByRole('button', { name: 'مراجعة النص' })).toHaveCount(0);
    await editor.page.getByRole('button', { name: new RegExp(newsTitle) }).click();

    const evidenceRequests: Record<string, unknown>[] = [];
    await editor.page.route(/\/api\/v1\/studio\/evidence\?/, async route => {
      const response = await route.fetch();
      const { data } = await response.json();
      await route.fulfill({ response, json: { data: { ...data, total: 2, items: [
        { id: 'published-test', kind: 'news', title: 'خبر منشور تجريبي', excerpt: 'فقرة من الخبر المنشور', version: 3,
          href: '/news/published-test', publishedExcerpt: { title: 'خبر منشور تجريبي', text: 'فقرة من الخبر المنشور' } },
        { id: 'internal-test', kind: 'story', title: 'تغطية داخلية تجريبية', version: 5, href: '/stories/internal-test' },
      ] } } });
    });
    await editor.page.route(/\/api\/v1\/ai\/status(?:\?.*)?$/, route => route.fulfill({ json: {
      defaultProvider: 'openai', providers: [{ id: 'openai', model: 'qa-openai' }],
    } }));
    await editor.page.route('**/api/v1/ai/copilot', route => {
      const input = route.request().postDataJSON();
      evidenceRequests.push(input);
      return route.fulfill({ json: { data: { type: input.mode, suggestions: [] } } });
    });
    await editor.page.getByRole('button', { name: 'البحث التحريري', exact: true }).click();
    const evidencePanel = editor.page.getByRole('region', { name: 'البحث في الأدلة' });
    await evidencePanel.getByLabel('ابحث في الأدلة').fill('مواد اختبار');
    await evidencePanel.getByRole('button', { name: 'بحث', exact: true }).click();
    await evidencePanel.getByRole('checkbox', { name: 'اختيار خبر مدار: خبر منشور تجريبي' }).check();
    await evidencePanel.getByRole('checkbox', { name: 'اختيار تغطية: تغطية داخلية تجريبية' }).check();
    await editor.page.getByRole('button', { name: 'تحدث مع المساعد' }).click();
    const editorConversation = editor.page.getByRole('region', { name: 'المحادثة مع المساعد' });
    const consent = editorConversation.getByRole('checkbox', { name: 'أوافق على إرسال هذه المقتطفات للمزوّد في هذا الطلب' });
    const prompt = editorConversation.getByRole('textbox', { name: 'طلبك للمساعد' });
    const send = editorConversation.getByRole('button', { name: 'إرسال', exact: true });
    await expect(editorConversation.getByText('فقرة من الخبر المنشور')).toBeVisible();
    await expect(consent).not.toBeChecked();
    await prompt.fill('أفكار اصطناعية قبل الموافقة');
    await send.click();
    await expect(editorConversation.getByRole('log').getByText('أفكار اصطناعية قبل الموافقة')).toBeVisible();
    expect(evidenceRequests[0].publishedEvidence).toBeUndefined();
    await prompt.fill('أفكار اصطناعية بعد الموافقة');
    await consent.check();
    await send.click();
    await expect(editorConversation.getByRole('log').getByText('أفكار اصطناعية بعد الموافقة')).toBeVisible();
    expect(evidenceRequests[1].publishedEvidence).toEqual({
      confirmed: true, references: [{ kind: 'news', id: 'published-test', version: 3 }],
    });
    expect(JSON.stringify(evidenceRequests[1])).not.toContain('تغطية داخلية تجريبية');
    await expect(consent).not.toBeChecked();
    const blockedProgrammes = await editor.page.request.post('/api/v1/ai/copilot', { headers, data: {
      workspace: 'programmes', mode: 'IDEAS', provider: 'openai', content: 'بيانات الاختبار فقط',
    } });
    expect(blockedProgrammes.status()).toBe(403);

    const producer = await signIn(browser, 'producer@akhbar.tv', { viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    accounts.push(producer);
    await openWorkspaceAddress(producer.page, '/news-preparation');
    await expect(producer.page.getByRole('heading', { name: 'هذه الصفحة ليست ضمن صفحات دورك' })).toBeVisible();
    await producer.page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await openWorkspaceAddress(producer.page, '/episodes');
    await producer.page.getByRole('button', { name: 'الإعداد الذكي للبرامج' }).click();
    await expect(producer.page).toHaveURL(/\/programmes-preparation$/);
    await expect(producer.page.getByRole('heading', { name: 'من أين تبدأ الحلقة؟' })).toBeVisible();
    await expect(producer.page.getByRole('button', { name: 'ساعدني في إيجاد فكرة حلقة' })).toBeVisible();
    if (process.env.MADAR_WORKSPACE_SCREENSHOTS === 'true') {
      await producer.page.locator('#app-main').screenshot({ path: info.outputPath('studio-first-start-390.png'), animations: 'disabled' });
    }
    await producer.page.getByRole('button', { name: /بدون رانداون/ }).click();
    await expect(producer.page.getByRole('button', { name: /بدون رانداون/ })).toHaveAttribute('aria-pressed', 'true');
    await producer.page.getByRole('searchbox', { name: 'ابحث في الحلقات' }).fill('شبكة المراسلين');
    await producer.page.getByRole('button', { name: new RegExp(episodeTitle) }).click();
    await expect(producer.page.getByRole('heading', { exact: true, name: episodeTitle })).toBeVisible();
    await expect(producer.page.getByRole('link', { name: 'فتح مساحة الحلقة' })).toHaveAttribute('href', '/episodes/' + episodeId);
    await expect(producer.page.getByRole('link', { name: 'نص المقدّم' })).toHaveAttribute('href', '/episodes/' + episodeId + '?stage=script');
    await producer.page.getByRole('button', { name: 'اقتراح أسئلة' }).click();
    await expect(producer.page.getByRole('dialog', { name: 'المساعد الذكي لإعداد الحلقة' })).toBeVisible();
    await expect(producer.page.getByRole('dialog').getByRole('button', { name: 'الصياغة التلفزيونية' })).toHaveCount(0);
    await producer.page.keyboard.press('Escape');
    const sections = producer.page.getByRole('navigation', { name: 'أجزاء مساحة الإعداد' });
    await sections.getByRole('button', { name: 'قائمة العمل' }).click();
    const searchEpisodes = producer.page.getByRole('searchbox', { name: 'ابحث في الحلقات' });
    await searchEpisodes.fill('exclude-preparation-target');
    await expect(producer.page.getByRole('button', { name: 'اقتراح أسئلة' })).toHaveCount(0);
    await searchEpisodes.fill('شبكة المراسلين');
    await expect(producer.page.getByRole('button', { name: new RegExp(episodeTitle) })).toHaveAttribute('aria-pressed', 'false');
    await producer.page.getByRole('button', { name: new RegExp(episodeTitle) }).click();
    await producer.page.getByRole('navigation', { name: 'أجزاء مساحة الإعداد' }).getByRole('button', { name: 'المصادر' }).click();
    await expect(producer.page.getByRole('heading', { name: 'مراجع الإعداد' })).toBeVisible();

    const blockedNews = await producer.page.request.post('/api/v1/ai/copilot', { headers, data: {
      workspace: 'newsroom', mode: 'IDEAS', provider: 'openai', content: 'بيانات الاختبار فقط',
    } });
    expect(blockedNews.status()).toBe(403);

    const requests: Record<string, unknown>[] = [];
    await producer.page.route(/\/api\/v1\/ai\/status(?:\?.*)?$/, route => route.fulfill({ json: {
      defaultProvider: 'openai', providers: [{ id: 'openai', model: 'qa-openai' }, { id: 'openrouter', model: 'fixture/general' }],
      featureProviders: { IDEAS: null, QUESTIONS: { provider: 'openrouter', model: 'fixture/programme-questions' } },
      featurePolicyRevision: 'test-programmes-revision',
    } }));
    await producer.page.route('**/api/v1/ai/copilot', route => {
      const input = route.request().postDataJSON();
      requests.push(input);
      return route.fulfill({ json: { data: { type: input.mode, suggestions: [
        { title: 'تنظيم العمل بين المراسلين', reason: 'اقتراح من بيانات الاختبار للمراجعة.' },
      ] } } });
    });
    const episodeBefore = (await (await admin.page.request.get('/api/v1/data')).json()).collections.episodes.find((row: { id: string }) => row.id === episodeId);
    await producer.page.getByRole('navigation', { name: 'أجزاء مساحة الإعداد' }).getByRole('button', { name: 'المساعد', exact: true }).click();
    const dialog = producer.page.getByRole('region', { name: 'المحادثة مع المساعد' });
    await expect(producer.page.getByRole('button', { name: 'العودة للمراجعة' })).toHaveCount(0);
    await expect(dialog.getByText('التوليد الخارجي لهذه الوظيفة غير متاح وفق إعدادات الخدمة.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'إرسال', exact: true })).toBeDisabled();
    await dialog.getByRole('button', { name: 'أسئلة المقابلة' }).click();
    await expect(dialog.getByText('fixture/programme-questions', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('combobox')).toHaveCount(0);
    await dialog.getByRole('textbox', { name: 'طلبك للمساعد' }).fill('ما الأسئلة المناسبة عن التنسيق الميداني؟');
    await dialog.getByRole('button', { name: 'إرسال', exact: true }).click();
    await expect(dialog.getByRole('log').getByText('تنظيم العمل بين المراسلين')).toBeVisible();
    expect(requests[0]).toMatchObject({ workspace: 'programmes', mode: 'QUESTIONS', provider: 'openrouter',
      featurePolicyRevision: 'test-programmes-revision', content: 'ما الأسئلة المناسبة عن التنسيق الميداني؟' });
    expect(JSON.stringify(requests[0])).not.toContain('موجز حلقة');
    await dialog.getByRole('button', { name: 'تابع هذا الرد' }).click();
    await dialog.getByRole('textbox', { name: 'طلبك للمساعد' }).fill('اقترح سؤال متابعة عن التحقق.');
    await dialog.getByRole('button', { name: 'إرسال', exact: true }).click();
    await expect(dialog.getByRole('log').getByText('تنظيم العمل بين المراسلين')).toHaveCount(2);
    expect(requests[1].content).toEqual(expect.stringContaining('تنظيم العمل بين المراسلين'));
    await dialog.getByRole('button', { name: 'حفظ فكرة تنظيم العمل بين المراسلين' }).last().click();
    const ideaForm = producer.page.getByRole('dialog', { name: 'حفظ فكرة' });
    await expect(ideaForm.getByLabel('عنوان الفكرة')).toHaveValue('تنظيم العمل بين المراسلين');
    await expect(ideaForm.getByLabel('الزاوية أو المحور')).toHaveValue('اقترح سؤال متابعة عن التحقق.');
    await ideaForm.getByRole('button', { name: 'حفظ الفكرة' }).click();
    const bank = producer.page.getByRole('region', { name: 'بنك الأفكار' });
    await expect(bank.getByText('حُفظت الفكرة في مساحتك الخاصة.')).toBeVisible();
    await bank.getByRole('button', { name: 'قبول', exact: true }).click();
    await bank.getByRole('button', { name: 'حوّل إلى مسودة حلقة' }).click();
    const episodeDraft = producer.page.getByRole('dialog', { name: 'إعداد مسودة حلقة' });
    await expect(episodeDraft.getByRole('button', { name: 'إنشاء المسودة' })).toBeDisabled();
    const programmeChoice = episodeDraft.getByRole('combobox', { name: 'البرنامج', exact: true });
    await expect(programmeChoice).toBeVisible();
    await programmeChoice.selectOption(previousEpisode.programId, { timeout: 8_000 });
    await episodeDraft.getByLabel('رقم الموسم').fill('2');
    await episodeDraft.getByLabel('رقم الحلقة').fill('301');
    await episodeDraft.getByRole('button', { name: 'إنشاء المسودة' }).click();
    const draftLink = bank.getByRole('link', { name: 'فتح مسودة الحلقة' });
    await expect(draftLink).toBeVisible();
    const draftId = (await draftLink.getAttribute('href'))?.split('/').at(-1);
    const savedDraft = (await (await admin.page.request.get('/api/v1/data')).json()).collections.episodes.find((row: { id: string }) => row.id === draftId);
    expect(savedDraft.d).toMatchObject({
      status: 'PLANNING', programId: previousEpisode.programId, seasonNumber: 2, episodeNumber: 301,
      broadcastDate: '', recordingDate: '', startTime: '', endTime: '', studioName: '',
    });
    await producer.page.getByRole('navigation', { name: 'أجزاء مساحة الإعداد' }).getByRole('button', { name: 'المساعد', exact: true }).click();
    await expect(dialog.getByRole('log').getByText('تنظيم العمل بين المراسلين')).toHaveCount(2);
    if (process.env.MADAR_WORKSPACE_SCREENSHOTS === 'true') {
      await dialog.screenshot({ path: info.outputPath('studio-conversation-390.png'), animations: 'disabled' });
    }
    const episodeAfter = (await (await admin.page.request.get('/api/v1/data')).json()).collections.episodes.find((row: { id: string }) => row.id === episodeId);
    expect(episodeAfter).toEqual(episodeBefore);
    await producer.page.getByRole('navigation', { name: 'أجزاء مساحة الإعداد' }).getByRole('button', { name: 'المراجعة', exact: true }).click();
    await expect(producer.page.getByRole('heading', { exact: true, name: episodeTitle })).toBeVisible();

    for (const [account, width] of [[editor, 1440], [producer, 390]] as const) {
      expect(await account.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(account.errors).toEqual([]);
      if (process.env.MADAR_WORKSPACE_SCREENSHOTS === 'true') {
        await account.page.locator('#app-main').screenshot({ path: info.outputPath('studio-' + width + '.png'), animations: 'disabled' });
      }
    }
    await openWorkspaceAddress(admin.page, '/news-preparation');
    await expect(admin.page.getByRole('heading', { name: 'الإعداد الذكي للأخبار' })).toBeVisible();
    await openWorkspaceAddress(admin.page, '/programmes-preparation');
    await expect(admin.page.getByRole('heading', { name: 'الإعداد الذكي للبرامج' })).toBeVisible();
    await admin.page.getByRole('button', { name: 'العمل المتاح لي', exact: true }).click();
    await admin.page.getByRole('searchbox', { name: 'ابحث في الحلقات' }).fill('شبكة المراسلين');
    await admin.page.getByRole('button', { name: new RegExp(episodeTitle) }).click();
    await admin.page.getByRole('button', { name: 'الإنتاج والترويج' }).click();
    const proposalTitle = 'استكمال بحث: ' + episodeTitle;
    await admin.page.getByRole('checkbox', { name: new RegExp(proposalTitle) }).check();
    await admin.page.getByRole('button', { name: /مراجعة 1 مسودة تكليف/ }).click();
    await admin.page.getByRole('button', { name: 'حفظ مسودات المراجعة' }).click();
    const saved = admin.page.getByRole('region', { name: 'مسودات الإنتاج المحفوظة' });
    await expect(saved.getByText(proposalTitle, { exact: true })).toBeVisible();
    await saved.getByRole('button', { name: 'فتح المسودة في معالج التكليف' }).click();
    await expect(admin.page.getByLabel('عنوان المهمة *')).toHaveValue(proposalTitle);
    const taskRows = (await (await admin.page.request.get('/api/v1/data')).json()).collections.tasks;
    expect(taskRows.some((row: { d: { title: string } }) => row.d.title === proposalTitle)).toBe(false);
    const freshSettings = (await (await admin.page.request.get('/api/v1/data')).json()).collections.settings[0];
    await apply([{ c: 'settings', id: freshSettings.id, baseV: freshSettings.v, op: 'upsert',
      d: { ...freshSettings.d, moduleAccess: { ...freshSettings.d.moduleAccess, editorialAi: { mode: 'disabled' } } } }]);
    await editor.page.reload();
    await expect(editor.page.getByRole('heading', { name: 'هذه الوحدة غير متاحة لهذا الحساب' })).toBeVisible();
    await expect(editor.page.getByText(newsTitle, { exact: true })).toHaveCount(0);
    await expect(producer.page.getByRole('heading', { name: 'الإعداد الذكي للبرامج' })).toBeVisible();
    const programmesSettings = (await (await admin.page.request.get('/api/v1/data')).json()).collections.settings[0];
    await apply([{ c: 'settings', id: programmesSettings.id, baseV: programmesSettings.v, op: 'upsert',
      d: { ...programmesSettings.d, moduleAccess: { ...programmesSettings.d.moduleAccess, editorialAi: { mode: 'everyone' }, programmeAi: { mode: 'disabled' } } } }]);
    await producer.page.reload();
    await expect(producer.page.getByRole('heading', { name: 'هذه الوحدة غير متاحة لهذا الحساب' })).toBeVisible();
    expect((await producer.page.request.get('/api/v1/editorial-ideas/programmes')).status()).toBe(404);
    expect((await producer.page.request.post('/api/v1/ai/copilot', { headers, data: {
      workspace: 'programmes', mode: 'IDEAS', provider: 'openai', content: 'أفكار اختبار',
    } })).status()).toBe(403);
    await producer.page.goto('/episodes');
    await expect(producer.page.getByRole('heading', { name: 'الحلقات', exact: true })).toBeVisible();
    await expect(producer.page.getByRole('button', { name: 'الإعداد الذكي للبرامج' })).toHaveCount(0);
    await editor.page.reload();
    await expect(editor.page.getByRole('heading', { name: 'الإعداد الذكي للأخبار' })).toBeVisible();
  } finally {
    for (const account of accounts.reverse()) await account.close();
  }
});
