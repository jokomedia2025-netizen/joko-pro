'use strict';

const crypto = require('crypto');
const zlib = require('zlib');
const sign = require('./fqsign');
const sign725 = require('./sign725_client');

const VIDEO_DETAIL_URLS = [
  'https://api5-sinfnormal.fqnovel.com/novel/player/video_detail/v1/',
  'https://api5-normal-sinfonlineb.fqnovel.com/novel/player/video_detail/v1/',
  'https://api5-normal-sinfonlinea.fqnovel.com/novel/player/video_detail/v1/'
];

const SINGLE_VIDEO_MODEL_URLS = [
  'https://api5-sinfnormal.fqnovel.com/novel/player/video_model/v1/',
  'https://api5-normal-sinfonlineb.fqnovel.com/novel/player/video_model/v1/',
  'https://api5-normal-sinfonlinea.fqnovel.com/novel/player/video_model/v1/'
];

const VIDEO_MODEL_URLS = [
  'https://api5-sinfnormal.fqnovel.com/novel/player/multi_video_model/v1/',
  'https://api5-normal-sinfonlineb.fqnovel.com/novel/player/multi_video_model/v1/',
  'https://api5-normal-sinfonlinea.fqnovel.com/novel/player/multi_video_model/v1/'
];

const APP_USER_AGENT_725 =
  'com.phoenix.read/72532 (Linux; U; Android 15; en_US; AOSP on Intel Platform; Build/SQ1A.220205.002;tt-ok/3.12.13.20)';

const APP_COOKIE_725 =
  'store-region=kh; store-region-src=did; install_id=674474294047657; ' +
  'ttreq=1$038f0ca2c933031a840cdfef5e430684f74f39ab; ' +
  'odin_tt=7337f960173e261eec387c2487d0b6b753e5c46f516f291596ace2061880548765b3d5ce14ea9e66dfce4073c81f051acb180702293750790fe8484a40df2287d519cefd434d4ab258b834b9eecc13f1; ' +
  'passport_csrf_token=974849e5711ff1d7b4aee596d1aaba2c; ' +
  'passport_csrf_token_default=974849e5711ff1d7b4aee596d1aaba2c';

function buildQuery725(rticket = Date.now(), dev = getDevice()) {
  const iid = (dev && dev.installId) || sign725.DEFAULT_IID;
  const did = (dev && dev.deviceId) || sign725.DEFAULT_DID;
  return (
    `klink_egdi=AALWYP7P1Sa5wqsi4j0SUdDDzmQ8QHXvRW8OsNuY63jfwIHSbJtktiuC` +
    `&iid=${iid}&device_id=${did}&ac=wifi` +
    `&channel=seo_laxin_pc_xq_android&aid=8662&app_name=novelread` +
    `&version_code=72532&version_name=7.2.5.32&device_platform=android&os=android` +
    `&ssmix=a&device_type=AOSP+on+Intel+Platform&device_brand=SAMSUNG&language=en` +
    `&os_api=35&os_version=15&manifest_version_code=72532&resolution=1080*1920` +
    `&dpi=480&update_version_code=72532&_rticket=${rticket}&&host_abi=arm64-v8a` +
    `&dragon_device_type=phone&pv_player=72532&compliance_status=0` +
    `&need_personal_recommend=1&player_so_load=1&is_android_pad_screen=0` +
    `&rom_version=V417IR+release-keys&cdid=2d21c567-c91b-44c7-8ff9-ccfba304f431`
  );
}

// '1004' is the primary Hongguo/Fanqie short-drama video type code
const TYPE_CODES = ['1004', '19', '1001'];

const MEDIA_HEADERS = {
  'User-Agent': 'com.phoenix.read/72532',
  'Referer': 'https://novel.snssdk.com/'
};

