const fs = require('fs');
const fsp = require('fs').promises;
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { execFileSync, spawn } = require('child_process');
const { Readable } = require('stream');

const hongguo = require('./lib/hongguo');
const fqapi = require('./lib/fqapi');
const cenc = require('./lib/cenc');
const douyin = require('./lib/douyin');
const tiktok = require('./lib/tiktok');

const SIGNER_JAR_URL = 'https://github.com/jokomedia2025-netizen/joko-pro/releases/download/vip-signer-v1/unidbg-sign.jar';
const JRE_ZIP_URL = 'https://api.adoptium.net/v3/binary/latest/17/ga/windows/x64/jre/hotspot/normal/eclipse?project=jdk';

let previewServer = null;
let previewPort = 0;
let previewCacheDir = path.join(os.tmpdir(), 'joko_vip_preview');
let activeAbortController = null;
const rednoteUrlCache = new Map();
const rednoteBestUrlCache = new Map();
const rednoteQualitiesCache = new Map();
const rednoteResolveInflight = new Map();
let rednoteWorkerProc = null;
let rednoteWorkerNextId = 1;
const rednoteWorkerPending = new Map();
let rednoteWorkerQueue = Promise.resolve();

function stopRednoteWorker() {
  if (rednoteWorkerProc) {
    const pid = rednoteWorkerProc.pid;
    try { rednoteWorkerProc.stdin.write('{"cmd":"quit"}\n'); } catch {}
    try { rednoteWorkerProc.kill(); } catch {}
    if (process.platform === 'win32' && pid) {
      try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 3000 }); } catch {}
    }
    rednoteWorkerProc = null;
  }
  for (const [, w] of rednoteWorkerPending) {
    w.reject(new Error('Worker stopped'));
  }
  rednoteWorkerPending.clear();
  rednoteWorkerQueue = Promise.resolve();
}

function getRednoteWorker() {
  if (rednoteWorkerProc && !rednoteWorkerProc.killed && rednoteWorkerProc.exitCode === null) {
    return rednoteWorkerProc;
  }
  const scriptPath = path.join(__dirname, '..', '..', 'scripts', 'rednote_bridge.py');
  const proc = spawn('python', [scriptPath, '--mode', 'worker', '--profile-dir', getRednoteProfileDir()], {
    windowsHide: true,
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  proc.stdout.on('data', (chunk) => {
    buf += chunk.toString();
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim().startsWith('{')) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id && rednoteWorkerPending.has(msg.id)) {
          const w = rednoteWorkerPending.get(msg.id);
          rednoteWorkerPending.delete(msg.id);
          if (msg.ok && msg.mp4Url) w.resolve({ mp4Url: msg.mp4Url, bestUrl: msg.bestUrl || msg.mp4Url, qualities: msg.qualities || {} });
          else w.reject(new Error(msg.error || 'Resolve failed'));
        }
      } catch {}
    }
  });
  proc.on('close', () => {
    if (rednoteWorkerProc === proc) rednoteWorkerProc = null;
    for (const [, w] of rednoteWorkerPending) {
      w.reject(new Error('RedNote worker closed'));
    }
    rednoteWorkerPending.clear();
  });
  rednoteWorkerProc = proc;
  return proc;
}

let rednoteUserWaiters = 0;

