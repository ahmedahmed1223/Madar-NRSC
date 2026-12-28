import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { openBulletinTools, openSettingsSection, signIn } from './helpers';

test('تكرار عناصر الجرافيك وإعادة ترتيبها وحفظ قيمها المستقلة في القصة', async ({ browser }) => {
  test.setTimeout(110_000);
  const admin = await signIn(browser, 'admin@akhbar.tv', { serviceWorkers: 'block' });
  const headers = { 'X-NRCS-Client': 'web' };
  const { collections } = await (await admin.page.request.get('/api/v1/data')).json();
  const accounts = ['usr-2', 'usr-3'].map(id => collections.users.find((row: { id: string }) => row.id === id));
  const update = await admin.page.request.post('/api/v1/data/sync', { headers, data: {
    ops: accounts.map((row, i) => ({ c: 'users', id: row.id, op: 'upsert', baseV: row.v,
      d: { ...row.d, stationId: 'gaza', departmentId: 'newsroom', role: 'EDITOR',
        customPermissions: i ? ['media.view', 'media.graphics_approve'] :
          ['media.view', 'media.upload', 'bulletins.view', 'bulletins.manage', 'bulletins.edit', 'system.settings',
            'programs.view', 'episodes.view', 'episodes.edit', 'rundown.view', 'rundown.edit', 'news.create', 'news.view'] } })),
  } });
  expect((await update.json()).results).toMatchObject([{ ok: true }, { ok: true }]);
  const program = collections.programs.find((row: { id: string }) => row.id === 'prg-2');
  const episode = collections.episodes.find((row: { id: string }) => row.id === 'ep-102');
  const segment = { id: 'seg-graf', episodeId: episode.id, segmentType: 'INTRO', title: 'مقدمة التجربة',
    durationSeconds: 20, orderIndex: 0, startTimeOffset: '00:00:00', endTimeOffset: '00:00:20', scriptText: 'افتتاح الحلقة' };
  const setup = await admin.page.request.post('/api/v1/data/sync', { headers, data: { ops: [
    { c: 'programs', id: program.id, op: 'upsert', baseV: program.v, d: { ...program.d, stationId: 'gaza' } },
    { c: 'episodes', id: episode.id, op: 'upsert', baseV: episode.v, d: { ...episode.d, rundown: [segment] } },
  ] } });
  expect((await setup.json()).results).toMatchObject([{ ok: true }, { ok: true }]);
  await admin.close();
  const author = await signIn(browser, accounts[0].d.email, { serviceWorkers: 'block' });
  const reviewer = await signIn(browser, accounts[1].d.email, { serviceWorkers: 'block' });
  const { page } = author;
  const api = '/api/v1/graphics-studio/drafts';
  const makeTemplate = async (field: string, name: string) => {
    const document = { schemaVersion: 1, name, aspectRatio: '16:9',
      layers: [{ id: 'layer', kind: 'text', field, value: name, color: '#ffffff',
        alignment: 'right', direction: 'rtl', fontSize: 72, width: 1600, height: 100, x: 100, y: 820, startMs: 0, endMs: 500 }] };
    const draft = api + '/instances-' + field;
    const saved = await page.request.put(draft, { headers, data: { revision: 0, source: JSON.stringify(document) } });
    expect(saved.ok(), await saved.text()).toBeTruthy();
    const staged = await page.request.post(draft + '/certification-candidates', { headers, data: { revision: 1 } });
    expect(staged.ok(), await staged.text()).toBeTruthy();
    const { id } = await staged.json();
    const reviewPath = api + '/review/' + accounts[0].id + '/' + id;
    const { packageSha256 } = await (await reviewer.page.request.get(reviewPath)).json();
    const decision = await reviewer.page.request.post(reviewPath, { headers, data: { revision: 1, packageSha256 } });
    expect(decision.ok(), await decision.text()).toBeTruthy();
    return id as string;
  };
  try {
    const guest = await makeTemplate('guest', 'اسم ضيف القصة');
    const title = await makeTemplate('title', 'عنوان الجرافيك');
    const defaults = { candidateId: guest, revision: 1, editorial: { version: 0, news: true, storyType: 'PKG',
      segmentType: 'INTRO', programId: program.id, mappings: [{ key: 'guest', source: 'title' }] } };
    const saveDefaults = (client: typeof author) => client.page.request.put(api + '/editorial-defaults', { headers, data: defaults });
    expect((await saveDefaults(reviewer)).status()).toBe(403);
    await page.goto('/settings');
    await openSettingsSection(page, 'استوديو OGraf');
    const settings = page.getByRole('region', { name: 'اقتراحات الجرافيك ومصادر الحقول' });
    await settings.getByLabel('المراجعة المعتمدة').selectOption(guest);
    await settings.getByLabel('اقتراح القالب في الأخبار').check();
    await settings.getByLabel('نوع قصة النشرة').selectOption('PKG');
    await settings.getByLabel('نوع فقرة الحلقة').selectOption('INTRO');
    await settings.getByRole('combobox', { name: 'البرنامج' }).selectOption(program.id);
    const fieldSource = settings.getByLabel('مصدر حقل اسم ضيف القصة');
    for (const key of ['writer', 'editor', 'reporter', 'program', 'episode', 'producer', 'bulletin']) {
      await expect(fieldSource.locator('option[value="' + key + '"]')).toHaveCount(1);
    }
    await fieldSource.selectOption('title');
    await settings.getByRole('button', { name: 'حفظ اقتراحات القالب' }).click();
    await expect(settings.getByText(/حُفظت الإعدادات لهذه المراجعة/)).toBeVisible();
    expect((await saveDefaults(author)).status()).toBe(409);
    await page.goto('/bulletins');
    await page.getByRole('tab', { name: 'نشرات اليوم' }).click();
    await page.getByRole('button', { name: 'نشرة جديدة', exact: true }).click();
    const form = page.locator('#form-page-root');
    await form.getByRole('radio', { name: /نشرة فارغة/ }).click();
    await form.getByLabel('عنوان النشرة', { exact: true }).fill('نشرة اختبار التكرار');
    await form.getByRole('button', { name: 'إنشاء وفتح الرانداون' }).click();
    await page.getByRole('button', { name: 'قصة جديدة', exact: true }).click();
    await page.getByRole('menuitem', { name: /تقرير/ }).first().click();
    const editor = page.getByTestId('story-editor');
    const slug = 'المياه في المدينة';
    await editor.locator('#story-slug').fill(slug);
    await editor.locator('#story-script').fill('نص القصة لتجربة التكرار وتغيير المواضع.');
    const primary = editor.getByRole('group', { name: 'حقول القالب وتوقيته' });
    await editor.getByRole('combobox', { name: 'قالب من مكتبة الجرافيك المعتمدة' }).selectOption(guest);
    await primary.getByRole('textbox', { name: /اسم ضيف القصة/ }).fill('ضيف أساسي');
    await editor.getByRole('tab', { name: /الجرافيك/ }).click();
    await expect(editor.locator('#story-script')).toBeHidden();
    const group = editor.getByRole('group', { name: /عناصر الجرافيك/ });
    const picker = group.getByRole('combobox', { name: 'قالب العنصر' });
    const add = group.getByRole('button', { name: 'إضافة جرافيك' });
    const value = group.getByRole('textbox', { name: /اسم ضيف القصة/ });
    await expect(picker.locator('option[value="' + guest + '"]')).toContainText('مقترح');
    await picker.selectOption(guest);
    await add.click();
    await expect(value).toHaveValue(slug);
    const localChoices = group.getByLabel('تعبئة من بيانات المادة لحقل اسم ضيف القصة');
    await expect(localChoices.locator('option[value="episode"],option[value="reporter"],option[value="program"]')).toHaveCount(0);
    await localChoices.selectOption('bulletin');
    await expect(value).toHaveValue('نشرة اختبار التكرار');
    await group.getByRole('button', { name: 'استخدام قيمة المصدر لحقل اسم ضيف القصة' }).click();
    await expect(value).toHaveValue(slug);
    await value.fill('مريم');
    await group.getByLabel('الدخول بالثواني').fill('1.25');
    await group.getByLabel('المدّة بالثواني').fill('2');
    const preview = group.getByRole('region', { name: 'معاينة الظهور المحدد' });
    await expect(preview.getByRole('img')).toContainText('مريم');
    await expect(preview.locator('video')).toHaveCount(0);
    await preview.getByRole('button', { name: 'تشغيل معاينة الظهور' }).click();
    await expect(preview.getByRole('slider')).not.toHaveValue('0');
    await preview.getByRole('button', { name: 'إعادة معاينة الظهور للبداية' }).click();
    const bar = preview.getByRole('button', { name: 'توقيت العنصر 1 على طبقة 1' });
    await bar.press('ArrowRight');
    await expect(group.getByLabel('الدخول بالثواني')).toHaveValue('1.35');
    await bar.press('Alt+ArrowRight');
    await expect(group.getByLabel('المدّة بالثواني')).toHaveValue('2.1');
    await bar.press('Alt+ArrowLeft');
    await bar.scrollIntoViewIfNeeded();
    const rect = (await bar.boundingBox())!;
    await page.mouse.move(rect.x + rect.width / 4, rect.y + rect.height / 2);
    await page.mouse.down();
    await page.mouse.move(rect.x + rect.width / 4 + 20, rect.y + rect.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect(group.getByLabel('الدخول بالثواني')).not.toHaveValue('1.35');
    const mode = group.getByRole('group', { name: 'نمط دخول الظهور' });
    await mode.getByRole('button', { name: 'يدوي' }).click();
    await expect(bar).toHaveCount(0);
    const sentence = group.getByLabel('جملة دخول الجرافيك');
    await sentence.selectOption('0');
    await expect(group.getByLabel('الدخول بالثواني')).toHaveValue('0');
    await expect(sentence).toHaveValue('0');
    await mode.getByRole('button', { name: 'يدوي' }).click();
    await expect(sentence).toHaveValue('');
    await mode.getByRole('button', { name: 'موقّت' }).click();
    await group.getByLabel('الدخول بالثواني').fill('1.25');
    await editor.getByRole('tab', { name: 'تحرير القصة' }).click();
    await expect(editor.locator('#story-script')).toBeVisible();
    await editor.getByRole('tab', { name: /الجرافيك/ }).click();
    await expect(value).toHaveValue('مريم');
    await group.getByRole('button', { name: 'تكرار العنصر' }).click();
    await expect(group.getByText(/يتداخل عنصران/)).toBeVisible();
    await value.fill('سالم');
    await group.getByLabel('الطبقة').fill('2');
    await expect(group.getByText(/يتداخل عنصران/)).toHaveCount(0);
    const sequence = group.getByText(/معاينة التتابع خارج الهواء/);
    await sequence.click();
    await group.getByRole('button', { name: 'تشغيل التتابع' }).click();
    await expect(group.getByRole('slider', { name: 'موضع معاينة التتابع' })).not.toHaveValue('0');
    await group.getByRole('button', { name: 'إعادة التتابع للبداية' }).click();
    await sequence.click();
    await group.getByRole('button', { name: 'إخفاء العنصر' }).click();
    await expect(preview.getByRole('img')).toHaveCount(0);
    await group.getByRole('button', { name: 'تحريك العنصر لأعلى' }).click();
    const rows = group.getByRole('listitem');
    await rows.first().getByRole('button').press('Alt+ArrowDown');
    await expect(rows.first()).toContainText('مريم');
    await rows.last().getByTitle('اسحب لترتيب العنصر').dragTo(rows.first());
    await expect(rows.first()).toContainText('سالم');
    await picker.selectOption(title);
    await add.click();
    const headline = group.getByRole('textbox', { name: /عنوان الجرافيك/ });
    await expect(headline).toHaveValue(slug);
    await page.setViewportSize({ width: 1600, height: 1200 });
    await expect(page.getByText('أُنشئت نشرة اختبار التكرار.')).toBeHidden();
    await group.screenshot({ path: test.info().outputPath('story-graphics-desktop.png') });
    await headline.fill('عنوان يدوي');
    await group.getByRole('button', { name: /استخدام قيمة المصدر/ }).click();
    await expect(headline).toHaveValue(slug);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await group.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    await group.screenshot({ path: test.info().outputPath('instances-mobile.png') });
    await editor.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(page.getByText('جرافيك · 4 · مخفي 1')).toBeVisible();
    await page.getByText('جرافيك · 4 · مخفي 1').click();
    await page.getByRole('button', { name: 'معاينة الجرافيك 3' }).click();
    const cuePreview = page.getByRole('dialog', { name: 'معاينة جرافيك الترتيب' });
    await expect(cuePreview.getByRole('img')).toContainText('مريم');
    await cuePreview.getByRole('button', { name: 'إغلاق' }).click();
    await page.getByText('جرافيك · 4 · مخفي 1').click();
    const data = (await (await page.request.get('/api/v1/data')).json()).collections;
    const row = data.bulletinStories.find((story: { d: { slug: string } }) => story.d.slug === slug);
    const items = row.d.ografInstances;
    expect(new Set(items.map((item: { id: string }) => item.id)).size).toBe(3);
    expect(items).toMatchObject([
      { reference: { candidateId: guest }, values: [{ text: 'سالم' }], layer: 2, hidden: true, startMs: 1250, durationMs: 2000 },
      { reference: { candidateId: guest }, values: [{ text: 'مريم' }], layer: 1, hidden: false },
      { reference: { candidateId: title }, values: [{ text: slug }] },
    ]);
    await openBulletinTools(page);
    const packages: string[] = [];
    page.on('response', response => {
      if (response.url().includes('/package?revision=1')) packages.push(response.status() + ' ' + response.url());
    });
    const download = page.waitForEvent('download', { timeout: 15_000 });
    await page.getByRole('button', { name: 'حزمة قائمة التشغيل', exact: true }).click();
    const artifact = await download;
    expect(artifact.suggestedFilename()).toBe('madar-playlist.zip');
    const downloaded = await readFile(await artifact.path());
    await page.getByText('بصمة حزمة قائمة التشغيل', { exact: true }).click();
    await expect(page.locator('code[aria-label="SHA-256"]')).toHaveText(createHash('sha256').update(downloaded).digest('hex'));
    const archive = await JSZip.loadAsync(downloaded, { checkCRC32: true });
    const manifest = JSON.parse(await archive.file('rundown.json')!.async('string'));
    expect(packages).toEqual([expect.stringMatching('^200 .*' + guest), expect.stringMatching('^200 .*' + title)]);
    expect(Object.keys(archive.files)).toHaveLength(3);
    expect(manifest.designs).toHaveLength(2);
    for (const design of manifest.designs) {
      const bytes = await archive.file(design.file)!.async('nodebuffer');
      expect(design.file).toBe('designs/' + createHash('sha256').update(bytes).digest('hex') + '.zip');
    }
    expect(manifest).toMatchObject({ purpose: 'REHEARSAL_ONLY', rundown: [{ storyId: row.id, cues: [
      { id: 'primary', reference: { candidateId: guest }, values: [{ text: 'ضيف أساسي' }] },
      { id: items[1].id, reference: { candidateId: guest }, values: [{ text: 'مريم' }] },
      { id: items[2].id, reference: { candidateId: title }, values: [{ text: slug }] },
    ] }] });
    await page.goto('/bulletins/' + row.d.bulletinId + '?story=' + row.id);
    await expect(primary.getByRole('textbox', { name: /اسم ضيف القصة/ })).toHaveValue('ضيف أساسي');
    await expect(value).toHaveValue('سالم');
    await group.getByRole('button', { name: /مريم/ }).click();
    await expect(value).toHaveValue('مريم');
    await picker.selectOption(title);
    await group.getByRole('button', { name: /تغيير القالب إلى/ }).click();
    await expect(headline).toHaveValue(slug);
    for (let i = 0; i < 3; i++) await group.getByRole('button', { name: 'إزالة العنصر' }).click();
    await editor.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(editor).toBeHidden();
    const after = (await (await page.request.get('/api/v1/data')).json()).collections;
    expect(after.bulletinStories.find((story: { id: string }) => story.id === row.id).d).toMatchObject({
      ografInstances: [], approvedOgraf: { candidateId: guest, revision: 1 },
      approvedOgrafUsage: { values: [{ text: 'ضيف أساسي' }] },
    });
    await page.setViewportSize({ width: 1366, height: 768 });
    const instances = page.getByRole('group', { name: /عناصر الجرافيك/ });
    const choose = async () => {
      await instances.getByRole('combobox', { name: 'قالب العنصر' }).selectOption(guest);
      await instances.getByRole('button', { name: 'إضافة جرافيك' }).click();
    };
    const read = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
    await page.goto('/episodes/' + episode.id + '?stage=rundown');
    await page.getByRole('button', { name: 'تعديل الفقرة: ' + segment.title }).click();
    await page.getByRole('tablist', { name: 'أدوات الفقرة' }).getByRole('tab', { name: /الجرافيك/ }).click();
    await expect(instances.locator('option[value="' + guest + '"]')).toContainText('مقترح');
    await choose();
    await expect(instances.getByRole('textbox', { name: /اسم ضيف القصة/ })).toHaveValue(segment.title);
    const episodeChoices = instances.getByLabel('تعبئة من بيانات المادة لحقل اسم ضيف القصة');
    await expect(episodeChoices.locator('option[value="bulletin"],option[value="reporter"]')).toHaveCount(0);
    await episodeChoices.selectOption('episode');
    await expect(instances.getByRole('textbox', { name: /اسم ضيف القصة/ })).toHaveValue(episode.d.title);
    await instances.getByRole('button', { name: 'استخدام قيمة المصدر لحقل اسم ضيف القصة' }).click();
    await form.getByRole('button', { name: 'إلغاء', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'متابعة التحرير' }).click();
    await form.getByRole('button', { name: 'حفظ التعديلات', exact: true }).click();
    await expect.poll(async () => (await read()).episodes.find((record: {id:string}) => record.id === episode.id)?.d.rundown[0])
      .toMatchObject({ ografInstances: [{ reference: { candidateId: guest }, values: [{ text: segment.title }] }] });
    await page.goto('/news/new');
    const newsTitle = 'خبر تجربة عناصر الجرافيك';
    await page.locator('#news-headline-input').fill(newsTitle);
    await page.locator('#news-body-editor [contenteditable="true"]').fill('تناول التقرير آخر المستجدات وتضمّن رواية الشهود والبيانات الرسمية المتاحة للمراجعة.');
    const newsTabs = page.getByRole('tablist', { name: 'مساحة الخبر' });
    await newsTabs.getByRole('tab', { name: 'الجرافيك' }).click();
    await choose();
    await expect(instances.getByRole('textbox', { name: /اسم ضيف القصة/ })).toHaveValue(newsTitle);
    await newsTabs.getByRole('tab', { name: 'تحرير الخبر' }).click();
    await page.locator('#news-headline-input').press('Control+s');
    await expect.poll(async () => (await read()).news.find((record: {d:{title:string}}) => record.d.title === newsTitle)?.d)
      .toMatchObject({ stationId: 'gaza', ografInstances: [{ reference: { candidateId: guest }, values: [{ text: newsTitle }] }] });
    const source = (await read()).news.find((record: {d:{title:string}}) => record.d.title === newsTitle);
    await expect(page.getByRole('status', { name: 'حالة حفظ الخبر' })).toHaveText(/لا توجد تغييرات غير محفوظة|تم الحفظ على الخادم/);
    await page.getByRole('button', { name: 'إرسال للمراجعة والتدقيق', exact: true }).click();
    const submit = page.getByRole('dialog', { name: /نقل الخبر إلى/ });
    await submit.getByRole('button', { name: 'تأكيد ونقل الحالة' }).click();
    await expect(submit).toBeHidden();
    await expect.poll(async () => (await read()).news.find((entry: { id: string }) => entry.id === source.id).d.status)
      .toBe('UNDER_REVIEW');
    const linked = async (target: 'story' | 'episode') => {
      const data = await read();
      const entries = target === 'story'
        ? data.bulletinStories.map((item: { d: unknown }) => item.d)
        : data.episodes.find((item: { id: string }) => item.id === episode.id).d.rundown;
      return entries.filter((item: { newsId?: string }) => item.newsId === source.id);
    };
    for (const target of ['story', 'episode'] as const) {
      for (const cancel of [true, false]) {
        await page.goto('/news/' + source.id);
        await page.getByRole('button', { name: 'تحويل إلى قصة أو فقرة' }).click();
        const destination = page.getByRole('region', { name: 'اختيار وجهة الخبر' });
        if (target === 'story') await destination.getByLabel('النشرة المستهدفة').selectOption(row.d.bulletinId);
        else {
          await destination.getByRole('button', { name: 'فقرة في برنامج' }).click();
          await destination.getByLabel('حلقة البرنامج').selectOption(episode.id);
        }
        await destination.getByRole('button', { name: 'إضافة وفتح الرانداون' }).click();
        const dialog = page.getByRole('alertdialog');
        await expect(dialog.getByRole('button', { name: 'إضافة مع الجرافيك' })).toBeVisible();
        await dialog.getByRole('button', { name: cancel ? 'إلغاء' : 'إضافة مع الجرافيك' }).click();
        await expect(dialog).toBeHidden();
        if (cancel) {
          expect(await linked(target)).toHaveLength(0);
          continue;
        }
        await expect(page).toHaveURL(target === 'story' ? /\/bulletins\/.+\?story=.+/ : /\/episodes\/.+\/segments\/.+/);
        const copies = await linked(target);
        expect(copies).toHaveLength(1);
        expect(copies[0].ografInstances).toMatchObject([{ reference: { candidateId: guest }, values: [{ text: newsTitle }] }]);
        expect(copies[0].ografInstances[0].id).not.toBe(source.d.ografInstances[0].id);
        expect((await read()).news.find((entry: { id: string }) => entry.id === source.id).d.ografInstances).toEqual(source.d.ografInstances);
      }
    }
    expect(author.errors).toEqual([]);
  } finally {
    await author.close();
    await reviewer.close();
  }
});
