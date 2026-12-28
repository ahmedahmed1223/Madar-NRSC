const { contextBridge, ipcRenderer } = require('electron');
if (process.isMainFrame) {
  let timestamp = 0, route;
  ipcRenderer.on('device-route', (_event, line) => {
    [timestamp, route] = line.split(' ');
  });
  contextBridge.exposeInMainWorld('madarHistory', Object.freeze({
    record: event => ipcRenderer.send('record-output', event),
    bindScene: route => ipcRenderer.send('bind-scene', route),
    route: () => Math.abs(Date.now() - Number(timestamp)) < 750 && route !== 'unknown' ? route : null,
  }));
}
