import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, session, safeStorage, Tray } from 'electron';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { maxPlaylists, startRehearsal } from './rehearsal-runtime.mjs';
import { latestFrame } from './frames.mjs';
import { openHistory } from './history.mjs';
import { openPlaylistRows } from './playlistRows.mjs';
import { planPlaylistLayers } from './playlistLayers.mjs';
import { initialMadarOrigin, MadarClient, MadarError } from './madarClient.mjs';
import { studioReader, verifyNative } from './studioReader.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const home = pathToFileURL(join(root, 'home.html')).href;
const helper = join(dirname(process.execPath), '..', 'MadarGraphics.exe');
const nativePin = join(root, 'native.sha256');
const common = { sandbox: true, contextIsolation: true, nodeIntegration: false,
  webSecurity: true, webviewTag: false, backgroundThrottling: false, devTools: false };
app.enableSandbox();
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
const primary = app.requestSingleInstanceLock();
if (!primary) app.quit();
let launcher, chosen, busy = false, running, history;
const madar = new MadarClient(studioReader(helper, nativePin, spawn));
let signingOut;
function signOut() {
  if (!signingOut && madar.signedIn) signingOut = madar.logout().finally(() => { signingOut = undefined; });
  return signingOut;
}
let closeToTray = true;
let savingRows;
function settleRows(rows) {
  if (!rows.dirty()) return savingRows;
  const task = rows.flush().finally(() => { if (savingRows === task) savingRows = undefined; });
  savingRows = task;
  return task;
}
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
function fromLauncher(event, reviewing = false) {
  return launcher && !launcher.isDestroyed() && event.sender === launcher.webContents &&
    event.senderFrame === launcher.webContents.mainFrame && event.senderFrame.url === home && busy === reviewing && !running;
}

async function chooseLayers(content, digests, review) {
  const plan = await planPlaylistLayers(join(app.getPath('userData'), 'playlist-layers-v1'), digests, safeStorage, content);
  if (!review && !plan.hasSaved && !plan.readError) return content.cues.map(cue => cue.layer);
  if (launcher.isDestroyed()) throw Error('layer-cancel');
  // Only this pending, verified launch accepts a choice. The handler is gone
  // before a controller, a preview server or a native output can be created.
  const token = randomUUID();
  let cancel, saving = false;
  try {
    return await new Promise((resolve, reject) => {
      cancel = () => reject(Error('layer-cancel'));
      launcher.once('closed', cancel);
      launcher.webContents.once('render-process-gone', cancel);
      ipcMain.handle('assign-layers', async (event, session, values, remember) => {
        if (!fromLauncher(event, true) || session !== token || saving) return 'أعد فتح توزيع الطبقات.';
        if (values === null) { cancel(); return ''; }
        saving = true;
        const result = await plan.apply(values, remember);
        if (result.error) { saving = false; return result.error; }
        resolve(result.layers);
        return '';
      });
      launcher.webContents.send('review-layers', token, plan.lists, plan.canSave);
    });
  } finally {
    ipcMain.removeHandler('assign-layers');
    launcher.removeListener('closed', cancel);
    if (!launcher.isDestroyed()) launcher.webContents.removeListener('render-process-gone', cancel);
  }
}

function operatorTray(restore, end) {
  const icon = nativeImage.createFromPath(join(root, 'MadarGraphics.ico'));
  if (icon.isEmpty()) throw Error('Missing application icon');
  const tray = new Tray(icon);
  try {
    tray.setToolTip('مدار • كنترول OGraf | راجع حالة المخارج في نافذة الجهاز');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'إظهار كنترول OGraf', click: restore },
      { type: 'separator' },
      { label: 'إنهاء الجلسة وفصل المخارج…', click: end },
    ]));
    tray.on('click', restore);
    return tray;
  } catch (error) { tray.destroy(); throw error; }
}

