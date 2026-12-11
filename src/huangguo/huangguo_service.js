const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const ffmpegPath = require('ffmpeg-static');

// HuangGuo AES-128-CBC Poster Decryption Key & IV
const KEY = Buffer.from('f5d965df75336270', 'utf-8');
const IV = Buffer.from('97b60394abc2fbe1', 'utf-8');

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const episodesCache = new Map();
const imageCache = new Map();
let catalogCache = null;
let edgeSession = null;
let serverInstance = null;
let serverPort = 0;

let lastActiveStream = {
  vid: '',
  ep: '1',
  title: '',
  rawUrl: '',
  headers: {},
};

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(JSON.stringify(data));
}

function fetchUrlText(url, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    const req = client.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Referer': 'https://huangguoai.com/',
        'Accept': 'application/json, text/html, */*',
      },
      timeout: timeoutMs,
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve(data));
      res.on('error', reject);
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('Request timeout')); });
    req.on('error', reject);
  });
}

function loadCatalog(baseDir) {
  if (catalogCache) return catalogCache;
  const metaByTitle = new Map();
  const metaById = new Map();

  const catFile = path.join(baseDir, 'categories_data.json');
  if (fs.existsSync(catFile)) {
    const cats = JSON.parse(fs.readFileSync(catFile, 'utf-8'));
    for (const [catKey, items] of Object.entries(cats)) {
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        const title = (item.title || '').trim();
        const vid = String(item.id || '').trim();
        const entry = {
          id: vid,
          title,
          poster: item.poster || '',
          desc: item.desc || '',
          tags: Array.isArray(item.tags) ? item.tags : [],
          badge: item.badge || '',
          rating: item.rating || '',
          category: catKey,
        };
        if (title && !metaByTitle.has(title)) metaByTitle.set(title, entry);
        if (vid && !metaById.has(vid)) metaById.set(vid, entry);
      }
    }
  }

  const catalog = [];
  const seenTitles = new Set();
  const csvFile = path.join(baseDir, 'data.csv');

  if (fs.existsSync(csvFile)) {
    const csvText = fs.readFileSync(csvFile, 'utf-8').replace(/^\uFEFF/, '');
    const lines = csvText.trim().split(/\r?\n/);
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      const cols = [];
      let match;
      const regex = /(?:^|,)(?:"([^"]*)"|([^,]*))/g;
      while ((match = regex.exec(line)) !== null) {
        cols.push(match[1] !== undefined ? match[1] : match[2]);
      }
      if (cols.length >= 4) {
        const no = parseInt(cols[0], 10) || i;
        const title = (cols[1] || 'Untitled').trim();
        const poster = (cols[2] || '').trim();
        const endpoint = (cols[3] || '').trim();
        const rawCat = (cols[4] || '').trim();
        let vid = '';
        const idMatch = endpoint.match(/\/api\/videos\/(\d+)\//);
        if (idMatch) vid = idMatch[1];
        const rich = (vid && metaById.get(vid)) || metaByTitle.get(title) || {};
        if (!vid && rich.id) vid = rich.id;
        seenTitles.add(title);
        catalog.push({
          no,
          id: vid || String(no),
          title,
          poster: poster || rich.poster || '',
          endpoint: endpoint || (vid ? `https://huangguoai.com/api/videos/${vid}/play?ep=1` : ''),
          category: rawCat || rich.category || 'home',
          desc: rich.desc || '高清 AI 剧集，点击卡片即可自动拉取剧集列表并播放 HLS 流媒体。',
          tags: (rich.tags && rich.tags.length > 0) ? rich.tags : [rawCat || '精选', 'HLS'],
        });
      }
    }
  }

  for (const [title, entry] of metaByTitle.entries()) {
    if (!seenTitles.has(title)) {
      seenTitles.add(title);
      const no = catalog.length + 1;
      catalog.push({
        no,
        id: entry.id || String(no),
        title: entry.title,
        poster: entry.poster,
        endpoint: entry.id ? `https://huangguoai.com/api/videos/${entry.id}/play?ep=1` : '',
        category: entry.category || 'home',
        desc: entry.desc || '高清 AI 剧集，点击卡片即可自动拉取剧集列表并播放 HLS 流媒体。',
        tags: entry.tags.length ? entry.tags : [entry.category || '精选'],
      });
    }
  }

  catalogCache = catalog;
  return catalogCache;
}

