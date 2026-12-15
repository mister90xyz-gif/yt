const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronStudio', {
  isElectron: true,
  selectDirectory: () => ipcRenderer.invoke('studio:select-directory'),
  revealInFolder: (targetPath) => ipcRenderer.invoke('studio:reveal-in-folder', targetPath),
});
