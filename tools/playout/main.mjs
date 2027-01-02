import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, safeStorage, session, shell } from 'electron';
import {createLiveInputs} from './liveInput.mjs';
import {createAudioPermissionGate} from './mixAudio.mjs';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, rename, lstat } from 'node:fs/promises';
import { setLanguage, t } from './language.mjs';
import { validateLayouts, initialLayouts } from './layouts.mjs';
import { mkdirSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanCommand, mediaReply, origin } from './desktop.mjs';
import { canRecover, createPlaylistStorage } from './playlistStorage.mjs';
import { chooseFiles, present, recoveryWarning, revealFile, setup, trayMenu } from './desktopWindow.mjs';
import { createScheduler } from './automation.mjs';
import { createAudit } from './audit.mjs';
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
    'trim.mjs',
    'trim.css',
    'previewWindow.mjs',
    'preview.html',
    'preview.mjs',
    'preview.css',
    'itemNotes.mjs',
    'itemNotes.css',
    'framing.mjs',
    'framing.css',
    'model.mjs',
    'mixTransition.mjs','mixEngine.mjs','mixPanel.mjs','mixPanel.css','mixScene.mjs','mixScenePanel.mjs','mixScene.css','mixAudio.mjs','mixAudioPanel.mjs','mixAudio.css','liveInputPanel.mjs','liveInputPlayer.mjs','liveInput.css',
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
    'assets/playout-help.png',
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
  '.png': 'image/png',
};
const csp =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; " +
  "img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; " +
  "form-action 'none'; object-src 'none'; base-uri 'none'";
const reject = (event) => event.preventDefault();
// During native parent/child shutdown Electron may detach webContents before
// the parent's "closed" event has run.
const alive = (win) => !!win && !win.isDestroyed() && !!win.webContents && !win.webContents.isDestroyed();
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

// Reports include thumbnails, meter peaks and decoder clocks. Compare scalar state
// only and never pass a report, command payload or free-form message to the journal.
function recordChanges(record, before, next) {
  if (before.currentId !== next.currentId || before.state !== next.state || before.studioTake !== next.studioTake)
    record('engine.program', {
      state:next.state, currentId:next.currentId, take:next.studioTake, position:next.position,
      inSec:next.currentIn, outSec:next.currentOut, scheduled:!!next.scheduledId,
    });
  if (before.cueId !== next.cueId || before.cueState !== next.cueState ||
      !!before.cueAuto !== !!next.cueAuto || !!before.autoTake !== !!next.autoTake)
    record('engine.cue', {
      cueId:next.cueId, cueState:next.cueState, automatic:!!next.cueAuto, enabled:!!next.autoTake,
    });
  if (next.trimResult && next.trimResult.requestId !== before.trimResult?.requestId)
    record('engine.trim', {
      requestId:next.trimResult.requestId, ok:next.trimResult.ok, currentId:next.currentId,
      take:next.studioTake, outSec:next.currentOut,
    });
  if (next.currentRange && (next.currentRange.id !== before.currentRange?.id ||
      next.currentRange.pass !== before.currentRange?.pass || next.currentRange.exiting !== before.currentRange?.exiting))
    record('engine.range', {
      loopId:next.currentRange.id, index:next.currentRange.pass, action:next.currentRange.exiting ? 'exit' : 'pass',
    });
  if (next.muted !== before.muted) record('engine.mute', {muted:next.muted});
  if (!!next.mix?.overlay?.visible !== !!before.mix?.overlay?.visible)
    record('engine.overlay', {active:!!next.mix?.overlay?.visible});
  if ((next.mix?.bedSrc || '') !== (before.mix?.bedSrc || ''))
    record('engine.bed', {active:!!next.mix?.bedSrc});
  if (!!next.graphicsLinked !== !!before.graphicsLinked) record('engine.graphics', {active:!!next.graphicsLinked});
}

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