function resolveRednoteUrl(noteUrl, noteId, { priority = false } = {}) {
  const key = String(noteId || noteUrl || '');
  if (rednoteUrlCache.has(key)) return Promise.resolve(rednoteUrlCache.get(key));
  if (rednoteResolveInflight.has(key)) return rednoteResolveInflight.get(key);

  if (priority) rednoteUserWaiters++;
  const runTask = () => new Promise((resolve, reject) => {
    if (rednoteUrlCache.has(key)) return resolve(rednoteUrlCache.get(key));
    const proc = getRednoteWorker();
    const id = rednoteWorkerNextId++;
    const timer = setTimeout(() => {
      rednoteWorkerPending.delete(id);
      reject(new Error('RedNote resolve timeout'));
    }, 25000);
    rednoteWorkerPending.set(id, {
      resolve: (resObj) => {
        clearTimeout(timer);
        const pUrl = typeof resObj === 'string' ? resObj : resObj?.mp4Url;
        const bUrl = typeof resObj === 'string' ? resObj : (resObj?.bestUrl || pUrl);
        const qMap = typeof resObj === 'object' ? (resObj?.qualities || {}) : {};
        if (pUrl && key) rednoteUrlCache.set(key, pUrl);
        if (bUrl && key) rednoteBestUrlCache.set(key, bUrl);
        if (key && Object.keys(qMap).length) rednoteQualitiesCache.set(key, qMap);
        resolve(pUrl);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });
    proc.stdin.write(JSON.stringify({ id, url: noteUrl, noteId }) + '\n', 'utf8');
  });

  const task = rednoteWorkerQueue.then(async () => {
    if (!priority && rednoteUserWaiters > 0) return '';
    return runTask();
  }).finally(() => {
    if (priority) rednoteUserWaiters = Math.max(0, rednoteUserWaiters - 1);
    rednoteResolveInflight.delete(key);
  });

  rednoteWorkerQueue = task.catch(() => {});
  rednoteResolveInflight.set(key, task);
  return task;
}

function cancelVipTask() {
  if (activeAbortController) {
    try { activeAbortController.abort(); } catch {}
    activeAbortController = null;
    return true;
  }
  return false;
}

function sanitizeFilename(name) {
  return String(name || 'file').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'file';
}

function getSignerJarPaths() {
  return [
    path.join(__dirname, 'lib', 'sign725', 'unidbg-sign.jar'),
    path.join(os.tmpdir(), 'hongguo-sign725', 'unidbg-sign.jar'),
    'E:\\usersd\\Download VIP\\lib\\sign725\\unidbg-sign.jar',
  ];
}

function findJavaExe() {
  const jreBase = path.join(os.tmpdir(), 'hongguo-jre');
  const candidates = [
    process.env.JAVA_BIN,
    'C:\\Program Files\\Microsoft\\jdk-17.0.14.7-hotspot\\bin\\java.exe',
    'C:\\Program Files\\Java\\jdk-17\\bin\\java.exe',
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch {}
  }
  try {
    if (fs.existsSync(jreBase)) {
      for (const d of fs.readdirSync(jreBase)) {
        const j = path.join(jreBase, d, 'bin', 'java.exe');
        if (fs.existsSync(j)) return j;
      }
    }
  } catch {}
  try {
    execFileSync('java', ['-version'], { windowsHide: true, timeout: 4000, stdio: 'ignore' });
    return 'java';
  } catch {}
  try {
    const msDir = 'C:\\Program Files\\Microsoft';
    if (fs.existsSync(msDir)) {
      for (const d of fs.readdirSync(msDir)) {
        const j = path.join(msDir, d, 'bin', 'java.exe');
        if (fs.existsSync(j)) return j;
      }
    }
  } catch {}
  return null;
}

function downloadHttpsFile(url, destPath, onProgress) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const req = https.get(url, { headers: { 'User-Agent': 'Joko-Pro-VIP' }, timeout: 120000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        downloadHttpsFile(res.headers.location, destPath, onProgress).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        reject(new Error(`Download failed HTTP ${res.statusCode}`));
        return;
      }
      const total = parseInt(res.headers['content-length'] || '0', 10) || 0;
      let received = 0;
      const tmp = `${destPath}.tmp`;
      const out = fs.createWriteStream(tmp);
      res.on('data', (chunk) => {
        received += chunk.length;
        if (onProgress && total > 0) {
          onProgress(Math.round((received / total) * 100));
        }
      });
      res.pipe(out);
      out.on('finish', () => {
        out.close(() => {
          try {
            fs.renameSync(tmp, destPath);
            resolve(destPath);
          } catch (e) {
            reject(e);
          }
        });
      });
      out.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Download timeout')));
  });
}

