// Native operator actions are kept separate from playback. Hidden tests replace
// this module only in a private copy, never add CLI switches to a shipped build.
import { Tray, Menu, dialog, nativeImage } from 'electron';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname,join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { extensions } from './desktop.mjs';

export function present(window, fullscreen = false) {
  if (window.isMinimized()) window.restore();
  if (window.isFullScreen() !== fullscreen) window.setFullScreen(fullscreen);
  window.show();
  window.focus();
}
export async function chooseFiles(window) {
  const result = await dialog.showOpenDialog(window, {
    title:'إضافة وسائط من الجهاز', filters:[{name:'ملفات الفيديو والصوت والصور',extensions}],
    properties:['openFile','multiSelections','dontAddToRecent'],
  });
  return result.canceled ? [] : result.filePaths;
}
export function recoveryWarning(window) {
  return dialog.showMessageBox(window,{
    type:'warning',title:'مدار • استعادة قوائم التشغيل',
    message:'تعذّر فتح قوائم التشغيل المحفوظة.',
    detail:'فتحنا قائمة فارغة وأوقفنا الحفظ المحلي لحماية الملف السابق. لن تُحفظ تغييرات هذه الجلسة. تأكّد من استخدام حساب ويندوز الذي حفظ القوائم ومن أذونات الملف التالي، ثم أعد فتح البرنامج.\n%APPDATA%\\Madar Playout\\playout-v1.json',
    buttons:['فهمت'],defaultId:0,noLink:true,
  });
}
export async function setup(window,root) {
  const dir = dirname(process.execPath);
  const exe = join(dir,'MadarSetup.exe');
  try {
    const hash = (await readFile(join(root,'setup.sha256'),'ascii')).trim();
    if (!/^[a-f0-9]{64}$/.test(hash)) return false;
    const answer = await dialog.showMessageBox(window,{
      title:'مدار', message:'فتح أداة مراجعة متطلبات تشغيل ويندوز؟',
      type:'question',buttons:['إلغاء','فتح الأداة'],defaultId:0,cancelId:0,noLink:true,
    });
    if (answer.response !== 1 || hash !== createHash('sha256').update(await readFile(exe)).digest('hex')) return false;
    return await new Promise(resolve=>{
      const child = spawn(exe,[],{cwd:dir,stdio:'ignore',shell:false});
      child.once('error',()=>resolve(false));
      child.once('spawn',()=>{ child.unref(); resolve(true); });
    });
  } catch { return false; }
}
export function trayMenu(icon, restore, exit) {
  const image = nativeImage.createFromPath(icon);
  if (image.isEmpty()) throw Error('Missing Playout icon');
  const tray = new Tray(image);
  tray.setToolTip('مدار • تشغيل الوسائط');
  let asking = false;
  async function confirmExit() {
    if (asking) return;
    asking = true;
    try {
      const {response} = await dialog.showMessageBox({
        type:'warning', title:'مدار • تشغيل الوسائط', message:'إنهاء البرنامج وإيقاف الخرج؟',
        detail:'سيُوقف التشغيل والجدولة وإرسال الخرج.',
        buttons:['إلغاء','إنهاء البرنامج'], cancelId:0, defaultId:0, noLink:true,
      });
      if (response === 1) await exit();
    } finally { asking = false; }
  }
  tray.setContextMenu(Menu.buildFromTemplate([
    {label:'إظهار كنترول التشغيل',click:restore},
    {type:'separator'},
    {label:'إنهاء البرنامج…',click:confirmExit},
  ]));
  tray.on('click',restore);
  return tray;
}
