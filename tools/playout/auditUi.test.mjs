// Exercise the actual controller with a private in-memory IPC double. No media
// files, output engine, Electron profile, log folder or network are involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { freshState } from './model.mjs';

async function openAuditDesk(t) {
  const browser = await chromium.launch({headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({offline:true, viewport:{width:900,height:580}});
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{
    const {origin,pathname} = new URL(route.request().url());
    if (origin !== 'https://madar.test' || !/^\/[\w-]+\.(html|css|mjs)$/.test(pathname)) return route.abort();
    const body = await readFile(new URL(pathname.slice(1),import.meta.url));
    const contentType = pathname.endsWith('.mjs')?'text/javascript':pathname.endsWith('.css')?'text/css':'text/html';
    await route.fulfill({body,contentType});
  });
  const state = freshState();
  state.lists[0].rows = [{
    id:'clip-1', title:'Private headline', fileName:'C:\\private\\footage.mp4',
    kind:'video', src:'/synthetic.mp4', duration:10, inSec:0, outSec:10, end:'hold',
    source:{kind:'bulletin',id:'show-1',itemId:'story-1',reference:'private-reference'},
  }];
  await page.addInitScript(data=>{
    const status = JSON.parse(sessionStorage.auditStatus ?? 'null') ??
      {sizeMB:10,days:30,archive:true,bytes:1572864,archives:2,archiveBytes:2097152,dropped:0,error:''};
    window.calls = [];
    window.sent = [];
    window.desk = {
      language:value=>value || 'ar', training:()=>false, load:()=>data,
      layouts:async()=>({preferred:'factory',custom:[]}),
      onReport(){},onTransport(){},onOutput(){},onSchedule(){},onCache(){},
      command:async cmd=>{window.sent.push(cmd);return true;},
      save:async next=>{window.saved=structuredClone(next);return true;},
      audit:async (action,value)=>{
        window.calls.push({action,value});
        if (window.throwOn===action) throw Error('C:\\private\\sensitive');
        if (window.waitOn===action) await new Promise(resolve=>{window.finishAudit=resolve;});
        if (window.failOn===action) return {...status,error:'ENOSPC',dropped:4};
        if (action==='event' || action==='open') return true;
        if (action==='configure') Object.assign(status,value);
        if (action==='rotate') {
          status.archives++;
          status.archiveBytes+=status.bytes;
          status.bytes=0;
        }
        sessionStorage.auditStatus=JSON.stringify(status);
        return {...status};
      },
    };
  },state);
  const q = id=>page.locator('#'+id);
  const calls = action=>page.evaluate(kind=>window.calls.filter(c=>c.action===kind).map(c=>c.value),action);
  const ready = ()=>page.waitForSelector('html[data-ready=true]');
  async function openLog() {
    await q('logBtn').click();
    await page.waitForSelector('#auditSave:enabled',{state:'attached'});
    if (!await q('audit').evaluate(el=>el.open)) await q('audit').locator('summary').click();
  }
  async function check() {
    assert.deepEqual(await page.evaluate(()=>window.sent),[]);
    assert.deepEqual(errors,[]);
  }
  await page.goto('https://madar.test/index.html');
  await ready();
  return {page,q,ready,openLog,calls,check};
}

test('audit UI: Arabic retention and archive choices persist after reopen and reload, including in English',async t=>{
  const {page,q,ready,openLog,calls,check} = await openAuditDesk(t);
  await openLog();
  assert.match(await q('audit').locator('summary').innerText(),/سجل التدقيق/);
  assert.match(await q('auditStatus').innerText(),/30 يوم.*10 MiB/);
  assert.match(await q('auditUsage').innerText(),/1\.50 MiB.*2.*2\.00 MiB/);
  assert.equal(await q('auditRotate').isEnabled(),true);
  await q('auditSize').fill('24');
  await q('auditDays').fill('14');
  await q('auditArchive').uncheck();
  assert.equal(await q('auditRotate').isDisabled(),true);
  assert.match(await q('auditHint').innerText(),/دون الأرشفة/);
  await q('auditSave').click();
  assert.deepEqual(await calls('configure'),[{sizeMB:24,days:14,archive:false}]);
  assert.match(await q('auditStatus').innerText(),/حُفظت الإعدادات.*14 يوم.*24 MiB/);
  await q('close').click();
  await openLog();
  assert.equal(await q('auditDays').inputValue(),'14');
  assert.equal(await q('auditSize').inputValue(),'24');
  assert.equal(await q('auditArchive').isChecked(),false);
  await page.reload();
  await ready();
  await q('language').click();
  await page.waitForSelector('html[dir=ltr]');
  await openLog();
  assert.match(await q('audit').locator('summary').innerText(),/Audit log.*14 days.*24 MiB/s);
  assert.match(await q('auditHint').innerText(),/Without archiving/);
  assert.equal(await q('auditArchive').isChecked(),false);
  assert.equal(await q('auditRotate').isDisabled(),true);
  await q('auditArchive').check();
  assert.equal(await q('auditRotate').isDisabled(),true,'must save archiving before requesting rotation');
  await q('auditSave').click();
  assert.match(await q('auditStatus').innerText(),/Settings saved/);
  assert.equal(await q('auditRotate').isEnabled(),true);
  await q('auditSize').fill('30');
  await q('auditRotate').click();
  assert.equal((await calls('rotate')).length,1);
  assert.match(await q('auditUsage').innerText(),/Current file 0\.00 MiB.*Archives 3/);
  assert.equal(await q('auditSize').inputValue(),'30','rotation preserves unsaved draft settings');
  await q('auditOpen').click();
  assert.equal((await calls('open')).length,1);
  assert.deepEqual(await calls('configure'),[{sizeMB:24,days:14,archive:true}]);
  await check();
});

test('audit UI: invalid values never reach IPC, failures show actionable status and reopening recovers',async t=>{
  const {page,q,openLog,calls,check} = await openAuditDesk(t);
  await openLog();
  for (const [id,invalid] of [['auditSize','101'],['auditDays','0'],['auditDays','366'],['auditSize','1.5']]) {
    const before=await q(id).inputValue();
    await q(id).fill(invalid);
    await q('auditSave').click();
    assert.equal(await q(id).evaluate(el=>el.validity.valid),false);
    await q(id).fill(before);
  }
  assert.deepEqual(await calls('configure'),[]);
  await page.evaluate(()=>{window.failOn='configure';});
  await q('auditDays').fill('7');
  await q('auditSave').click();
  assert.match(await q('problem').innerText(),/ENOSPC.*أحداث لم تُحفظ.*4/);
  assert.doesNotMatch(await q('auditStatus').innerText(),/حُفظت الإعدادات/);
  assert.equal(await q('auditSave').isEnabled(),true);
  await q('close').click();
  await page.evaluate(()=>{window.failOn='';window.throwOn='info';});
  await openLog();
  assert.match(await q('problem').innerText(),/تعذّر الوصول إلى سجل التدقيق المحلي/);
  assert.doesNotMatch(await q('modal').innerText(),/private|sensitive/);
  await q('close').click();
  await page.evaluate(()=>{window.throwOn='';});
  await openLog();
  assert.equal(await q('auditDays').inputValue(),'30');
  assert.equal(await q('problem').textContent(),'');
  await q('auditDays').fill('7');
  await q('auditSave').click();
  await q('close').click();
  await openLog();
  assert.equal(await q('auditDays').inputValue(),'7');
  await check();
});

test('audit UI: a slow rotation locks actions and cannot write into a reopened dialog',async t=>{
  const {page,q,openLog,calls,check} = await openAuditDesk(t);
  await openLog();
  await page.evaluate(()=>{window.waitOn='rotate';});
  await q('auditRotate').click();
  for (const id of ['auditSize','auditDays','auditArchive','auditSave','auditRotate','auditOpen'])
    assert.equal(await q(id).isDisabled(),true,id);
  await q('close').click();
  await openLog();
  await q('auditDays').fill('60');
  await page.evaluate(()=>window.finishAudit());
  assert.equal(await q('auditDays').inputValue(),'60');
  assert.match(await q('auditUsage').innerText(),/الأرشيفات 2/);
  assert.equal((await calls('rotate')).length,1);
  await q('close').click();
  await openLog();
  assert.match(await q('auditUsage').innerText(),/الأرشيفات 3/);
  await check();
});

test('audit UI: only applied trim marks and clip ID leave the editor, never paths, titles or source metadata',async t=>{
  const {q,calls,check} = await openAuditDesk(t);
  await q('trim').click();
  await q('cutOut').fill('7');
  await q('cutCancel').click();
  assert.deepEqual(await calls('event'),[]);
  await q('trim').click();
  await q('cutIn').fill('1');
  await q('cutOut').fill('8');
  await q('cutApply').click();
  assert.deepEqual(await calls('event'),[{kind:'item.trim',id:'clip-1',inSec:1,outSec:8}]);
  await check();
});