const SPADE_CONSTANTS = Buffer.from([
  0x4d, 0xd4, 0xc2, 0xe6, 0xb8, 0x31, 0x62, 0x09,
  0x0e, 0x52, 0xb3, 0xc7, 0xa6, 0x73, 0x3b, 0xa4,
  0x1c, 0xb2, 0x46, 0x2b, 0x82, 0x9a, 0xb5, 0x8a,
  0x19, 0x6b, 0x39, 0xdb, 0x57, 0x17, 0x75, 0x24,
  0xf4, 0x9b, 0xaf, 0x7f, 0x08, 0xe8, 0xd6, 0x8d,
  0x26, 0xa7, 0x2e, 0x37, 0xc1, 0xa9, 0x5a, 0x2f,
  0x1f, 0x05, 0xa5, 0x18, 0x92, 0xae, 0xf2, 0x94,
  0x97, 0x32, 0xb6, 0x2a, 0x38, 0xaa, 0xdd, 0x58
]);

const MAX_BATCH_SIZE = 10;
const MODEL_CACHE_TTL_MS = 15 * 60 * 1000;
const modelCache = new Map();
const seriesDetailCache = new Map();

let device = null;

function withTimeoutSignal(signal, timeoutMs = 15000) {
  const timeoutSig = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeoutSig;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([signal, timeoutSig]);
  }
  return signal;
}

function getDevice() {
  if (!device) {
    device = {
      deviceId: sign725.DEFAULT_DID,
      installId: sign725.DEFAULT_IID
    };
  }
  return device;
}

function rotateDevice() {
  return getDevice();
}

async function registerDevice() {
  return getDevice();
}

function decodeBase64(input) {
  let str = String(input).trim();
  const rem = str.length % 4;
  if (rem) str += '='.repeat(4 - rem);
  return Buffer.from(str, 'base64');
}

function bitsOnes(n) {
  let count = 0;
  while (n) {
    count += n & 1;
    n >>>= 1;
  }
  return count & 0xff;
}

function deriveContentKey(spadeA) {
  const raw = decodeBase64(spadeA);
  if (raw.length < 3) throw new Error('spade_a too short');

  let payloadLen = raw.length - (raw[0] ^ raw[1] ^ raw[2]) + 0x2f;
  if (payloadLen <= 0 || payloadLen > raw.length * 2) {
    throw new Error(`spade_a computed length ${payloadLen} invalid`);
  }
  if (1 + payloadLen > raw.length) {
    payloadLen = raw.length - 1;
  }
  if (payloadLen < 0x21) {
    throw new Error('spade_a payload shorter than 33 bytes');
  }

  const buf = Buffer.from(raw.subarray(1, 1 + payloadLen));
  let oddPrev = 0x55;
  let evenPrev = 0xf6;

  for (let i = 0; i < buf.length; i++) {
    let prev;
    if (i & 1) {
      prev = oddPrev;
      oddPrev = buf[i];
    } else {
      prev = evenPrev;
      evenPrev = buf[i];
    }
    buf[i] = ((-0x15 - bitsOnes(i)) + (prev ^ buf[i])) & 0xff;
  }

  const hexKey = buf.subarray(1, 0x21).toString('latin1');
  if (!/^[0-9a-fA-F]{32}$/.test(hexKey)) {
    throw new Error('invalid hex key derived from spade_a');
  }
  return hexKey.toLowerCase();
}

function decryptSpadeUrl(encUrl, seedBuf) {
  const raw = decodeBase64(encUrl);
  if (raw.length < 5 || raw[0] !== 0xa8 || raw[2] !== 1 || raw[3] !== 0) {
    throw new Error('invalid encrypted URL header');
  }
  let cipherBytes = raw.subarray(4);
  cipherBytes = cipherBytes.subarray(0, Math.floor(cipherBytes.length / 16) * 16);
  if (!cipherBytes.length) {
    throw new Error('empty encrypted URL ciphertext');
  }

  const h1 = crypto.createHash('sha512').update(seedBuf).digest();
  const h2 = crypto.createHash('sha512').update(Buffer.concat([h1, SPADE_CONSTANTS])).digest();
  const decipher = crypto.createDecipheriv('aes-128-cbc', h2.subarray(0, 16), h2.subarray(16, 32));
  decipher.setAutoPadding(false);

  let out = Buffer.concat([decipher.update(cipherBytes), decipher.final()]);
  const pad = out[out.length - 1];
  if (pad >= 1 && pad <= 16 && pad <= out.length) {
    out = out.subarray(0, out.length - pad);
  }
  return out.toString('utf8').replace(/\0+$/, '');
}

