import { expect, test } from '@playwright/test';
import { signIn } from './helpers';
import { sync } from './work-controls-helpers';

test('news table sorting, date bounds, cleared filters and a different account restore exact scoped rows', async ({browser}) => {
  const admin = await signIn(browser,'admin@akhbar.tv',{viewport:{width:1440,height:900},timezoneId:'UTC',serviceWorkers:'block'});
  let reporter: Awaited<ReturnType<typeof signIn>> | undefined;
  try {
    const {page} = admin;
    const state = (await (await page.request.get('/api/v1/data')).json()).collections;
    const settings = state.settings[0];
    const author = state.users.find((r:any)=>r.d.email==='reporter@akhbar.tv');
    const prefix = 'تجربة ترتيب أخبار';
    const stamp = new Date().toISOString();
    const seed = state.news[0].d;
    const items = [10,2,3].map((num,index)=>({
      ...seed, id:'qa-perf-news-'+num, title:prefix+' '+num, shortTitle:'خبر تجريبي '+num,
      status:'DRAFT', isBreaking:false, deletedAt:undefined, scheduledDate:undefined, embargoUntil:undefined,
      workflowLogs:[], createdAt:stamp, updatedAt:stamp, authorId:index===0?author.id:'usr-1',
      authorName:index===0?author.d.fullName:'اختبار إداري',
    }));
    await sync(page, [
      {c:'settings',op:'upsert',id:settings.id,baseV:settings.v,d:{...settings.d,defaultTimezone:'UTC',dateTime:{...settings.d.dateTime,timeBasis:'station'}}},
      ...items.map(item=>({c:'news',op:'upsert',id:item.id,d:item})),
    ]);
    const getRows = async (p:typeof page) => (await (await p.request.get('/api/v1/data')).json()).collections.news
      .filter((r:any)=>r.id.startsWith('qa-perf-news-')).map((r:any)=>r.d);
    const saved = await getRows(page);
    expect(saved).toHaveLength(3);
    const dates = saved.map((r:any)=>r.updatedAt.slice(0,10)).sort();
    await page.goto('/news');
    const search = page.getByRole('searchbox',{name:'البحث في الأخبار',exact:true});
    await search.fill(prefix);
    const ids = () => page.locator('tr[data-news-id^="qa-perf-news-"]').evaluateAll(rows=>rows.map(r=>r.getAttribute('data-news-id')));
    await expect.poll(ids).toHaveLength(3);
    const sortHeader = page.getByRole('columnheader',{name:'عنوان الخبر والموضوع',exact:true});
    const sort = sortHeader.getByRole('button',{name:'عنوان الخبر والموضوع',exact:true});
    // Move focus out of the live-search suggestion box before activating a column.
    await sort.focus();
    await sort.press('Enter');
    await expect(sortHeader).toHaveAttribute('aria-sort','ascending');
    await expect.poll(ids).toEqual(['qa-perf-news-2','qa-perf-news-3','qa-perf-news-10']);
    await sort.click();
    await expect(sortHeader).toHaveAttribute('aria-sort','descending');
    await expect.poll(ids).toEqual(['qa-perf-news-10','qa-perf-news-3','qa-perf-news-2']);

    const filters = page.locator('button[aria-controls="news-advanced-filters"]');
    if (await filters.getAttribute('aria-expanded')!=='true') await filters.click();
    const from = page.getByLabel('من تاريخ:',{exact:true});
    const to = page.getByLabel('إلى تاريخ:',{exact:true});
    await from.fill(dates[0]);
    await to.fill(dates.at(-1));
    await expect.poll(ids).toHaveLength(3);
    await to.fill('');
    await from.fill('2099-01-01');
    await expect.poll(ids).toHaveLength(0);
    await from.fill('');
    await expect.poll(ids).toEqual(['qa-perf-news-10','qa-perf-news-3','qa-perf-news-2']);
    await page.getByRole('checkbox',{name:'أخباري فقط'}).check();
    await expect.poll(ids).toEqual(saved.filter((r:any)=>r.authorId==='usr-1').sort((a:any,b:any)=>b.title.localeCompare(a.title,'ar',{numeric:true,sensitivity:'base'})).map((r:any)=>r.id));
    await page.getByRole('checkbox',{name:'أخباري فقط'}).uncheck();
    await expect.poll(ids).toHaveLength(3);

    reporter = await signIn(browser,'reporter@akhbar.tv',{viewport:{width:390,height:844},timezoneId:'UTC',serviceWorkers:'block'});
    await reporter.page.goto('/news');
    await reporter.page.getByRole('searchbox',{name:'البحث في الأخبار',exact:true}).fill(prefix);
    const scoped = await getRows(reporter.page);
    const mobileRows = () => reporter!.page.locator('tr[data-news-id^="qa-perf-news-"]').evaluateAll(rows=>rows.map(r=>r.getAttribute('data-news-id')).sort());
    await expect.poll(mobileRows).toEqual(scoped.map((r:any)=>r.id).sort());
    const own = reporter.page.getByRole('checkbox',{name:'أخباري فقط'});
    await own.focus(); // Close the live-search suggestion box without moving the target during a click.
    await own.check();
    await expect(own).toBeChecked();
    await expect.poll(mobileRows).toEqual(scoped.filter((r:any)=>r.authorId===author.id).map((r:any)=>r.id).sort());
    expect([...admin.errors,...reporter.errors]).toEqual([]);
  } finally { await reporter?.close(); await admin.close(); }
});
