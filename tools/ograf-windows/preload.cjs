const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('madar', {
  origin: () => ipcRenderer.invoke('madar-origin'),
  login: (server, credentials) => ipcRenderer.invoke('madar-rundown', 'login', server, credentials),
  device: (server, date, kind) => ipcRenderer.invoke('madar-rundown', 'device', server, { date, kind }),
  catalog: (date, kind) => ipcRenderer.invoke('madar-rundown', 'catalog', date, kind),
  openMadar: (key, review) => ipcRenderer.invoke('madar-rundown', 'open', key, review),
  logout: () => ipcRenderer.invoke('madar-rundown', 'logout'),
  choose: append => ipcRenderer.invoke('choose-local-rundown', append),
  open: (hashes, review) => ipcRenderer.invoke('open-local-rundown', hashes, review),
  onLayers: listener => {
    ipcRenderer.on('review-layers', (_event, token, lists, canSave) => listener(token, lists, canSave));
  },
  assign: (token, values, remember) => ipcRenderer.invoke('assign-layers', token, values, remember),
});