function mediaValue(val) {
  if (typeof val === 'string') return val.trim();
  if (Array.isArray(val)) {
    for (const item of val) {
      const found = mediaValue(item);
      if (found) return found;
    }
    return '';
  }
  if (val && typeof val === 'object') {
    for (const key of ['main_url', 'play_url', 'backup_url_1', 'backup_url', 'download_url', 'url', 'urls']) {
      const found = mediaValue(val[key]);
      if (found) return found;
    }
  }
  return '';
}

const num = (v) => {
  const n = typeof v === 'string' ? parseFloat(v) : Number(v);
  return Number.isFinite(n) ? n : 0;
};

const first = (...vals) => vals.find((v) => v !== undefined && v !== null && v !== '');

function compact(obj) {
  try {
    const s = JSON.stringify(obj);
    return s.length > 300 ? s.slice(0, 300) + '...' : s;
  } catch {
    return String(obj);
  }
}

async function fetchJson(url, { method = 'GET', headers = {}, body, signal, retries = 2 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        method,
        headers,
        body,
        signal,
        redirect: 'follow'
      });
      const text = await res.text();
      if (res.status < 200 || res.status >= 300) {
        lastErr = new Error(`HTTP ${res.status} from ${new URL(url).host}: ${text.slice(0, 200)}`);
      } else if (!text || !text.trim()) {
        lastErr = new Error(`Empty response from ${new URL(url).host}`);
      } else {
        try {
          return JSON.parse(text);
        } catch {
          lastErr = new Error(`Invalid JSON from ${new URL(url).host}: ${text.slice(0, 200)}`);
        }
      }
    } catch (err) {
      if (signal && signal.aborted) throw err;
      lastErr = err;
    }
    if (attempt < retries) {
      await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function postSigned725(endpoint, payloadObj, { signal } = {}) {
  const nowMs = Date.now();
  const queryStr = buildQuery725(nowMs, getDevice());
  const url = `${endpoint}?${queryStr}`;
  const rawJson = Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const gzBody = zlib.gzipSync(rawJson);
  const stub = crypto.createHash('md5').update(gzBody).digest('hex').toUpperCase();
  const reqTicket = String(nowMs + 4);
  const readingReq = `${reqTicket}-130300653`;

  const headerPairs = [
    ['x-ss-stub', stub],
    ['accept-encoding', 'gzip'],
    ['accept', 'application/json; charset=utf-8,application/x-protobuf'],
    ['content-encoding', 'gzip'],
    ['x-xs-from-web', '0'],
    ['x-ss-req-ticket', reqTicket],
    ['x-reading-request', readingReq],
    ['x-vc-bdturing-sdk-version', '4.0.3.cn'],
    ['lc', '1000'],
    ['sdk-version', '2'],
    ['passport-sdk-version', '5051452'],
    ['x-tt-store-region', 'kh'],
    ['x-tt-store-region-src', 'did'],
    ['user-agent', APP_USER_AGENT_725],
    ['content-type', 'application/json; charset=utf-8'],
    ['cookie', APP_COOKIE_725]
  ];

  const sigHeaders = await sign725.signWithUnidbg(url, headerPairs);
  const headers = Object.fromEntries(headerPairs);
  Object.assign(headers, sigHeaders);

  return fetchJson(url, {
    method: 'POST',
    headers,
    body: gzBody,
    signal: withTimeoutSignal(signal, 15000),
    retries: 0
  });
}

function makeSingleVideoModelPayload(typeCode, vid) {
  return {
    biz_param: {
      detail_page_version: 0,
      device_level: 3,
      disable_digg_stat: false,
      disable_video_relate_book: false,
      from_video_id: '',
      need_all_video_definition: true,
      need_mp4_align: false,
      source: 4,
      use_os_player: false,
      use_server_dns: false,
      video_platform: 3
    },
    content_type: Number(typeCode) || 1004,
    video_id: String(vid)
  };
}

function makeMultiVideoModelPayload(typeCode, vids) {
  const list = Array.isArray(vids) ? vids.map(String) : [String(vids)];
  return {
    biz_param: {
      detail_page_version: 0,
      device_level: 3,
      disable_digg_stat: false,
      need_all_video_definition: true,
      need_mp4_align: false,
      use_os_player: false,
      use_server_dns: false,
      video_platform: 3
    },
    mixed_video_id_map: {
      [typeCode]: list
    }
  };
}

function makeVideoDetailPayload(seriesId) {
  return {
    biz_param: {
      caller_scene: 'single_col',
      detail_page_version: 0,
      disable_digg_stat: false,
      disable_video_relate_book: false,
      from_video_id: '',
      need_all_video_definition: true,
      need_mp4_align: false,
      screen_width_px: '1080',
      source: 4,
      use_os_player: false,
      use_server_dns: false,
      video_id_type: 1,
      video_platform: 3
    },
    series_id: String(seriesId)
  };
}

async function fetchSeriesDetail(seriesId, { signal } = {}) {
  const sid = String(seriesId).trim();
  const cached = seriesDetailCache.get(sid);
  if (cached && Date.now() - cached.ts < MODEL_CACHE_TTL_MS) {
    return cached.detail;
  }

  let lastErr = null;
  for (let i = 0; i < VIDEO_DETAIL_URLS.length; i++) {
    const endpoint = VIDEO_DETAIL_URLS[i];
    try {
      const resp = await postSigned725(endpoint, makeVideoDetailPayload(sid), { signal });
      const vd = resp && resp.data && (resp.data.video_data || resp.data);
      if (!vd || !Array.isArray(vd.video_list) || !vd.video_list.length) {
        throw new Error(`video_detail missing video_list (${compact(resp)})`);
      }

      const sortedList = vd.video_list.slice().sort((a, b) => {
        const ia = Number(a.vid_index) || 0;
        const ib = Number(b.vid_index) || 0;
        return ia - ib;
      });

      const vids = sortedList.map((item) => String(item.vid || item.video_id || '')).filter(Boolean);
      let tags = [];
      if (typeof vd.category_schema === 'string' && vd.category_schema.trim().startsWith('[')) {
        try {
          tags = JSON.parse(vd.category_schema).map((c) => c && c.name).filter(Boolean);
        } catch (_) {}
      }
      if (!tags.length && Array.isArray(vd.secondary_infos)) {
        tags = vd.secondary_infos.map((s) => s && s.content).filter(Boolean);
      }

      const detail = {
        seriesId: String(vd.series_id_str || vd.series_id || sid),
        name: String(vd.series_title || vd.series_name || `Series ${sid}`),
        cover: vd.series_cover || (sortedList[0] && sortedList[0].cover) || '',
        intro: vd.series_intro || (sortedList[0] && sortedList[0].title) || '',
        tags,
        episodeCount: Number(vd.episode_cnt) || vids.length,
        accessibleCount: vids.length,
        vids,
        episodes: sortedList.map((item, idx) => ({
          epNum: Number(item.vid_index) || idx + 1,
          vid: String(item.vid || item.video_id || ''),
          duration: Number(item.duration) || undefined,
          cover: item.episode_cover || item.cover || '',
          title: item.title || ''
        })),
        status: vd.series_status,
        payType: vd.pay_info ? vd.pay_info.pay_type : undefined
      };

      seriesDetailCache.set(sid, { detail, ts: Date.now() });
      return detail;
    } catch (err) {
      if (signal && signal.aborted) throw err;
      lastErr = err;
    }
  }

  throw lastErr || new Error(`Failed to fetch series detail for ${sid}`);
}

function parseFallback(fb) {
  if (typeof fb === 'string') {
    const trimmed = fb.trim();
    if (trimmed.startsWith('{')) {
      try {
        return mediaValue(JSON.parse(trimmed).fallback_api);
      } catch {
        return '';
      }
    }
    return trimmed;
  }
  if (Array.isArray(fb)) {
    return fb.length ? mediaValue(fb[0]) : '';
  }
  if (fb && typeof fb === 'object') {
    return mediaValue(fb.fallback_api);
  }
  return '';
}

function getCachedModel(vid) {
  const key = String(vid);
  const entry = modelCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > MODEL_CACHE_TTL_MS) {
    modelCache.delete(key);
    return null;
  }
  return entry.model;
}

