const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('joko', {
  minimize: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
  close: () => ipcRenderer.invoke('window:close'),
  onWindowState: (cb) => {
    const handler = (_e, state) => cb(state);
    ipcRenderer.on('window:state', handler);
    return () => ipcRenderer.removeListener('window:state', handler);
  },

  getStatus: () => ipcRenderer.invoke('app:getStatus'),
  selectVideos: () => ipcRenderer.invoke('dialog:selectVideos'),
  probeFiles: (paths) => ipcRenderer.invoke('media:probeFiles', paths),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return file?.path || '';
    }
  },

  copyPrompt: (payload) => ipcRenderer.invoke('clipboard:copyPrompt', payload),
  readClipboardText: () => ipcRenderer.invoke('clipboard:readText'),
  parseSrtText: (rawText) => ipcRenderer.invoke('srt:parseText', rawText),
  saveSrtFile: (payload) => ipcRenderer.invoke('srt:saveFile', payload),
  selectLogo: () => ipcRenderer.invoke('dialog:selectLogo'),
  importLocalVoice: (payload) => ipcRenderer.invoke('voice:importLocal', payload),
  selectAds: () => ipcRenderer.invoke('dialog:selectAds'),
  getAiSettings: () => ipcRenderer.invoke('ai:getSettings'),
  saveAiSettings: (settings) => ipcRenderer.invoke('ai:saveSettings', settings),
  autoTranslate: (payload) => ipcRenderer.invoke('ai:autoTranslate', payload),
  autoSrt: (payload) => ipcRenderer.invoke('ai:autoSrt', payload),
  onAiProgress: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('ai:progress', handler);
    return () => ipcRenderer.removeListener('ai:progress', handler);
  },
  checkAiPool: (payload) => ipcRenderer.invoke('ai:checkPool', payload),
  checkOllama: (payload) => ipcRenderer.invoke('ai:checkOllama', payload),
  setupOllama: (payload) => ipcRenderer.invoke('ai:setupOllama', payload),
  onOllamaProgress: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('ollama:progress', handler);
    return () => ipcRenderer.removeListener('ollama:progress', handler);
  },
  synthCue: (payload) => ipcRenderer.invoke('dub:synthCue', payload),
  startDubbing: (payload) => ipcRenderer.invoke('dub:start', payload),
  onDubProgress: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('dub:progress', handler);
    return () => ipcRenderer.removeListener('dub:progress', handler);
  },

  splitVideo: (payload) => ipcRenderer.invoke('media:splitVideo', payload),
  onSplitProgress: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('split:progress', handler);
    return () => ipcRenderer.removeListener('split:progress', handler);
  },

  mergeVideos: (payload) => ipcRenderer.invoke('media:mergeVideos', payload),
  onMergeProgress: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('merge:progress', handler);
    return () => ipcRenderer.removeListener('merge:progress', handler);
  },

  showInFolder: (filePath) => ipcRenderer.invoke('shell:showInFolder', filePath),

  getUpdaterInfo: () => ipcRenderer.invoke('updater:getInfo'),
  setUpdaterRepo: (repoSlug) => ipcRenderer.invoke('updater:setRepo', repoSlug),
  checkUpdate: () => ipcRenderer.invoke('updater:check'),
  onUpdaterStatus: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('updater:status', handler);
    return () => ipcRenderer.removeListener('updater:status', handler);
  },

  vipParse: (payload) => ipcRenderer.invoke('vip:parse', payload),
  vipDownload: (payload) => ipcRenderer.invoke('vip:download', payload),
  vipCancel: () => ipcRenderer.invoke('vip:cancel'),
  vipRednoteLogin: () => ipcRenderer.invoke('vip:rednoteLogin'),
  vipOpenFolder: (folderPath) => ipcRenderer.invoke('vip:openFolder', folderPath),
  onVipProgress: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('vip:progress', handler);
    return () => ipcRenderer.removeListener('vip:progress', handler);
  },

  toMediaUrl: (filePath) => {
    if (!filePath) return '';
    return `media://local/stream?path=${encodeURIComponent(filePath)}&t=${Date.now()}`;
  },

  openHuangguoDrama: () => ipcRenderer.invoke('huangguo:open'),
  huangguoSyncCatalog: () => ipcRenderer.invoke('huangguo:syncCatalog'),
  huangguoDownloadCurrent: () => ipcRenderer.invoke('huangguo:downloadCurrent'),
  huangguoOpenFolder: () => ipcRenderer.invoke('huangguo:openFolder'),
  huangguoReload: () => ipcRenderer.invoke('huangguo:reload'),
  huangguoSendToQueue: (filePath) => ipcRenderer.invoke('huangguo:sendToQueue', filePath),
  onHuangguoInit: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('huangguo:init', handler);
    return () => ipcRenderer.removeListener('huangguo:init', handler);
  },
  onHuangguoStream: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('huangguo:stream', handler);
    return () => ipcRenderer.removeListener('huangguo:stream', handler);
  },
  onHuangguoSyncDone: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('huangguo:syncDone', handler);
    return () => ipcRenderer.removeListener('huangguo:syncDone', handler);
  },
  onHuangguoAddVideo: (cb) => {
    const handler = (_e, filePath) => cb(filePath);
    ipcRenderer.on('huangguo:addVideo', handler);
    return () => ipcRenderer.removeListener('huangguo:addVideo', handler);
  },
});
