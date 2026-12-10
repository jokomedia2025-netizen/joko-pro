const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { app, BrowserWindow, BaseWindow, WebContentsView, ipcMain, dialog, clipboard, shell, protocol } = require('electron');
const { copyVideoAndPromptToClipboard, sanitizeFilename } = require('./src/clipboard');
const { probeVideo, splitVideoIntoChunks, mergeVideos } = require('./src/media');
const { runDubbingPipeline, synthesizeSingleCue, shutdownTtsWorker } = require('./src/dubbing');
const { parseSrt, serializeSrt } = require('./src/srt');
const { readUpdaterConfig, saveUpdaterRepo, checkAndApplyUpdate } = require('./src/updater');
const { autoTranslateCues, autoTranscribeVideo, checkAiPool, checkOllamaStatus, ensureOllamaRunning, setupOllamaOneClick } = require('./src/auto_ai');
const { parseVipInput, downloadVipItems, cancelVipTask, loginRednote, stopRednoteWorker } = require('./src/vip/vip_service');
const { startHuangguoServer, stopHuangguoServer, downloadActiveStreamToMp4, syncLatestCatalog } = require('./src/huangguo/huangguo_service');

const ROOT_DIR = __dirname;
const DEMUCS_CHECKPOINT_DIR = path.join(ROOT_DIR, 'models', 'demucs', 'hub', 'checkpoints');
const MODEL_PATH = path.join(ROOT_DIR, 'models', 'UVR_MDXNET_1_9703.onnx');
const OUTPUT_DIR = path.join(ROOT_DIR, 'output');
const TEMP_DIR = path.join(ROOT_DIR, 'temp');

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true,
    },
  },
]);

let mainWindow = null;

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.mp4':
    case '.m4v':
      return 'video/mp4';
    case '.mkv':
      return 'video/x-matroska';
    case '.mov':
      return 'video/quicktime';
    case '.webm':
      return 'video/webm';
    case '.avi':
      return 'video/x-msvideo';
    case '.wav':
      return 'audio/wav';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    default:
      return 'video/mp4';
  }
}

