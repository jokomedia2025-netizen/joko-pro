const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

const OMNICLIP_ORIGIN = 'https://omniclip.app';
const CDN_ORIGIN = 'https://cdn.jsdelivr.net';

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject',
};

let serverInstance = null;
let serverPort = 0;
const inflightDownloads = new Map();
const keepAliveHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 24 });

function getMime(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

function fetchBuffer(urlStr, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('Too many redirects'));
    const isHttps = urlStr.startsWith('https://');
    const client = isHttps ? https : http;
    const req = client.get(urlStr, {
      agent: isHttps ? keepAliveHttpsAgent : undefined,
      timeout: 25000,
      headers: { 'User-Agent': 'JokoPro-Studio/1.0' },
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        const nextUrl = new URL(res.headers.location, urlStr).toString();
        res.resume();
        resolve(fetchBuffer(nextUrl, redirects + 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} for ${urlStr}`));
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error(`Timeout fetching ${urlStr}`)); });
  });
}

async function fetchAndCache(remoteUrl, localFilePath, transformFn = null) {
  if (fs.existsSync(localFilePath) && fs.statSync(localFilePath).size > 0) {
    return fs.readFileSync(localFilePath);
  }
  if (inflightDownloads.has(localFilePath)) {
    return await inflightDownloads.get(localFilePath);
  }
  const p = (async () => {
    let buf = await fetchBuffer(remoteUrl);
    if (transformFn) buf = transformFn(buf);
    fs.mkdirSync(path.dirname(localFilePath), { recursive: true });
    fs.writeFileSync(localFilePath, buf);
    return buf;
  })();
  inflightDownloads.set(localFilePath, p);
  try {
    return await p;
  } finally {
    inflightDownloads.delete(localFilePath);
  }
}

function rewriteIndexHtml(buf) {
  let html = buf.toString('utf8');
  // Route jsDelivr CDN scripts/CSS through local /__cdn__/ so they cache to disk for 100% offline use
  html = html.replace(/https:\/\/cdn\.jsdelivr\.net\//g, '/__cdn__/');
  // Strip Google Fonts external link if offline or keep non-blocking
  return Buffer.from(html, 'utf8');
}

function safeResolveLocal(cacheRoot, reqPath) {
  const clean = reqPath.replace(/^\/+/, '').split('?')[0];
  const resolved = path.resolve(cacheRoot, clean || 'index.html');
  if (!resolved.startsWith(path.resolve(cacheRoot))) return null;
  return resolved;
}

async function startLocalOmniclipServer(cacheDir) {
  if (serverInstance && serverPort > 0) {
    return `http://127.0.0.1:${serverPort}/`;
  }
  fs.mkdirSync(cacheDir, { recursive: true });

  serverInstance = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname = decodeURIComponent(urlObj.pathname);
      if (pathname === '/' || pathname === '') pathname = '/index.html';

      // Set COOP/COEP headers required for SharedArrayBuffer & WebCodecs in OmniClip
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
      res.setHeader('Access-Control-Allow-Origin', '*');

      let localFile = safeResolveLocal(cacheDir, pathname);
      if (!localFile) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      let remoteUrl = `${OMNICLIP_ORIGIN}${pathname}`;
      let transform = pathname === '/index.html' ? rewriteIndexHtml : null;

      if (pathname.startsWith('/__cdn__/')) {
        const cdnRel = pathname.slice('/__cdn__/'.length);
        remoteUrl = `${CDN_ORIGIN}/${cdnRel}`;
        localFile = safeResolveLocal(cacheDir, `__cdn__/${cdnRel}`);
        if (!localFile) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
      }

      let data;
      if (fs.existsSync(localFile) && fs.statSync(localFile).isFile() && fs.statSync(localFile).size > 0) {
        data = fs.readFileSync(localFile);
      } else {
        data = await fetchAndCache(remoteUrl, localFile, transform);
      }

      res.writeHead(200, { 'Content-Type': getMime(localFile) });
      res.end(data);
    } catch (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Not found: ${err.message}`);
    }
  });

  await new Promise((resolve, reject) => {
    serverInstance.once('error', reject);
    serverInstance.listen(0, '127.0.0.1', () => {
      serverPort = serverInstance.address().port;
      resolve();
    });
  });

  return `http://127.0.0.1:${serverPort}/`;
}

function stopLocalOmniclipServer() {
  if (serverInstance) {
    try { serverInstance.close(); } catch {}
    serverInstance = null;
    serverPort = 0;
  }
}

module.exports = {
  startLocalOmniclipServer,
  stopLocalOmniclipServer,
};