function setCachedModel(vid, model) {
  if (model && typeof model === 'object') {
    modelCache.set(String(vid), { model, ts: Date.now() });
  }
}

function extractModel(resp, vid) {
  const data = resp && resp.data;
  if (!data || typeof data !== 'object') {
    const msg = resp && (resp.message || resp.msg || (resp.BaseResp && resp.BaseResp.StatusMessage));
    const code = resp && resp.code != null ? ` code=${resp.code}` : '';
    throw new Error(`missing data object${msg ? ` (${msg})` : ''}${code}`);
  }
  // Support both single video_model/v1/ (data.video_model) and multi_video_model/v1/ (data[vid].video_model)
  const entry =
    (vid != null && data[String(vid)] && typeof data[String(vid)] === 'object')
      ? data[String(vid)]
      : (data.video_model != null ? data : null);
  if (!entry || typeof entry !== 'object') {
    throw new Error(`vid ${vid} absent from response`);
  }
  let vm = entry.video_model;
  if (typeof vm === 'string') {
    try {
      vm = JSON.parse(vm);
    } catch {
      vm = null;
    }
  }
  if (!vm || typeof vm !== 'object') {
    throw new Error('video_model missing or invalid JSON');
  }
  return vm;
}

async function callSingleVideoModel(typeCode, vid, { signal, hostIndex = 0 } = {}) {
  const endpoint = SINGLE_VIDEO_MODEL_URLS[hostIndex % SINGLE_VIDEO_MODEL_URLS.length];
  const payload = makeSingleVideoModelPayload(typeCode, vid);
  return postSigned725(endpoint, payload, { signal });
}

