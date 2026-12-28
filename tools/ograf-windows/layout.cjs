const { contextBridge, ipcRenderer } = require('electron');
if (process.isMainFrame) contextBridge.exposeInMainWorld('madarLayout', Object.freeze({
  read: () => ipcRenderer.invoke('read-layout'),
  save: value => ipcRenderer.invoke('save-layout', value),
  monitor: previous => ipcRenderer.invoke('read-monitor', previous),
  end: () => ipcRenderer.send('request-end'),
  readHistory: () => ipcRenderer.invoke('read-history'),
  readRows: () => ipcRenderer.invoke('read-rows'),
  saveRows: (list, table) => ipcRenderer.invoke('save-rows', list, table),
  onHistory: callback => { ipcRenderer.on('history-changed', () => callback()); },
}));