async function resolveEpisodesForId(vid) {
  if (!vid) return [1];
  if (episodesCache.has(vid)) return episodesCache.get(vid);

  try {
    const html = await fetchUrlText(`https://huangguoai.com/video/${vid}/`, 4500);
    const epSet = new Set();

    const anchorRegex = /<a[^>]+class="[^"]*hg-web-play__ep[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
    let aMatch;
    while ((aMatch = anchorRegex.exec(html)) !== null) {
      const text = aMatch[1].replace(/<[^>]+>/g, '').trim();
      const num = parseInt(text, 10);
      if (!isNaN(num) && num > 0) epSet.add(num);
    }

    const regexEpParam = /ep=(\d+)/g;
    let pMatch;
    while ((pMatch = regexEpParam.exec(html)) !== null) {
      const num = parseInt(pMatch[1], 10);
      if (!isNaN(num) && num > 0) epSet.add(num);
    }

    let maxEpFromText = 0;
    const matchUpdate = html.match(/更新至\s*(\d+)\s*集/);
    if (matchUpdate && matchUpdate[1]) maxEpFromText = parseInt(matchUpdate[1], 10);
    const matchTotal = html.match(/共\s*(\d+)\s*集/);
    if (matchTotal && matchTotal[1]) maxEpFromText = Math.max(maxEpFromText, parseInt(matchTotal[1], 10));

    let epList = Array.from(epSet).sort((a, b) => a - b);
    if (epList.length === 0 && maxEpFromText > 0) {
      epList = Array.from({ length: Math.min(maxEpFromText, 120) }, (_, i) => i + 1);
    }
    if (epList.length === 0) epList = [1];

    episodesCache.set(vid, epList);
    return epList;
  } catch {
    const fallbackEps = [1];
    episodesCache.set(vid, fallbackEps);
    return fallbackEps;
  }
}

