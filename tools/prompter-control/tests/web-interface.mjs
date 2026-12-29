import assert from 'node:assert/strict';
import { join } from 'node:path';

async function checkPresentation(context, url, out) {
  const page = await context.newPage();
  await page.setViewportSize({width:1440,height:900});
  await page.goto(url);
  const text = 'أهلاً بكم في نشرة الأخبار. '.repeat(16).trim();
  const first='تمهّل قبل الانتقال إلى التقرير', second='Pause for the guest';
  const script = {version:1,title:'نشرة تجريبية',active:0,items:[
    {id:'1',title:'الافتتاح',text:'[كاميرا سرية] '+text, presenterNote:first+' [تعليق سري]',directorNotes:'خاص',notes:'خاص'},
    {id:'2',title:'الضيف',text:'نستضيف الآن مراسلنا في الاستوديو.',presenterNote:second},
    {id:'3',title:'الختام',text:'إلى اللقاء.',presenterNote:'a'.repeat(301),notes:'خاص'},
  ]};
  await page.locator('#import').click();
  await page.locator('#file').setInputFiles({name:'news.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(script))});
  await page.locator('#editor button[type=submit]').click();
  await page.locator('#noteText').filter({hasText:first}).waitFor();
  assert.equal(await page.locator('#noteMode').inputValue(),'control');
  assert.equal(await page.locator('#paper').textContent(),text);
  assert.doesNotMatch(await page.locator('body').innerText(),/خاص|تعليق سري|كاميرا سرية/);
  await page.screenshot({path:join(out,'notes-controller.png')});
  await page.setViewportSize({width:320,height:640});
  assert(await page.evaluate(()=>document.querySelector('#noteBar').scrollWidth<=innerWidth));
  await page.screenshot({path:join(out,'notes-phone.png')});
  await page.setViewportSize({width:1440,height:900});
  const [glass] = await Promise.all([page.waitForEvent('popup'),page.locator('#display').click()]);
  await glass.locator('#paper').filter({hasText:text}).waitFor();
  assert.equal(await glass.locator('#noteBar').isVisible(),false);
  assert(!(await glass.locator('body').textContent()).includes(first));
  const fullscreen = async (doc,enter) => doc.waitForFunction(on=>Boolean(document.fullscreenElement)===on,enter);
  await page.locator('#full').click();
  await fullscreen(page,true);
  assert.equal(await page.locator('#noteBar').isVisible(),false);
  await page.keyboard.press('f');
  await fullscreen(page,false);
  await page.locator('#noteBar').waitFor();
  await glass.locator('#stage').dblclick();
  await fullscreen(glass,true);
  await glass.keyboard.press('f');
  await fullscreen(glass,false);
  const mode = async name => {
    await page.locator('#options').click();
    await page.locator('#noteMode').selectOption(name);
    await page.locator('#settings .close.primary').click();
  };
  await page.locator('#seek').fill('450');
  const remaining=await page.locator('#left').textContent();
  await mode('cue');
  await glass.locator('#noteText').filter({hasText:first}).waitFor();
  for(const doc of [page,glass]){
    assert.equal(await doc.locator('#paper').textContent(),text);
    assert.equal(await doc.locator('#seek').inputValue(),'450');
    assert.equal(await doc.locator('#left').textContent(),remaining);
    assert.equal(await doc.locator('#speed').inputValue(),'130');
    assert(await doc.evaluate(()=>document.querySelector('#reading').getBoundingClientRect().bottom<=
      document.querySelector('#noteBar').getBoundingClientRect().top+1));
  }
  await glass.screenshot({path:join(out,'notes-cue.png')});
  await page.locator('#seek').fill('0');
  await mode('inline');
  await glass.locator('#inlineCue span').filter({hasText:first}).waitFor();
  assert(await glass.evaluate(()=>{
    const cue=document.querySelector('#inlineCue').getBoundingClientRect();
    return cue.height>0 && cue.top>0 && cue.bottom<=document.querySelector('[data-word="0"]').getBoundingClientRect().top+1;
  }));
  await glass.screenshot({path:join(out,'notes-inline.png')});
  await page.locator('#full').click();
  await fullscreen(page,true);
  await page.locator('#inlineCue span').filter({hasText:first}).waitFor();
  await page.keyboard.press('f');
  await fullscreen(page,false);
  await page.locator('#noteBar').waitFor();
  await page.locator('#language').selectOption('en');
  await glass.locator('html[lang=en]').waitFor();
  assert.equal(await glass.locator('#inlineCue strong').textContent(),'Cue');
  await page.locator('#next').click();
  await glass.locator('#inlineCue span').filter({hasText:second}).waitFor();
  await page.locator('#blank').click();
  await glass.locator('body.black').waitFor({state:'attached'});
  for (const doc of [page,glass]) {
    assert.equal(await doc.locator('#noteText').textContent(),'');
    assert.equal(await doc.locator('#inlineCue span').textContent(),'');
  }
  await page.locator('#blank').click();
  await glass.locator('#inlineCue span').filter({hasText:second}).waitFor();
  await page.locator('#hideNote').click();
  await glass.locator('#inlineCue').waitFor({state:'hidden'});
  await page.locator('#next').click();
  await glass.locator('#paper').filter({hasText:'إلى اللقاء.'}).waitFor();
  assert.equal(await page.locator('#noteText').textContent(),'');
  assert.equal(await glass.locator('#inlineCue span').textContent(),'');
  await page.locator('#prev').click();
  await glass.locator('#inlineCue span').filter({hasText:second}).waitFor();
  await mode('off');
  await glass.locator('#inlineCue').waitFor({state:'hidden'});
  assert.equal(await page.locator('#noteBar').isVisible(),false);
  await mode('cue');
  await glass.locator('#noteText').filter({hasText:second}).waitFor();
  await page.locator('#open').click();
  await page.locator('#file').setInputFiles({name:'replacement.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(script))});
  await page.locator('#editor button[type=submit]').click();
  await glass.locator('#paper').filter({hasText:text}).waitFor();
  assert.equal(await page.locator('#noteMode').inputValue(),'control');
  assert.equal(await glass.locator('#noteText').textContent(),'');
  await page.locator('#language').selectOption('ar');
  await glass.close();
  await page.close();
  console.log('PASS operator and glass full screen, authorized notes only, cue separation, inline placement, timing, hide/blank and story transitions');
}

// The local host serves the embedded web assets. Never open a station or use credentials.
export async function checkWebInterface(context, portable, out) {
  const url = new URL(portable);
  url.search = '';
  await checkPresentation(context,url.href,out);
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
  await page.locator('#seek').fill('450');
  await page.locator('#speed').fill('135');
  await page.locator('#options').click();
  await page.locator('#layouts summary').click();
  await page.locator('#layoutName').fill('Studio');
  await page.locator('#saveLayout').click();
  await page.locator('#defaultLayout').click();
  await page.locator('#settings .close.primary').click();
  await page.locator('#speed').fill('98');
  await page.locator('#options').click();
  await page.locator('#size').fill('100');
  await page.locator('#presenterControl').check();
  await page.locator('#layoutName').fill('الضيف');
  await page.locator('#saveLayout').click();
  const apply = async (index, size, speed, permission) => {
    await page.locator('#layoutList').selectOption({index});
    await page.locator('#applyLayout').click();
    await glass.waitForFunction(([size,speed,permission]) =>
      getComputedStyle(document.querySelector('#paper')).fontSize === size+'px' &&
      document.querySelector('#speed').value === String(speed) &&
      document.body.classList.contains('canDrive') === permission, [size,speed,permission]);
    assert.equal(await page.locator('#presenterControl').isChecked(),permission);
    for (const doc of [page,glass]) {
      assert.equal(await doc.locator('#size').inputValue(),String(size));
      assert.equal(await doc.locator('#rate').textContent(),speed+' wpm');
      assert.equal(await doc.locator('#seek').inputValue(),'450');
      assert.equal(await doc.locator('#paper').textContent(),story.items[0].text);
    }
  };
  await apply(0,76,135,true);
  await page.locator('#presenterControl').uncheck();
  await apply(1,100,98,false);
  await page.locator('#layoutList').selectOption({index:0});
  await page.locator('#size').fill('110');
  await page.locator('#settings .close.primary').click();
  await page.locator('#toggle').click();
  await page.locator('#options').click();
  await page.locator('#applyLayout').click();
  assert.equal(await page.locator('#size').inputValue(),'110');
  assert.equal(await page.locator('#speed').inputValue(),'98');
  assert.equal(await page.locator('#mode').textContent(),'Reading');
  assert.match(await page.locator('#layoutStatus').textContent(),/Pause reading/);
  await page.locator('#settings .close.primary').click();
  await page.locator('#toggle').click();
  const saved=await page.evaluate(()=>localStorage.getItem('madar.prompter.display.v1'));
  assert(!saved.includes(story.title)&&!saved.includes('presenterControl'));
  const drop = async (doc,names,body='مادة خاصة بالتجربة') => {
    const blocked = await doc.evaluate(({names,body})=>{
      const dataTransfer = new DataTransfer();
      for(const name of names) dataTransfer.items.add(new File([body==='oversize'?new Uint8Array(4194305):body],name));
      const target = document.querySelector('dialog[open] #file') || document.querySelector('#stage');
      for(const type of ['dragover','drop']) {
        if (target.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer}))) return false;
      }
      return true;
    },{names,body});
    assert(blocked, 'Drop cannot navigate away from the controller or presenter');
  };
  await drop(glass,['test.txt']);
  assert.equal(await glass.locator('#files').isVisible(),false);
  await page.locator('#toggle').click();
  await drop(page,['test.txt']);
  assert.equal(await page.locator('#mode').textContent(),'Reading');
  await page.locator('#toggle').click();
  await page.locator('#seek').fill('450');
  await drop(page,['demo.mp4']);
  await drop(page,['1.txt','2.json']);
  await drop(page,['big.txt'],'oversize');
  assert.equal(await page.locator('#files').isVisible(),false);
  await drop(page,['broken.json'],'{');
  await page.locator('#editor button[type=submit]').click();
  await page.locator('#fileMessage').filter({hasText:/Invalid prompter/}).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#open').click();
  await page.locator('#copy').fill('keep this draft');
  await drop(page,['test.txt']);
  assert.equal(await page.locator('#copy').inputValue(),'keep this draft');
  assert.equal(await page.locator('#file').evaluate(el=>el.files.length),0);
  await page.locator('#copy').fill('');
  await drop(page,['test.txt']);
  await drop(page,['another.txt']);
  assert.equal(await page.locator('#file').evaluate(el=>el.files[0].name),'test.txt');
  await page.keyboard.press('Escape');
  await drop(page,['News.JSON'],JSON.stringify({...story,active:1}));
  assert(await page.locator('#files').isVisible());
  assert.equal(await page.locator('#seek').inputValue(),'450');
  assert.equal(await glass.locator('#paper').textContent(),story.items[0].text);
  await page.screenshot({path:join(out,'drop-review.png')});
  await page.locator('#editor button[type=submit]').click();
  await glass.locator('#paper').filter({hasText:story.items[1].text}).waitFor();
  assert.equal(await page.locator('#mode').textContent(),'Paused');
  assert.equal(await page.locator('#presenterControl').isChecked(),false);
  console.log('PASS local drops, presenter/playing safety, type, size, pending draft, review and explicit import');
  await glass.close();
  await page.reload();
  assert.equal(await page.locator('html').getAttribute('lang'),'en');
  assert.equal(await page.locator('#size').inputValue(),'76');
  assert.equal(await page.locator('#speed').inputValue(),'135');
  assert.equal(await page.locator('#presenterControl').isChecked(),false);
  assert.equal(await page.locator('#paper').textContent(),'');
  assert.deepEqual(await page.locator('#layoutList option').allTextContents(),['★ Studio','الضيف']);
  console.log('PASS named profiles switched on controller and presenter: 76 px / 135 wpm, 100 px / 98 wpm. Default returned to 76 / 135 on restart.');
  await page.locator('#options').click();
  await page.locator('#layouts summary').click();
  await page.locator('#deleteLayout').click();
  assert.equal(await page.locator('#deleteLayout').textContent(),'Confirm delete');
  await page.locator('#deleteLayout').click();
  assert.equal(await page.locator('#layoutList option').first().textContent(),'الضيف');
  await page.locator('#deleteLayout').click();
  await page.locator('#deleteLayout').click();
  assert(await page.locator('#layoutList').isDisabled());
  await page.locator('#settings .close.primary').click();
  await page.locator('#language').selectOption('ar');
  await page.reload();
  assert.equal(await page.locator('html').getAttribute('dir'),'rtl');
  await page.setViewportSize({width:390,height:800});
  await drop(page,['اختبار.txt']);
  assert.match(await page.locator('#dropHint').textContent(),/أفلته هنا/);
  await page.screenshot({path:join(out,'drop-arabic.png')});
  await page.locator('#editor button[type=submit]').click();
  await page.locator('#paper').filter({hasText:'مادة خاصة بالتجربة'}).waitFor();
  assert.equal(await page.locator('#mode').textContent(),'متوقف');
  await page.setViewportSize({width:1440,height:800});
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
