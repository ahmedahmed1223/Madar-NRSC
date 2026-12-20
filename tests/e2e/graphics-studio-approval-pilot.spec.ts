import { createHash } from 'node:crypto';
import { readFileSync,renameSync,writeFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { signIn } from './helpers';
test.skip(process.env.E2E_GRAPHICS_STUDIO_REVIEW !== 'true', 'Opt-in browser review using an exact pre-certified synthetic fixture');
test('المراجع يعتمد الحزمة والكاتب يعيد فتح نفس الإصدار في قصة وفقرة برنامج', async ({browser}) => {
  test.setTimeout(215_000);
  const author=await signIn(browser,'admin@akhbar.tv');
  const reviewer=await signIn(browser,'editor@akhbar.tv',{ viewport:{width:390,height:844} });
  const source=readFileSync(process.env.MADAR_SYNTHETIC_OGRAF_SOURCE!,'utf8');
  const receipt=JSON.parse(readFileSync(process.env.MADAR_SYNTHETIC_OGRAF_RECEIPT!,'utf8'));
  const title=JSON.parse(source).name;
  const dir=process.env.DATA_DIR!;
  const api='/api/v1/graphics-studio/drafts';
  const draft=api+'/browser-review-qa';
  const context= { headers:{'X-NRCS-Client':'web'} };
  try {
    const me=await (await author.page.request.get('/api/v1/auth/me')).json();
    const saved=await author.page.request.put(draft,{...context,data:{revision:0,source}});
    expect(saved.status(),await saved.text()).toBe(200);
    const stage=await author.page.request.post(draft+'/certification-candidates',{...context,data:{revision:1}});
    expect(stage.status(),await stage.text()).toBe(201);
    const {id}=await stage.json();
    const file=path.join(dir,'certify-test-request.json');
    writeFileSync(file+'.temp',JSON.stringify({ownerId:me.user.id,id}));
    renameSync(file+'.temp',file);
    await expect.poll(async () => {
      const res=await reviewer.page.request.get(api+'/review-queue');
      return res.ok() ? (await res.json()).items.length : res.status();
    }).toBe(1);
    await author.page.goto('/media/graphics-studio');
    await expect(author.page.getByText('لا توجد قوالب معتمدة في نطاقك.')).toBeVisible();
    await expect(author.page.locator('section[aria-labelledby=graphics-review-heading]').getByRole('button',{name:title+' · مراجعة 1',exact:true})).toHaveCount(0);
    await reviewer.page.goto('/media/graphics-studio');
    await reviewer.page.locator('section[aria-labelledby=graphics-review-heading]').getByRole('button',{name:title+' · مراجعة 1',exact:true}).click();
    const approve=reviewer.page.getByRole('button',{name:'اعتماد القالب بعد الفحص'});
    await expect(approve).toBeVisible();
    const download=reviewer.page.waitForEvent('download');
    await reviewer.page.getByRole('link',{name:'تنزيل الحزمة للفحص'}).click();
    const d=await download;
    expect(createHash('sha256').update(readFileSync((await d.path())!)).digest('hex')).toBe(receipt.packageSha256);
    await approve.click();
    await reviewer.page.getByRole('alertdialog').getByRole('button',{name:'إلغاء',exact:true}).click();
    await expect(reviewer.page.getByText('لا توجد قوالب معتمدة في نطاقك.')).toBeVisible();
    await approve.click();
    await reviewer.page.getByRole('alertdialog').getByRole('button',{name:'اعتماد القالب',exact:true}).click();
    await expect(reviewer.page.getByRole('status').filter({hasText:'اعتمدت المراجعة وأصبحت متاحة في المكتبة.'})).toBeVisible();
    await expect(reviewer.page.getByText('لا توجد مراجعات تنتظر قرارك.')).toBeVisible();
    await expect(reviewer.page.getByRole('link',{name:'تنزيل حزمة '+title})).toBeVisible();
    await author.page.reload();
    const approved=author.page.getByRole('link',{name:'تنزيل حزمة '+title});
    await expect(approved).toBeVisible();
    const complete=author.page.waitForEvent('download');
    await approved.click();
    expect(createHash('sha256').update(readFileSync((await (await complete).path())!)).digest('hex')).toBe(receipt.packageSha256);
    expect(await reviewer.page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    const storyUrl = '/bulletins/graphics-qa-planning?story=graphics-qa-story';
    await author.page.goto(storyUrl);
    const story = author.page.getByTestId('story-editor');
    await expect(story).toBeVisible();
    await story.locator('#story-script').fill('نص عربي مع قالب جرافيك معتمد.');
    const picker = story.getByRole('combobox', { name: 'قالب من مكتبة الجرافيك المعتمدة' });
    await expect(picker.locator('option').filter({ hasText: title })).toHaveCount(1);
    await picker.selectOption(id);
    const guest = story.getByRole('textbox', { name: /اسم الضيف/ });
    if (receipt.manifestSchema?.schema?.properties?.guest) {
      await expect(guest).toHaveValue('');
      await guest.fill('ليلى إبراهيم');
    }
    await story.getByRole('button', { name: 'حفظ', exact: true }).click();
    await expect(story).toBeHidden();
    await author.page.goto(storyUrl);
    await expect(picker).toHaveValue(id);
    await expect(story.locator('#story-script')).toHaveValue('نص عربي مع قالب جرافيك معتمد.');
    const pickerGroup = story.getByRole('group', { name: 'قوالب استوديو الجرافيك' });
    await pickerGroup.screenshot({ path: test.info().outputPath('story-studio-picker-desktop.png') });
    await author.page.setViewportSize({ width: 390, height: 844 });
    await expect(picker).toHaveValue(id);
    expect(await pickerGroup.evaluate(group => group.scrollWidth - group.clientWidth)).toBeLessThanOrEqual(1);
    await pickerGroup.screenshot({ path: test.info().outputPath('story-studio-picker-mobile.png') });
    const { collections } = await (await author.page.request.get('/api/v1/data')).json();
    const pinned = collections.bulletinStories.find((row: { id: string }) => row.id === 'graphics-qa-story');
    expect(pinned.d.approvedOgraf).toEqual({ candidateId: id, revision: 1 });
    expect(pinned.d.ografCue).toBeUndefined();
    if (receipt.manifestSchema?.schema?.properties?.guest) {
      await expect(guest).toHaveValue('ليلى إبراهيم');
      const values = [{ key: 'guest', text: 'ليلى إبراهيم' }];
      expect(pinned.d.approvedOgrafUsage).toEqual({ mode: 'static', values });
      const form = story.getByRole('group', { name: 'حقول القالب وتوقيته' });
      await form.getByRole('combobox', { name: 'توقيت القالب' }).selectOption('timed');
      await form.getByLabel('بداية القالب').fill('٠٠:٠١');
      await form.getByLabel('نهاية القالب').fill('00:06');
      const save = story.getByRole('button', { name: 'حفظ', exact: true });
      await save.click();
      await expect(story.getByText(/راجع توقيت القالب/)).toBeVisible();
      await form.getByLabel('نهاية القالب').fill('00:04.25');
      await author.page.reload();
      await expect(guest).toHaveValue('ليلى إبراهيم');
      await expect(form.getByLabel('نهاية القالب')).toHaveValue('00:04.25');
      await save.click();
      await expect(story).toBeHidden();
      const fieldsPath = '**/library/' + id + '/editorial-fields';
      await author.page.route(fieldsPath, route => route.abort());
      await author.page.goto(storyUrl);
      await expect(story.getByText(/تعذّر جلب تعريف الحقول/)).toBeVisible();
      await story.locator('#story-script').fill('تعديل النص مع الحفاظ على حقول القالب وتوقيته.');
      await save.click();
      await expect(story).toBeHidden();
      const after = await (await author.page.request.get('/api/v1/data')).json();
      expect(after.collections.bulletinStories.find((row: { id: string }) => row.id === 'graphics-qa-story')
        .d.approvedOgrafUsage).toEqual({ mode: 'timed', values, uploadId: 'upl-graf-review-fixture', inMs: 1000, outMs: 4250 });
      await author.page.unroute(fieldsPath);
      await author.page.goto(storyUrl);
      await expect(form.getByLabel('نهاية القالب')).toHaveValue('4.25', { timeout: 30_000 });
      expect(await form.evaluate(group => group.scrollWidth - group.clientWidth)).toBeLessThanOrEqual(1);
    }
    await author.page.setViewportSize({ width: 1440, height: 900 });
    const episodeUrl = '/episodes/graphics-qa-episode?stage=rundown';
    await author.page.goto(episodeUrl);
    const editSegment = author.page.getByRole('button', { name: 'تعديل الفقرة: مقدمة حلقة تجريبية' });
    await editSegment.click();
    const segmentEditor = author.page.locator('#form-page-root');
    const segmentPicker = segmentEditor.getByRole('combobox', { name: 'قالب من مكتبة الجرافيك المعتمدة' });
    await expect(segmentPicker.locator('option').filter({ hasText: title })).toHaveCount(1);
    await segmentPicker.selectOption(id);
    const editorHasGuest = Boolean(receipt.manifestSchema?.schema?.properties?.guest);
    const segmentGuest = segmentEditor.getByRole('textbox', { name: /اسم الضيف/ });
    if (editorHasGuest) {
      await expect(segmentGuest).toHaveValue('');
      await segmentGuest.fill('مريم أمين');
    }
    await segmentEditor.getByRole('button', { name: 'حفظ التعديلات', exact: true }).click();
    await expect(segmentEditor).toBeHidden();
    await expect.poll(async () => {
      const { collections: rows } = await (await author.page.request.get('/api/v1/data')).json();
      const segment = rows.episodes.find((row: {id: string}) => row.id === 'graphics-qa-episode')?.d.rundown[0];
      return { reference: segment?.approvedOgraf, usage: segment?.approvedOgrafUsage ?? null };
    }).toEqual({ reference: { candidateId: id, revision: 1 },
      usage: editorHasGuest ? { mode: 'static', values: [{ key: 'guest', text: 'مريم أمين' }], reference: { candidateId: id, revision: 1 } } : null });
    await author.page.reload();
    await editSegment.click();
    await expect(segmentPicker).toHaveValue(id);
    if (editorHasGuest) {
      await author.page.setViewportSize({ width: 390, height: 844 });
      await expect(segmentGuest).toHaveValue('مريم أمين', { timeout: 30_000 });
      const fields = segmentEditor.getByRole('group', { name: 'حقول القالب', exact: true });
      expect(await fields.evaluate(group => group.scrollWidth - group.clientWidth)).toBeLessThanOrEqual(1);
      expect((await author.page.request.put(draft, { ...context, data: { revision: 1, source } })).status()).toBe(200);
      const nextCandidate = await author.page.request.post(draft + '/certification-candidates', { ...context, data: { revision: 2 } });
      expect(nextCandidate.status()).toBe(201);
      const { id: secondId } = await nextCandidate.json();
      writeFileSync(file+'.temp', JSON.stringify({ ownerId: me.user.id, id: secondId }));
      renameSync(file+'.temp', file);
      await expect.poll(async () => {
        const res = await reviewer.page.request.get(api+'/review-queue');
        return res.ok() ? (await res.json()).items.some((item: { id: string }) => item.id === secondId) : false;
      }).toBe(true);
      const reviewed = await reviewer.page.request.post(api+'/review/'+me.user.id+'/'+secondId,
        { ...context, data: { revision: 2, packageSha256: receipt.packageSha256 } });
      expect(reviewed.status(), await reviewed.text()).toBe(200);
      await author.page.goto(episodeUrl);
      await editSegment.click();
      await expect(segmentPicker.locator('option[value="'+secondId+'"]')).toHaveCount(1);
      await segmentPicker.selectOption(secondId);
      await expect(segmentGuest).toHaveValue('');
      await segmentGuest.fill('مريم أمين');
      await segmentEditor.getByRole('button', { name: 'حفظ التعديلات', exact: true }).click();
      await expect(segmentEditor).toBeHidden();
      await expect.poll(async () => {
        const { collections: rows } = await (await author.page.request.get('/api/v1/data')).json();
        return rows.episodes.find((row: {id: string}) => row.id === 'graphics-qa-episode')?.d.rundown[0].approvedOgrafUsage;
      }).toEqual({ mode: 'static', values: [{ key: 'guest', text: 'مريم أمين' }], reference: { candidateId: secondId, revision: 2 } });
      await author.page.reload();
      await editSegment.click();
      await expect(segmentPicker).toHaveValue(secondId);
      await expect(segmentGuest).toHaveValue('مريم أمين', { timeout: 30_000 });
    }
    if (editorHasGuest) {
      const newsUrl = '/news/graphics-qa-news';
      await author.page.goto(newsUrl);
      const newsPicker = author.page.getByRole('combobox', { name: 'قالب من مكتبة الجرافيك المعتمدة' });
      await expect(newsPicker.locator('option[value="'+id+'"]')).toHaveCount(1);
      await newsPicker.selectOption(id);
      const newsGuest = author.page.getByRole('textbox', { name: /اسم الضيف/ });
      await expect(newsGuest).toHaveValue('');
      await newsGuest.fill('أمينة خليل');
      await author.page.getByRole('button', { name: 'حفظ التغييرات', exact: true }).first().click();
      await expect.poll(async () => {
        const { collections: rows } = await (await author.page.request.get('/api/v1/data')).json();
        return rows.news.find((row: {id: string}) => row.id === 'graphics-qa-news')?.d.approvedOgrafUsage;
      }).toEqual({ mode: 'static', values: [{ key: 'guest', text: 'أمينة خليل' }], reference: { candidateId: id, revision: 1 } });
      await expect(author.page.getByRole('status', { name: 'حالة حفظ الخبر' }))
        .toContainText('تم الحفظ على الخادم', { timeout: 30_000 });
      await author.page.goto(newsUrl);
      await expect(newsGuest).toHaveValue('أمينة خليل', { timeout: 40_000 });
      await author.page.getByRole('button', { name: 'معاينة صورة القالب', exact: true }).click();
      const poster = author.page.getByRole('img', { name: 'صورة القالب المعتمد' });
      await expect(poster).toBeVisible();
      await expect.poll(async () => poster.evaluate((img: HTMLImageElement) => [img.complete, img.naturalWidth, img.naturalHeight]))
        .toEqual([true, receipt.preview.width, receipt.preview.height]);
      const imageResponse = await author.page.request.get(api + '/library/' + id + '/poster/1');
      expect(imageResponse.status()).toBe(200);
      expect(createHash('sha256').update(await imageResponse.body()).digest('hex')).toBe(receipt.preview.sha256);
      await author.page.getByRole('button', { name: 'إخفاء صورة القالب', exact: true }).click();
      await expect(poster).toHaveCount(0);

    }
    expect(reviewer.errors).toEqual([]);
    expect(author.errors).toEqual([]);
  } finally {await reviewer.page.context().close();await author.page.context().close();}
});