function b64uEncode(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64uDecode(str) {
  return Buffer.from(str.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

async function getEdgePlaybackSession() {
  const now = Math.floor(Date.now() / 1000);
  if (edgeSession && edgeSession.expiresAt > now + 15 && edgeSession.seq < 16000) {
    return edgeSession;
  }

  const ecdh = crypto.createECDH('prime256v1');
  const clientPub = ecdh.generateKeys();

  const helloRes = await fetch('https://huangguoai.com/api/playback/request', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Referer': 'https://huangguoai.com/',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    },
    body: JSON.stringify({ v: 1, type: 'hello', client_pub: b64uEncode(clientPub) }),
  });

  if (!helloRes.ok) throw new Error(`Edge handshake HTTP ${helloRes.status}`);
  const hello = await helloRes.json();
  const shared = ecdh.computeSecret(b64uDecode(hello.server_pub));
  const salt = b64uDecode(hello.salt);
  const info = ['dx150-edge-v1', 'playback', hello.site, hello.kid, hello.sid].join('\n');
  const reqKey = Buffer.from(crypto.hkdfSync('sha256', shared, salt, Buffer.from(info + '\nreq'), 32));
  const resKey = Buffer.from(crypto.hkdfSync('sha256', shared, salt, Buffer.from(info + '\nres'), 32));

  edgeSession = {
    info,
    kid: hello.kid,
    sid: hello.sid,
    clockOffset: hello.server_time - now,
    expiresAt: now + (hello.expires_at - hello.server_time),
    seq: 0,
    reqKey,
    resKey,
  };
  return edgeSession;
}

async function fetchEdgePlayback(vid, ep) {
  const session = await getEdgePlaybackSession();
  const seq = ++session.seq;
  const ts = Math.floor(Date.now() / 1000) + session.clockOffset;
  const iv = Buffer.alloc(12);
  iv.writeUInt32BE(seq, 8);

  const packet = JSON.stringify({
    request: {
      method: 'POST',
      path: `/api/videos/${vid}/episodes/${ep}/playback`,
      body: Buffer.from('{}').toString('base64'),
      content_type: 'application/json',
    },
  });

  const cipher = crypto.createCipheriv('aes-256-gcm', session.reqKey, iv);
  cipher.setAAD(Buffer.from([session.info, 'req', seq, ts].join('\n')));
  const enc = Buffer.concat([cipher.update(packet, 'utf8'), cipher.final(), cipher.getAuthTag()]);

  const callRes = await fetch('https://huangguoai.com/api/playback/request', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Referer': 'https://huangguoai.com/',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    },
    body: JSON.stringify({
      v: 1,
      type: 'call',
      kid: session.kid,
      sid: session.sid,
      seq,
      ts,
      ciphertext: b64uEncode(enc),
    }),
  });

  if (!callRes.ok) {
    edgeSession = null;
    throw new Error(`Edge call HTTP ${callRes.status}`);
  }

  const result = await callRes.json();
  const raw = b64uDecode(result.ciphertext);
  const tag = raw.subarray(raw.length - 16);
  const ct = raw.subarray(0, raw.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', session.resKey, iv);
  decipher.setAAD(Buffer.from([session.info, 'res', seq, ts].join('\n')));
  decipher.setAuthTag(tag);
  const inner = JSON.parse(Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8'));
  const bodyStr = Buffer.from(inner.body || '', 'base64').toString('utf8');
  return JSON.parse(bodyStr);
}

function handleProxyImg(targetUrl, distDir, res) {
  const sendFallback = () => {
    const assetsDir = path.join(distDir, 'assets');
    if (fs.existsSync(assetsDir)) {
      const posterFile = fs.readdirSync(assetsDir).find((f) => f.startsWith('poster-') && f.endsWith('.png'));
      if (posterFile) {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Access-Control-Allow-Origin': '*' });
        fs.createReadStream(path.join(assetsDir, posterFile)).pipe(res);
        return;
      }
    }
    res.writeHead(404);
    res.end();
  };

  if (!targetUrl) return sendFallback();
  if (imageCache.has(targetUrl)) {
    const cached = imageCache.get(targetUrl);
    res.writeHead(200, {
      'Content-Type': cached.contentType,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=86400',
    });
    res.end(cached.buf);
    return;
  }

  const client = targetUrl.startsWith('https') ? https : http;
  client.get(targetUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      'Referer': 'https://huangguoai.com/',
    },
    timeout: 8000,
  }, (targetRes) => {
    if (targetRes.statusCode !== 200) {
      targetRes.resume();
      return sendFallback();
    }
    const chunks = [];
    targetRes.on('data', (c) => chunks.push(c));
    targetRes.on('end', () => {
      try {
        const encryptedBuf = Buffer.concat(chunks);
        let decryptedBuf = encryptedBuf;
        const rawHex = encryptedBuf.subarray(0, 4).toString('hex');
        const isPlainImg = rawHex.startsWith('ffd8ff') || rawHex.startsWith('89504e47') || rawHex.startsWith('47494638') || rawHex.startsWith('52494646');

        if (!isPlainImg && encryptedBuf.length >= 16) {
          const decipher = crypto.createDecipheriv('aes-128-cbc', KEY, IV);
          decipher.setAutoPadding(false);
          decryptedBuf = Buffer.concat([decipher.update(encryptedBuf), decipher.final()]);
        }

        let contentType = 'image/jpeg';
        const hexHeader = decryptedBuf.subarray(0, 4).toString('hex');
        if (hexHeader.startsWith('89504e47')) contentType = 'image/png';
        else if (hexHeader.startsWith('47494638')) contentType = 'image/gif';
        else if (hexHeader.startsWith('57454250') || hexHeader.startsWith('52494646')) contentType = 'image/webp';

        if (imageCache.size < 400) {
          imageCache.set(targetUrl, { contentType, buf: decryptedBuf });
        }
        res.writeHead(200, {
          'Content-Type': contentType,
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'public, max-age=86400',
        });
        res.end(decryptedBuf);
      } catch {
        sendFallback();
      }
    });
  }).on('error', sendFallback);
}

async function startHuangguoServer(baseDir, options = {}) {
  if (serverInstance && serverPort > 0) {
    return `http://127.0.0.1:${serverPort}/`;
  }

  const distDir = path.join(baseDir, 'dist');
  const { onStreamChange, downloadDir, onOpenFolder, onSendToQueue } = options;

  serverInstance = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(urlObj.pathname);

      if (pathname === '/api/catalog') {
        const catalog = loadCatalog(baseDir);
        return sendJson(res, 200, { success: true, total: catalog.length, items: catalog });
      }

      if (pathname === '/api/proxy-img') {
        return handleProxyImg(urlObj.searchParams.get('url') || '', distDir, res);
      }

      if (pathname === '/api/get-episodes') {
        const vid = String(urlObj.searchParams.get('id') || '').trim();
        const episodes = await resolveEpisodesForId(vid);
        return sendJson(res, 200, { success: true, id: vid, episodes });
      }

      if (pathname === '/api/get-episodes-batch') {
        const rawIds = String(urlObj.searchParams.get('ids') || '');
        const ids = rawIds.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 40);
        const counts = {};
        await Promise.all(ids.map(async (vid) => {
          const eps = await resolveEpisodesForId(vid);
          counts[vid] = eps.length;
        }));
        return sendJson(res, 200, { success: true, counts });
      }

      if (pathname === '/api/get-stream') {
        const vid = String(urlObj.searchParams.get('id') || '').trim();
        const ep = String(urlObj.searchParams.get('ep') || '1').trim();
        if (!vid) return sendJson(res, 400, { success: false, error: 'Missing video id' });

        try {
          const playJson = await fetchEdgePlayback(vid, ep);
          const data = playJson && playJson.data;
          const streams = data && data.streams;
          const rawUrl = streams && (streams.main || streams.hevc || streams.preview);
          if (rawUrl) {
            const cdn = data.cdn || {};
            const params = new URLSearchParams({ url: rawUrl });
            const reqHeaders = { Referer: 'https://huangguoai.com/', Origin: 'https://huangguoai.com' };
            if (cdn.authKey && cdn.authValue) {
              params.set('authKey', cdn.authKey);
              params.set('authValue', cdn.authValue);
              reqHeaders[cdn.authKey] = cdn.authValue;
            }
            if (cdn.app) {
              params.set('app', String(cdn.app));
              reqHeaders['x-cdn-app'] = String(cdn.app);
            }

            const catItem = (catalogCache || []).find((c) => String(c.id) === vid);
            lastActiveStream = {
              vid,
              ep,
              title: catItem ? catItem.title : `HuangGuo_${vid}`,
              rawUrl,
              headers: reqHeaders,
            };
            if (onStreamChange) {
              try { onStreamChange(lastActiveStream); } catch {}
            }

            return sendJson(res, 200, {
              success: true,
              video_url: rawUrl,
              proxy_url: `/api/proxy-m3u8?${params.toString()}`,
              title: `第${ep}集`,
              ep_num: parseInt(ep, 10) || 1,
              source: 'dx150-live',
            });
          }
        } catch {}
        return sendJson(res, 404, { success: false, error: 'Stream unavailable' });
      }

      if (pathname === '/api/proxy-m3u8') {
        const targetUrl = String(urlObj.searchParams.get('url') || '').trim();
        const authKey = String(urlObj.searchParams.get('authKey') || '').trim();
        const authValue = String(urlObj.searchParams.get('authValue') || '').trim();
        const appId = String(urlObj.searchParams.get('app') || '').trim();
        if (!targetUrl) {
          res.writeHead(400);
          return res.end('Missing url');
        }
        const headers = {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          'Referer': 'https://huangguoai.com/',
          'Origin': 'https://huangguoai.com',
        };
        if (authKey && authValue) headers[authKey] = authValue;
        if (appId) headers['x-cdn-app'] = appId;

        const upstream = await fetch(targetUrl, { headers });
        if (!upstream.ok) {
          res.writeHead(upstream.status);
          return res.end('Failed to fetch m3u8');
        }
        const text = await upstream.text();
        const base = new URL(targetUrl);
        const rewritten = text.split(/\r?\n/).map((line) => {
          const trimmed = line.trim();
          if (!trimmed) return line;
          if (trimmed.startsWith('#')) {
            return line.replace(/URI="([^"]+)"/g, (_, uri) => `URI="${new URL(uri, base).href}"`);
          }
          const absUrl = new URL(trimmed, base).href;
          if (/\.m3u8(?:[?#]|$)/i.test(absUrl)) {
            const p = new URLSearchParams({ url: absUrl });
            if (authKey && authValue) { p.set('authKey', authKey); p.set('authValue', authValue); }
            if (appId) p.set('app', appId);
            return `/api/proxy-m3u8?${p.toString()}`;
          }
          return absUrl;
        }).join('\n');

        res.writeHead(200, {
          'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
        });
        return res.end(rewritten);
      }

      if (pathname === '/__joko_host.html') {
        const hostHtmlPath = path.join(baseDir, 'huangguo_host.html');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        fs.createReadStream(hostHtmlPath).pipe(res);
        return;
      }

      if (pathname === '/api/active-stream') {
        return sendJson(res, 200, { ok: true, stream: lastActiveStream });
      }

      if (pathname === '/api/sync-catalog') {
        const result = await syncLatestCatalog(baseDir, 3);
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/download-current') {
        try {
          const outDir = downloadDir || path.join(baseDir, '..', '..', 'output', 'HuangGuo_Downloads');
          const filePath = await downloadActiveStreamToMp4(outDir);
          return sendJson(res, 200, { ok: true, filePath });
        } catch (err) {
          return sendJson(res, 200, { ok: false, error: err.message || 'Download failed' });
        }
      }

      if (pathname === '/api/open-folder') {
        if (onOpenFolder) await onOpenFolder();
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/download-episodes') {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', async () => {
          try {
            const parsed = JSON.parse(body || '{}');
            const vid = String(parsed.vid || lastActiveStream.vid || '').trim();
            const title = String(parsed.title || lastActiveStream.title || `HG_${vid}`).trim();
            const eps = Array.isArray(parsed.eps) ? parsed.eps.map((e) => parseInt(e, 10)).filter((n) => n > 0) : [];
            if (!vid || !eps.length) {
              return sendJson(res, 200, { ok: false, error: 'សូមជ្រើសរើសភាគជាមុនសិន!' });
            }
            const outDir = downloadDir || path.join(baseDir, '..', '..', 'output', 'HuangGuo_Downloads');
            const files = [];
            for (const epNum of eps) {
              const filePath = await downloadEpisodeToMp4(vid, epNum, title, outDir);
              files.push(filePath);
            }
            return sendJson(res, 200, { ok: true, files });
          } catch (err) {
            return sendJson(res, 200, { ok: false, error: err.message || 'Batch download failed' });
          }
        });
        return;
      }

      if (pathname === '/api/send-to-queue') {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          try {
            const parsed = JSON.parse(body || '{}');
            const list = Array.isArray(parsed.files) ? parsed.files : (parsed.filePath ? [parsed.filePath] : []);
            if (list.length && onSendToQueue) onSendToQueue(list);
            sendJson(res, 200, { ok: true });
          } catch (err) {
            sendJson(res, 400, { ok: false, error: err.message });
          }
        });
        return;
      }

      // Serve static bundle from dist/
      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      let filePath = path.resolve(distDir, rel);
      if (!filePath.startsWith(path.resolve(distDir)) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(distDir, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_MAP[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      res.writeHead(500);
      res.end(err.message);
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

function stopHuangguoServer() {
  if (serverInstance) {
    try { serverInstance.close(); } catch {}
    serverInstance = null;
    serverPort = 0;
  }
}

function getLastActiveStream() {
  return lastActiveStream;
}

function parseCardsFromHtml(html, categoryKey) {
  const results = [];
  const cardParts = html.split(/<div[^>]+class="[^"]*hg-drama-card[^"]*"[^>]*>/i).slice(1);
  for (const part of cardParts) {
    const chunk = part.slice(0, 6000);
    const hrefMatch = chunk.match(/href="([^"]*\/(?:detail|video)\/(\d+)[^"]*)"/i);
    if (!hrefMatch) continue;
    const vid = hrefMatch[2];

    let poster = '';
    const imgMatch = chunk.match(/<img[^>]+>/i);
    if (imgMatch) {
      const ds = imgMatch[0].match(/data-src="([^"]+)"/i);
      const sr = imgMatch[0].match(/\bsrc="([^"]+)"/i);
      poster = (ds && ds[1]) || (sr && sr[1]) || '';
      if (poster.startsWith('/')) poster = `https://huangguoai.com${poster}`;
    }

    let title = '';
    const titleMatch = chunk.match(/class="[^"]*hg-drama-card__title[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    if (titleMatch) {
      title = titleMatch[1].replace(/<[^>]+>/g, '').trim();
    } else if (imgMatch) {
      const altMatch = imgMatch[0].match(/alt="([^"]+)"/i);
      if (altMatch) title = altMatch[1].trim();
    }
    if (!title) title = `Drama #${vid}`;

    let desc = '';
    const descMatch = chunk.match(/class="[^"]*hg-drama-card__desc[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
    if (descMatch) desc = descMatch[1].replace(/<[^>]+>/g, '').trim();

    const tags = [];
    const tagRegex = /class="[^"]*hg-tag[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
    let tm;
    while ((tm = tagRegex.exec(chunk)) !== null) {
      const t = tm[1].replace(/<[^>]+>/g, '').trim();
      if (t) tags.push(t);
    }

    results.push({
      id: vid,
      title,
      poster,
      desc: desc || '高清 AI 剧集，点击卡片即可自动拉取剧集列表并播放 HLS 流媒体。',
      tags: tags.length ? tags : [categoryKey, 'HLS'],
      category: categoryKey,
    });
  }
  return results;
}

/**
 * Crawl latest pages of huangguoai.com categories in Node.js (no Python needed)
 * and prepend newly discovered dramas to catalogCache + categories_data.json.
 */
async function syncLatestCatalog(baseDir, pagesPerCat = 2) {
  const existing = loadCatalog(baseDir);
  const knownIds = new Set(existing.map((x) => String(x.id)));
  const knownTitles = new Set(existing.map((x) => String(x.title).trim()));

  const targets = [
    { key: 'home', prefix: '/' },
    { key: 'ai-duanju', prefix: '/ai-duanju/' },
    { key: 'ai-manju', prefix: '/ai-manju/' },
    { key: 'ai-huanlian', prefix: '/ai-huanlian/' },
    { key: 'ai-mogai', prefix: '/ai-mogai/' },
  ];

  const urls = [];
  for (const t of targets) {
    for (let p = 1; p <= pagesPerCat; p++) {
      const u = p === 1 ? `https://huangguoai.com${t.prefix}` : `https://huangguoai.com${t.prefix}${p}/`;
      urls.push({ key: t.key, url: u });
    }
  }

  const fetchedCards = [];
  await Promise.all(urls.map(async ({ key, url }) => {
    try {
      const html = await fetchUrlText(url, 7000);
      const cards = parseCardsFromHtml(html, key);
      fetchedCards.push(...cards);
    } catch {}
  }));

  const newItems = [];
  for (const c of fetchedCards) {
    if (!c.id || knownIds.has(c.id) || knownTitles.has(c.title)) continue;
    knownIds.add(c.id);
    knownTitles.add(c.title);
    newItems.push(c);
  }

  if (newItems.length > 0) {
    // Persist new items into categories_data.json
    const catFile = path.join(baseDir, 'categories_data.json');
    let catsObj = {};
    try {
      if (fs.existsSync(catFile)) catsObj = JSON.parse(fs.readFileSync(catFile, 'utf-8'));
    } catch {}
    for (const item of newItems) {
      if (!Array.isArray(catsObj[item.category])) catsObj[item.category] = [];
      catsObj[item.category].unshift({
        id: item.id,
        title: item.title,
        poster: item.poster,
        desc: item.desc,
        tags: item.tags,
      });
    }
    try { fs.writeFileSync(catFile, JSON.stringify(catsObj, null, 2), 'utf-8'); } catch {}

    // Prepend to live catalogCache so newest dramas appear first
    const formattedNew = newItems.map((item, idx) => ({
      no: idx + 1,
      id: item.id,
      title: item.title,
      poster: item.poster,
      endpoint: `https://huangguoai.com/api/videos/${item.id}/play?ep=1`,
      category: item.category,
      desc: item.desc,
      tags: item.tags,
    }));
    catalogCache = [...formattedNew, ...existing];
  }

  return { ok: true, addedCount: newItems.length, total: (catalogCache || existing).length };
}

async function downloadEpisodeToMp4(vid, ep, title, outputDir) {
  const playJson = await fetchEdgePlayback(vid, ep);
  const data = playJson && playJson.data;
  const streams = data && data.streams;
  const rawUrl = streams && (streams.main || streams.hevc || streams.preview);
  if (!rawUrl) {
    throw new Error(`EP ${ep}: មិនមាន Stream`);
  }
  const cdn = data.cdn || {};
  const reqHeaders = { Referer: 'https://huangguoai.com/', Origin: 'https://huangguoai.com' };
  if (cdn.authKey && cdn.authValue) reqHeaders[cdn.authKey] = cdn.authValue;
  if (cdn.app) reqHeaders['x-cdn-app'] = String(cdn.app);

  const safeTitle = String(title || `HG_${vid}`)
    .replace(/[\\/:*?"<>|]+/g, '_')
    .trim()
    .slice(0, 48);
  const dramaDir = path.join(outputDir, safeTitle);
  fs.mkdirSync(dramaDir, { recursive: true });
  const epPad = String(ep || '1').padStart(3, '0');
  const outPath = path.join(dramaDir, `${safeTitle}_EP${epPad}.mp4`);

  const hdrLines = Object.entries(reqHeaders)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\r\n');

  const args = ['-y'];
  if (hdrLines) args.push('-headers', `${hdrLines}\r\n`);
  args.push('-i', rawUrl, '-c', 'copy', '-bsf:a', 'aac_adtstoasc', outPath);

  await new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 16000) stderr = stderr.slice(-8000);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(outPath)) resolve(outPath);
      else reject(new Error(`FFmpeg download failed (${code}): ${stderr.slice(-300)}`));
    });
  });

  return outPath;
}

