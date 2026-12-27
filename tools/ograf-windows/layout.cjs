const { contextBridge, ipcRenderer } = require('electron');
if (process.isMainFrame) contextBridge.exposeInMainWorld('madarLayout', Object.freeze({
  read: () => ipcRenderer.invoke('read-layout'),
  save: value => ipcRenderer.invoke('save-layout', value),
}));
