import { app, BrowserWindow, dialog, ipcMain, Menu, session, safeStorage } from 'electron';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startRehearsal } from './rehearsal-runtime.mjs';
import { latestFrame } from './frames.mjs';
import { openHistory } from './history.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const home = pathToFileURL(join(root, 'home.html')).href;
const helper = join(dirname(process.execPath), '..', 'MadarGraphics.exe');
const common = { sandbox: true, contextIsolation: true, nodeIntegration: false,
  webSecurity: true, webviewTag: false, backgroundThrottling: false, devTools: false };
app.enableSandbox();
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
const primary = app.requestSingleInstanceLock();
if (!primary) app.quit();
let launcher, chosen, busy = false, running, history;
const controllers = new WeakMap();
const journals = new WeakMap();
function reject(event) { event.preventDefault(); }
function lockWindow(win) {
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', reject);
  wc.on('will-attach-webview', reject);
  wc.setAudioMuted(true);
}
function privateSession() {
  const profile = session.fromPartition('madar-' + randomUUID(), { cache: false });
  profile.setPermissionRequestHandler((_wc, _permission, decide) => decide(false));
  profile.setPermissionCheckHandler(() => false);
  profile.on('will-download', reject);
  return profile;
}
function fromLauncher(event) {
  return launcher && !launcher.isDestroyed() && event.sender === launcher.webContents &&
    event.senderFrame === launcher.webContents.mainFrame && event.senderFrame.url === home && !busy && !running;
}

async function run(archive, expected) {
  const content = await startRehearsal(archive, expected, join(root, 'ograf-player.js'), {
    output: true, independentOutput: true, fontDirectory: root,
  });
  // The host binds both trusted windows to the *verified* digest, never a renderer-supplied key.
  const journal = history.session(expected);
  let child, control, stage, pump, timer, disposed = false, recovering = false;
  function finish() {
    if (disposed) return;
    disposed = true;
    clearInterval(timer);
    pump?.stop();
    if (child && !child.stdin.writableEnded) child.stdin.end();
    for (const win of [control, stage]) if (win && !win.isDestroyed()) win.destroy();
    content.close();
    running = undefined;
    if (launcher && !launcher.isDestroyed()) launcher.show();
  }
  try {
    const profile = privateSession();
    const allowed = [new URL(content.url).origin, content.rendererOrigin];
    profile.webRequest.onBeforeRequest((req, done) => {
      const url = new URL(req.url);
      const local = url.protocol === 'http:' && allowed.includes(url.origin);
      done({ cancel: !local && !['blob:', 'data:', 'about:'].includes(url.protocol) });
    });
    const prefs = { ...common, session: profile };
    let bounds = { width: 1230, height: 800 }, recoveryTimer;
    const openControls = async () => {
      const win = new BrowserWindow({ title: 'مدار • بروفة النشرة', show: false, ...bounds,
        minWidth: 670, minHeight: 580, backgroundColor: '#101a25',
        webPreferences: { ...prefs, preload: join(root, 'layout.cjs') } });
      control = win;
      controllers.set(win.webContents, content.url);
      journals.set(win.webContents, { journal });
      lockWindow(win);
      // Only a deliberate close of the current control window ends the session.
      let confirming = false;
      win.on('close', async event => {
        if (disposed || !running || win !== control) return;
        event.preventDefault();
        if (confirming) return;
        confirming = true;
        try {
          const { response } = await dialog.showMessageBox(win, {
            type: 'warning', title: 'إنهاء التشغيل',
            message: 'إغلاق الكنترول يوقف محرّك الصورة ويفصل المخرج المتصل.',
            detail: 'يمكنك تصغير النافذة لمتابعة التشغيل في الخلفية.',
            buttons: ['متابعة التشغيل', 'إيقاف وإغلاق'], defaultId: 0, cancelId: 0, noLink: true,
          });
          if (response === 1 && control === win) finish();
        } finally { confirming = false; }
      });
      win.once('closed', () => { if (win === control) finish(); });
      win.webContents.once('render-process-gone', () => recover(win));
      win.on('unresponsive', () => {
        clearTimeout(recoveryTimer);
        recoveryTimer = setTimeout(() => recover(win), 3500);
      });
      win.on('responsive', () => clearTimeout(recoveryTimer));
      win.on('resize', () => { if (!win.isDestroyed()) bounds = win.getNormalBounds(); });
      await win.loadURL(content.url);
      if (win.webContents.getOSProcessId() === stage.webContents.getOSProcessId()) throw Error('renderer isolation');
    };
    async function recover(old) {
      if (old !== control || recovering || disposed || !running) return;
      recovering = true;
      clearTimeout(recoveryTimer);
      control = undefined;
      if (!old.isDestroyed()) old.destroy();
      while (!disposed) {
        try {
          await openControls();
          if (!disposed && !control.isDestroyed() && !control.webContents.isCrashed()) {
            control.show();
            break;
          }
        } catch { /* The native stop button remains available during recovery. */ }
        const failed = control;
        control = undefined;
        if (failed && !failed.isDestroyed()) failed.destroy();
        if (!disposed) await new Promise(done => setTimeout(done, 2000));
      }
      recovering = false;
    }
    stage = new BrowserWindow({ show: false, frame: false, transparent: true, backgroundColor: '#00000000',
      width: 1920, height: 1080, minWidth: 1920, minHeight: 1080, useContentSize: true, enableLargerThanScreen: true,
      webPreferences: { ...prefs, offscreen: true, preload: join(root, 'output.cjs') } });
    journals.set(stage.webContents, { journal, output: content.outputUrl,
      notify() {
        if (!disposed && control && !control.isDestroyed()) control.webContents.send('history-changed');
      },
    });
    // Windows can clamp the initial size to the work area above the taskbar.
    stage.setContentSize(1920, 1080);
    lockWindow(stage);
    stage.once('closed', finish);
    stage.webContents.once('render-process-gone', finish);
    stage.webContents.setFrameRate(25);
    stage.webContents.on('paint', (_event, _dirty, image) => pump?.paint(image));
    await Promise.all([stage.loadURL(content.outputUrl), openControls()]);
    if (disposed || launcher.isDestroyed()) throw Error('closed');
    // The helper is a sibling pinned by the packaging step. No path, executable
    // name, device or command is read from a project or passed by the web UI.
    const pin = (await readFile(join(root, 'native.sha256'), 'utf8')).trim();
    if (createHash('sha256').update(await readFile(helper)).digest('hex') !== pin) throw Error('native');
    if (disposed || launcher.isDestroyed()) throw Error('closed');
    child = spawn(helper, ['--ograf-output'], { shell: false, windowsHide: false, stdio: ['pipe', 'ignore', 'ignore'] });
    child.once('error', () => { console.error('Output unavailable'); finish(); });
    child.once('exit', code => { if (code) console.error('Output exited', code); finish(); });
    pump = latestFrame(child.stdin, finish);
    stage.webContents.invalidate();
    // Only the output renderer is required for frame delivery. The controller
    // can be replaced without touching the scene, its clock or the device.
    let alive = performance.now(), checking = false, next = 0, checkedControl, lastReply = alive, request;
    timer = setInterval(() => {
      const now = performance.now();
      if (now - alive > 900) { console.error('Compositor stopped responding'); finish(); return; }
      if (control !== checkedControl) {
        checkedControl = control;
        lastReply = now;
        request = undefined;
      }
      if (control && !recovering && now - lastReply > 12000) void recover(control);
      if (now >= next && !checking) {
        next = now + 200;
        checking = true;
        stage.webContents.executeJavaScript('document.readyState')
          .then(state => {
            checking = false;
            if (state === 'complete' && performance.now() - alive < 900) alive = performance.now();
          }).catch(finish);
        if (!request && control && !recovering && !control.isDestroyed()) {
          const win = control;
          request = win;
          win.webContents.executeJavaScript('document.readyState').then(() => {
            if (request === win) { lastReply = performance.now(); request = undefined; }
          }).catch(() => recover(win));
        }
      }
      pump.tick();
    }, 40);
    running = { finish, get control() { return control; } };
    launcher.hide();
    control.show();
  } catch (error) { finish(); throw error; }
}

