import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

async function midone(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('nrcs-ui-style','midone');
    localStorage.setItem('nrcs-theme','dark');
  });
}
async function fit(page: Page) {
  for (const width of [390, 1440]) {
    await page.setViewportSize({width,height:844});
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(2);
  }
  await page.setViewportSize({width:390,height:844});
}
type Row = { id: string; d: any };
type Collections = Record<string, Row[]>;
async function snapshot(page: Page): Promise<Collections> {
  const response = await page.request.get('/api/v1/data');
  expect(response.ok()).toBe(true);
  return (await response.json()).collections;
}
function unseeded(reason:string) {
  test.info().annotations.push({type:'coverage-gap',description:reason});
  console.log('COVERAGE-GAP:',reason);
}

test('existing editorial records preserve nested tabs, exact links and the protected rundown', async ({browser}, info) => {
  test.setTimeout(130_000);
  const account = await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block',viewport:{width:390,height:844},beforeNavigate:midone});
  const {page}=account;
  try {
    const before = await snapshot(page);
    const news=before.news.find(row=>row.id==='nws-3')!;
    expect(news).toBeTruthy();
    await page.goto('/news/'+news.id);
    await expect(page.locator('#news-headline-input')).toHaveValue(news.d.title);
    await expect(page.locator('.midone-news-editor')).toBeVisible();
    const timeline = page.getByRole('tab',{name:/المونتاج/});
    await timeline.click();
    await expect(timeline).toHaveAttribute('aria-selected','true');
    await fit(page);
    await page.getByRole('tab',{name:'تحرير الخبر',exact:true}).click();
    await expect(page.locator('#news-headline-input')).toHaveValue(news.d.title);
    await page.screenshot({path:info.outputPath('existing-news-dark-phone.png')});

    const programme=before.programs.find(row=>row.id==='prg-1')!;
    expect(programme).toBeTruthy();
    await page.goto('/programs/'+programme.id);
    await expect(page.getByRole('heading',{name:programme.d.name,exact:true})).toBeVisible();
    const sections=page.getByRole('combobox',{name:'أقسام البرنامج'});
    for (const [key, heading] of [
      ['episodes','حلقات البرنامج وجداول الرانداون'],
      ['template','هيكل القالب التحريري المعياري للبرنامج'],
      ['team','المنتج المنفذ'],
      ['overview','الرؤية التحريرية وأهداف البرنامج'],
    ]) {
      await sections.selectOption(key);
      await expect(page.getByText(heading,{exact:true}).first()).toBeVisible();
      await fit(page);
    }
    await page.screenshot({path:info.outputPath('programme-detail-dark-phone.png')});

    const episode=before.episodes.find(row=>row.id==='ep-101')!;
    expect(episode.d.rundown.length).toBeGreaterThan(0);
    const segmentId=episode.d.rundown[0].id;
    await page.goto('/episodes/'+episode.id+'/segments/'+encodeURIComponent(segmentId));
    await expect(page.locator('#episode-tab-RUNDOWN')).toHaveAttribute('aria-pressed','true');
    await expect(page.locator('#app-main')).toHaveAttribute('data-layout','broadcast');
    await expect(page.locator('[data-sortable-item="'+segmentId+'"]')).toBeVisible();
    await expect(page.locator('[data-midone-preparation="true"]')).toHaveCount(0);
    await fit(page);

    const bulletin=before.bulletins.find(row=>row.id==='bul-demo-main')!;
    const story=before.bulletinStories.find(row=>row.id==='bst-demo-2')!;
    expect(bulletin&&story).toBeTruthy();
    await page.goto('/bulletins/'+bulletin.id+'?story='+story.id);
    const storyEditor=page.getByTestId('story-editor');
    await expect(storyEditor.locator('#story-slug')).toHaveValue(story.d.slug);
    await expect(storyEditor.locator('#story-script')).toHaveValue(story.d.script);
    await expect(page.locator('#app-main')).toHaveAttribute('data-layout','broadcast');
    await fit(page);
    await page.screenshot({path:info.outputPath('bulletin-story-dark-phone.png')});
    const after=await snapshot(page);
    for (const key of ['news','programs','episodes','bulletins','bulletinStories']) {
      expect(after[key].map(row=>row.d)).toEqual(before[key].map(row=>row.d));
    }
    expect(account.errors).toEqual([]);
  } finally {await account.page.context().close();}
});