async function callMultiVideoModel(typeCode, vids, { signal, hostIndex = 0 } = {}) {
  const endpoint = VIDEO_MODEL_URLS[hostIndex % VIDEO_MODEL_URLS.length];
  const payload = makeMultiVideoModelPayload(typeCode, vids);
  return postSigned725(endpoint, payload, { signal });
}

async function fetchVideoModel(vid, { signal } = {}) {
  const vidStr = String(vid);
  const cached = getCachedModel(vidStr);
  if (cached) return cached;

  let lastErr = null;
  for (let retry = 0; retry < 3; retry++) {
    for (const typeCode of TYPE_CODES) {
      let resp;
      try {
        resp = await callSingleVideoModel(typeCode, vidStr, { signal, hostIndex: retry });
      } catch (err) {
        if (signal && signal.aborted) throw err;
        lastErr = err;
        break;
      }

      try {
        const model = extractModel(resp, vidStr);
        setCachedModel(vidStr, model);
        return model;
      } catch (err) {
        lastErr = new Error(`type ${typeCode}: ${err.message} (body=${compact(resp)})`);
      }
    }

    if (retry < 2) {
      await new Promise((r) => setTimeout(r, 250 * (retry + 1)));
    }
  }

  throw new Error(`app video API failed: ${lastErr ? lastErr.message : 'unknown error'}`);
}

