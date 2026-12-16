import { expect, test } from '@playwright/test';
import { openNav, signIn } from './helpers';

test('M039 restores eight deadlines and the active editor on returning to news', async ({browser}) => {
  const { page, close } = await signIn(browser,'admin@akhbar.tv',{serviceWorkers:'block',beforeNavigate:async page=>{
    await page.route(/\/api\/v1\/data(\?.*)?$/, async route => {
      const response = await route.fetch();
      const json = await response.json();
      const c = json.collections;
      if (c?.news?.length) {
        const source = c.news[0];
        const stamp = new Date().toISOString();
        c.news = Array.from({length:8},(_,i)=>({...source,id:'desk-'+i,d:{...source.d,id:'desk-'+i,title:'خبر المواعيد '+i,status:'UNDER_REVIEW',deskAssignment:{userId:'usr-2',userName:'محرر تجريبي',at:stamp}}}));
        c.bulletins=[{...source,id:'bd',d:{id:'bd',title:'نشرة المواعيد',date:stamp.slice(0,10),startTime:'18:00',status:'PLANNING',anchors:[],editorId:'usr-2',createdAt:stamp,updatedAt:stamp}}];
        c.bulletinStories=c.news.map(({id}:{id:string},i:number)=>({...source,id:'bs'+i,d:{id:'bs'+i,title:'قصة '+i,newsId:id,bulletinId:'bd',status:'DRAFT',order:i}}));
      }
      await route.fulfill({response,json});
    });
  }});
  try {
    page.setDefaultTimeout(7000);
    await openNav(page,'الأخبار');
    await page.getByText('أحمال المحررين ومواعيد البث').click();
    const deadlines=page.getByRole('button',{name:/نشرة المواعيد · خبر المواعيد/});
    await expect(deadlines).toHaveCount(5);
    await page.getByRole('button',{name:/عرض مواعيد إضافية · المتبقي 3/}).click();
    await expect(deadlines).toHaveCount(8);
    const editor=page.getByRole('button',{name:/محرر تجريبي · 8/});
    await editor.click();
    await openNav(page,'الرئيسية');
    await openNav(page,'الأخبار');
    await expect(editor).toHaveAttribute('aria-pressed','true');
    await expect(deadlines.last()).toBeVisible();
  } finally {await close();}
});
