'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('superlay', {
  onConfig: (fn) => ipcRenderer.on('overlay:config', (_e, c) => fn(c)),
  onFrame: (fn) => ipcRenderer.on('overlay:frame', (_e, f) => fn(f)),
  onFrames: (fn) => ipcRenderer.on('overlay:frames', (_e, f) => fn(f)),
  onVisible: (fn) => ipcRenderer.on('overlay:visible', (_e, v) => fn(v)),
  onMedia: (fn) => ipcRenderer.on('overlay:media', (_e, m) => fn(m)),
  onEdit: (fn) => ipcRenderer.on('overlay:edit', (_e, on) => fn(on)),
  endEdit: (edit) => ipcRenderer.send('overlay:endEdit', edit) // { panels, sizes, style, lastFns } or null to cancel,
});