function downloadActiveStreamToMp4(outputDir) {
  return new Promise((resolve, reject) => {
    if (!lastActiveStream.rawUrl) {
      reject(new Error('សូមចុចចាក់រឿងណាមួយជាមុនសិន មុននឹងចុចទាញយក MP4!'));
      return;
    }
    const safeTitle = String(lastActiveStream.title || `HG_${lastActiveStream.vid}`)
      .replace(/[\\/:*?"<>|]+/g, '_')
      .trim()
      .slice(0, 48);
    const dramaDir = path.join(outputDir, safeTitle);
    fs.mkdirSync(dramaDir, { recursive: true });
    const epPad = String(lastActiveStream.ep || '1').padStart(3, '0');
    const outPath = path.join(dramaDir, `${safeTitle}_EP${epPad}.mp4`);

    const hdrLines = Object.entries(lastActiveStream.headers || {})
      .map(([k, v]) => `${k}: ${v}`)
      .join('\r\n');

    const args = ['-y'];
    if (hdrLines) args.push('-headers', `${hdrLines}\r\n`);
    args.push('-i', lastActiveStream.rawUrl, '-c', 'copy', '-bsf:a', 'aac_adtstoasc', outPath);

    const proc = spawn(ffmpegPath, args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 16000) stderr = stderr.slice(-8000);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(outPath)) resolve(outPath);
      else reject(new Error(`FFmpeg download failed (${code}): ${stderr.slice(-400)}`));
    });
  });
}

module.exports = {
  startHuangguoServer,
  stopHuangguoServer,
  getLastActiveStream,
  downloadActiveStreamToMp4,
  syncLatestCatalog,
};

