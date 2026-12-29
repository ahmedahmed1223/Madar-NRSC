import assert from 'node:assert/strict';
import { join } from 'node:path';

// The local host serves the embedded web assets. Never open a station or use credentials.
export async function checkWebInterface(context, portable, out) {
  const url = new URL(portable);
  url.search = '';
  const page = await context.newPage();
  await page.goto(url.href);
  const story = {version:1, title:'إعدادات العرض', active:0, items:[
    {id:'a', title:'النص', text:'تحديث الأخبار التالية. '.repeat(24).trim()},
    {id:'b', title:'Play', text:'This is the second story for a local rehearsal.'},
  ]};
  await page.locator('#import').click();
  await page.locator('#file').setInputFiles({name:'studio.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(story))});
  await page.locator('#editor button[type=submit]').click();
  const [glass] = await Promise.all([page.waitForEvent('popup'),page.locator('#display').click()]);
  await glass.locator('#paper').filter({hasText:story.items[0].text}).waitFor();
  await page.locator('#seek').fill('450');
  const set = async language => {
    await page.locator('#language').selectOption(language);
    await glass.locator('html[lang="'+language+'"]').waitFor();
    for(const doc of [page,glass]) {
      assert.equal(await doc.locator('#program').textContent(),story.title);
      assert.equal(await doc.locator('#title').textContent(),story.items[0].title);
      assert.equal(await doc.locator('#paper').textContent(),story.items[0].text);
      assert.equal(await doc.locator('#seek').inputValue(),'450');
      assert.equal(await doc.locator('#paper').evaluate(el=>getComputedStyle(el).direction),'rtl');
    }
  };
  for(const language of ['en','ar','en']) {
    await set(language);
    for(const width of [320,390,768,1024,1440]) {
      await page.setViewportSize({width,height:width===320?640:800});
      const clipped = await page.evaluate(()=>[...document.querySelectorAll('header button,footer button,#language,#seek,#fontDown,#fontUp')]
        .filter(el=>{const rect=el.getBoundingClientRect();return rect.width>0&&(rect.left<-.5 || rect.right>innerWidth+.5||rect.bottom>innerHeight+.5);}).map(el=>el.id));
      assert.deepEqual(clipped,[],language+' '+width+' clipped '+clipped);
      if([320,390,1440].includes(width)) await page.screenshot({path:join(out,'web-'+language+'-'+width+'.png')});
    }
  }
  await page.locator('#stage').focus();
  await page.keyboard.press('ArrowRight');
  await glass.locator('#paper').filter({hasText:story.items[1].text}).waitFor();
  assert.equal(await glass.locator('#paper').evaluate(el=>getComputedStyle(el).direction),'ltr');
  await glass.screenshot({path:join(out,'english-presenter.png')});
  await page.keyboard.press('ArrowLeft');
  await page.locator('#options').click();
  await page.locator('#layouts summary').click();
  await page.locator('#layoutName').fill('Studio');
  await page.locator('#saveLayout').click();
  await page.locator('#defaultLayout').click();
  await page.locator('#size').fill('110');
  await page.locator('#settings .close.primary').click();
  await page.locator('#toggle').click();
  await page.locator('#options').click();
  await page.locator('#applyLayout').click();
  assert.equal(await page.locator('#size').inputValue(),'110');
  assert.equal(await page.locator('#mode').textContent(),'Reading');
  assert.match(await page.locator('#layoutStatus').textContent(),/Pause reading/);
  await page.locator('#settings .close.primary').click();
  await page.locator('#toggle').click();
  const saved=await page.evaluate(()=>localStorage.getItem('madar.prompter.display.v1'));
  assert(!saved.includes(story.title)&&!saved.includes('presenterControl'));
  await glass.close();
  await page.reload();
  assert.equal(await page.locator('html').getAttribute('lang'),'en');
  assert.equal(await page.locator('#size').inputValue(),'76');
  await page.locator('#options').click();
  await page.locator('#layouts summary').click();
  await page.locator('#deleteLayout').click();
  assert.equal(await page.locator('#deleteLayout').textContent(),'Confirm delete');
  await page.locator('#deleteLayout').click();
  assert(await page.locator('#layoutList').isDisabled());
  await page.locator('#settings .close.primary').click();
  await page.locator('#language').selectOption('ar');
  await page.reload();
  assert.equal(await page.locator('html').getAttribute('dir'),'rtl');
  const key = 'madar.prompter.display.v1';
  for (const corrupt of ['{','null','{"layouts":[{}]}','{"layouts":null}','{"size":280}']) {
    await page.evaluate(([key,value])=>localStorage.setItem(key,value),[key,corrupt]);
    await page.reload();
    assert(await page.locator('#saveLayout').isDisabled());
    assert(await page.locator('#resetLayout').isDisabled());
    assert.match(await page.locator('#layoutStatus').textContent(),/لهذه الجلسة فقط/);
    await page.locator('#fontUp').click();
    assert.equal(await page.evaluate(key=>localStorage.getItem(key),key),corrupt);
  }
  await page.evaluate(key=>localStorage.removeItem(key),key);
  await page.reload();
  assert(await page.locator('#saveLayout').isEnabled());
  await page.evaluate(([key,value])=>localStorage.setItem(key,value),[key,saved]);
  await page.locator('#fontUp').click();
  assert.equal(await page.evaluate(key=>localStorage.getItem(key),key),saved,'Never replace settings changed in a second tab');
  await page.reload();
  assert.equal(await page.locator('#layoutList option').first().textContent(),'★ Studio');
  await page.addInitScript(key=>{
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function(name) {
      if (name===key) throw new Error('Storage temporarily unavailable');
      return get.call(this,name);
    };
  },key);
  await page.reload();
  await page.locator('#fontUp').click();
  assert(await page.locator('#saveLayout').isDisabled());
  assert.equal(await page.evaluate(key=>localStorage[key],key),saved,'A failed web read blocks destructive writes');
  console.log('PASS Arabic/English web interface, editorial content and direction, display safety, responsive controls, named presets');
}
