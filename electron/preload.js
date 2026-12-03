const { contextBridge, ipcRenderer } = require('electron');

// Expose clean native desktop APIs to the web frontend
contextBridge.exposeInMainWorld('rmsDesktop', {
  isElectron: true,
  openFile: () => ipcRenderer.invoke('rms:open-file'),
  saveFile: (filename, b64Data) => ipcRenderer.invoke('rms:save-file', filename, b64Data),
  onOpenFileData: (cb) => {
    ipcRenderer.on('rms:open-file-data', (_event, payload) => cb(payload));
  },
  getAiStatus: () => ipcRenderer.invoke('rms:ai-status'),
  installLiteAi: () => ipcRenderer.invoke('rms:ai-install-lite'),
  transcribeAudio: (mode, filename, b64Data) => ipcRenderer.invoke('rms:ai-transcribe', { mode, filename, b64Data }),
  onAiProgress: (cb) => {
    ipcRenderer.on('rms:ai-progress', (_event, payload) => cb(payload));
  },
});
