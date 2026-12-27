const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('madar', {
  choose: () => ipcRenderer.invoke('choose-local-rundown'),
  open: digest => ipcRenderer.invoke('open-local-rundown', digest),
});
