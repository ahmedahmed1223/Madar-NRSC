import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('overlapping episodes only warn for a real shared studio, and a template does not fill an absent presenter', async ({ browser }) => {
  const { page, close } = await signIn(browser, 'admin@akhbar.tv', { viewport: { width: 390, height: 844 } });
  const token = Date.now();
  const noStudio = 'no-studio-boundary-' + token;
  const withStudio = 'real-studio-boundary-' + token;
  const studio = 'استديو مشترك ' + token;
  const firstTitle = 'الحلقة الأولى بلا استديو ' + token;
  const templateTitle = 'الحلقة المتداخلة من القالب ' + token;
  const studioFirst = 'الحلقة الأولى في الاستديو المشترك ' + token;
  const studioSecond = 'الحلقة المتعارضة في الاستديو المشترك ' + token;
  const broadcaster = 'مذيع قديم من بيانات القالب';
  const day = '2037-09-17';
  const slot = '11:30';
  const data = async () => (await (await page.request.get('/api/v1/data')).json()).collections;
  const bookingIds = async () => (await data()).bookings.map((row: { id: string }) => row.id).sort();
  const episodeByTitle = async (title: string) => (await data()).episodes.find((row: { d: { title: string } }) => row.d.title === title);
  const conflict = page.getByText(/تنبيه تعارض استوديو/);
  const prepare = async (programId: string, title: string, mode: RegExp) => {
    await openNav(page, 'الحلقات');
    await page.getByRole('button', { name: 'إعداد حلقة جديدة', exact: true }).click();
    await page.locator('#episode-program-select').selectOption(programId);
    await page.getByRole('radio', { name: mode }).click();
    await page.locator('#episode-title-input').fill(title);
    await page.getByLabel('تاريخ البث المقرر').fill(day);
    await page.getByLabel('وقت البدء', { exact: true }).fill(slot);
  };
  const submit = () => page.getByRole('button', { name: 'بدء إعداد الحلقة', exact: true }).click();
  const saved = async (title: string) => {
    await expect.poll(async () => (await episodeByTitle(title))?.d?.title).toBe(title);
    await expect(page.locator('#episode-title-input')).toBeHidden();
    return (await episodeByTitle(title)).d;
  };
  const common = {
    typeId: 'pt-1', typeName: 'نشرة إخبارية', broadcastTime: slot, durationMinutes: 50, status: 'ACTIVE',
    presenterAssignment: 'NONE', presenterId: '', presenterName: '', producerAssignment: 'NONE', producerId: '', producerName: '',
  };
  try {
    const originalBookings = await bookingIds();
    const response = await page.request.post('/api/v1/data/sync', {
      headers: { 'X-NRCS-Client': 'web' },
      data: { ops: [
        { c: 'resources', id: 'studio-' + token, op: 'upsert', baseV: 0,
          d: { id: 'studio-' + token, name: studio, kind: 'STUDIO', isActive: true } },
        { c: 'programs', id: noStudio, op: 'upsert', baseV: 0,
          d: { ...common, id: noStudio, name: 'برنامج بلا استديو ' + token, studioAssignment: 'NONE', studioName: '',
            template: { topics: [{ title: 'موضوع ثابت' }], segments: [
              { title: 'افتتاحية معتمدة', segmentType: 'INTRO', durationSeconds: 45, scriptText: 'نص افتتاحي ثابت', topicIndex: 0, presenterName: broadcaster },
              { title: 'ختام معتمد', segmentType: 'OUTRO', durationSeconds: 15, scriptText: 'نص ختامي ثابت' },
            ] } } },
        { c: 'programs', id: withStudio, op: 'upsert', baseV: 0,
          d: { ...common, id: withStudio, name: 'برنامج باستديو حقيقي ' + token, studioAssignment: 'ASSIGNED', studioName: studio } },
      ] },
    });
    expect(response.ok()).toBe(true);
    expect((await response.json()).results).toMatchObject([{ ok: true }, { ok: true }, { ok: true }]);

    await prepare(noStudio, firstTitle, /حلقة فارغة/);
    await submit();
    const first = await saved(firstTitle);
    await prepare(noStudio, templateTitle, /من قالب البرنامج/);
    await submit();
    const templated = await saved(templateTitle);
    expect(first).toMatchObject({ studioName: '', broadcastDate: day, startTime: slot, durationMinutes: 50 });
    expect(templated).toMatchObject({ studioName: '', broadcastDate: day, startTime: slot, durationMinutes: 50, presenterId: '', presenterName: '' });
    expect(templated.rundown.map((row: Record<string, unknown>) => ({
      title: row.title, presenterName: row.presenterName, scriptText: row.scriptText,
    }))).toEqual([
      { title: 'افتتاحية معتمدة', presenterName: '', scriptText: 'نص افتتاحي ثابت' },
      { title: 'ختام معتمد', presenterName: '', scriptText: 'نص ختامي ثابت' },
    ]);
    expect(templated.rundown[0].topicId).toBe(templated.topics[0].id);
    await expect(conflict).toHaveCount(0);
    expect(await bookingIds()).toEqual(originalBookings);

    await prepare(withStudio, studioFirst, /حلقة فارغة/);
    await submit();
    expect(await saved(studioFirst)).toMatchObject({ studioName: studio, broadcastDate: day, startTime: slot });
    await prepare(withStudio, studioSecond, /حلقة فارغة/);
    await submit();
    await expect(conflict).toContainText(studioFirst);
    expect(await episodeByTitle(studioSecond)).toBeUndefined();
    await page.getByRole('button', { name: 'إلغاء', exact: true }).last().click();
    await expect(conflict).toHaveCount(0);
    expect(await episodeByTitle(studioSecond)).toBeUndefined();
    await submit();
    await expect(conflict).toContainText('موعد بديل مقترح');
    await page.getByLabel('سبب الاحتفاظ بالموعد المتعارض').fill('تجربة تجاوز الموعد');
    await page.getByRole('button', { name: 'حفظ رغم التعارض' }).click();
    expect((await saved(studioSecond)).studioOverride).toMatchObject({
      reason: 'تجربة تجاوز الموعد', userId: expect.any(String), date: day, startTime: slot, studioName: studio,
    });
    expect(await bookingIds()).toEqual(originalBookings);
  } finally { await close(); }
});
