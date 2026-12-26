import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('slide assistant sends only the explicit brief and requires corrected evidence, review and confirmation before replacing a reversible project', async ({ browser }) => {
  const { page, close, errors } = await signIn(browser, 'admin@akhbar.tv', {
    serviceWorkers: 'block', viewport: { width: 1366, height: 900 },
  });
  try {
    const sent: Record<string, unknown>[] = [];
    const unexpected: string[] = [];
    const model = 'local-test';
    const requestKey = '1750000000000.13d7d5f3-7627-4d12-a44b-10b4820041a8';
    const source = 'تقرير المركز التجريبي';
    const headline = 'زيارات المركز';
    const content = 'سجّل المركز 24 زيارة. انتهت الجولة.';
    const task = 'ابدأ بعدد الزيارات';
    const privateScript = 'هذا تعليق داخلي غير مرفق بالمادة';
    const scenes = [
      {kind:'figure',heading:'عدد الزيارات',text:'99',evidence:'سجّل المركز 24 زيارة',narration:'سجّل المركز 24 زيارة',seconds:4},
      {kind:'end',heading:'الختام',text:'انتهت الجولة',evidence:'انتهت الجولة',narration:'انتهت الجولة',seconds:4},
    ];
    await page.route('**/api/v1/ai-workspace/**', route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname.endsWith('/generation') && req.method()==='GET' && !url.search) {
        return route.fulfill({ json: { data: { enabled:true, allowedModels:[model], defaultModel:model,
          requestKey, capabilities:{temporaryChat:true} } } });
      }
      if (url.pathname.endsWith('/temporary/generate') && req.method()==='POST' && !url.search) {
        sent.push(req.postDataJSON());
        const events = [{type:'accepted',id:'test-turn',createdAt:Date.now(),model},
          {type:'delta',text:JSON.stringify({scenes})},{type:'complete'}];
        return route.fulfill({ contentType:'text/event-stream',
          body: events.map(event=>'data: '+JSON.stringify(event)+'\n\n').join('') });
      }
      unexpected.push(req.method()+' '+url.pathname);
      return route.abort();
    });
    await page.goto('/media/auto-graphics');
    const work = page.locator('.ag-work');
    const projectTitle = work.getByLabel('عنوان الفيديو');
    const originalTitle = await projectTitle.inputValue();
    const originalCount = await work.locator('.ag-cuts button').count();
    await work.getByLabel('نص التعليق', {exact:true}).fill(privateScript);
    await work.getByRole('button',{ name:'مساعد الشرائح',exact:true }).click();
    const assistant = work.getByRole('region',{ name:'مساعد الشرائح' });
    await assistant.getByLabel('عنوان المقترح').fill(headline);
    await assistant.getByLabel('مرجع المادة').fill(source);
    await assistant.getByLabel('نص المصدر').fill(content);
    await assistant.getByLabel('توجيه للمساعد').fill(task);
    await assistant.getByLabel('مدة المقترح بالثواني').fill('8');
    await assistant.getByLabel('أسلوب الشرائح').selectOption('news');
    await assistant.getByLabel('مقاس العرض').selectOption('16:9');
    await expect(assistant.getByLabel('النموذج')).toHaveValue('ollama:'+model);
    expect(sent).toHaveLength(0);
    await assistant.getByRole('button',{name:'اقتراح الشرائح'}).click();
    const suggestions = assistant.locator('.ag-suggestion');
    await expect(suggestions).toHaveCount(2);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({ text:expect.any(String), model, requestKey, useMemory:false, useSharedMemory:false,
      useProjectMemory:false, useTools:false, temporaryHistory:[], evidence:[] });
    const prompt = String(sent[0]?.text);
    expect(prompt).not.toContain(privateScript);
    expect(JSON.parse(prompt.split('\n').at(-1)!)).toEqual({
      title:headline, source, task, material:content, aspect:'16:9', style:'news', duration:8,
    });
    await expect(assistant.getByText('هناك رقم لا يطابق المقتطف')).toBeVisible();
    for (const choice of await suggestions.getByRole('checkbox').all()) await choice.check();
    const reviewed = assistant.getByRole('checkbox',{name:'راجعت النصوص والأرقام ومصادرها'});
    const approve = assistant.getByRole('button',{name:'اعتماد المحدد'});
    await expect(reviewed).toBeDisabled();
    await expect(approve).toBeDisabled();
    await expect(projectTitle).toHaveValue(originalTitle);
    await suggestions.first().getByText('تعديل المقترح').click();
    await suggestions.first().getByRole('textbox',{name:'النص',exact:true}).fill('24');
    await expect(assistant.getByLabel('معاينة الشرائح المختارة')).toBeVisible();
    await expect(approve).toBeDisabled();
    await reviewed.check();
    await approve.click();
    const confirm = page.getByRole('alertdialog').getByRole('button',{name:'تطبيق على المشروع',exact:true});
    await expect(confirm).toBeVisible();
    await expect(projectTitle).toHaveValue(originalTitle);
    await confirm.click();
    await expect(projectTitle).toHaveValue(headline);
    await expect(work.locator('.ag-cuts button')).toHaveCount(2);
    await expect(work.getByLabel('نص التعليق',{exact:true})).toHaveValue(scenes.map(scene=>scene.narration).join('\n'));
    await work.getByRole('button',{name:'تراجع',exact:true}).click();
    await expect(projectTitle).toHaveValue(originalTitle);
    await expect(work.getByLabel('نص التعليق',{exact:true})).toHaveValue(privateScript);
    await expect(work.locator('.ag-cuts button')).toHaveCount(originalCount);
    expect(sent).toHaveLength(1);
    expect(unexpected).toEqual([]);
    expect(errors).toEqual([]);
  } finally { await close(); }
});