function openingError(error, remote) {
  if (error instanceof MadarError) return error.message;
  if (error.message === 'layer-cancel') return 'أُلغِي الفتح. لم تبدأ جلسة عرض.';
  if (error.message === 'playlist-layers') return 'تعذّر اعتماد توزيع الطبقات. راجع الأرقام ثم أعد المحاولة.';
  if (error.message === 'native') return 'لم تتطابق نسخة الكنترول. فكّ الحزمة الكاملة في مجلد جديد.';
  if (error.message === 'playlist-count') return 'تتضمن المجموعة بصمة مكررة. استخدم بصمة مستقلة لكل قائمة.';
  if (error.message === 'playlist-size') return 'تجاوزت المجموعة سعة الجلسة. اختر عددًا أقل من القوائم.';
  if (remote) return 'تعذّر فتح قائمة مدار. حدّث النتائج وتحقّق من توافق القوالب.';
  return 'تعذّر فتح قائمة التشغيل. تحقّق من بصمة كل ملف ومن توافق القوالب.';
}

async function run([{ archive, expected, bytes }, ...additional], review) {
  const digests = [expected, ...additional.map(item => item.expected)];
  const content = await startRehearsal(archive, expected, join(root, 'ograf-player.js'), {
    output: true, independentOutput: true, requireDeviceStatus: true, fontDirectory: root, additional,
    bytes,
    chooseLayers: async content => {
      const layers = await chooseLayers(content, digests, review);
      if (bytes) await signOut();
      if (launcher.isDestroyed()) throw Error('layer-cancel');
      return layers;
    },
  });
  // A combined journal is only readable after the exact same ordered group
  // has been verified. Single-bundle history stays compatible with 10.2.
  const digest = additional.length === 0 ? expected : createHash('sha256')
    .update('madar.playlists.v1:' + digests.join(':')).digest('hex');
  const journal = history.session(digest);
  await savingRows;
  const rows = await openPlaylistRows(join(app.getPath('userData'), 'playlist-rows-v1'), digests, safeStorage, content);
  let child, control, stage, pump, tray, timer, disposed = false, recovering = false;
  let hidden = false, confirming = false;
  function restore() {
    hidden = false;
    if (!control || control.isDestroyed()) return;
    if (control.isMinimized()) control.restore();
    control.show();
    control.focus();
  }
  async function confirmEnd() {
    if (disposed || confirming || !control || control.isDestroyed()) return;
    const owner = control;
    confirming = true;
    restore();
    try {
      const { response } = await dialog.showMessageBox(owner, {
        type: 'warning', title: 'إنهاء التشغيل',
        message: 'إنهاء الجلسة يوقف محرّك الصورة ويفصل المخرج المتصل.',
        detail: 'يُحفظ جدول البيانات محليًا مع قائمته. اختر متابعة التشغيل لإبقاء المشهد الحالي.',
        buttons: ['متابعة التشغيل', 'إيقاف وإغلاق'], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (response !== 1 || control !== owner || disposed) return;
      if (!await rows.flush()) {
        const warning = await dialog.showMessageBox(owner, {
          type: 'warning', title: 'تعذّر حفظ الصفوف',
          message: 'قد تفقد التعديلات الأخيرة إذا أغلقت الجلسة الآن.',
          buttons: ['متابعة العمل', 'إغلاق دون حفظ التعديلات الأخيرة'], defaultId: 0, cancelId: 0, noLink: true,
        });
        if (warning.response !== 1) return;
      }
      if (control === owner) finish();
    } catch { /* The window may have been replaced. Never assume consent. */ }
    finally { confirming = false; }
  }
  function finish() {
    if (disposed) return;
    disposed = true;
    settleRows(rows);
    clearInterval(timer);
    tray?.destroy();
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
      const win = new BrowserWindow({ title: 'مدار • قوائم تشغيل الجرافيك', icon: join(root, 'MadarGraphics.ico'), show: false, ...bounds,
        minWidth: 670, minHeight: 580, backgroundColor: '#101a25',
        webPreferences: { ...prefs, preload: join(root, 'layout.cjs') } });
      control = win;
      controllers.set(win.webContents, content.url);
      journals.set(win.webContents, { journal, rows });
      lockWindow(win);
      win.on('close', event => {
        if (disposed || !running || win !== control) return;
        event.preventDefault();
        if (confirming) return;
        if (closeToTray && tray && !tray.isDestroyed()) {
          hidden = true;
          win.hide();
        } else void confirmEnd();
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
            if (!hidden) control.show();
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
      bindScene(route) {
        if (disposed || !pump) return;
        pump.bindScene(route);
        stage.webContents.invalidate();
      },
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
    await verifyNative(helper, nativePin);
    if (disposed || launcher.isDestroyed()) throw Error('closed');
    child = spawn(helper, ['--ograf-output'], { shell: false, windowsHide: false, stdio: ['pipe', 'pipe', 'ignore'] });
    // Only the pinned device helper can assert a live route. No commands
    // travel on this pipe and no device identifiers enter the renderer.
    child.stdout.on('error', () => { /* The helper can exit before the stream closes. */ });
    const telemetry = createInterface({ input: child.stdout });
    telemetry.on('error', () => { /* Missing device status expires without interrupting the frame pump. */ });
    telemetry.on('line', line => {
      if (!disposed && !stage.isDestroyed() && /^\d{13} (?:unknown|(?:live|local):\d+:\d+)$/.test(line)) {
        stage.webContents.send('device-route', line);
      }
    });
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
    try { tray = operatorTray(restore, confirmEnd); }
    catch { console.warn('Tray unavailable. Close will prompt before disconnecting.'); }
    let lastRequest = -Infinity;
    running = { finish, restore, confirmEnd, get control() { return control; },
      monitor(previous) {
        const now = performance.now();
        if (disposed || hidden || !control?.isVisible() || control.isMinimized() || now - lastRequest < 100) return null;
        lastRequest = now;
        return pump.monitor(previous);
      },
    };
    launcher.hide();
    control.show();
  } catch (error) { finish(); throw error; }
}

app.on('second-instance', () => {
  if (running) running.restore();
  else if (launcher && !launcher.isDestroyed()) { launcher.show(); launcher.focus(); }
});
if (primary) app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  const file = join(app.getPath('userData'), 'layout-v1.json');
  history = await openHistory(join(app.getPath('userData'), 'output-history-v1.bin'), safeStorage);
  const trusted = event => event.senderFrame && !event.sender.isDestroyed() &&
    event.senderFrame === event.sender.mainFrame && controllers.get(event.sender) === event.senderFrame.url;
  const active = event => trusted(event) && running?.control?.webContents === event.sender;
  ipcMain.handle('read-monitor', (event, previous) =>
    active(event) && Number.isSafeInteger(previous) ? running.monitor(previous) : null);
  ipcMain.on('request-end', event => { if (active(event)) void running.confirmEnd(); });
  let pending = Promise.resolve();
  ipcMain.handle('read-history', event => trusted(event) ? journals.get(event.sender)?.journal.read() : undefined);
  ipcMain.handle('read-rows', event => trusted(event) ? journals.get(event.sender)?.rows.read() : undefined);
  ipcMain.handle('save-rows', (event, list, table) =>
    active(event) ? journals.get(event.sender).rows.save(list, table) : false);
  const outputBinding = event => {
    const binding = journals.get(event.sender);
    if (!binding?.output || event.sender.isDestroyed() || !event.senderFrame ||
        event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== binding.output) return;
    return binding;
  };
  ipcMain.on('bind-scene', (event, route) => outputBinding(event)?.bindScene(route));
  ipcMain.on('record-output', (event, value) => {
    const binding = outputBinding(event);
    if (binding) void binding.journal.record(value).then(binding.notify).catch(() => {});
  });
  ipcMain.handle('read-layout', async event => {
    if (!trusted(event)) return;
    await pending;
    try {
      const saved = JSON.parse(await readFile(file, 'utf8'));
      closeToTray = saved.tray !== false;
      return saved;
    } catch { return; }
  });
  ipcMain.handle('save-layout', (event, value) => {
    if (!trusted(event) || !Number.isInteger(value?.width) || value.width < 23 || value.width > 55 ||
      !['light', 'dark', 'auto'].includes(value.theme)) return false;
    closeToTray = value.tray !== false;
    const json = JSON.stringify({ width: value.width, theme: value.theme, flip: value.flip === true, dense: value.dense === true,
      tray: closeToTray, locked: value.locked === true, shortcuts: value.shortcuts !== false,
      confirmTakes: value.confirmTakes === true, autoCue: value.autoCue === true,
      background: ['black', 'gray'].includes(value.background) ? value.background : 'grid' });
    pending = pending.then(async () => {
      await writeFile(file + '.part', json);
      await rename(file + '.part', file);
      return true;
    }).catch(() => false);
    return pending;
  });
  launcher = new BrowserWindow({ icon: join(root, 'MadarGraphics.ico'), width: 750, height: 610, minWidth: 620, minHeight: 560, show: false,
    backgroundColor: '#101a25', webPreferences: { ...common, session: privateSession(), preload: join(root, 'preload.cjs') } });
  lockWindow(launcher);
  launcher.on('closed', () => { running?.finish(); app.quit(); });
  const suggested = await initialMadarOrigin(dirname(helper));
  ipcMain.handle('madar-origin', event => fromLauncher(event) ? suggested : undefined);
  ipcMain.handle('madar-rundown', async (event, action, first, second) => {
    if (!fromLauncher(event)) return;
    busy = true;
    try {
      let data;
      if (action === 'login') await madar.login(first, second);
      else if (action === 'device') data = await madar.deviceCatalog(first, second?.date, second?.kind);
      else if (action === 'catalog') data = await madar.catalog(first, second);
      else if (action === 'logout') await signOut();
      else if (action === 'open') await run([await madar.playlist(first)], second === true);
      else return;
      return { signedIn: madar.signedIn, data };
    } catch (error) {
      return { signedIn: madar.signedIn, error: openingError(error, true),
        refresh: error instanceof MadarError && [403, 404, 409].includes(error.code) };
    } finally { busy = false; }
  });
  ipcMain.handle('choose-local-rundown', async (event, append) => {
    if (!fromLauncher(event)) return;
    busy = true;
    try {
      const result = await dialog.showOpenDialog(launcher, { properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Madar / OGraf ZIP', extensions: ['zip'] }] });
      if (result.canceled || !result.filePaths[0]) return;
      const next = append === true && chosen ? [...chosen, ...result.filePaths] : result.filePaths;
      if (next.length > maxPlaylists) return { error: 'يمكن فتح ثماني قوائم معًا كحد أقصى.' };
      if (new Set(next).size < next.length) return { error: 'تتضمن المجموعة ملفًا مكررًا. اختر قائمة أخرى.' };
      await signOut();
      chosen = next;
      return { names: chosen.map(path => basename(path)), maximum: maxPlaylists };
    } finally { busy = false; }
  });
  ipcMain.handle('open-local-rundown', async (event, hashes, review) => {
    if (!fromLauncher(event) || !chosen || !Array.isArray(hashes) || hashes.length !== chosen.length ||
        !chosen.every((_file, i) => typeof hashes[i] === 'string' && /^[a-f0-9]{64}$/.test(hashes[i]))) {
      return 'اختر قوائم التشغيل وأدخل بصمة كل ملف كاملة.';
    }
    busy = true;
    try { await run(chosen.map((archive, index) => ({ archive, expected: hashes[index] })), review === true); return ''; }
    catch (error) { return openingError(error, false); }
    finally { busy = false; }
  });
  await launcher.loadURL(home);
  launcher.show();
});
app.on('before-quit', event => {
  running?.finish();
  if (!signingOut) madar.cancel();
  if (signOut() || savingRows) {
    event.preventDefault();
    void Promise.allSettled([signingOut, savingRows]).then(() => app.quit());
  }
});