function registerMediaProtocol() {
  protocol.handle('media', async (request) => {
    try {
      const urlObj = new URL(request.url);
      const filePath = urlObj.searchParams.get('path');
      if (!filePath || !fs.existsSync(filePath)) {
        return new Response('File not found', { status: 404 });
      }

      const stat = fs.statSync(filePath);
      const fileSize = stat.size;
      const mimeType = getMimeType(filePath);
      const rangeHeader = request.headers.get('range');

      if (rangeHeader) {
        const match = rangeHeader.match(/bytes=(\d*)-(\d*)/);
        if (!match) {
          return new Response('Invalid range', { status: 416 });
        }

        let start = match[1] ? parseInt(match[1], 10) : 0;
        let end = match[2] ? parseInt(match[2], 10) : fileSize - 1;

        if (!match[1] && match[2]) {
          // Suffix range: bytes=-N
          start = Math.max(0, fileSize - parseInt(match[2], 10));
          end = fileSize - 1;
        }

        if (Number.isNaN(start) || Number.isNaN(end) || start >= fileSize || start > end) {
          return new Response(null, {
            status: 416,
            headers: { 'Content-Range': `bytes */${fileSize}` },
          });
        }

        end = Math.min(end, fileSize - 1);
        const chunkSize = end - start + 1;
        const nodeStream = fs.createReadStream(filePath, { start, end });
        const webStream = Readable.toWeb(nodeStream);

        return new Response(webStream, {
          status: 206,
          headers: {
            'Content-Range': `bytes ${start}-${end}/${fileSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(chunkSize),
            'Content-Type': mimeType,
            'Cache-Control': 'no-cache',
          },
        });
      }

      const nodeStream = fs.createReadStream(filePath);
      const webStream = Readable.toWeb(nodeStream);
      return new Response(webStream, {
        status: 200,
        headers: {
          'Accept-Ranges': 'bytes',
          'Content-Length': String(fileSize),
          'Content-Type': mimeType,
          'Cache-Control': 'no-cache',
        },
      });
    } catch (err) {
      return new Response(`Media stream error: ${err.message}`, { status: 500 });
    }
  });
}

async function runAutoUpdateCheck(autoApply = true) {
  const sendStatus = (payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('updater:status', payload);
    }
  };
  try {
    const res = await checkAndApplyUpdate({
      rootDir: ROOT_DIR,
      autoApply,
      onStatus: sendStatus,
    });
    if (res.status === 'installed') {
      sendStatus(res);
      setTimeout(() => {
        app.relaunch();
        app.exit(0);
      }, 1800);
    } else if (res.status === 'ready-exe' && res.exePath) {
      sendStatus(res);
      await shell.openPath(res.exePath);
      setTimeout(() => app.quit(), 1000);
    }
    return res;
  } catch (err) {
    const errRes = { status: 'error', error: err.message };
    sendStatus(errRes);
    return errRes;
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1240,
    height: 780,
    minWidth: 1020,
    minHeight: 660,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: true,
    resizable: true,
    show: false,
    title: 'Joko Pro',
    webPreferences: {
      preload: path.join(ROOT_DIR, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // Enable native Windows 11/10 acrylic blur safely with graceful fallback
  if (process.platform === 'win32' && typeof win.setBackgroundMaterial === 'function') {
    try {
      win.setBackgroundMaterial('acrylic');
    } catch {
      // Fallback to CSS frosted glass translucency
    }
  }

  win.loadFile(path.join(ROOT_DIR, 'src', 'index.html'));

  win.once('ready-to-show', () => {
    win.show();
    setTimeout(() => {
      runAutoUpdateCheck(true);
    }, 1500);
  });

  win.on('maximize', () => {
    win.webContents.send('window:state', { maximized: true });
  });
  win.on('unmaximize', () => {
    win.webContents.send('window:state', { maximized: false });
  });

  // Auto-reload UI when frontend files in src/ change
  let reloadTimer = null;
  let srcWatcher = null;
  try {
    srcWatcher = fs.watch(path.join(ROOT_DIR, 'src'), (_event, filename) => {
      if (!filename || !/\.(html|css|js)$/i.test(filename)) return;
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        if (win && !win.isDestroyed()) {
          win.webContents.reloadIgnoringCache();
        }
      }, 250);
    });
  } catch {
    // ignore watcher errors
  }
  win.on('closed', () => {
    clearTimeout(reloadTimer);
    if (srcWatcher) {
      try { srcWatcher.close(); } catch {}
      srcWatcher = null;
    }
  });

  mainWindow = win;
}

function registerIpc() {
  ipcMain.handle('window:minimize', () => {
    if (mainWindow) mainWindow.minimize();
  });

  ipcMain.handle('window:toggleMaximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });

  ipcMain.handle('window:close', () => {
    if (mainWindow) mainWindow.close();
  });

  ipcMain.handle('app:getStatus', () => {
    let vocalSepReady = false;
    try {
      if (fs.existsSync(DEMUCS_CHECKPOINT_DIR)) {
        const files = fs.readdirSync(DEMUCS_CHECKPOINT_DIR);
        if (files.some((f) => f.endsWith('.th') && fs.statSync(path.join(DEMUCS_CHECKPOINT_DIR, f)).size > 20 * 1024 * 1024)) {
          vocalSepReady = true;
        }
      }
      if (!vocalSepReady && fs.existsSync(MODEL_PATH) && fs.statSync(MODEL_PATH).size > 25 * 1024 * 1024) {
        vocalSepReady = true;
      }
    } catch {}
    return {
      vocalSepReady,
      outputDir: OUTPUT_DIR,
    };
  });

  ipcMain.handle('dialog:selectVideos', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'ជ្រើសរើសវីដេអូ',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Video Files', extensions: ['mp4', 'mkv', 'mov', 'webm', 'avi', 'm4v'] },
      ],
    });
    if (res.canceled || !res.filePaths.length) return [];
    return res.filePaths;
  });

  ipcMain.handle('media:probeFiles', async (_evt, filePaths) => {
    const validExts = new Set(['.mp4', '.mkv', '.mov', '.webm', '.avi', '.m4v']);
    const results = [];
    for (const fp of filePaths || []) {
      if (!fp || !fs.existsSync(fp)) continue;
      const ext = path.extname(fp).toLowerCase();
      if (!validExts.has(ext)) continue;
      try {
        const meta = await probeVideo(fp);
        results.push({
          path: fp,
          fileName: path.basename(fp),
          durationSec: meta.durationSec,
          width: meta.width,
          height: meta.height,
          hasAudio: meta.hasAudio,
        });
      } catch {
        results.push({
          path: fp,
          fileName: path.basename(fp),
          durationSec: 0,
          width: 0,
          height: 0,
          hasAudio: true,
        });
      }
    }
    return results;
  });

  ipcMain.handle('clipboard:copyPrompt', async (_evt, { videoPath, mode }) => {
    return copyVideoAndPromptToClipboard({
      videoPath,
      mode,
      rootDir: ROOT_DIR,
    });
  });

  ipcMain.handle('clipboard:readText', () => {
    return clipboard.readText() || '';
  });

  ipcMain.handle('srt:parseText', (_evt, rawText) => {
    return parseSrt(String(rawText || ''), { keepCjk: true });
  });

  ipcMain.handle('srt:saveFile', async (_evt, { cues, defaultName }) => {
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'រក្សាទុកឯកសារ .SRT',
      defaultPath: path.join(OUTPUT_DIR, `${sanitizeFilename(defaultName || 'subtitles')}.srt`),
      filters: [{ name: 'SubRip Subtitle', extensions: ['srt'] }],
    });
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    const content = serializeSrt(cues, { includeRoleTags: true });
    fs.writeFileSync(res.filePath, content, 'utf8');
    return { ok: true, filePath: res.filePath };
  });

  ipcMain.handle('dialog:selectLogo', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'ជ្រើសរើសរូបភាព Logo',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    });
    if (res.canceled || !res.filePaths.length) return '';
    return res.filePaths[0];
  });

  ipcMain.handle('voice:importLocal', async (_evt, { roleId }) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'ជ្រើសរើសឯកសារសំឡេង (.onnx / .mp3 / .wav)',
      properties: ['openFile'],
      filters: [{ name: 'Voice / Model', extensions: ['onnx', 'mp3', 'wav', 'm4a'] }],
    });
    if (res.canceled || !res.filePaths.length) return { ok: false };
    const src = res.filePaths[0];
    const ext = path.extname(src).toLowerCase();
    const safeRole = String(roleId || 'custom').replace(/[^a-zA-Z0-9_-]/g, '_');
    if (ext === '.onnx') {
      const destDir = path.join(ROOT_DIR, 'models', 'rvc');
      fs.mkdirSync(destDir, { recursive: true });
      const dest = path.join(destDir, `${safeRole}.onnx`);
      fs.copyFileSync(src, dest);
      return { ok: true, kind: 'onnx', path: dest, fileName: path.basename(src) };
    }
    const destDir = path.join(ROOT_DIR, 'models', 'voices');
    fs.mkdirSync(destDir, { recursive: true });
    const dest = path.join(destDir, `${safeRole}${ext}`);
    fs.copyFileSync(src, dest);
    return { ok: true, kind: 'audio', path: dest, fileName: path.basename(src) };
  });

  ipcMain.handle('dialog:selectAds', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'ជ្រើសរើស Ads / Banner (GIF, Image, Video)',
      properties: ['openFile'],
      filters: [{ name: 'Media', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'mov', 'webm'] }],
    });
    if (res.canceled || !res.filePaths.length) return '';
    return res.filePaths[0];
  });

  const AI_SETTINGS_PATH = path.join(TEMP_DIR, 'ai_settings.json');
  const DEFAULT_SETTINGS = {
    provider: 'gemini',
    geminiModel: 'auto',
    geminiKeys: '',
    geminiApiKey: '',
    openAiPreset: 'groq',
    openAiBaseUrl: 'https://api.groq.com/openai/v1',
    openAiModel: 'auto',
    openAiKeys: '',
    ollamaEnabled: false,
    ollamaUrl: 'http://localhost:11434',
    ollamaModel: 'gemma2:2b',
    voiceRateOffset: 0,
    voicePitchOffset: 0,
    clickSound: true,
    theme: 'midnight',
    cornerRadius: 14,
  };

  function readAiSettings() {
    try {
      if (fs.existsSync(AI_SETTINGS_PATH)) {
        const parsed = JSON.parse(fs.readFileSync(AI_SETTINGS_PATH, 'utf8'));
        const merged = { ...DEFAULT_SETTINGS, ...(parsed || {}) };
        if (!merged.geminiKeys && merged.geminiApiKey) {
          if (String(merged.geminiApiKey).trim().startsWith('gsk_')) {
            merged.provider = 'openai';
            merged.openAiPreset = 'groq';
            merged.openAiBaseUrl = 'https://api.groq.com/openai/v1';
            if (!merged.openAiKeys) merged.openAiKeys = merged.geminiApiKey;
          } else {
            merged.geminiKeys = merged.geminiApiKey;
          }
        }
        return merged;
      }
    } catch {}
    return { ...DEFAULT_SETTINGS };
  }

  ipcMain.handle('ai:getSettings', () => readAiSettings());
  ipcMain.handle('ai:saveSettings', (_evt, settings) => {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
    const prev = readAiSettings();
    const next = {
      ...prev,
      ...(settings || {}),
    };
    fs.writeFileSync(AI_SETTINGS_PATH, JSON.stringify(next, null, 2), 'utf8');
    process.env.JOKO_OFFLINE = next.ollamaEnabled ? '1' : '0';
    if (Boolean(prev.ollamaEnabled) !== Boolean(next.ollamaEnabled)) {
      shutdownTtsWorker();
    }
    return next;
  });

  ipcMain.handle('ai:autoTranslate', async (event, { cues, targetLang }) => {
    try {
      const settings = readAiSettings();
      const res = await autoTranslateCues({
        cues,
        targetLang: targetLang || 'km',
        settings,
        onProgress: (p) => {
          try {
            event.sender.send('ai:progress', { task: 'trans', ...(p || {}) });
          } catch {}
        },
      });
      return { ok: true, ...res };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('ai:autoSrt', async (event, { videoPath, targetLang }) => {
    try {
      const settings = readAiSettings();
      const srtText = await autoTranscribeVideo({
        videoPath,
        tempDir: TEMP_DIR,
        settings,
        targetLang: targetLang || 'km',
        onProgress: (p) => {
          try {
            event.sender.send('ai:progress', { task: 'srt', ...(p || {}) });
          } catch {}
        },
      });
      return { ok: true, srtText };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('ai:checkPool', async (_evt, { runLiveTest } = {}) => {
    try {
      const settings = readAiSettings();
      const nodes = await checkAiPool(settings, { runLiveTest: Boolean(runLiveTest) });
      return { ok: true, nodes };
    } catch (err) {
      return { ok: false, error: err.message, nodes: [] };
    }
  });

  ipcMain.handle('ai:checkOllama', async (_evt, { url, autoStart = true } = {}) => {
    try {
      const settings = readAiSettings();
      const targetUrl = url || settings.ollamaUrl || 'http://localhost:11434';
      return autoStart ? await ensureOllamaRunning(targetUrl) : await checkOllamaStatus(targetUrl);
    } catch (err) {
      return { ok: false, installed: false, models: [], error: err.message };
    }
  });

  ipcMain.handle('ai:setupOllama', async (event, { model } = {}) => {
    try {
      const settings = readAiSettings();
      const targetModel = model || settings.ollamaModel || 'qwen2.5:3b';
      const res = await setupOllamaOneClick({
        ollamaUrl: settings.ollamaUrl || 'http://localhost:11434',
        model: targetModel,
        onProgress: (msg) => {
          try {
            event.sender.send('ollama:progress', { message: msg });
          } catch {}
        },
      });
      const next = { ...settings, ollamaEnabled: true, ollamaModel: res.model || targetModel };
      fs.mkdirSync(TEMP_DIR, { recursive: true });
      fs.writeFileSync(AI_SETTINGS_PATH, JSON.stringify(next, null, 2), 'utf8');
      return { ok: true, ...res, settings: next };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('dub:synthCue', async (_evt, payload) => {
    try {
      const settings = readAiSettings();
      process.env.JOKO_OFFLINE = settings.ollamaEnabled ? '1' : '0';
      const result = await synthesizeSingleCue({
        ...(payload || {}),
        rootDir: ROOT_DIR,
      });
      return { ok: true, ...result };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('dub:start', async (event, { id, videoPath, videoLabel, keepBgm, bgmVolume, srtText: customSrtText, videoEditor, ttsLang }) => {
    const settings = readAiSettings();
    process.env.JOKO_OFFLINE = settings.ollamaEnabled ? '1' : '0';
    const srtText = (customSrtText && String(customSrtText).trim()) ? String(customSrtText) : clipboard.readText();
    if (!srtText || !srtText.trim()) {
      return { ok: false, code: 'EMPTY_CLIPBOARD' };
    }

    let tempAdsTextPng = '';
    let tempLogoTextPng = '';
    try {
      if (videoEditor && videoEditor.logo && videoEditor.logo.enabled && videoEditor.logo.mode === 'text' && videoEditor.logo.pngBase64) {
        const b64 = String(videoEditor.logo.pngBase64).replace(/^data:image\/png;base64,/, '');
        fs.mkdirSync(TEMP_DIR, { recursive: true });
        tempLogoTextPng = path.join(TEMP_DIR, `logo_text_${Date.now()}.png`);
        fs.writeFileSync(tempLogoTextPng, Buffer.from(b64, 'base64'));
        videoEditor.logo.path = tempLogoTextPng;
        delete videoEditor.logo.pngBase64;
      }
      if (videoEditor && videoEditor.adsText && videoEditor.adsText.enabled && videoEditor.adsText.pngBase64) {
        const b64 = String(videoEditor.adsText.pngBase64).replace(/^data:image\/png;base64,/, '');
        fs.mkdirSync(TEMP_DIR, { recursive: true });
        tempAdsTextPng = path.join(TEMP_DIR, `ads_text_${Date.now()}.png`);
        fs.writeFileSync(tempAdsTextPng, Buffer.from(b64, 'base64'));
        videoEditor.adsText.path = tempAdsTextPng;
        delete videoEditor.adsText.pngBase64;
      }
      const result = await runDubbingPipeline({
        videoPath,
        videoLabel,
        srtText,
        keepBgm: Boolean(keepBgm),
        bgmVolume: Number(bgmVolume) || 0.28,
        videoEditor: videoEditor || null,
        ttsLang: ttsLang || 'km',
        rootDir: ROOT_DIR,
        onProgress: (percent, stage) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('dub:progress', { id, percent, stage });
          }
        },
      });
      return { ok: true, ...result };
    } catch (err) {
      if (err.message === 'INVALID_SRT') {
        return { ok: false, code: 'INVALID_SRT' };
      }
      return { ok: false, code: 'ERROR', error: err.message };
    } finally {
      if (tempAdsTextPng) {
        try { fs.rmSync(tempAdsTextPng, { force: true }); } catch {}
      }
      if (tempLogoTextPng) {
        try { fs.rmSync(tempLogoTextPng, { force: true }); } catch {}
      }
    }
  });

  ipcMain.handle('media:splitVideo', async (event, { id, videoPath, chunkMinutes }) => {
    const splitsDir = path.join(TEMP_DIR, 'splits', `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
    const baseName = sanitizeFilename(path.parse(videoPath).name);
    const chunks = await splitVideoIntoChunks(videoPath, chunkMinutes, splitsDir, baseName, (pct) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('split:progress', { id, percent: pct });
      }
    });
    return chunks;
  });

  ipcMain.handle('media:mergeVideos', async (event, { filePaths }) => {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const outPath = path.join(OUTPUT_DIR, `Joko_Merged_${stamp}.mp4`);
    await mergeVideos(filePaths, outPath, TEMP_DIR, (pct) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('merge:progress', { percent: pct });
      }
    });
    const meta = await probeVideo(outPath).catch(() => ({ durationSec: 0 }));
    return {
      outputPath: outPath,
      fileName: path.basename(outPath),
      durationSec: meta.durationSec || 0,
    };
  });

  ipcMain.handle('updater:getInfo', () => {
    return readUpdaterConfig(ROOT_DIR);
  });

  ipcMain.handle('updater:setRepo', async (_evt, repoSlug) => {
    const cfg = saveUpdaterRepo(ROOT_DIR, repoSlug);
    const res = await runAutoUpdateCheck(true);
    return { cfg, res };
  });

  ipcMain.handle('updater:check', async () => {
    return runAutoUpdateCheck(true);
  });

  ipcMain.handle('shell:showInFolder', async (_evt, filePath) => {
    if (filePath && fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
      return true;
    }
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    await shell.openPath(OUTPUT_DIR);
    return true;
  });

  ipcMain.handle('vip:parse', async (event, { inputUrl, platform = 'auto' } = {}) => {
    try {
      return await parseVipInput({
        inputUrl,
        platform,
        tempDir: TEMP_DIR,
        onProgress: (msg) => {
          try { event.sender.send('vip:progress', { percent: 15, message: msg }); } catch {}
        },
      });
    } catch (err) {
      return { ok: false, error: err.message || 'Parse error' };
    }
  });

  ipcMain.handle('vip:download', async (event, payload = {}) => {
    try {
      const downloadsDir = path.join(OUTPUT_DIR, 'VIP_Downloads');
      return await downloadVipItems({
        ...payload,
        downloadsDir,
        onProgress: (data) => {
          try { event.sender.send('vip:progress', data); } catch {}
        },
      });
    } catch (err) {
      return { ok: false, error: err.message || 'Download error' };
    }
  });

  ipcMain.handle('vip:cancel', async () => {
    return { ok: cancelVipTask() };
  });

  ipcMain.handle('vip:rednoteLogin', async () => {
    try {
      return await loginRednote({ tempDir: TEMP_DIR });
    } catch (err) {
      return { ok: false, error: err.message || 'Login error' };
    }
  });

  ipcMain.handle('vip:openFolder', async (_evt, folderPath) => {
    const target = (folderPath && fs.existsSync(folderPath)) ? folderPath : path.join(OUTPUT_DIR, 'VIP_Downloads');
    fs.mkdirSync(target, { recursive: true });
    await shell.openPath(target);
    return true;
  });

  // ==================== HUANGGUO AI DRAMA (6x6 PLAYER) ====================
  let huangguoWindow = null;
  let huangguoBarView = null;
  let huangguoWebView = null;

  function layoutHuangguoViews() {
    if (!huangguoWindow || huangguoWindow.isDestroyed()) return;
    const [w, h] = huangguoWindow.getContentSize();
    const barH = 44;
    if (huangguoBarView) huangguoBarView.setBounds({ x: 0, y: 0, width: w, height: barH });
    if (huangguoWebView) huangguoWebView.setBounds({ x: 0, y: barH, width: w, height: Math.max(100, h - barH) });
  }

  ipcMain.handle('huangguo:open', async () => {
    const serverUrl = await startHuangguoServer(path.join(__dirname, 'src', 'huangguo'), (info) => {
      try { huangguoBarView?.webContents.send('huangguo:stream', info); } catch {}
    });

    if (huangguoWindow && !huangguoWindow.isDestroyed()) {
      huangguoWindow.focus();
      return true;
    }

    huangguoWindow = new BaseWindow({
      width: 1420,
      height: 880,
      minWidth: 1080,
      minHeight: 680,
      backgroundColor: '#0e0f14',
      title: 'Joko Pro · HuangGuo AI Drama',
    });
    huangguoWindow.setMenuBarVisibility(false);

    huangguoBarView = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    huangguoWebView = new WebContentsView({
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    huangguoWindow.contentView.addChildView(huangguoBarView);
    huangguoWindow.contentView.addChildView(huangguoWebView);
    layoutHuangguoViews();

    huangguoWindow.on('resize', layoutHuangguoViews);
    huangguoWindow.on('closed', () => {
      huangguoWindow = null;
      huangguoBarView = null;
      huangguoWebView = null;
    });

    huangguoBarView.webContents.loadFile(path.join(__dirname, 'src', 'huangguo', 'huangguo_bar.html'));
    huangguoWebView.webContents.loadURL(serverUrl);

    // Auto-sync latest dramas in background on open
    syncLatestCatalog(path.join(__dirname, 'src', 'huangguo'), 2).then((res) => {
      try { huangguoBarView?.webContents.send('huangguo:syncDone', res); } catch {}
      if (res && res.addedCount > 0 && huangguoWebView && !huangguoWebView.webContents.isDestroyed()) {
        huangguoWebView.webContents.reload();
      }
    }).catch(() => {});
    return true;
  });

  ipcMain.handle('huangguo:syncCatalog', async () => {
    try {
      const res = await syncLatestCatalog(path.join(__dirname, 'src', 'huangguo'), 3);
      if (res && res.addedCount > 0 && huangguoWebView && !huangguoWebView.webContents.isDestroyed()) {
        huangguoWebView.webContents.reload();
      }
      return res;
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('huangguo:downloadCurrent', async () => {
    try {
      const dlDir = path.join(OUTPUT_DIR, 'HuangGuo_Downloads');
      const filePath = await downloadActiveStreamToMp4(dlDir);
      return { ok: true, filePath };
    } catch (err) {
      return { ok: false, error: err.message || 'Download failed' };
    }
  });

  ipcMain.handle('huangguo:openFolder', async () => {
    const dlDir = path.join(OUTPUT_DIR, 'HuangGuo_Downloads');
    fs.mkdirSync(dlDir, { recursive: true });
    await shell.openPath(dlDir);
    return true;
  });

  ipcMain.handle('huangguo:reload', async () => {
    if (huangguoWebView && !huangguoWebView.webContents.isDestroyed()) {
      huangguoWebView.webContents.reload();
    }
    return true;
  });

  ipcMain.handle('huangguo:sendToQueue', async (_evt, filePath) => {
    if (mainWindow && !mainWindow.isDestroyed() && filePath) {
      mainWindow.webContents.send('huangguo:addVideo', filePath);
      mainWindow.focus();
      return true;
    }
    return false;
  });
}

app.whenReady().then(() => {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.mkdirSync(TEMP_DIR, { recursive: true });
  registerMediaProtocol();
  registerIpc();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  shutdownTtsWorker();
  stopRednoteWorker();
  stopHuangguoServer();
});

app.on('window-all-closed', () => {
  shutdownTtsWorker();
  stopRednoteWorker();
  stopHuangguoServer();
  if (process.platform !== 'darwin') app.quit();
});
