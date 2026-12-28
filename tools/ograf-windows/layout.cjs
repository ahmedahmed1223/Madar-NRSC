const { contextBridge, ipcRenderer } = require('electron');
if (process.isMainFrame) contextBridge.exposeInMainWorld('madarLayout', Object.freeze({
  read: () => ipcRenderer.invoke('read-layout'),
  save: value => ipcRenderer.invoke('save-layout', value),
  monitor: previous => ipcRenderer.invoke('read-monitor', previous),
  end: () => ipcRenderer.send('request-end'),
  readHistory: () => ipcRenderer.invoke('read-history'),
  onHistory: callback => { ipcRenderer.on('history-changed', () => callback()); },
}));