async function fetchVideoModelsBatch(vids, { signal } = {}) {
  const results = new Map();
  const uncached = [];

  for (const v of vids) {
    const vidStr = String(v);
    const cached = getCachedModel(vidStr);
    if (cached) {
      results.set(vidStr, cached);
    } else if (!uncached.includes(vidStr)) {
      uncached.push(vidStr);
    }
  }

  for (const vidStr of uncached) {
    try {
      const model = await fetchVideoModel(vidStr, { signal });
      results.set(vidStr, model);
    } catch (err) {
      if (signal && signal.aborted) throw err;
    }
  }

  return results;
}

function variantsOf(model) {
  const vlist = model && model.video_list;
  const out = [];
  if (Array.isArray(vlist)) {
    for (const item of vlist) {
      if (item && typeof item === 'object') out.push(item);
    }
  } else if (vlist && typeof vlist === 'object') {
    for (const key of Object.keys(vlist)) {
      if (vlist[key] && typeof vlist[key] === 'object') out.push(vlist[key]);
    }
  }
  return out;
}

function normalizeVariantMeta(item) {
  const meta = (item && item.video_meta) || {};
  const enc = (item && item.encrypt_info) || {};

  const definition = String(first(item.definition, meta.definition, item.quality, meta.quality, '') || '');
  let h = num(first(item.vheight, meta.vheight, item.height, meta.height));
  let w = num(first(item.vwidth, meta.vwidth, item.width, meta.width));
  const defMatch = definition.match(/(\d{3,4})p/i);
  const defHeight = defMatch ? num(defMatch[1]) : 0;
  const effectiveHeight = defHeight || (w && h ? Math.min(w, h) : h);

  const br = num(first(item.bitrate, meta.bitrate));
  const size = num(first(item.size, meta.size, item.data_size, item.file_size));
  const codec = String(first(item.codec_type, meta.codec_type, item.vtype, meta.vtype, '') || '').toLowerCase();
  const spadeA = first(item.spade_a, enc.spade_a, '');
  const encrypted = !!(
    spadeA ||
    item.encrypt === true ||
    item.encrypt === 1 ||
    item.encrypt === 'true' ||
    enc.encrypt === true ||
    enc.encrypt === 1
  );

  let codecRank = 1;
  if (codec.includes('h264') || codec.includes('avc')) codecRank = 3;
  else if (codec.includes('bytevc1') || codec.includes('h265') || codec.includes('hevc') || codec.includes('hvc1')) codecRank = 2;
  else if (codec.includes('bytevc2') || codec.includes('bvc2') || codec.includes('vvc')) codecRank = 0;

  return {
    item,
    definition,
    h: h || effectiveHeight,
    w,
    effectiveHeight,
    br,
    size,
    codec,
    codecRank,
    spadeA,
    encrypted
  };
}

function pickVariant(variants, maxHeight) {
  const candidates = variants
    .map(normalizeVariantMeta)
    .filter((v) => mediaValue(first(v.item.main_url, v.item.play_url, v.item.backup_url_1, v.item.backup_url, v.item.url)));

  if (!candidates.length) return null;

  const playable = candidates.filter((v) => v.codecRank > 0);
  const pool = playable.length ? playable : candidates;

  pool.sort((a, b) => {
    if (a.effectiveHeight !== b.effectiveHeight) return b.effectiveHeight - a.effectiveHeight;
    if (a.codecRank !== b.codecRank) return b.codecRank - a.codecRank;
    return b.br - a.br;
  });

  if (maxHeight) {
    const within = pool.filter((v) => v.effectiveHeight <= maxHeight);
    if (within.length) return within[0];
  }
  return pool[0];
}

