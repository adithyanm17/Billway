'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bridge', {
  call: (name, args) => ipcRenderer.invoke('api', name, args),
});