app.on('second-instance', () => {
  const target = running ? running.control : launcher;
  if (target && !target.isDestroyed()) { target.show(); target.focus(); }
});
if (primary) app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  const file = join(app.getPath('userData'), 'layout-v1.json');
  history = await openHistory(join(app.getPath('userData'), 'output-history-v1.bin'), safeStorage);
  const trusted = event => event.senderFrame && !event.sender.isDestroyed() &&
    event.senderFrame === event.sender.mainFrame && controllers.get(event.sender) === event.senderFrame.url;
  let pending = Promise.resolve();
  ipcMain.handle('read-history', event => trusted(event) ? journals.get(event.sender)?.journal.read() : undefined);
  ipcMain.on('record-output', (event, value) => {
    const binding = journals.get(event.sender);
    if (!binding?.output || event.sender.isDestroyed() || !event.senderFrame ||
        event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== binding.output) return;
    void binding.journal.record(value).then(binding.notify).catch(() => {});
  });
  ipcMain.handle('read-layout', async event => {
    if (!trusted(event)) return;
    await pending;
    try { return JSON.parse(await readFile(file, 'utf8')); } catch { return; }
  });
  ipcMain.handle('save-layout', (event, value) => {
    if (!trusted(event) || !Number.isInteger(value?.width) || value.width < 23 || value.width > 55 ||
      !['light', 'dark', 'auto'].includes(value.theme)) return false;
    const json = JSON.stringify({ width: value.width, theme: value.theme, flip: value.flip === true, dense: value.dense === true });
    pending = pending.then(async () => {
      await writeFile(file + '.part', json);
      await rename(file + '.part', file);
      return true;
    }).catch(() => false);
    return pending;
  });
  launcher = new BrowserWindow({ width: 750, height: 610, minWidth: 620, minHeight: 560, show: false,
    backgroundColor: '#101a25', webPreferences: { ...common, session: privateSession(), preload: join(root, 'preload.cjs') } });
  lockWindow(launcher);
  launcher.on('closed', () => { running?.finish(); app.quit(); });
  ipcMain.handle('choose-local-rundown', async event => {
    if (!fromLauncher(event)) return '';
    busy = true;
    try {
      const result = await dialog.showOpenDialog(launcher, { properties: ['openFile'], filters: [{ name: 'Madar ZIP', extensions: ['zip'] }] });
      if (result.canceled || !result.filePaths[0]) return '';
      chosen = result.filePaths[0];
      return basename(chosen);
    } finally { busy = false; }
  });
  ipcMain.handle('open-local-rundown', async (event, digest) => {
    if (!fromLauncher(event) || !chosen || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) return 'اختر الملف وأدخل البصمة كاملة.';
    busy = true;
    try { await run(chosen, digest); return ''; }
    catch (error) {
      if (error.message === 'native') return 'لم تتطابق نسخة الكنترول. فكّ الحزمة الكاملة في مجلد جديد.';
      return 'تعذّر فتح البروفة. تحقّق من بصمة الملف ومن وجود حزم OGraf المتوافقة في النشرة.';
    } finally { busy = false; }
  });
  await launcher.loadURL(home);
  launcher.show();
});
app.on('before-quit', () => running?.finish());
