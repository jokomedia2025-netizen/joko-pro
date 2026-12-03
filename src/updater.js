const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawn } = require('child_process');

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

function readUpdaterConfig(rootDir) {
  const pkgPath = path.join(rootDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const cfg = pkg.jokoUpdater || {};
  return {
    version: pkg.version || '1.0.0',
    owner: String(cfg.owner || '').trim(),
    repo: String(cfg.repo || '').trim(),
  };
}

function saveUpdaterRepo(rootDir, repoSlug) {
  const parts = String(repoSlug || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').split('/').filter(Boolean);
  const owner = parts[0] || '';
  const repo = parts[1] || '';
  const pkgPath = path.join(rootDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  pkg.jokoUpdater = { owner, repo };
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
  return { version: pkg.version || '1.0.0', owner, repo };
}

function httpsGetJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': 'Joko-Pro-Updater',
          Accept: 'application/vnd.github+json',
        },
        timeout: 10000,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          httpsGetJson(res.headers.location).then(resolve, reject);
          return;
        }
        let body = '';
        res.on('data', (c) => { body += c.toString(); });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            reject(new Error(`GitHub API HTTP ${res.statusCode}`));
            return;
          }
          try {
            resolve(JSON.parse(body));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('Request timeout')); });
  });
}

function downloadFile(url, destPath) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const req = https.get(
      url,
      { headers: { 'User-Agent': 'Joko-Pro-Updater' }, timeout: 60000 },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          downloadFile(res.headers.location, destPath).then(resolve, reject);
          return;
        }
        if (res.statusCode !== 200) {
          reject(new Error(`Download failed HTTP ${res.statusCode}`));
          return;
        }
        const file = fs.createWriteStream(destPath);
        res.pipe(file);
        file.on('finish', () => { file.close(() => resolve(destPath)); });
        file.on('error', (err) => { reject(err); });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('Download timeout')); });
  });
}

function extractZipToRoot(zipPath, rootDir) {
  return new Promise((resolve, reject) => {
    const stageDir = path.join(rootDir, 'temp', `upd_extract_${Date.now()}`);
    fs.mkdirSync(stageDir, { recursive: true });
    const psCmd = `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${stageDir.replace(/'/g, "''")}' -Force; ` +
      `$items = Get-ChildItem -LiteralPath '${stageDir.replace(/'/g, "''")}'; ` +
      `$src = if ($items.Count -eq 1 -and $items[0].PSIsContainer) { $items[0].FullName } else { '${stageDir.replace(/'/g, "''")}' }; ` +
      `Copy-Item -Path (Join-Path $src '*') -Destination '${rootDir.replace(/'/g, "''")}' -Recurse -Force`;
    const proc = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCmd], {
      windowsHide: true,
    });
    let stderr = '';
    proc.stderr.on('data', (c) => { stderr += c.toString(); });
    proc.on('close', (code) => {
      try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
      if (code === 0) resolve();
      else reject(new Error(`Extract failed (${code}): ${stderr.slice(-300)}`));
    });
  });
}

async function checkAndApplyUpdate({ rootDir, autoApply = false, onStatus }) {
  const cfg = readUpdaterConfig(rootDir);
  if (!cfg.owner || !cfg.repo) {
    return { status: 'unconfigured', version: cfg.version };
  }

  if (onStatus) onStatus({ status: 'checking', version: cfg.version });
  const release = await httpsGetJson(`https://api.github.com/repos/${cfg.owner}/${cfg.repo}/releases/latest`);
  const latestTag = String(release.tag_name || release.name || '').replace(/^v/i, '').trim();
  if (!latestTag || compareSemver(latestTag, cfg.version) <= 0) {
    const res = { status: 'up-to-date', version: cfg.version, latestVersion: latestTag || cfg.version };
    if (onStatus) onStatus(res);
    return res;
  }

  const assets = Array.isArray(release.assets) ? release.assets : [];
  const zipAsset = assets.find((a) => /\.zip$/i.test(a.name || ''));
  const exeAsset = assets.find((a) => /\.exe$/i.test(a.name || ''));
  const downloadUrl = (zipAsset && zipAsset.browser_download_url) || (exeAsset && exeAsset.browser_download_url) || release.zipball_url;

  const info = {
    status: 'available',
    version: cfg.version,
    latestVersion: latestTag,
    notes: release.body || '',
    hasZip: Boolean(zipAsset || release.zipball_url),
    hasExe: Boolean(exeAsset && !zipAsset),
    downloadUrl,
  };
  if (onStatus) onStatus(info);

  if (!autoApply || !downloadUrl) {
    return info;
  }

  if (onStatus) onStatus({ ...info, status: 'downloading' });
  const dlDir = path.join(rootDir, 'temp', 'updates');
  if (exeAsset && !zipAsset) {
    const exePath = path.join(dlDir, exeAsset.name || `JokoPro_${latestTag}.exe`);
    await downloadFile(downloadUrl, exePath);
    return { ...info, status: 'ready-exe', exePath };
  }

  const zipPath = path.join(dlDir, (zipAsset && zipAsset.name) || `JokoPro_${latestTag}.zip`);
  await downloadFile(downloadUrl, zipPath);
  if (onStatus) onStatus({ ...info, status: 'installing' });
  await extractZipToRoot(zipPath, rootDir);
  try { fs.rmSync(zipPath, { force: true }); } catch {}
  return { ...info, status: 'installed' };
}

module.exports = {
  readUpdaterConfig,
  saveUpdaterRepo,
  checkAndApplyUpdate,
};

