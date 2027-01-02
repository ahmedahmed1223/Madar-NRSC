// Run with desktopHarness.test.mjs on a package with or without Demo.
// Only the native tray and window presentation are substituted by the harness.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';

export default async function offline({desk,desktop}) {
  const js = expr => desk.webContents.executeJavaScript(expr,true);
  const version = JSON.parse(await readFile(join(dirname(process.execPath),'resources/app/package.json'),'utf8')).version;
  const until = async expr => {
    const deadline = Date.now()+6000;
    while (!await js(expr)) {
      if (Date.now()>=deadline) throw Error('Not ready: '+expr);
      await wait(50);
    }
  };
  assert.equal(await js('desk.training()'),true);
  assert.equal(await js('desk.appVersion()'),version);
  for (const language of ['ar','en']) {
    if (language==='en') await js('document.querySelector("#language").click()');
    await until('document.documentElement.lang==="'+language+'" && !document.querySelector("#language").disabled');
    assert.equal(await js('document.querySelector("#server").disabled'),true);
    assert.equal(await js('document.querySelector("#shortcuts").getAttribute("aria-keyshortcuts")'),'F1');
    await js('document.dispatchEvent(new KeyboardEvent("keydown",{code:"F1",key:"F1"}))');
    await until('document.querySelector("#content img")?.naturalWidth>0');
    assert.ok((await js('document.querySelector("#title").textContent')).includes('Madar Playout '+version));
    const help = await js('document.querySelector("#content").innerText');
    assert.ok(help.includes('MadarPlayout.exe --training'));
    assert.ok(help.includes(language==='ar'?'تدريب محلي':'Local training'));
    assert.ok(help.includes(language==='ar'?'إنهاء البرنامج':'Quit Playout'));
    await js('document.querySelector("#close").click()');
  }
  const pid = desk.webContents.getOSProcessId();
  desk.close();
  assert.equal(desk.isDestroyed(),false);
  assert.equal(desk.isVisible(),false);
  globalThis.testTray.restore();
  assert.equal(desktop.desk,desk);
  assert.equal(desk.webContents.getOSProcessId(),pid);
  assert.equal(await js('document.documentElement.lang'),'en');
  assert.equal((await js('desk.transport({action:"status"})')).state,'off');
  // desktopHarness calls the same clean exit path and verifies the audit on disk.
  assert.equal(globalThis.testTray.exit,desktop.exit);
}
