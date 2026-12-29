const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('engine', {
  onCommand(fn) {
    if (typeof fn !== 'function') return;
    const listener = (_event,cmd) => fn(cmd);
    ipcRenderer.on('play',listener);
    ipcRenderer.send('engine-ready');
    return () => ipcRenderer.removeListener('play',listener);
  },
  report: snapshot => ipcRenderer.send('engine-report',snapshot),
  packet: (session,chunk) => ipcRenderer.invoke('engine-packet',session,chunk),
});
