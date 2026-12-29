import { t } from './language.mjs';
// Native operator actions are kept separate from playback. Hidden tests replace
// this module only in a private copy, never add CLI switches to a shipped build.
import { Tray, Menu, dialog, nativeImage, shell } from 'electron';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname,join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { extensions } from './desktop.mjs';

export function present(window, fullscreen = false, inactive = false) {
  if (window.isMinimized()) window.restore();
  if (window.isFullScreen() !== fullscreen) window.setFullScreen(fullscreen);
  if (inactive) return window.showInactive();
  window.show();
  window.focus();
}
export function revealFile(file) {
  shell.showItemInFolder(file);
}
export async function chooseFiles(window) {
  const result = await dialog.showOpenDialog(window, {
    title:t('إضافة وسائط من الجهاز'), filters:[{name:t('ملفات الفيديو والصوت والصور'),extensions}],
    properties:['openFile','multiSelections','dontAddToRecent'],
  });
  return result.canceled ? [] : result.filePaths;
}
export function recoveryWarning(window) {
  return dialog.showMessageBox(window,{
    type:'warning',title:t('مدار • استعادة قوائم التشغيل'),
    message:t('تعذّر فتح قوائم التشغيل المحفوظة.'),
    detail:t('فتحنا قائمة فارغة وأوقفنا الحفظ المحلي لحماية الملف السابق. لن تُحفظ تغييرات هذه الجلسة. تأكّد من استخدام حساب ويندوز الذي حفظ القوائم ومن أذونات الملف التالي، ثم أعد فتح البرنامج.\n%APPDATA%\\Madar Playout\\playout-v1.json'),
    buttons:[t('فهمت')],defaultId:0,noLink:true,
  });
}
export async function setup(window,root) {
  const dir = dirname(process.execPath);
  const exe = join(dir,'MadarSetup.exe');
  try {
    const hash = (await readFile(join(root,'setup.sha256'),'ascii')).trim();
    if (!/^[a-f0-9]{64}$/.test(hash)) return false;
    const answer = await dialog.showMessageBox(window,{
      title:t('مدار'), message:t('فتح أداة مراجعة متطلبات تشغيل ويندوز؟'),
      type:'question',buttons:[t('إلغاء'),t('فتح الأداة')],defaultId:0,cancelId:0,noLink:true,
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
  tray.setToolTip(t('مدار • تشغيل الوسائط'));
  let asking = false;
  async function confirmExit() {
    if (asking) return;
    asking = true;
    try {
      const {response} = await dialog.showMessageBox({
        type:'warning', title:t('مدار • تشغيل الوسائط'), message:t('إنهاء البرنامج وإيقاف الخرج؟'),
        detail:t('سيُوقف التشغيل والجدولة وإرسال الخرج.'),
        buttons:[t('إلغاء'),t('إنهاء البرنامج')], cancelId:0, defaultId:0, noLink:true,
      });
      if (response === 1) await exit();
    } finally { asking = false; }
  }
  tray.setContextMenu(Menu.buildFromTemplate([
    {label:t('إظهار كنترول التشغيل'),click:restore},
    {type:'separator'},
    {label:t('إنهاء البرنامج'),click:confirmExit},
  ]));
  tray.on('click',restore);
  return tray;
}