test('seeded work and administrative detail links render without new content or external storage access', async ({browser}, info) => {
  test.setTimeout(110_000);
  const account=await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block',viewport:{width:390,height:844},beforeNavigate:midone});
  const {page}=account;
  try {
    const data=await snapshot(page);
    const task=data.tasks.find(row=>row.id==='tsk-1')!;
    await page.goto('/tasks/'+task.id);
    const taskRow=page.locator('[data-task-id="'+task.id+'"]');
    await expect(taskRow).toBeVisible();
    await taskRow.getByRole('button',{name:task.d.title,exact:true}).click();
    const details=page.getByRole('dialog',{name:task.d.title,exact:true});
    await expect(details).toBeVisible();
    await expect(details.getByRole('button',{name:'إغلاق تفاصيل المهمة'})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(details).toBeHidden();
    await fit(page);
    await page.screenshot({path:info.outputPath('existing-task-phone.png')});
    for(const [collection,route] of [['requests','requests'],['productionCards','cards']] as const) {
      const record=data[collection]?.find(row=>!row.d.deletedAt);
      if(!record){unseeded(collection+' has no visible seeded record; no creation performed');continue;}
      await page.goto('/'+route+'/'+encodeURIComponent(record.id));
      await expect(page.getByText(record.d.title,{exact:true}).first()).toBeVisible();
      await fit(page);
    }

    await page.goto('/roster/handover');
    await expect(page.getByRole('tab',{name:'تسليم الوردية'}).or(page.getByRole('combobox',{name:'عرض جدول الدوام'})).first()).toBeVisible();
    const handover=data.shiftHandovers?.find(row=>!row.d.deletedAt);
    if(handover){
      await page.goto('/roster/handover/'+encodeURIComponent(handover.id));
      await expect(page.getByRole('dialog',{name:handover.d.title})).toBeVisible();
      await page.keyboard.press('Escape');
    }else unseeded('No seeded handover; handover view checked, record drawer not asserted');
    await fit(page);

    const destinationResponse=await page.request.get('/api/v1/storage/destinations');
    expect(destinationResponse.ok()).toBe(true);
    const destinations=(await destinationResponse.json()).data;
    await page.goto('/media-storage');
    await expect(page.getByRole('heading',{name:'مجلدات التخزين',exact:true})).toBeVisible();
    await fit(page);
    if(!destinations.length) unseeded('No storage destinations seeded; external folder browse not attempted');
    else unseeded('Storage destinations exist; external access intentionally excluded');

    await page.goto('/media/graphics-studio');
    await expect(page.getByRole('region',{name:'مسوداتي في الجرافيك'})).toBeVisible();
    await fit(page);
    await page.screenshot({path:info.outputPath('graphics-studio-dark-phone.png')});
    await page.goto('/messages/general');
    await expect(page.getByRole('log',{name:'الرسائل',exact:true})).toBeVisible();
    await expect(page.getByLabel('نص الرسالة',{exact:true})).toBeVisible();
    await fit(page);

    await page.goto('/users/sessions');
    await expect(page.getByRole('tab',{name:'الجلسات',exact:true})).toHaveAttribute('aria-selected','true');
    await expect(page.getByRole('tabpanel',{name:'الجلسات',exact:true})).toBeVisible();
    await fit(page);
    await page.screenshot({path:info.outputPath('sessions-dark-phone.png')});
    expect(account.errors).toEqual([]);
  } finally {await account.page.context().close();}
});

test('Midone staff cannot open admin sessions or restricted diagnostic routes', async ({browser}) => {
 const account=await signIn(browser,'journalist@akhbar.tv',{serviceWorkers:'block',viewport:{width:390,height:844},beforeNavigate:midone});
 try {
   const {page}=account;
   await page.goto('/users/sessions');
   await expect(page.getByRole('tab',{name:'الجلسات',exact:true})).toHaveCount(0);
   expect((await page.request.get('/api/v1/admin/sessions')).status()).toBe(403);
   for(const route of ['/database','/tests']){
     await page.goto(route);
     await expect(page.getByRole('heading',{name:/هذه الصفحة ليست ضمن صفحات دورك|هذه الوحدة غير متاحة/})).toBeVisible();
     await expect(page.locator('[data-midone-admin="database"], [data-midone-admin="tests"]')).toHaveCount(0);
     await fit(page);
   }
   expect(account.errors).toEqual([]);
 } finally {await account.page.context().close();}
});
