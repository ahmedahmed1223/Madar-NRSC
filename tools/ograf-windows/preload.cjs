const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('madar', {
  choose: append => ipcRenderer.invoke('choose-local-rundown', append),
  open: hashes => ipcRenderer.invoke('open-local-rundown', hashes),
});