function isolatedSession(library,live) {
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
    if (live && request.url.startsWith(origin+'live/')) return live.reply(request);
    if (request.url.startsWith(origin + 'media/')) return mediaReply(request, library);
    if (request.url.startsWith(origin + 'avi/')) return aviReply(request, library);
    // Electron can retain the fragment for a custom protocol request. Only
    // the PVW document uses one; keep media and all other matches exact.
    const file = local.get(request.url.startsWith(origin+'preview.html#') ?
      origin+'preview.html' : request.url);
    if (!file || request.method !== 'GET') return new Response(null, { status: 404 });
    try {
      const headers = {
        'Content-Type': mime[extname(file)],
        'Content-Security-Policy': file === 'preview.html'
          ? "default-src 'none'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
          : csp,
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

function windowFor(role, partition, theme='night', options) {
  const output = role === 'engine', preview = role === 'preview';
  const win = new BrowserWindow({
    title: preview ? t('مدار • معاينة') : output ? t('مدار • خرج التشغيل') : t('مدار • كنترول التشغيل'),
    icon,
    show: false,
    backgroundColor: output || preview ? '#000000' : theme==='day' ? '#e6ebf1' : '#101923',
    autoHideMenuBar: true,
    ...(preview ? options : output
      ? { width: 1280, height: 720, useContentSize: true }
      : { width: 1500, height: 900, minWidth: 900, minHeight: 580 }),
    webPreferences: {
      session: partition,
      additionalArguments: role==='desk' && theme==='day' ? ['--madar-playout-day'] : [],
      ...(preview ? {} : {preload: join(root, output ? 'engine-preload.cjs' : 'preload.cjs')}),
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
  const auditFolder = join(data,'playout-audit');
  const audit = createAudit(auditFolder);
  const {record} = audit;
  record('app.start', {training});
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
  const live = createLiveInputs({BrowserWindow,session,training,shell,
    isProtected:id=>!ready || !!lastReport.mixer?.protectedIds?.includes(id)});
  const deskSession = isolatedSession(library),
    outputSession = isolatedSession(library,live);
  const micGate = createAudioPermissionGate({engine:()=>engine,origin});
  if (!training) {
    outputSession.setPermissionRequestHandler(micGate.request);
    outputSession.setPermissionCheckHandler(micGate.check);
  }
  let engine, preview, previewBounds,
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
  let lastMix = -Infinity;
  function send(input, scheduled = false) {
    const command = cleanCommand(input, library);
    if (!command) {
      // An invalid command has no trusted type. Do not treat arbitrary text as an action code.
      const known = ['sceneTake','sceneFader','audioDesk','exitRange','trimLive','mute','autoTake','take','following','switch','cue','mix','bed','overlay'];
      const action = known.includes(input?.type) ? input.type : 'unknown';
      record('engine.command', {action, scheduled, ok:false, outcome:'invalid'});
      return false;
    }
    if (command.type === 'stop') { scheduler.disarm(); graphics.stop(); }
    if (command.type==='audioDesk' && command.op==='mic' && training) return false;
    if (ready && !exiting && !recovering) micGate.notify(command);
    const sent = dispatch(command);
    // Faders can send a command per pointer movement. Never delay delivery or
    // enqueue a journal entry per pixel. "sent" is not an engine acknowledgement.
    const fader = ['mix','audioDesk','sceneFader'].includes(command.type);
    if (!fader || performance.now() - lastMix >= 1000) {
      if (fader) lastMix = performance.now();
      record('engine.command', {
        action:command.type, scheduled, ok:sent, outcome:sent ? 'sent' : 'rejected',
        id:command.id ?? command.row?.id, count:command.rows?.length ?? command.following?.length,
        enabled:command.enabled ?? command.visible ?? command.value, take:command.take,
        requestId:command.requestId, expectedOut:command.expectedOut, outSec:command.outSec,
      });
    }
    return sent;
  }
  let armed = false, lastTrigger;
  const scheduler = createScheduler({
    send: command => send(command,true),
    read: () => lastReport,
    notify: (state) => {
      const trigger = state.recent[0];
      if (armed !== state.armed) record('schedule.armed', {armed:state.armed, count:state.events.length});
      if (trigger && trigger !== lastTrigger)
        record('schedule.trigger', {id:trigger.id, outcome:trigger.result, ok:trigger.result === 'sent'});
      armed = state.armed;
      lastTrigger = trigger;
      publish('schedule-state', state);
    },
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
    // A first TAKE may come after the sender starts. Let the engine's real
    // audio clock settle first. Existing mixers report at 200 ms intervals.
    async readOutputLatency() {
      if (!lastReport.audioDesk && !dispatch({type:'audioDesk',op:'init'})) return;
      for (let i=0; i<20 && ready && !exiting; i++) {
        const latency = lastReport.audioDesk?.outputLatencyMs;
        if (Number.isFinite(latency)) return latency;
        await new Promise(resolve=>setTimeout(resolve,20));
      }
    },
    send: (cmd) =>
      cmd?.type === 'stream' &&
      typeof cmd.value === 'boolean' &&
      typeof cmd.session === 'string' &&
      dispatch({ type: 'stream', value: cmd.value, session: cmd.session, lowLatency: cmd.lowLatency === true }),
    notify: (state) => {
      if (state.state !== lastTransport.state || state.mode !== lastTransport.mode)
        record('transport.state', {state:state.state, mode:state.mode ?? lastTransport.mode});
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
  function closePreview() {
    if (alive(preview)) preview.close();
  }
  async function previewWindow(id, left) {
    if (id === null) {
      closePreview();
      return true;
    }
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || typeof left !== 'boolean') return false;
    closePreview();
    // A non-modal child stays above the desk while the operator scrubs. Never
    // choose a second display automatically: it may be carrying program.
    const area = desk.getContentBounds();
    const width = Math.max(320, Math.min(640, Math.floor(area.height * .45)));
    const win = windowFor('preview', deskSession, theme, {
      parent: desk, minWidth: 320, minHeight: 180,
      ...previewBounds || { width, height: Math.round(width * 9 / 16) + 36,
        x: area.x + (left ? 8 : area.width - width - 8), y: area.y + 8 },
    });
    preview = win;
    const web = win.webContents;
    web.setAudioMuted(true);
    web.on('before-mouse-event', (event, mouse) => {
      if (mouse.type !== 'mouseDown' || mouse.button !== 'left' || mouse.clickCount !== 2) return;
      event.preventDefault();
      win.setFullScreen(!win.isFullScreen());
    });
    web.on('before-input-event', (event, key) => {
      if (key.type !== 'keyDown' || key.key !== 'Escape') return;
      event.preventDefault();
      if (win.isFullScreen()) win.setFullScreen(false);
      else if (!key.isAutoRepeat) win.close();
    });
    web.once('render-process-gone', () => { if (alive(win)) win.destroy(); });
    win.on('close', () => { previewBounds = win.getNormalBounds(); });
    win.once('closed', () => {
      if (win === preview) preview = undefined;
      publish('preview-closed', id);
    });
    try {
      await win.loadURL(origin + 'preview.html#' + id);
      if (exiting || !alive(win) || preview !== win) return false;
      present(win, false, true);
      return true;
    } catch {
      if (alive(win)) win.destroy();
      return false;
    }
  }
  function newEngine() {
    if (exiting || alive(engine)) return;
    const win = windowFor('engine', outputSession);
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
      live.suspend();
      scheduler.disarm();
      graphics.stop();
      void stopTransport();
      record('engine.offline', {currentId:lastReport.currentId, cueId:lastReport.cueId});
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
    const win = windowFor('desk', deskSession, theme);
    desk = win;
    win.on('close', (event) => {
      if (!exiting) {
        event.preventDefault();
        closePreview();
        win.hide();
      }
    });
    win.webContents.once('render-process-gone', () => {
      if (alive(win)) win.destroy();
    });
    win.once('closed', () => {
      if (desk !== win) return;
      desk = undefined;
      closePreview();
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
    live.stop();
    closePreview();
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
    record('app.quit', {state:lastReport.state, currentId:lastReport.currentId});
    await Promise.race([audit.flush().catch(() => {}), new Promise(resolve => setTimeout(resolve, 1200).unref())]);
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
        if (['command','save','schedule','transport','cache','playlist-storage','open-files','dropped'].includes(channel))
          record('request.failed', {action:channel, ok:false});
        throw Error(t('تعذر تنفيذ الطلب. راجع إعداداته وأعد المحاولة.'));
      } finally { if (job) busyJobs--; }
    });
  }
  const userEvents = new Set([
    'item.trim','item.enable','item.disable','item.edit','item.remove','item.move','item.end',
    'batch.move','range.save','range.remove',
  ]);
  handle('audit', async (action, value) => {
    if (action === 'event' && userEvents.has(value?.kind)) {
      const {kind,id,count,inSec,outSec,from,to,end} = value;
      if (end !== undefined && !['next','hold','loop','cue'].includes(end)) return false;
      return record('user.' + kind, {id,count,inSec,outSec,from,to,end});
    }
    if (action === 'configure') return audit.configure(value);
    if (value !== undefined) return false;
    if (action === 'info') return audit.info();
    if (action === 'rotate') return audit.rotate();
    if (action === 'open') {
      try {
        await audit.info();
        // This is the application's own directory. Never accept a path from the desk.
        return (await lstat(auditFolder)).isDirectory() && (await shell.openPath(auditFolder)) === '';
      } catch { return false; }
    }
    return false;
  });
  async function addFiles(paths, source) {
    const files = await library.add(paths);
    record('files.import', {source,count:paths.length,rows:files.length,ok:files.length === paths.length});
    return files;
  }
  handle('open-files', async (withCount) => {
    const empty = withCount ? { files: [], selected: 0 } : [];
    if (choosing) return empty;
    choosing = true;
    const owner = desk;
    try {
      const chosen = await chooseFiles(owner);
      if (owner !== desk || !alive(owner) || !chosen.length) return empty;
      const files = await addFiles(chosen,'picker');
      // Count skipped files without handing the renderer their paths.
      return withCount ? { files, selected: chosen.length } : files;
    } finally {
      choosing = false;
    }
  });
  handle('dropped', (files) => (Array.isArray(files) ? addFiles(files,'drop') : []));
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
  handle('reveal-item', async (listId,rowId) => {
    const outcome = await library.reveal(listId,rowId,revealFile);
    record('files.reveal', {listId,rowId,outcome,ok:outcome === 'shown'});
    return outcome;
  });
  let saved = {};
  handle('save', async value => {
    const ok = await library.save(value);
    // The desk also saves after each overlay keystroke. Only journal changes
    // in active playlist, membership counts or save outcome here.
    const lists = Array.isArray(value?.lists) ? value.lists : [];
    const listId = value?.activeId, count = lists.length, rows = lists.find(l => l?.id === listId)?.rows?.length;
    if (saved.ok !== ok || saved.listId !== listId || saved.count !== count || saved.rows !== rows) {
      saved = {ok,listId,count,rows};
      record('playlist.save', saved);
    }
    return ok;
  });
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
        record('playlist.recover', {source:id === 'external' ? 'external' : 'local',ok:true});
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
      record('playlist.storage', {action,ok:true});
      return snapshot();
    } finally { choosing = false; if (!exiting) recovering = false; }
  });
  handle('output', output);
  handle('preview-window', previewWindow);
  handle('command', input => send(input));
  let editingInputs = false;
  handle('live-input', async input => {
    if (!ready || exiting || editingInputs) return {ok:false};
    editingInputs=true;
    try {
      const reply = await live.request(input);
      if (reply.ok && input?.action!=='list') {
        const list=await live.request({action:'list'});
        if(list.ok) dispatch({type:'liveSources',sources:list.sources});
      }
      return reply;
    } finally { editingInputs=false; }
  });
  handle('schedule', (payload) => (payload === undefined ? scheduler.snapshot() : scheduler.configure(payload)));
  handle('training', () => training);
  handle('app-version', () => app.getVersion());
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
    if(alive(preview)) preview.setTitle(t('مدار • معاينة'));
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
  handle('cache', async (payload) => {
    const result = training && payload?.action === 'fetch'
      ? { ok: false, error: 'تنزيل المواد غير متاح في التدريب.' }
      : await cache.request(payload);
    if (['fetch','prepare','cancel'].includes(payload?.action))
      record('files.cache', {action:payload.action,id:payload.id,ok:result.ok});
    return result;
  });
  handle('transport', async (payload) => {
    if (training && payload?.action === 'inspect') {
      const { ffmpeg } = await transport.request(payload);
      return { ffmpeg, ndi: false, srt: false, devices: [] };
    }
    if (training && payload?.action === 'start' && payload?.mode !== 'test') {
      const mode = ['ndi','ndiTest','srt','rtmp','rtmps','decklink'].includes(payload.mode) ? payload.mode : 'unknown';
      record('transport.rejected', {mode,reason:'training'});
      return { state: 'error', message: 'الإرسال الخارجي معطّل في التدريب.' };
    }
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
    if (trusted(engine, event, 'output.html')) {
      ready = true;
      Promise.resolve(live.request({action:'list'})).then(list=>{
        if(list.ok && list.sources.length) dispatch({type:'liveSources',sources:list.sources});
      }).catch(()=>{});
    }
  });
  ipcMain.on('engine-report', (event, snapshot) => {
    if (!trusted(engine, event, 'output.html') || typeof snapshot?.state !== 'string') return;
    if (!exiting) recordChanges(record, lastReport, snapshot);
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
    get preview() {
      return preview;
    },
    restore,
    exit,
  };
}
export const desktop = app.requestSingleInstanceLock() ? app.whenReady().then(start) : app.quit();
