const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: () => true,
  selectDirectory: (args) => ipcRenderer.invoke('select-directory', args),
  processOutline: (args) => ipcRenderer.invoke('process-outline', args),
  comparePdfs: (args) => ipcRenderer.invoke('compare-pdfs', args),
  imageProcess: (args) => ipcRenderer.invoke('image-process', args),
  gifExport: (payload) => ipcRenderer.invoke('gif-export', payload),
  videoSelect: () => ipcRenderer.invoke('video-select'),
  videoProbe: (filePath) => ipcRenderer.invoke('video-probe', filePath),
  videoGifExport: (payload) => ipcRenderer.invoke('video-gif-export', payload),
  videoFramePng: (payload) => ipcRenderer.invoke('video-frame-png', payload),
  videoGifCancel: (jobId) => ipcRenderer.send('video-gif-cancel', jobId),
  onVideoGifProgress: (callback) => {
    if (typeof callback !== 'function') throw new TypeError('진행률 callback 함수가 필요합니다.');
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('video-gif-progress', listener);
    return () => ipcRenderer.removeListener('video-gif-progress', listener);
  },
  getPathForFile: (file) => webUtils.getPathForFile(file),
});