async function ensureHongguoRuntime({ onProgress } = {}) {
  const jarDest = path.join(os.tmpdir(), 'hongguo-sign725', 'unidbg-sign.jar');
  const existingJar = getSignerJarPaths().find((p) => fs.existsSync(p));
  if (!existingJar) {
    if (onProgress) onProgress('កំពុងទាញយក Hongguo Signer (32MB · តែ ១ ដងដំបូង)...');
    await downloadHttpsFile(SIGNER_JAR_URL, jarDest, (pct) => {
      if (onProgress) onProgress(`កំពុងទាញយក Hongguo Signer... ${pct}%`);
    });
  } else if (existingJar !== jarDest && !fs.existsSync(jarDest)) {
    fs.mkdirSync(path.dirname(jarDest), { recursive: true });
    fs.copyFileSync(existingJar, jarDest);
  }

  let javaExe = findJavaExe();
  if (!javaExe) {
    const jreDir = path.join(os.tmpdir(), 'hongguo-jre');
    const jreZip = path.join(jreDir, 'jre17.zip');
    fs.mkdirSync(jreDir, { recursive: true });
    if (onProgress) onProgress('កំពុងទាញយក Portable Java 17 (42MB · តែ ១ ដងដំបូង)...');
    await downloadHttpsFile(JRE_ZIP_URL, jreZip, (pct) => {
      if (onProgress) onProgress(`កំពុងទាញយក Portable Java 17... ${pct}%`);
    });
    if (onProgress) onProgress('កំពុងពន្លា Portable Java 17...');
    await new Promise((resolve, reject) => {
      const ps = `Expand-Archive -LiteralPath '${jreZip.replace(/'/g, "''")}' -DestinationPath '${jreDir.replace(/'/g, "''")}' -Force`;
      const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], { windowsHide: true });
      p.on('error', reject);
      p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`JRE extract failed (${code})`))));
    });
    try { fs.rmSync(jreZip, { force: true }); } catch {}
    javaExe = findJavaExe();
  }
  if (javaExe) {
    process.env.JAVA_BIN = javaExe;
  }
  return {
    ok: Boolean(javaExe) && Boolean(getSignerJarPaths().some((p) => fs.existsSync(p))),
    hasJava: Boolean(javaExe),
    hasJar: Boolean(getSignerJarPaths().some((p) => fs.existsSync(p))),
  };
}

async function resolveEpisodeWithRetry(seriesId, vidId, epNum, onRetry = null, options = {}) {
  const targetVid = vidId || epNum;
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const epInfo = await hongguo.getEpisode(seriesId, targetVid, options);
      if (epInfo && epInfo.mainUrl) return epInfo;
    } catch (err) {
      lastErr = err;
      if (typeof fqapi.rotateDevice === 'function') fqapi.rotateDevice();
      if (onRetry) onRetry(attempt, err);
      if (attempt < 3) await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
  try {
    const webEp = await hongguo.getEpisodeFromWeb(seriesId, vidId, options);
    if (webEp && webEp.mainUrl) return webEp;
  } catch {}
  throw lastErr || new Error(`Failed to resolve stream URL for EP ${epNum || targetVid}`);
}

