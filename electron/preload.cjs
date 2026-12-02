const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('pos', {
  invoke: (channel, payload) => ipcRenderer.invoke(channel, payload),
  onAuth: (callback) => ipcRenderer.on('auth:success', (_, user) => callback(user)),
});
