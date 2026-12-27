const { contextBridge, ipcRenderer } = require('electron');
if (process.isMainFrame) contextBridge.exposeInMainWorld('madarHistory', Object.freeze({
  record: event => ipcRenderer.send('record-output', event),
}));