async function fetchMediaBuffer(epInfo, epNum) {
  const urls = [epInfo.mainUrl, epInfo.backupUrl].filter(Boolean);
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const targetUrl = urls[attempt % urls.length];
    try {
      const response = await fetch(targetUrl, {
        headers: epInfo.headers || fqapi.MEDIA_HEADERS || {},
        redirect: 'follow',
        signal: AbortSignal.timeout(120000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status} when downloading EP ${epNum}`);
      const buf = Buffer.from(await response.arrayBuffer());
      if (!buf.length) throw new Error(`Empty media body when downloading EP ${epNum}`);
      return buf;
    } catch (err) {
      lastErr = err;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  throw lastErr || new Error(`Failed to download media for EP ${epNum}`);
}

function serveFileWithRange(req, res, filePath) {
  const stat = fs.statSync(filePath);
  const total = stat.size;
  const range = req.headers.range;
  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : total - 1;
    const chunksize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunksize,
      'Content-Type': 'video/mp4',
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': total,
      'Accept-Ranges': 'bytes',
      'Content-Type': 'video/mp4',
    });
    fs.createReadStream(filePath).pipe(res);
  }
}

async function ensurePreviewServer(tempDir) {
  if (tempDir) {
    previewCacheDir = path.join(tempDir, 'vip_preview_cache');
  }
  fs.mkdirSync(previewCacheDir, { recursive: true });
  if (previewServer && previewPort > 0) return previewPort;

  await new Promise((resolve) => {
    previewServer = http.createServer(async (req, res) => {
      try {
        const u = new URL(req.url, 'http://127.0.0.1');
        if (u.pathname === '/preview/hongguo') {
          const seriesId = u.searchParams.get('seriesId') || '';
          let vidId = u.searchParams.get('vidId') || '';
          const epNum = u.searchParams.get('epNum') || '1';
          if (!seriesId || (!vidId && !epNum)) {
            res.writeHead(400);
            return res.end('Missing seriesId');
          }
          const safeSeries = sanitizeFilename(seriesId);
          const safeEp = sanitizeFilename(String(epNum || vidId));
          const cachedFile = path.join(previewCacheDir, `${safeSeries}_ep${safeEp}.mp4`);
          if (fs.existsSync(cachedFile)) {
            return serveFileWithRange(req, res, cachedFile);
          }
          await ensureHongguoRuntime().catch(() => {});
          const epInfo = await resolveEpisodeWithRetry(seriesId, vidId, epNum);
          const rawBuffer = await fetchMediaBuffer(epInfo, epNum);
          if (epInfo.key) {
            cenc.decryptBuffer(rawBuffer, Buffer.from(epInfo.key, 'hex'));
          }
          await fsp.writeFile(cachedFile, rawBuffer);
          return serveFileWithRange(req, res, cachedFile);
        }

        if (u.pathname === '/preview/proxy') {
          const mediaUrl = u.searchParams.get('url');
          const referer = u.searchParams.get('referer');
          if (!mediaUrl) {
            res.writeHead(400);
            return res.end('Missing url');
          }
          const headers = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          };
          if (referer) headers.Referer = referer;
          if (req.headers.range) headers.Range = req.headers.range;
          const cdnRes = await fetch(mediaUrl, { headers, redirect: 'follow' });
          const outHeaders = { 'Access-Control-Allow-Origin': '*' };
          for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
            const v = cdnRes.headers.get(k);
            if (v) outHeaders[k] = v;
          }
          res.writeHead(cdnRes.status, outHeaders);
          if (cdnRes.body) {
            return Readable.fromWeb(cdnRes.body).pipe(res);
          }
          return res.end();
        }

        if (u.pathname === '/preview/rednote') {
          const noteUrl = u.searchParams.get('noteUrl') || '';
          const noteId = u.searchParams.get('noteId') || '';
          const quality = u.searchParams.get('quality') || 'auto';
          const safeId = sanitizeFilename(noteId || 'rn');
          const cachedFile = path.join(previewCacheDir, `rn_${safeId}_${quality}.mp4`);

          // 1. Instant serve if already cached in previewCacheDir (0ms seeking!)
          if (fs.existsSync(cachedFile) && fs.statSync(cachedFile).size > 10000) {
            return serveFileWithRange(req, res, cachedFile);
          }

          // 2. Also check if already downloaded in output/VIP_Downloads/RedNote
          const dlDir = path.join(__dirname, '..', '..', 'output', 'VIP_Downloads', 'RedNote');
          if (fs.existsSync(dlDir) && noteId) {
            // If user already downloaded this file, previewing from disk is instant!
            const epParam = u.searchParams.get('epNum');
            if (epParam) {
              const prefix = `RN_${String(epParam).padStart(3, '0')}_`;
              const match = fs.readdirSync(dlDir).find((f) => f.startsWith(prefix) && f.endsWith('.mp4'));
              if (match) {
                const fullMatch = path.join(dlDir, match);
                if (fs.statSync(fullMatch).size > 10000) {
                  return serveFileWithRange(req, res, fullMatch);
                }
              }
            }
          }

          // 3. Single-flight download into previewCacheDir so multiple <video> Range requests never hit CDN/Chrome twice
          const dlKey = `dl_${safeId}_${quality}`;
          if (!rednoteResolveInflight.has(dlKey)) {
            const p = (async () => {
              let mp4Url = u.searchParams.get('mp4Url') || rednoteUrlCache.get(noteId) || '';
              if (!mp4Url) {
                mp4Url = await resolveRednoteUrl(noteUrl, noteId, { priority: true });
              }
              if (quality && quality !== 'auto') {
                const qMap = rednoteQualitiesCache.get(noteId);
                if (qMap && qMap[quality]) mp4Url = qMap[quality];
              }
              if (!mp4Url) throw new Error('RedNote stream not found');
              const cdnRes = await fetch(mp4Url, {
                headers: {
                  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                  Referer: 'https://www.xiaohongshu.com/',
                },
                redirect: 'follow',
                signal: AbortSignal.timeout(120000),
              });
              if (!cdnRes.ok) throw new Error(`CDN HTTP ${cdnRes.status}`);
              const buf = Buffer.from(await cdnRes.arrayBuffer());
              const tmp = `${cachedFile}.tmp`;
              await fsp.writeFile(tmp, buf);
              await fsp.rename(tmp, cachedFile);
              return cachedFile;
            })().finally(() => {
              rednoteResolveInflight.delete(dlKey);
            });
            rednoteResolveInflight.set(dlKey, p);
          }
          await rednoteResolveInflight.get(dlKey);
          return serveFileWithRange(req, res, cachedFile);
        }

        res.writeHead(404);
        res.end('Not found');
      } catch (err) {
        res.writeHead(500);
        res.end(err.message || 'Preview error');
      }
    });
    previewServer.listen(0, '127.0.0.1', () => {
      previewPort = previewServer.address().port;
      resolve();
    });
  });
  return previewPort;
}

function getRednoteProfileDir() {
  const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), '.jokopro');
  return path.join(localApp, 'JokoPro', 'rednote_profile');
}

function runRednoteBridge(args, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const scriptPath = path.join(__dirname, '..', '..', 'scripts', 'rednote_bridge.py');
    const proc = spawn('python', [scriptPath, ...args], {
      windowsHide: false,
      env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
    });
    let stdout = '';
    let stderr = '';
    if (signal) {
      const onAbort = () => {
        try { proc.kill(); } catch {}
        reject(new Error('ABORTED'));
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
    proc.stdout.on('data', (d) => {
      const s = d.toString();
      stdout += s;
      for (const line of s.split(/\r?\n/)) {
        if (line.startsWith('PROGRESS:') && onProgress) {
          onProgress(line.slice(9).trim());
        }
      }
    });
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      const lines = stdout.trim().split(/\r?\n/).filter((l) => l.trim().startsWith('{'));
      if (lines.length) {
        try {
          return resolve(JSON.parse(lines[lines.length - 1]));
        } catch {}
      }
      if (code !== 0) reject(new Error(stderr.slice(-300) || `RedNote exit ${code}`));
      else reject(new Error('RedNote returned empty output'));
    });
  });
}

async function loginRednote({ tempDir } = {}) {
  stopRednoteWorker();
  return runRednoteBridge(['--mode', 'login', '--profile-dir', getRednoteProfileDir()]);
}

function detectPlatform(inputUrl, hint = 'auto') {
  if (hint && hint !== 'auto') return hint;
  const s = String(inputUrl || '').trim();
  if (/tiktok\.com/i.test(s)) return 'tiktok';
  if (/douyin\.com|iesdouyin\.com/i.test(s)) return 'douyin';
  if (/xiaohongshu\.com|xhslink\.com|rednote\.com/i.test(s) || /^[a-f0-9]{24}$/i.test(s)) return 'rednote';
  return 'hongguo';
}

async function parseVipInput({ inputUrl, platform = 'auto', tempDir, onProgress }) {
  cancelVipTask();
  activeAbortController = new AbortController();
  const signal = activeAbortController.signal;
  const mode = detectPlatform(inputUrl, platform);
  const port = await ensurePreviewServer(tempDir);

  if (mode === 'douyin') {
    const video = await douyin.parseDouyin(inputUrl);
    if (signal.aborted) throw new Error('ABORTED');
    const previewUrl = video.playUrl
      ? `http://127.0.0.1:${port}/preview/proxy?url=${encodeURIComponent(video.playUrl)}&referer=${encodeURIComponent('https://www.douyin.com/')}`
      : '';
    activeAbortController = null;
    return { ok: true, platform: 'douyin', video, previewUrl };
  }

  if (mode === 'tiktok') {
    const video = await tiktok.parseTikTok(inputUrl);
    if (signal.aborted) throw new Error('ABORTED');
    const previewUrl = video.playUrl
      ? `http://127.0.0.1:${port}/preview/proxy?url=${encodeURIComponent(video.playUrl)}&referer=${encodeURIComponent('https://www.tiktok.com/')}`
      : '';
    activeAbortController = null;
    return { ok: true, platform: 'tiktok', video, previewUrl };
  }

  if (mode === 'rednote') {
    stopRednoteWorker();
    const rnRes = await runRednoteBridge(
      ['--mode', 'parse', '--url', inputUrl, '--profile-dir', getRednoteProfileDir(), '--limit', '100'],
      { onProgress, signal }
    );
    activeAbortController = null;
    if (!rnRes || !rnRes.ok) {
      throw new Error((rnRes && rnRes.error) || 'RedNote parse failed');
    }
    const items = rnRes.items || [];
    for (const it of items) {
      if (it.mp4Url && it.vidId) rednoteUrlCache.set(String(it.vidId), it.mp4Url);
    }
    const series = {
      id: 'rednote',
      title: rnRes.title || 'RedNote Videos',
      author: rnRes.author || 'RedNote',
      episodes: items,
    };
    return {
      ok: true,
      platform: 'rednote',
      series,
      previewBaseUrl: `http://127.0.0.1:${port}/preview/rednote`,
    };
  }

  // Hongguo: Ensure Signer + Portable Java (only takes ~10s on very first run, 0ms afterwards)
  await ensureHongguoRuntime({ onProgress }).catch(() => {});
  if (signal.aborted) throw new Error('ABORTED');
  const rawSeries = await Promise.race([
    hongguo.getSeries(inputUrl, { signal }),
    new Promise((_, rej) => setTimeout(() => rej(new Error('Fetch timed out (25s)')), 25000)),
  ]);
  if (signal.aborted) throw new Error('ABORTED');
  activeAbortController = null;
  const episodes = (rawSeries.vids || []).map((vidId, i) => ({
    epNum: i + 1,
    vidId,
  }));
  const series = {
    id: rawSeries.seriesId || inputUrl,
    title: rawSeries.name || 'Hongguo Series',
    cover: rawSeries.cover || '',
    author: rawSeries.author || 'ByteDance Hongguo',
    desc: rawSeries.intro || '',
    episodeCount: rawSeries.episodeCount || episodes.length,
    episodes,
  };
  return {
    ok: true,
    platform: 'hongguo',
    series,
    previewBaseUrl: `http://127.0.0.1:${port}/preview/hongguo`,
  };
}

async function downloadVipItems({ platform, series, episodes = [], video = null, quality = 'max', downloadsDir, onProgress }) {
  cancelVipTask();
  activeAbortController = new AbortController();
  const signal = activeAbortController.signal;
  fs.mkdirSync(downloadsDir, { recursive: true });
  const savedFiles = [];

  if (platform === 'douyin' || platform === 'tiktok') {
    if (!video || !video.playUrl) {
      throw new Error('មិនមាន Link វីដេអូសម្រាប់ទាញយកទេ');
    }
    const author = sanitizeFilename(video.author?.name || video.author?.username || platform);
    const subDir = path.join(downloadsDir, platform === 'douyin' ? 'Douyin' : 'TikTok', author);
    fs.mkdirSync(subDir, { recursive: true });
    const title = sanitizeFilename((video.rawTitle || video.title || 'video').slice(0, 48));
    const filePath = path.join(subDir, `${author}_${video.id || Date.now()}_${title}.mp4`);
    if (onProgress) onProgress({ percent: 25, message: `កំពុងទាញយក ${platform.toUpperCase()} HD MP4...` });
    const res = await fetch(video.playUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        ...(platform === 'tiktok' ? { Referer: 'https://www.tiktok.com/' } : {}),
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(120000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    await fsp.writeFile(filePath, buf);
    savedFiles.push(filePath);
    if (onProgress) onProgress({ percent: 100, message: `ទាញយករួចរាល់: ${path.basename(filePath)}` });
    return { ok: true, files: savedFiles, saveDir: subDir };
  }

  if (platform === 'rednote') {
    const rnFolder = sanitizeFilename(series?.title || series?.author || series?.id || 'RedNote_Videos');
    const saveDir = path.join(downloadsDir, 'RedNote', rnFolder);
    fs.mkdirSync(saveDir, { recursive: true });
    const total = Math.max(1, episodes.length);

    // Resolve-and-Save immediately per episode (3 parallel downloaders, 1 serialized resolver)
    // so every completed video is saved to disk right away even if user pauses!
    let doneCount = 0;
    let cursor = 0;
    const dlWorker = async () => {
      while (cursor < episodes.length) {
        if (signal.aborted) return;
        const idx = cursor++;
        const item = episodes[idx];
        const epNum = item.epNum || idx + 1;
        const safeTitle = sanitizeFilename((item.title || `RN_${epNum}`).slice(0, 42));
        const filePath = path.join(saveDir, `RN_${String(epNum).padStart(3, '0')}_${safeTitle}.mp4`);

        if (fs.existsSync(filePath) && fs.statSync(filePath).size > 10000) {
          savedFiles.push(filePath);
          doneCount++;
          if (onProgress) onProgress({ percent: Math.round((doneCount / total) * 100), message: `RedNote #${epNum} (${doneCount}/${total})`, completedFile: filePath, saveDir });
          continue;
        }

        const vidKey = String(item.vidId || '');
        if (!rednoteUrlCache.has(vidKey) && !item.mp4Url && item.noteUrl) {
          if (onProgress) onProgress({ percent: Math.round((doneCount / total) * 100), message: `កំពុងទាញយក RedNote #${epNum} (${doneCount}/${total})...`, saveDir });
          try {
            await resolveRednoteUrl(item.noteUrl, vidKey, { priority: true });
          } catch {
            // Restart worker & retry once if RedNote rate-limited or tab stalled
            await new Promise((r) => setTimeout(r, 1500));
            await resolveRednoteUrl(item.noteUrl, vidKey, { priority: true }).catch(() => {});
          }
        }
        if (signal.aborted) return;

        const qMap = rednoteQualitiesCache.get(vidKey) || {};
        const mp4Url = qMap[quality] || rednoteBestUrlCache.get(vidKey) || item.mp4Url || rednoteUrlCache.get(vidKey) || '';
        if (!mp4Url) {
          doneCount++;
          continue;
        }
        for (let attempt = 0; attempt < 2; attempt++) {
          if (signal.aborted) return;
          try {
            const res = await fetch(mp4Url, {
              headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                Referer: 'https://www.xiaohongshu.com/',
              },
              redirect: 'follow',
              signal: AbortSignal.timeout(120000),
            });
            if (res.ok) {
              const buf = Buffer.from(await res.arrayBuffer());
              if (buf.length > 10000) {
                await fsp.writeFile(filePath, buf);
                savedFiles.push(filePath);
                doneCount++;
                if (onProgress) onProgress({ percent: Math.round((doneCount / total) * 100), message: `បានរក្សាទុក RedNote #${epNum} (${doneCount}/${total})`, completedFile: filePath, saveDir });
                break;
              }
            }
          } catch {}
          if (attempt === 1) {
            doneCount++;
            if (onProgress) onProgress({ percent: Math.round((doneCount / total) * 100), message: `កំពុងទាញយក RedNote ${doneCount}/${total}...`, saveDir });
          }
        }
      }
    };
    await Promise.all([dlWorker(), dlWorker(), dlWorker()]);

    if (signal.aborted) {
      return { ok: true, paused: true, files: savedFiles, saveDir };
    }
    activeAbortController = null;
    if (onProgress) onProgress({ percent: 100, message: `ទាញយក RedNote ជោគជ័យ ${savedFiles.length} វីដេអូ!`, saveDir });
    return { ok: true, files: savedFiles, saveDir };
  }

  // Hongguo batch download + CENC decryption
  await ensureHongguoRuntime({ onProgress: (msg) => onProgress && onProgress({ percent: 5, message: msg }) });
  const safeFolder = sanitizeFilename(series?.title || series?.id || 'Hongguo');
  const saveDir = path.join(downloadsDir, safeFolder);
  fs.mkdirSync(saveDir, { recursive: true });

  const total = Math.max(1, episodes.length);
  for (let idx = 0; idx < episodes.length; idx++) {
    if (signal.aborted) {
      if (onProgress) onProgress({ percent: Math.round((idx / total) * 100), message: `⏸ បានផ្អាក (${savedFiles.length}/${total} ភាគ)` });
      return { ok: true, paused: true, files: savedFiles, saveDir };
    }
    const item = episodes[idx];
    const epNum = item.epNum;
    const vidId = item.vidId;
    const fileName = `EP${String(epNum).padStart(3, '0')}.mp4`;
    const filePath = path.join(saveDir, fileName);
    const pct = Math.round((idx / total) * 95);

    if (fs.existsSync(filePath) && fs.statSync(filePath).size > 10000) {
      if (onProgress) onProgress({ percent: pct, message: `EP ${epNum} មានរួចហើយ (${idx + 1}/${total})` });
      savedFiles.push(filePath);
      continue;
    }

    if (onProgress) onProgress({ percent: pct, message: `កំពុងទាញយក EP ${epNum} (${idx + 1}/${total})...` });
    const epInfo = await resolveEpisodeWithRetry(series.id, vidId, epNum);
    const rawBuffer = await fetchMediaBuffer(epInfo, epNum);
    if (epInfo.key) {
      cenc.decryptBuffer(rawBuffer, Buffer.from(epInfo.key, 'hex'));
    }
    await fsp.writeFile(filePath, rawBuffer);
    savedFiles.push(filePath);
    if (onProgress) onProgress({ percent: Math.round(((idx + 1) / total) * 100), message: `EP ${epNum} រួចរាល់ (${idx + 1}/${total})`, completedFile: filePath });
  }

  activeAbortController = null;
  if (onProgress) onProgress({ percent: 100, message: `ទាញយកជោគជ័យ ${savedFiles.length} ភាគ!` });
  return { ok: true, files: savedFiles, saveDir };
}

module.exports = {
  ensureHongguoRuntime,
  parseVipInput,
  downloadVipItems,
  cancelVipTask,
  loginRednote,
  stopRednoteWorker,
};

