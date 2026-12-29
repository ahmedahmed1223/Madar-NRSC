import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, safeStorage, session } from 'electron';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { setLanguage, t } from './language.mjs';
import { validateLayouts, initialLayouts } from './layouts.mjs';
import { mkdirSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanCommand, mediaReply, origin } from './desktop.mjs';
import { canRecover, createPlaylistStorage } from './playlistStorage.mjs';
import { chooseFiles, present, recoveryWarning, revealFile, setup, trayMenu } from './desktopWindow.mjs';
import { createScheduler } from './automation.mjs';
import { createMadarLink } from './madar.mjs';
import { createCache } from './cache.mjs';
import { createTransport } from './transport.mjs';
import { createGraphicsLink } from './graphicsLink.mjs';
import { createStudioSync } from './studioSync.mjs';
import { aviReply } from './aviSource.mjs';
import { freshState, freshList, slot } from './model.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const icon = join(root, 'playout.ico');
const scheme = 'madar-playout';
const local = new Map(
  [
    'index.html',
    'desk.mjs',
    'avi.mjs',
    'timing.mjs',
    'columns.mjs',
    'rangeControls.mjs',
    'model.mjs',
    'rundown.mjs',
    'language.mjs',
    'layouts.mjs',
    'english.mjs',
    'desk.css',
    'icons.mjs',
    'playout.ico',
    'output.html',
    'output.mjs',
    'output.css',
    'output-stream.mjs',
    'assets/ibm-400.woff2',
    'assets/ibm-600.woff2',
  ].map((name) => [origin + name, name]),
);
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};
const csp =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; " +
  "img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; " +
  "form-action 'none'; object-src 'none'; base-uri 'none'";
const reject = (event) => event.preventDefault();
const alive = (win) => !!win && !win.isDestroyed() && !win.webContents.isDestroyed();
const trusted = (win, event, name) =>
  alive(win) &&
  event.sender === win.webContents &&
  event.senderFrame === win.webContents.mainFrame &&
  event.senderFrame?.url === origin + name;
const offline = () => ({
  state: 'offline',
  currentId: null,
  position: 0,
  cueId: null,
  cueState: 'empty',
  message: 'المخرج غير متصل',
  muted: true,
});

