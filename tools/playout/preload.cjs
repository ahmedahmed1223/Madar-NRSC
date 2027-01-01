const { contextBridge, ipcRenderer, webUtils } = require('electron');

function listen(channel, callback) {
  if (typeof callback !== 'function') return;
  const listener = (_event,value) => callback(value);
  ipcRenderer.on(channel,listener);
  if (['report','output-mode','schedule-state','transport-state'].includes(channel))
    ipcRenderer.send('desk-subscribe',channel);
  return () => ipcRenderer.removeListener(channel,listener);
}

contextBridge.exposeInMainWorld('desk', {
  liveInput: input => ipcRenderer.invoke('live-input',input),
  training: () => ipcRenderer.invoke('training'),
  appVersion: () => ipcRenderer.invoke('app-version'),
  language: value => ipcRenderer.invoke('operator-language',value),
  initialTheme: typeof process!=='undefined' && process.argv.includes('--madar-playout-day') ? 'day' : 'night',
  theme: value => ipcRenderer.invoke('operator-theme',value),
  layouts: value => ipcRenderer.invoke('layouts',value),
  audit: (action,data) => {
    if (data === undefined && ['info','rotate','open'].includes(action))
      return ipcRenderer.invoke('audit',action);
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      if (action === 'configure') {
        const {sizeMB,days,archive} = data;
        return ipcRenderer.invoke('audit',action,{sizeMB,days,archive});
      }
      if (action === 'event') {
        const {kind,id,count,inSec,outSec,from,to,end} = data;
        return ipcRenderer.invoke('audit',action,{kind,id,count,inSec,outSec,from,to,end});
      }
    }
    return Promise.resolve(false);
  },
  graphics: address => ipcRenderer.invoke('graphics-link',address),
  studioSync: value => {
    if (value === undefined) return ipcRenderer.invoke('studio-sync');
    // The native picker owns directory selection. Never forward renderer paths.
    if (value && Object.keys(value).length === 1) {
      if (['off','local','network'].includes(value.mode))
        return ipcRenderer.invoke('studio-sync',{mode:value.mode});
      if (value.action === 'retry') return ipcRenderer.invoke('studio-sync',{action:'retry'});
    }
    return Promise.reject(new TypeError('Invalid studio sync request'));
  },
  onStudioSync: fn => listen('studio-sync-state',fn),
  onReport: fn => listen('report',fn),
  onOutput: fn => listen('output-mode',fn),
  onPreviewClosed: fn => listen('preview-closed',fn),
  previewWindow: (id,left) => ipcRenderer.invoke('preview-window',id,left),
  onSchedule: fn => listen('schedule-state',fn),
  onCache: fn => listen('cache-state',fn),
  onTransport: fn => listen('transport-state',fn),
  command: cmd => ipcRenderer.invoke('command',cmd),
  openFiles: withCount => ipcRenderer.invoke('open-files', withCount === true),
  reveal: (listId,rowId) => ipcRenderer.invoke('reveal-item',listId,rowId),
  setup: () => ipcRenderer.invoke('setup'),
  dropFiles: files => {
    if (!Array.isArray(files)) return Promise.resolve([]);
    const paths = [];
    for (const file of files.slice(0,1000)) {
      try {
        const path = webUtils.getPathForFile(file);
        if (path) paths.push(path);
      } catch { /* Ignore constructed data and non-file drag items. */ }
    }
    return paths.length ? ipcRenderer.invoke('dropped', paths) : Promise.resolve([]);
  },
  load: () => ipcRenderer.invoke('load'),
  save: state => ipcRenderer.invoke('save',state),
  playlistStorage: (action,id) => {
    if (['status','pick','default'].includes(action)) return ipcRenderer.invoke('playlist-storage',action);
    if (action === 'recover' && typeof id === 'string' && id.length < 40)
      return ipcRenderer.invoke('playlist-storage',action,id);
    return Promise.reject(new TypeError('Invalid storage action'));
  },
  onPlaylistState: fn => listen('playlist-state',fn),
  output: mode => ipcRenderer.invoke('output',mode),
  madar: (action,params) => ipcRenderer.invoke('madar',action,params),
  schedule: payload => ipcRenderer.invoke('schedule',payload),
  cache: payload => ipcRenderer.invoke('cache',payload),
  transport: payload => ipcRenderer.invoke('transport',payload),
});