function resolveUrlField(rawUrl, spadeSeed) {
  let u = mediaValue(rawUrl);
  if (!u) return '';
  if (!/^https?:\/\//i.test(u) && !u.startsWith('//')) {
    try {
      const decoded = Buffer.from(u, 'base64').toString('utf8');
      if (/^https?:\/\//i.test(decoded)) {
        u = decoded;
      }
    } catch {}
  }
  if (spadeSeed && !/^https?:\/\//i.test(u) && !u.startsWith('//')) {
    try {
      const dec = decryptSpadeUrl(u, decodeBase64(String(spadeSeed)));
      if (/^https?:\/\//i.test(dec)) u = dec;
    } catch {}
  }
  if (u.startsWith('//')) u = 'https:' + u;
  return /^https?:\/\//i.test(u) ? u : '';
}

async function resolveFromModel(model, options = {}) {
  let activeModel = null;

  if (variantsOf(model).length && pickVariant(variantsOf(model), options.maxHeight)) {
    activeModel = model;
  }

  const fbUrl = parseFallback(model.fallback_api);
  if (!activeModel && fbUrl) {
    try {
      const fbResp = await fetchJson(fbUrl, {
        headers: { 'User-Agent': APP_USER_AGENT_725 },
        signal: withTimeoutSignal(options.signal, 12000)
      });
      activeModel =
        (fbResp && fbResp.video_info && fbResp.video_info.data) ||
        (fbResp && fbResp.data && fbResp.data.video_list ? fbResp.data : null);
    } catch {}
  }

  if (!activeModel && variantsOf(model).length) {
    activeModel = model;
  }
  if (!activeModel) {
    throw new Error(`video_model contained no stream data${fbUrl ? '' : ' and no fallback_api'}`);
  }

  const allVariants = variantsOf(activeModel);
  const chosen = pickVariant(allVariants, options.maxHeight);
  if (!chosen) {
    throw new Error(`no playable variants in video_list (${compact(activeModel)})`);
  }

  const item = chosen.item;
  const spadeSeed = activeModel.spade_seed || model.spade_seed;

  const mainUrl = resolveUrlField(
    first(item.main_url, item.play_url, item.backup_url_1, item.backup_url, item.url),
    spadeSeed
  );
  const backupUrl = resolveUrlField(
    first(item.backup_url, item.backup_url_1),
    spadeSeed
  );

  if (!mainUrl) {
    throw new Error('resolved stream URL is not a valid HTTP(S) URL');
  }

  let key = null;
  if (chosen.spadeA) {
    key = deriveContentKey(String(chosen.spadeA));
  } else if (chosen.encrypted) {
    throw new Error('stream is marked encrypted without spade_a key');
  }

  return {
    mainUrl,
    backupUrl: backupUrl && backupUrl !== mainUrl ? backupUrl : undefined,
    key,
    width: chosen.w || undefined,
    height: chosen.h || undefined,
    bitrate: chosen.br || undefined,
    size: chosen.size || undefined,
    duration: num(first(model.video_duration, activeModel.video_duration, model.duration, activeModel.duration)) || undefined,
    definition: chosen.definition || (chosen.effectiveHeight ? `${chosen.effectiveHeight}p` : ''),
    codec: chosen.codec || '',
    headers: Object.assign({}, MEDIA_HEADERS),
    variants: allVariants.map((v) => {
      const nv = normalizeVariantMeta(v);
      return {
        definition: nv.definition,
        height: nv.h,
        width: nv.w,
        bitrate: nv.br,
        size: nv.size,
        codec: nv.codec,
        encrypted: nv.encrypted
      };
    })
  };
}

async function resolveVideo(vid, options = {}) {
  const model = await fetchVideoModel(vid, options);
  return resolveFromModel(model, options);
}

async function resolveVideoBatch(vids, options = {}) {
  const models = await fetchVideoModelsBatch(vids, options);
  const resolved = new Map();
  for (const [vidStr, model] of models.entries()) {
    try {
      const info = await resolveFromModel(model, options);
      resolved.set(vidStr, info);
    } catch {}
  }
  return resolved;
}

module.exports = {
  resolveVideo,
  resolveVideoBatch,
  fetchVideoModel,
  fetchVideoModelsBatch,
  fetchSeriesDetail,
  registerDevice,
  deriveContentKey,
  decryptSpadeUrl,
  getDevice,
  rotateDevice,
  MEDIA_HEADERS
};