app.enableSandbox();
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
const training = app.commandLine.hasSwitch('training');
if (training) {
  const profile = join(app.getPath('userData'), 'Training');
  mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
}
app.setAppUserModelId(training ? 'Madar.Playout.Training' : 'Madar.Playout');
protocol.registerSchemesAsPrivileged([
  {
    scheme,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
]);

function isolatedSession(library) {
  const partition = session.fromPartition('playout-' + randomUUID(), { cache: false });
  partition.setPermissionRequestHandler((_contents, _name, allow) => allow(false));
  partition.setPermissionCheckHandler(() => false);
  partition.on('will-download', reject);
  partition.webRequest.onBeforeRequest(({ url, resourceType }, done) => {
    const image = resourceType === 'image' && /^(?:data:image\/|blob:madar-playout:\/\/app\/)/.test(url);
    const media = resourceType === 'media' && url.startsWith('blob:' + origin);
    done({ cancel: !image && !media && !url.startsWith(origin) });
  });
  partition.protocol.handle(scheme, async (request) => {
    if (request.url.startsWith(origin + 'media/')) return mediaReply(request, library);
    if (request.url.startsWith(origin + 'avi/')) return aviReply(request, library);
    const file = local.get(request.url);
    if (!file || request.method !== 'GET') return new Response(null, { status: 404 });
    try {
      const headers = {
        'Content-Type': mime[extname(file)],
        'Content-Security-Policy': csp,
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store',
      };
      return new Response(await readFile(join(root, file)), { headers });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
  return partition;
}

function windowFor(output, partition, theme='night') {
  const win = new BrowserWindow({
    title: output ? t('مدار • خرج التشغيل') : t('مدار • كنترول التشغيل'),
    icon,
    show: false,
    backgroundColor: output ? '#000000' : theme==='day' ? '#e6ebf1' : '#101923',
    autoHideMenuBar: true,
    ...(output
      ? { width: 1280, height: 720, useContentSize: true }
      : { width: 1500, height: 900, minWidth: 900, minHeight: 580 }),
    webPreferences: {
      session: partition,
      additionalArguments: !output && theme==='day' ? ['--madar-playout-day'] : [],
      preload: join(root, output ? 'engine-preload.cjs' : 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      devTools: false,
      backgroundThrottling: false,
      navigateOnDragDrop: false,
      autoplayPolicy: output ? 'no-user-gesture-required' : 'document-user-activation-required',
    },
  });
  const web = win.webContents;
  web.setWindowOpenHandler(() => ({ action: 'deny' }));
  for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview'])
    web.on(event, reject);
  return win;
}

async function start() {
  Menu.setApplicationMenu(null);
  const data = app.getPath('userData');
  const languageFile = join(data,'operator-language.txt');
  let language = setLanguage(await readFile(languageFile,'utf8').catch(()=>'ar'));
  const themeFile = join(data,'operator-theme.txt');
  let theme = (await readFile(themeFile,'utf8').catch(()=>'night'))==='day' ? 'day' : 'night';
  let themeWrite = Promise.resolve();
  const layoutFile = join(data,'operator-layouts.json');
  async function readLayoutFile() {
    try { return await readFile(layoutFile, 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }
  // A missing file is a new profile. Never replace an unreadable or invalid one.
  let layoutSource, layouts;
  try {
    layoutSource = await readLayoutFile();
    layouts = layoutSource === null ? initialLayouts() : validateLayouts(JSON.parse(layoutSource));
  } catch { layouts = null; }
  if (!layouts) layouts = {...initialLayouts(), readOnly:true};
  let savingLayout = false;
  let desk, recovering = false, busyJobs = 0;
  const playlists = await createPlaylistStorage({
    data, storage:safeStorage, notify: value => publish('playlist-state',value),
  });
  const { library } = playlists;
  if (training && !library.readError && !(await library.load())) {
    const examples = await library.add(
      ['opening.mp4', 'background.png', 'silence.wav'].map((name) => join(dirname(process.execPath), 'Demo', name)),
    );
    if (examples.length === 3) {
      const state = freshState();
      const list = state.lists[0];
      list.title = 'نشرة تدريب · تشغيل محلي';
      const [opening, background, silence] = examples;
      list.rows = [
        slot({ title: 'مقدمة النشرة', end: 'next' }, { ...opening, duration: 15 }),
        slot({ title: 'خلفية الفقرة' }, { ...background, duration: 10 }),
      ];
      delete state.lists[0].defaultName;
      state.lists.push(freshList('الصوتيات', [slot({ title: 'صمت للاختبار' }, { ...silence, duration: 120 })]));
      state.bedSrc = silence.src;
      state.overlay.title = 'نشرة تدريبية';
      state.overlay.subtitle = 'تجربة محلية داخل الاستوديو';
      await library.save(state);
    }
  }
  // Separate sessions keep the playout process alive even when the desk crashes.
  const deskSession = isolatedSession(library),
    outputSession = isolatedSession(library);
  let engine,
    tray,
    ready = false,
    exiting = false,
    choosing = false,
    setupOpen = false;
  let lastReport = offline(),
    lastTransport = {state:'off'};
  const outputMode = () =>
    !alive(engine) || !engine.isVisible() ? 'hide' : engine.isFullScreen() ? 'fullscreen' : 'show';
  function publish(channel, value) {
    if (alive(desk) && desk.webContents.getURL() === origin + 'index.html') desk.webContents.send(channel, value);
  }
  function dispatch(command) {
    if (exiting || recovering || !ready || !alive(engine)) return false;
    engine.webContents.send('play', command);
    return true;
  }
  function send(input) {
    const command = cleanCommand(input, library);
    if (!command) return false;
    if (command.type === 'stop') { scheduler.disarm(); graphics.stop(); }
    return dispatch(command);
  }
  const scheduler = createScheduler({
    send,
    read: () => lastReport,
    notify: (state) => publish('schedule-state', state),
  });
  const link = createMadarLink();
  const graphics = createGraphicsLink(dispatch);
  const studio = await createStudioSync({
    data, training, storage: safeStorage, helper: join(dirname(process.execPath), 'tools', 'MadarStudioSync.exe'),
    notify: (value) => publish('studio-sync-state', value),
    choose: async () => {
      if (choosing || !alive(desk)) return;
      choosing = true;
      const owner = desk;
      try {
        const result = await dialog.showOpenDialog(owner, { properties: ['openDirectory', 'dontAddToRecent'] });
        if (!result.canceled && owner === desk && alive(owner)) return result.filePaths[0];
      } finally { choosing = false; }
    },
  });
  const cache = createCache({
    root: data,
    link,
    register: async (path) => (await library.add([path]))[0],
    resolve: (src) => library.checkedPath(src),
    notify: (state) => publish('cache-state', state),
  });
  const transport = createTransport({
    send: (cmd) =>
      cmd?.type === 'stream' &&
      typeof cmd.value === 'boolean' &&
      typeof cmd.session === 'string' &&
      dispatch({ type: 'stream', value: cmd.value, session: cmd.session, lowLatency: cmd.lowLatency === true }),
    notify: (state) => {
      lastTransport = state;
      publish('transport-state', state);
    },
  });
  function stopTransport() {
    return Promise.resolve()
      .then(() => transport.stop())
      .catch(() => {});
  }
  function output(mode) {
    if (!alive(engine) || !['show', 'hide', 'fullscreen'].includes(mode)) return false;
    if (mode === 'hide') {
      if (engine.isFullScreen()) engine.setFullScreen(false);
      engine.hide();
    } else present(engine, mode === 'fullscreen');
    publish('output-mode', outputMode());
    return true;
  }
  function newEngine() {
    if (exiting || alive(engine)) return;
    const win = windowFor(true, outputSession);
    engine = win;
    win.on('close', (event) => {
      if (!exiting) {
        event.preventDefault();
        output('hide');
      }
    });
    for (const event of ['show', 'hide', 'enter-full-screen', 'leave-full-screen']) {
      win.on(event, () => publish('output-mode', outputMode()));
    }
    win.webContents.on('before-input-event', (event, key) => {
      if (key.type === 'keyDown' && key.key === 'Escape' && win.isFullScreen()) {
        event.preventDefault();
        win.setFullScreen(false);
      }
    });
    win.webContents.once('render-process-gone', () => {
      if (alive(win)) win.destroy();
    });
    win.once('closed', () => {
      if (win !== engine || exiting) return;
      ready = false;
      engine = undefined;
      scheduler.disarm();
      graphics.stop();
      void stopTransport();
      lastReport = offline();
      studio.report(lastReport);
      publish('report', lastReport);
      publish('output-mode', 'hide');
      // A replacement always opens hidden, with no playback, output stream or armed events.
      setTimeout(newEngine, 1500);
    });
    win.loadURL(origin + 'output.html').catch(() => {
      if (alive(win)) win.destroy();
    });
  }
  function restore() {
    if (exiting) return;
    if (alive(desk)) {
      present(desk);
      return;
    }
    const win = windowFor(false, deskSession, theme);
    desk = win;
    win.on('close', (event) => {
      if (!exiting) {
        event.preventDefault();
        win.hide();
      }
    });
    win.webContents.once('render-process-gone', () => {
      if (alive(win)) win.destroy();
    });
    win.once('closed', () => {
      if (desk !== win) return;
      desk = undefined;
      // A crash discards the UI's sign-in state. Hiding in the tray never reaches here.
      if (!exiting) void link('logout').catch(() => {});
    });
    win.once('ready-to-show', () => {
      if (exiting || !alive(win)) return;
      present(win);
      if (library.readError) void Promise.resolve(recoveryWarning(win)).catch(() => {});
    });
    win.loadURL(origin + 'index.html').catch(() => {
      if (alive(win)) win.destroy();
    });
  }
  async function exit() {
    if (exiting) return;
    exiting = true;
    studio.close();
    scheduler.disarm();
    graphics.stop();
    cache.stop();
    await Promise.allSettled([
      themeWrite,
      library.flush().then(() => Promise.race([playlists.flush(),new Promise(resolve=>setTimeout(resolve,1500))])),
      stopTransport(),
      Promise.race([link('logout'), new Promise((resolve) => setTimeout(resolve, 1500))]),
    ]);
    tray.destroy();
    app.quit();
  }
  function handle(channel, fn) {
    ipcMain.handle(channel, async (event, ...args) => {
      if (exiting || recovering || !trusted(desk, event, 'index.html')) return false;
      const job = ['cache','transport','graphics-link'].includes(channel);
      if (job) busyJobs++;
      try {
        return await fn(...args);
      } catch {
        throw Error(t('تعذر تنفيذ الطلب. راجع إعداداته وأعد المحاولة.'));
      } finally { if (job) busyJobs--; }
    });
  }
  handle('open-files', async (withCount) => {
    const empty = withCount ? { files: [], selected: 0 } : [];
    if (choosing) return empty;
    choosing = true;
    const owner = desk;
    try {
      const chosen = await chooseFiles(owner);
      if (owner !== desk || !alive(owner) || !chosen.length) return empty;
      const files = await library.add(chosen);
      // Count skipped files without handing the renderer their paths.
      return withCount ? { files, selected: chosen.length } : files;
    } finally {
      choosing = false;
    }
  });
  handle('dropped', (files) => (Array.isArray(files) ? library.add(files) : []));
  handle('setup', async () => {
    if (setupOpen) return false;
    setupOpen = true;
    try {
      return await setup(desk, root);
    } finally {
      setupOpen = false;
    }
  });
  handle('load', library.load);
  handle('reveal-item', (listId,rowId)=>library.reveal(listId,rowId,revealFile));
  handle('save', library.save);
  handle('playlist-storage', async (action,id) => {
    const snapshot = () => ({ ...playlists.status(), readError:library.readError });
    if (action === 'status') return snapshot();
    if (choosing || !alive(desk) || !['pick','default','recover'].includes(action)) return false;
    const owner = desk;
    const current = () => !exiting && owner === desk && alive(owner);
    const idle = () => current() && !busyJobs && !setupOpen && ready &&
      canRecover(lastReport,scheduler.snapshot().armed,lastTransport?.state);
    if (!idle()) return {busy:true};
    choosing = true;
    try {
      if (action === 'recover') {
        const info = snapshot();
        const item = info.backups.find(entry => entry.id === id);
        if (!item && !(id === 'external' && info.folder && !info.copying)) return false;
        const result = await dialog.showMessageBox(owner, {
          type:'warning', title:t('استعادة قوائم التشغيل'),
          message:t('استبدال القوائم الحالية وإعادة فتح المشغّل؟'),
          detail:(item ? new Date(item.at).toLocaleString('en-GB') : info.folder) + '\n' +
            t('سنحتفظ بالملف السابق. تفقد التعديلات غير المحفوظة، ولن يبدأ التشغيل تلقائيًا.'),
          buttons:[t('إلغاء'),t('استعادة وإعادة الفتح')], defaultId:0, cancelId:0, noLink:true,
        });
        if (result.response !== 1) return snapshot();
        if (!idle()) return {busy:true};
        recovering = true;
        await playlists.recover(id,idle);
        app.relaunch();
        void exit();
        return {restarting:true};
      }
      if (action === 'pick') {
        const result = await dialog.showOpenDialog(owner, {properties:['openDirectory','dontAddToRecent']});
        if (result.canceled || !result.filePaths[0] || !current()) return snapshot();
        if (!idle()) return {busy:true};
        await playlists.select(result.filePaths[0]);
      } else await playlists.select(null);
      return snapshot();
    } finally { choosing = false; if (!exiting) recovering = false; }
  });
  handle('output', output);
  handle('command', send);
  handle('schedule', (payload) => (payload === undefined ? scheduler.snapshot() : scheduler.configure(payload)));
  handle('training', () => training);
  handle('studio-sync', studio.request);
  handle('layouts', async value => {
    if (value === undefined) return layouts;
    const next = validateLayouts(value);
    if (!next || savingLayout || layouts.readOnly) return false;
    savingLayout = true;
    try {
      if (await readLayoutFile() !== layoutSource) return false;
      const serialized = JSON.stringify(next);
      await writeFile(layoutFile+'.tmp', serialized, 'utf8');
      await rename(layoutFile+'.tmp', layoutFile);
      layoutSource = serialized;
      layouts = next;
      return true;
    } finally { savingLayout = false; }
  });
  handle('operator-theme', async value => {
    if (value===undefined) { await themeWrite; return theme; }
    if (value!=='day' && value!=='night') return false;
    // Keep rapid switches in order without persisting the isolated desk session.
    themeWrite=themeWrite.then(async()=>{
      await writeFile(themeFile,value,'utf8');
      theme=value;
      return theme;
    }).catch(()=>false);
    return themeWrite;
  });
  handle('operator-language', async value => {
    if(value === undefined) return language;
    if(value !== 'ar' && value !== 'en') return false;
    if(value === language) return language;
    await writeFile(languageFile,value,'utf8');
    language = setLanguage(value);
    tray.destroy();
    tray = trayMenu(icon,restore,exit);
    if(alive(engine)) engine.setTitle(t('مدار • خرج التشغيل'));
    return language;
  });
  handle('graphics-link', async address => {
    if (address === null) { graphics.stop(); return true; }
    return !training && ready && graphics.connect(address);
  });
  handle('madar', (action, params) =>
    !training && ['login', 'logout', 'catalog', 'rundown'].includes(action)
      ? link(action, params)
      : { ok: false, error: 'الإجراء غير متاح.' },
  );
  handle('cache', (payload) =>
    training && payload?.action === 'fetch'
      ? { ok: false, error: 'تنزيل المواد غير متاح في التدريب.' }
      : cache.request(payload),
  );
  handle('transport', async (payload) => {
    if (training && payload?.action === 'inspect') {
      const { ffmpeg } = await transport.request(payload);
      return { ffmpeg, ndi: false, srt: false, devices: [] };
    }
    if (training && payload?.action === 'start' && payload?.mode !== 'test')
      return { state: 'error', message: 'الإرسال الخارجي معطّل في التدريب.' };
    return transport.request(payload);
  });
  ipcMain.on('desk-subscribe', (event, channel) => {
    if (!trusted(desk, event, 'index.html')) return;
    if (channel === 'report') publish(channel, lastReport);
    if (channel === 'schedule-state') publish(channel, scheduler.snapshot());
    if (channel === 'studio-sync-state') publish(channel, studio.status());
    if (channel === 'output-mode') publish(channel, outputMode());
    if (channel === 'transport-state' && lastTransport) publish(channel, lastTransport);
  });
  ipcMain.on('engine-ready', (event) => {
    if (trusted(engine, event, 'output.html')) ready = true;
  });
  ipcMain.on('engine-report', (event, snapshot) => {
    if (!trusted(engine, event, 'output.html') || typeof snapshot?.state !== 'string') return;
    lastReport = snapshot;
    studio.report(snapshot);
    publish('report', snapshot);
  });
  ipcMain.handle('engine-packet', async (event, id, chunk) => {
    if (
      exiting ||
      !trusted(engine, event, 'output.html') ||
      typeof id !== 'string' ||
      !(chunk instanceof Uint8Array) ||
      !chunk.length ||
      chunk.length > 16 * 1024 * 1024
    )
      return false;
    try {
      return await transport.packet(id, chunk);
    } catch {
      return false;
    }
  });
  tray = trayMenu(icon, restore, exit);
  app.on('activate', restore);
  app.on('second-instance', restore);
  app.on('window-all-closed', () => {});
  app.on('before-quit', (event) => {
    if (!exiting) {
      event.preventDefault();
      void exit();
    }
  });
  newEngine();
  restore();
  return {
    get desk() {
      return desk;
    },
    get engine() {
      return engine;
    },
    restore,
    exit,
  };
}
export const desktop = app.requestSingleInstanceLock() ? app.whenReady().then(start) : app.quit();
