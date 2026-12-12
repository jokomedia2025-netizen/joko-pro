const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { spawn, execFileSync } = require('child_process');
const ffmpegPath = require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked');
const { resolvePython } = require('./python');

function httpsRequestJson(url, { method = 'GET', headers = {}, body = null, timeoutMs = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    const client = String(url || '').startsWith('http://') ? http : https;
    const req = client.request(url, { method, headers, timeout: timeoutMs }, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk.toString();
      });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error(`HTTP ${res.statusCode}: ${data.slice(0, 300)}`));
          return;
        }
        try {
          resolve(JSON.parse(data));
        } catch (err) {
          reject(new Error(`Invalid JSON response: ${err.message}`));
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Request timeout')));
    if (body !== null) {
      req.write(Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.end();
  });
}

async function freeGoogleTranslate(text, targetLang = 'km') {
  const clean = String(text || '').trim();
  if (!clean) return clean;
  const tl = targetLang === 'en' ? 'en' : targetLang === 'zh' ? 'zh-CN' : 'km';
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${tl}&dt=t&q=${encodeURIComponent(clean)}`;
  const data = await httpsRequestJson(url, { timeoutMs: 3500 });
  if (!Array.isArray(data) || !Array.isArray(data[0])) return clean;
  return data[0].map((c) => (Array.isArray(c) && c[0] ? c[0] : '')).join('').trim() || clean;
}

function pickRandomKey(raw) {
  const keys = String(raw || '')
    .split(/\r?\n/)
    .map((k) => k.trim())
    .filter(Boolean);
  if (!keys.length) return '';
  return keys[Math.floor(Math.random() * keys.length)];
}

async function compressProxyVideoForVision(videoPath, outMp4) {
  await new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, [
      '-y', '-i', videoPath,
      '-vf', 'scale=480:-2,fps=6',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '31',
      '-c:a', 'aac', '-b:a', '64k', '-ac', '1',
      '-movflags', '+faststart',
      outMp4,
    ], { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(outMp4)) resolve();
      else reject(new Error(`FFmpeg proxy failed (${code}): ${stderr.slice(-200)}`));
    });
  });
}

async function uploadGeminiVideoFile(apiKey, mp4Path) {
  const key = String(apiKey || '').trim();
  const fileBuf = fs.readFileSync(mp4Path);
  const startRes = await fetch(`https://generativelanguage.googleapis.com/upload/v1beta/files?key=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: {
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(fileBuf.length),
      'X-Goog-Upload-Header-Content-Type': 'video/mp4',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ file: { display_name: path.basename(mp4Path) } }),
  });
  if (!startRes.ok) throw new Error(`Gemini upload start HTTP ${startRes.status}`);
  const uploadUrl = startRes.headers.get('x-goog-upload-url');
  if (!uploadUrl) throw new Error('Missing Gemini upload URL');

  const upRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'Content-Length': String(fileBuf.length),
      'X-Goog-Upload-Offset': '0',
      'X-Goog-Upload-Command': 'upload, finalize',
    },
    body: fileBuf,
  });
  if (!upRes.ok) throw new Error(`Gemini upload finalize HTTP ${upRes.status}`);
  const upJson = await upRes.json();
  const fileInfo = upJson.file || upJson;
  const fileName = fileInfo.name;
  let state = fileInfo.state || 'PROCESSING';
  let fileUri = fileInfo.uri || '';

  const deadline = Date.now() + 60000;
  while (state === 'PROCESSING' && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1500));
    const pollRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/${fileName}?key=${encodeURIComponent(key)}`);
    if (pollRes.ok) {
      const pJson = await pollRes.json();
      state = pJson.state || state;
      if (pJson.uri) fileUri = pJson.uri;
    }
  }
  if (state === 'FAILED' || !fileUri) {
    throw new Error(`Gemini file processing failed (${state})`);
  }
  return { fileUri, fileName };
}

async function callGemini({ apiKey, model = 'auto', systemPrompt, userPrompt, audioBase64 = null, videoFileUri = null }) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('MISSING_API_KEY');
  const models = model && model !== 'auto' ? [model] : ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash'];
  let lastErr = null;
  for (const mdl of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${mdl}:generateContent?key=${encodeURIComponent(key)}`;
      const parts = [{ text: `${systemPrompt}\n\n${userPrompt}` }];
      if (videoFileUri) {
        parts.push({ file_data: { mime_type: 'video/mp4', file_uri: videoFileUri } });
      } else if (audioBase64) {
        parts.push({ inline_data: { mime_type: 'audio/mp3', data: audioBase64 } });
      }
      const res = await httpsRequestJson(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: {
          contents: [{ parts }],
          generationConfig: { temperature: 0.25 },
        },
        timeoutMs: 180000,
      });
      const txt = res?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (txt) return txt.trim();
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Gemini API call failed');
}

function stripCodeFences(raw) {
  let s = String(raw || '').trim();
  if (s.startsWith('```')) {
    s = s.replace(/^```[a-zA-Z]*\r?\n?/, '').replace(/\r?\n?```$/, '').trim();
  }
  return s;
}

function fmtSrtTs(sec) {
  const msTotal = Math.max(0, Math.round((Number(sec) || 0) * 1000));
  const h = Math.floor(msTotal / 3600000);
  const m = Math.floor((msTotal % 3600000) / 60000);
  const s = Math.floor((msTotal % 60000) / 1000);
  const ms = msTotal % 1000;
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

async function callGroqWhisper({ apiKey, mp3Path }) {
  const boundary = '----JokoBoundary' + Date.now().toString(36);
  const fileBuf = fs.readFileSync(mp3Path);
  const head = Buffer.from(
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="model"\r\n\r\nwhisper-large-v3-turbo\r\n` +
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="response_format"\r\n\r\nverbose_json\r\n` +
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="file"; filename="audio.mp3"\r\n` +
    `Content-Type: audio/mpeg\r\n\r\n`,
    'utf8'
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  const body = Buffer.concat([head, fileBuf, tail]);

  const res = await httpsRequestJson('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Content-Length': body.length,
    },
    body,
    timeoutMs: 120000,
  });
  return res;
}

function extractJsonArray(raw) {
  const s = stripCodeFences(raw);
  try {
    const direct = JSON.parse(s);
    if (Array.isArray(direct)) return direct;
    if (direct && typeof direct === 'object') {
      for (const k of ['items', 'results', 'data', 'translations', 'cues']) {
        if (Array.isArray(direct[k])) return direct[k];
      }
      if (typeof direct.idx !== 'undefined' && typeof direct.text === 'string') return [direct];
    }
  } catch {}
  const m = s.match(/\[[\s\S]*\]/);
  return JSON.parse(m ? m[0] : s);
}

function hasKhmerChars(text) {
  return /[\u1780-\u17FF]/.test(String(text || ''));
}

function inferRoleHeuristic(srcText, llmRole) {
  const s = String(srcText || '');
  const valid = ROLE_TO_TAG[llmRole] ? llmRole : '';
  if (/\b(grandma|grandmother|old lady|granny)\b|奶奶|外婆|婆婆|老太太/i.test(s)) return 'old_woman';
  if (/\b(grandpa|grandfather|old man)\b|爷爷|外公|老先生|老爷子/i.test(s)) return 'old_man';
  if (/\b(little girl|baby girl|daughter|princess)\b|小女孩|女儿|闺女/i.test(s) && (!valid || valid === 'male')) return 'girl';
  if (/\b(little boy|baby boy|son|young master)\b|小男孩|儿子/i.test(s) && (!valid || valid === 'male')) return 'boy';
  if (/\b(madam|ma'am|mrs\.|ms\.|miss\s+[a-z]|mom|mommy|mother|sister|lady|queen|wife|girlfriend|she\s+is|her\s+|wait|excuse me)\b/i.test(s) || /妈妈|姐姐|妹妹|夫人|太太|小姐|女士|阿姨/i.test(s)) {
    if (!valid || valid === 'male' || valid === 'sub_male') return 'female';
  }
  return valid || 'male';
}

function translateWithLocalNllb({ items, targetLang, onProgress, progressStart = 8, progressEnd = 98 }) {
  return new Promise((resolve, reject) => {
    const rootDir = path.join(__dirname, '..');
    const py = resolvePython('nllb', rootDir);
    const tgtCode = targetLang === 'en' ? 'eng_Latn' : targetLang === 'zh' ? 'zho_Hans' : 'khm_Khmr';
    const pyCode = [
      'import json, os, sys',
      'import ctranslate2, sentencepiece as spm',
      'from huggingface_hub import snapshot_download',
      'tgt_code = sys.argv[1]',
      'payload = json.loads(sys.stdin.read())',
      'd = snapshot_download("JustFrederik/nllb-200-distilled-600M-ct2-int8", local_files_only=True)',
      'sp_path = [os.path.join(d, f) for f in os.listdir(d) if f.endswith(".model")][0]',
      'sp = spm.SentencePieceProcessor(sp_path)',
      'threads = min(8, os.cpu_count() or 4)',
      'tr = ctranslate2.Translator(d, device="cpu", compute_type="int8", intra_threads=threads)',
      'def detect_lang(t):',
      '    if any("\\u4e00" <= c <= "\\u9fff" for c in t): return "zho_Hans"',
      '    if any("\\u1780" <= c <= "\\u17ff" for c in t): return "khm_Khmr"',
      '    return "eng_Latn"',
      'out = []',
      'total = max(1, len(payload))',
      'bs = 8',
      'for i in range(0, len(payload), bs):',
      '    batch = payload[i:i+bs]',
      '    src_toks = [[detect_lang(x)] + sp.encode(x, out_type=str) + ["</s>"] for x in batch]',
      '    res = tr.translate_batch(src_toks, target_prefix=[[tgt_code]] * len(batch), beam_size=1)',
      '    for r in res:',
      '        toks = [t for t in r.hypotheses[0] if t not in (tgt_code, "</s>")]',
      '        out.append(sp.decode(toks).strip())',
      '    pct = int(min(99, ((i + len(batch)) / total) * 100))',
      '    print(f"PROGRESS:{pct}", flush=True)',
      'print(json.dumps(out, ensure_ascii=False), flush=True)',
    ].join('\n');

    const proc = spawn(py.exe, ['-c', pyCode, tgtCode], {
      env: { ...py.env, HF_HUB_OFFLINE: '1' },
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => {
      const chunk = d.toString();
      stdout += chunk;
      if (onProgress) {
        const matches = chunk.match(/PROGRESS:(\d+)/g);
        if (matches && matches.length) {
          const last = parseInt(matches[matches.length - 1].split(':')[1], 10);
          if (!Number.isNaN(last)) {
            const pct = Math.round(progressStart + (last / 100) * (progressEnd - progressStart));
            onProgress({ percent: Math.min(99, Math.max(progressStart, pct)), stage: 'translate' });
          }
        }
      }
    });
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Local NLLB failed (${code}): ${stderr.slice(-300)}`));
        return;
      }
      try {
        const lines = stdout.trim().split(/\r?\n/).filter((l) => l && !l.startsWith('PROGRESS:'));
        const lastJson = lines[lines.length - 1] || '[]';
        const texts = JSON.parse(lastJson);
        if (!Array.isArray(texts) || texts.length !== items.length) {
          reject(new Error('Local NLLB count mismatch'));
          return;
        }
        const out = items.map((c, idx) => ({
          ...c,
          role: inferRoleHeuristic(c.text, c.role),
          text: (texts[idx] && texts[idx].trim()) || c.text,
        }));
        resolve(out);
      } catch (err) {
        reject(new Error(`Local NLLB parse error: ${err.message}`));
      }
    });
    proc.stdin.write(JSON.stringify(items.map((c) => String(c.text || ''))));
    proc.stdin.end();
  });
}

let cachedGroqChatModel = '';
async function getGroqChatCandidates(apiKey) {
  const preferred = [
    'llama-3.3-70b-versatile',
    'llama-3.1-8b-instant',
    'meta-llama/llama-4-scout-17b-16e-instruct',
    'qwen/qwen3-32b',
    'qwen-qwq-32b',
    'gemma2-9b-it',
    'mixtral-8x7b-32768',
  ];
  try {
    const res = await httpsRequestJson('https://api.groq.com/openai/v1/models', {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
      timeoutMs: 15000,
    });
    const ids = (Array.isArray(res?.data) ? res.data : [])
      .map((m) => m.id)
      .filter((id) => id && !/whisper|guard|tts|distil-whisper|allam|compound|playai/i.test(id));
    const ordered = [...preferred.filter((p) => ids.includes(p)), ...ids.filter((id) => !preferred.includes(id))];
    if (ordered.length) return ordered;
  } catch {}
  return ['llama-3.1-8b-instant'];
}

async function callGroqChat({ apiKey, systemPrompt, userPrompt }) {
  const candidates = cachedGroqChatModel ? [cachedGroqChatModel] : await getGroqChatCandidates(apiKey);
  let lastErr = null;
  for (const model of candidates) {
    try {
      const res = await httpsRequestJson('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: {
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0.25,
        },
        timeoutMs: 120000,
      });
      const txt = res?.choices?.[0]?.message?.content?.trim();
      if (txt) {
        cachedGroqChatModel = model;
        return txt;
      }
    } catch (err) {
      lastErr = err;
      if (cachedGroqChatModel === model) cachedGroqChatModel = '';
    }
  }
  throw lastErr || new Error('Groq chat failed');
}

const ROLE_TO_TAG = {
  male: '(ប្រុស)',
  female: '(ស្រី)',
  boy: '(ក្មេងប្រុស)',
  girl: '(ក្មេងស្រី)',
  old_man: '(ប្រុសចាស់)',
  old_woman: '(ស្រីចាស់)',
  sub_male: '(តួរងប្រុស)',
  sub_female: '(តួរងស្រី)',
};

async function callOpenAiCompatible({ apiKey, baseUrl, model, systemPrompt, userPrompt }) {
  const base = String(baseUrl || 'https://api.groq.com/openai/v1').replace(/\/+$/, '');
  const isGroq = /groq\.com/i.test(base) || String(apiKey || '').startsWith('gsk_');
  if (isGroq && (!model || model === 'auto')) {
    return callGroqChat({ apiKey, systemPrompt, userPrompt });
  }
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await httpsRequestJson(`${base}/chat/completions`, {
    method: 'POST',
    headers,
    body: {
      model: model || 'gpt-4o-mini',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.25,
    },
    timeoutMs: 120000,
  });
  return res?.choices?.[0]?.message?.content?.trim() || '';
}

function findOllamaExe() {
  const candidates = [
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe') : '',
    'C:\\Program Files\\Ollama\\ollama.exe',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return 'ollama';
}

function isOllamaInstalled() {
  const candidates = [
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe') : '',
    'C:\\Program Files\\Ollama\\ollama.exe',
  ].filter(Boolean);
  return candidates.some((p) => fs.existsSync(p));
}

function getHfHubCacheDir() {
  if (process.env.HF_HUB_CACHE) return process.env.HF_HUB_CACHE;
  if (process.env.HF_HOME) return path.join(process.env.HF_HOME, 'hub');
  return path.join(os.homedir(), '.cache', 'huggingface', 'hub');
}

function hasHfModelCached(repoId) {
  try {
    const folder = `models--${String(repoId).replace(/\//g, '--')}`;
    const snapDir = path.join(getHfHubCacheDir(), folder, 'snapshots');
    if (!fs.existsSync(snapDir)) return false;
    return fs.readdirSync(snapDir).length > 0;
  } catch {
    return false;
  }
}

function findPythonExeForSetup() {
  for (const cand of ['python', 'py']) {
    try {
      const args = cand === 'py' ? ['-3', '--version'] : ['--version'];
      execFileSync(cand, args, { windowsHide: true, timeout: 4000, stdio: 'ignore' });
      return cand === 'py' ? { exe: 'py', prefixArgs: ['-3'] } : { exe: 'python', prefixArgs: [] };
    } catch {}
  }
  const portable = path.join(__dirname, '..', 'runtime', 'python', 'python.exe');
  if (fs.existsSync(portable)) return { exe: portable, prefixArgs: [] };
  return null;
}

function checkOfflineAiStatus() {
  const whisperModel = hasHfModelCached('Systran/faster-whisper-base');
  const nllbModel = hasHfModelCached('JustFrederik/nllb-200-distilled-600M-ct2-int8');
  const ttsModel = hasHfModelCached('facebook/mms-tts-khm');
  let pkgsOk = false;
  const pyInfo = findPythonExeForSetup();
  if (pyInfo) {
    try {
      const checkCode = 'import importlib.util; mods=["faster_whisper","ctranslate2","sentencepiece","huggingface_hub","transformers","torch","soundfile","scipy"]; print("ALL_OK" if all(importlib.util.find_spec(m) for m in mods) else "MISSING")';
      const out = execFileSync(pyInfo.exe, [...pyInfo.prefixArgs, '-c', checkCode], {
        windowsHide: true,
        encoding: 'utf8',
        timeout: 6000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      pkgsOk = out.trim().includes('ALL_OK');
    } catch {
      pkgsOk = false;
    }
  }
  const offlineReady = Boolean(pkgsOk && whisperModel && nllbModel && ttsModel);
  return {
    offlineReady,
    pkgsOk,
    whisperModel,
    nllbModel,
    ttsModel,
    hasPython: Boolean(pyInfo),
  };
}

async function checkOllamaStatus(ollamaUrl = 'http://localhost:11434') {
  const base = String(ollamaUrl || 'http://localhost:11434').replace(/\/+$/, '');
  const t0 = Date.now();
  const offline = checkOfflineAiStatus();
  try {
    const res = await httpsRequestJson(`${base}/api/tags`, { method: 'GET', timeoutMs: 2500 });
    const models = Array.isArray(res?.models)
      ? res.models.map((m) => m.name || m.model).filter(Boolean)
      : [];
    return { ok: true, installed: true, url: base, models, ...offline, latencyMs: Date.now() - t0 };
  } catch (err) {
    return { ok: false, installed: isOllamaInstalled(), url: base, models: [], ...offline, latencyMs: Date.now() - t0, error: err.message };
  }
}

async function ensureOllamaRunning(ollamaUrl = 'http://localhost:11434') {
  let status = await checkOllamaStatus(ollamaUrl);
  if (status.ok) return status;
  if (!status.installed) return status;
  try {
    const exe = findOllamaExe();
    const child = spawn(exe, ['serve'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 600));
      status = await checkOllamaStatus(ollamaUrl);
      if (status.ok) return status;
    }
  } catch (err) {
    return { ...status, error: err.message };
  }
  return status;
}

function runCommandAsync(cmd, args, { onLine } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { windowsHide: true });
    let errText = '';
    proc.stdout.on('data', (d) => {
      if (onLine) onLine(d.toString());
    });
    proc.stderr.on('data', (d) => {
      const s = d.toString();
      errText += s;
      if (onLine) onLine(s);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(errText.slice(-300) || `Exit code ${code}`));
    });
  });
}

async function setupOfflineAiOneClick({ onProgress } = {}) {
  let pyInfo = findPythonExeForSetup();
  if (!pyInfo) {
    if (onProgress) onProgress('កំពុងដំឡើង Python 3.10 ដោយស្វ័យប្រវត្តិ...');
    await runCommandAsync('winget', [
      'install', '-e', '--id', 'Python.Python.3.10',
      '--silent', '--accept-package-agreements', '--accept-source-agreements',
    ]).catch(() => {});
    pyInfo = findPythonExeForSetup();
  }
  if (!pyInfo) {
    throw new Error('រកមិនឃើញ Python ក្នុងម៉ាស៊ីនទេ (សូមដំឡើង Python 3.10+)');
  }

  const st = checkOfflineAiStatus();
  if (!st.pkgsOk) {
    if (onProgress) onProgress('1/4 កំពុងដំឡើង Python AI libraries...');
    const pkgs = [
      'faster-whisper',
      'ctranslate2',
      'sentencepiece',
      'huggingface_hub',
      'transformers',
      'torch',
      'soundfile',
      'scipy',
      'edge-tts',
    ];
    await runCommandAsync(pyInfo.exe, [...pyInfo.prefixArgs, '-m', 'pip', 'install', '--upgrade', ...pkgs], {
      onLine: (txt) => {
        const clean = String(txt || '').trim().split(/\r?\n/).pop() || '';
        if (clean && onProgress) onProgress(`1/4 ${clean.slice(0, 68)}`);
      },
    });
  }

  const modelsToFetch = [
    { repo: 'Systran/faster-whisper-base', label: '2/4 កំពុងទាញយក Whisper Base (Auto SRT)...', cached: st.whisperModel },
    { repo: 'JustFrederik/nllb-200-distilled-600M-ct2-int8', label: '3/4 កំពុងទាញយក NLLB Khmer (Auto Trans)...', cached: st.nllbModel },
    { repo: 'facebook/mms-tts-khm', label: '4/4 កំពុងទាញយក Khmer Voice (MMS-TTS)...', cached: st.ttsModel },
  ];

  for (const m of modelsToFetch) {
    if (m.cached) continue;
    if (onProgress) onProgress(m.label);
    const dlCode = `from huggingface_hub import snapshot_download; snapshot_download("${m.repo}")`;
    await runCommandAsync(pyInfo.exe, [...pyInfo.prefixArgs, '-c', dlCode], {
      onLine: (txt) => {
        const clean = String(txt || '').trim().split(/\r?\n/).pop() || '';
        if (clean && onProgress) onProgress(`${m.label} ${clean.slice(0, 40)}`);
      },
    });
  }

  const after = checkOfflineAiStatus();
  if (!after.offlineReady) {
    throw new Error('ទាញយកម៉ូដែល Offline មិនទាន់គ្រប់ទេ សូមពិនិត្យអ៊ីនធឺណិតហើយសាកម្តងទៀត');
  }
  return { ok: true, ...after };
}

async function setupOllamaOneClick({ ollamaUrl = 'http://localhost:11434', model = 'gemma2:2b', onProgress } = {}) {
  const offlineRes = await setupOfflineAiOneClick({ onProgress });
  let models = [];
  try {
    const st = await ensureOllamaRunning(ollamaUrl);
    if (st?.models) models = st.models;
  } catch {}
  return { ok: true, model: models[0] || model, models, ...offlineRes };
}

async function callOllamaChat({ ollamaUrl = 'http://localhost:11434', model = 'qwen2.5:3b', systemPrompt, userPrompt, jsonMode = false }) {
  const base = String(ollamaUrl || 'http://localhost:11434').replace(/\/+$/, '');
  const body = {
    model: model || 'qwen2.5:3b',
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    stream: false,
    options: { temperature: 0.1, num_ctx: 2048, num_predict: 1024 },
  };
  if (jsonMode) body.format = 'json';
  const res = await httpsRequestJson(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    timeoutMs: 180000,
  });
  return res?.message?.content?.trim() || '';
}

async function translateSingleLineOllama({ text, targetLang, settings }) {
  const langName = targetLang === 'en' ? 'English' : targetLang === 'zh' ? 'Simplified Chinese' : 'Khmer (Cambodian script ភាសាខ្មែរ)';
  const raw = await callOllamaChat({
    ollamaUrl: settings?.ollamaUrl || 'http://localhost:11434',
    model: settings?.ollamaModel || 'qwen2.5:3b',
    systemPrompt: `You are a translator. Translate the user text into natural spoken ${langName}. Output ONLY the translated text, nothing else.`,
    userPrompt: String(text || ''),
  });
  return String(raw || '').trim() || text;
}

async function translateAndClassifyWithLlm({ items, targetLang, settings, onProgress, progressStart = 5, progressEnd = 98 }) {
  const langName = targetLang === 'en' ? 'English' : targetLang === 'zh' ? 'Simplified Chinese' : 'Khmer (Cambodian script ភាសាខ្មែរ)';
  const useOllama = Boolean(settings?.ollamaEnabled);
  const provider = settings?.provider || 'gemini';
  const gKey = pickRandomKey(settings?.geminiKeys || settings?.geminiApiKey);
  const oKey = pickRandomKey(settings?.openAiKeys || '');
  const useOpenAi = provider === 'openai' || (!gKey && oKey) || gKey.startsWith('gsk_');
  const activeKey = useOpenAi ? (oKey || gKey) : gKey;

  const batchSize = useOllama ? 5 : 25;
  const out = [];
  const total = Math.max(1, items.length);

  if (useOllama) {
    try {
      return await translateWithLocalNllb({ items, targetLang, onProgress, progressStart, progressEnd });
    } catch {}
  }

  if (!useOllama && !activeKey) {
    for (let i = 0; i < items.length; i++) {
      const c = items[i];
      let translated = '';
      try {
        translated = await freeGoogleTranslate(c.text, targetLang);
      } catch {}
      if (!translated || translated === c.text) {
        try {
          const nllbRes = await translateWithLocalNllb({ items: [c], targetLang });
          if (nllbRes && nllbRes[0] && nllbRes[0].text) translated = nllbRes[0].text;
        } catch {}
      }
      const role = inferRoleHeuristic(c.text, c.role);
      out.push({ ...c, role, text: translated || c.text });
      if (onProgress) {
        const pct = Math.round(progressStart + ((i + 1) / total) * (progressEnd - progressStart));
        onProgress({ percent: Math.min(99, Math.max(progressStart, pct)), stage: 'translate' });
      }
    }
    return out;
  }

  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    const payload = batch.map((c, idx) => ({ idx, text: c.text }));
    const khmerExample = targetLang === 'km'
      ? `\nExample output: {"items":[{"idx":0,"role":"female","text":"ឈប់សិន! នេះជាច្បាប់តឹងរ៉ឹងណាស់។"}]}\n`
      : '';
    const sysPrompt =
      `You are a professional drama dubbing translator & speaker analyst.\n` +
      `For each dialogue item in order:\n` +
      `1. Translate 'text' into natural spoken ${langName}. NEVER copy the English/Chinese source text.\n` +
      `2. Determine speaker 'role' from ONLY these 8 exact values:\n` +
      `   "male", "female", "boy", "girl", "old_man", "old_woman", "sub_male", "sub_female".\n` +
      `   Pay close attention to dialogue turn-taking (two people arguing or replying alternate between male and female) and titles/pronouns (Miss, Madam, Mom, Wife -> female; Sir, Mr, Dad, Butler -> male; child -> boy/girl; elderly -> old_man/old_woman).\n` +
      khmerExample +
      (useOllama
        ? `Return ONLY valid JSON: {"items": [{"idx": 0, "role": "male", "text": "..."}]}.`
        : `Return ONLY a valid JSON array of objects with keys "idx", "role", and "text".`);

    let parsed = [];
    try {
      const raw = useOllama
        ? await callOllamaChat({
            ollamaUrl: settings?.ollamaUrl || 'http://localhost:11434',
            model: settings?.ollamaModel || 'qwen2.5:3b',
            systemPrompt: sysPrompt,
            userPrompt: JSON.stringify(payload),
            jsonMode: true,
          })
        : useOpenAi
        ? await callOpenAiCompatible({
            apiKey: activeKey,
            baseUrl: settings?.openAiBaseUrl,
            model: settings?.openAiModel,
            systemPrompt: sysPrompt,
            userPrompt: JSON.stringify(payload),
          })
        : await callGemini({
            apiKey: activeKey,
            model: settings?.geminiModel || 'auto',
            systemPrompt: sysPrompt,
            userPrompt: JSON.stringify(payload),
          });
      parsed = extractJsonArray(raw);
    } catch {
      parsed = [];
    }

    const arr = Array.isArray(parsed) ? parsed : [];
    const map = new Map(arr.map((item) => [Number(item.idx ?? item.index ?? -1), item]));
    for (let idx = 0; idx < batch.length; idx++) {
      const c = batch[idx];
      const m = map.get(idx) || arr[idx];
      let translated = (m && typeof m.text === 'string' && m.text.trim()) ? m.text.trim() : '';
      if (!translated && !useOllama) {
        try {
          translated = await freeGoogleTranslate(c.text, targetLang);
        } catch {}
      }
      const role = inferRoleHeuristic(c.text, m?.role || c.role);
      out.push({ ...c, role, text: translated || c.text });
    }

    if (onProgress) {
      const done = Math.min(total, i + batch.length);
      const pct = Math.round(progressStart + (done / total) * (progressEnd - progressStart));
      onProgress({ percent: Math.min(99, Math.max(progressStart, pct)), stage: 'translate' });
    }
  }
  return out;
}

async function autoTranslateCues({ cues = [], targetLang = 'km', settings = {}, apiKey = '', onProgress = null }) {
  const effSettings = apiKey && !settings.geminiKeys && !settings.openAiKeys
    ? { ...settings, geminiKeys: apiKey }
    : settings;
  const hasAnyKey = Boolean(
    effSettings?.ollamaEnabled ||
    pickRandomKey(effSettings?.geminiKeys || effSettings?.geminiApiKey) ||
    pickRandomKey(effSettings?.openAiKeys) ||
    /localhost|127\.0\.0\.1/i.test(effSettings?.openAiBaseUrl || '')
  );

  if (onProgress) onProgress({ percent: 5, stage: 'translate' });
  if (effSettings?.ollamaEnabled) {
    await ensureOllamaRunning(effSettings?.ollamaUrl || 'http://localhost:11434').catch(() => {});
  }

  if (hasAnyKey) {
    try {
      const out = await translateAndClassifyWithLlm({
        items: cues,
        targetLang,
        settings: effSettings,
        onProgress,
        progressStart: 8,
        progressEnd: 98,
      });
      if (onProgress) onProgress({ percent: 100, stage: 'done' });
      return { cues: out, mode: effSettings?.ollamaEnabled ? 'ollama' : (effSettings.provider || 'ai') };
    } catch {
      if (effSettings?.ollamaEnabled && (pickRandomKey(effSettings?.geminiKeys || effSettings?.geminiApiKey) || pickRandomKey(effSettings?.openAiKeys))) {
        try {
          const out = await translateAndClassifyWithLlm({
            items: cues,
            targetLang,
            settings: { ...effSettings, ollamaEnabled: false },
            onProgress,
            progressStart: 8,
            progressEnd: 98,
          });
          if (onProgress) onProgress({ percent: 100, stage: 'done' });
          return { cues: out, mode: effSettings.provider || 'ai' };
        } catch {}
      }
    }
  }

  const out = [];
  const total = Math.max(1, cues.length);
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    const translated = await freeGoogleTranslate(c.text, targetLang);
    out.push({ ...c, text: translated });
    if (onProgress) {
      onProgress({ percent: Math.min(99, Math.round(10 + ((i + 1) / total) * 88)), stage: 'translate' });
    }
  }
  if (onProgress) onProgress({ percent: 100, stage: 'done' });
  return { cues: out, mode: 'free' };
}

function extractAudioMp3(videoPath, outMp3Path) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(outMp3Path), { recursive: true });
    const proc = spawn(
      ffmpegPath,
      ['-y', '-i', videoPath, '-vn', '-ar', '16000', '-ac', '1', '-b:a', '48k', outMp3Path],
      { windowsHide: true }
    );
    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(outMp3Path)) resolve(outMp3Path);
      else reject(new Error(`Audio extraction failed: ${stderr.slice(-300)}`));
    });
  });
}

function callLocalWhisper({ mp3Path, onProgress }) {
  return new Promise((resolve, reject) => {
    const rootDir = path.join(__dirname, '..');
    const py = resolvePython('whisper', rootDir);
    const pyCode = [
      'import json, os, sys',
      'from faster_whisper import WhisperModel',
      'mp3 = sys.argv[1]',
      'threads = min(8, os.cpu_count() or 4)',
      'try:',
      '    model = WhisperModel("base", device="cpu", compute_type="int8", cpu_threads=threads, local_files_only=True)',
      'except Exception:',
      '    model = WhisperModel("base", device="cpu", compute_type="int8", cpu_threads=threads)',
      'segments, info = model.transcribe(mp3, beam_size=1, vad_filter=True)',
      'dur = max(1.0, float(getattr(info, "duration", 1.0) or 1.0))',
      'out = []',
      'for s in segments:',
      '    txt = s.text.strip()',
      '    if txt:',
      '        out.append({"start": float(s.start), "end": float(s.end), "text": txt})',
      '        pct = min(99, int((float(s.end) / dur) * 100))',
      '        print(f"PROGRESS:{pct}", flush=True)',
      'print(json.dumps(out, ensure_ascii=False), flush=True)',
    ].join('\n');

    const proc = spawn(py.exe, ['-c', pyCode, mp3Path], {
      env: { ...py.env, HF_HUB_OFFLINE: '1' },
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => {
      const chunk = d.toString();
      stdout += chunk;
      if (onProgress) {
        const matches = chunk.match(/PROGRESS:(\d+)/g);
        if (matches && matches.length) {
          const last = parseInt(matches[matches.length - 1].split(':')[1], 10);
          if (!Number.isNaN(last)) onProgress(last);
        }
      }
    });
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Local Whisper failed (${code}): ${stderr.slice(-300)}`));
        return;
      }
      try {
        const lines = stdout.trim().split(/\r?\n/).filter((l) => l && !l.startsWith('PROGRESS:'));
        const lastJson = lines[lines.length - 1] || '[]';
        const segs = JSON.parse(lastJson);
        resolve(Array.isArray(segs) ? segs : []);
      } catch (err) {
        reject(new Error(`Local Whisper parse error: ${err.message}`));
      }
    });
  });
}

async function formatSegmentsToSrt({ segs, targetLang, effSettings, onProgress }) {
  const cleanSegs = (segs || [])
    .map((s) => ({ start: s.start, end: Math.max(s.start + 0.4, s.end), text: String(s.text || '').trim() }))
    .filter((s) => s.text.length > 0);
  if (!cleanSegs.length) return '';

  const classified = await translateAndClassifyWithLlm({
    items: cleanSegs,
    targetLang,
    settings: effSettings,
    onProgress,
    progressStart: 58,
    progressEnd: 98,
  });

  const lines = classified.map((seg, i) => {
    const tag = ROLE_TO_TAG[seg.role] || '(ប្រុស)';
    return `${i + 1}\n${fmtSrtTs(seg.start)} --> ${fmtSrtTs(seg.end)}\n${tag} ${seg.text}`;
  });
  return lines.join('\n\n') + '\n';
}

async function autoTranscribeVideo({ videoPath, tempDir, settings = {}, apiKey = '', targetLang = 'km', onProgress = null }) {
  const effSettings = apiKey && !settings.geminiKeys && !settings.openAiKeys
    ? { ...settings, geminiKeys: apiKey }
    : settings;
  const gKey = pickRandomKey(effSettings?.geminiKeys || effSettings?.geminiApiKey);
  const oKey = pickRandomKey(effSettings?.openAiKeys);
  const isGroq = (oKey && (/groq\.com/i.test(effSettings?.openAiBaseUrl || '') || oKey.startsWith('gsk_'))) || gKey.startsWith('gsk_');
  const activeKey = effSettings?.provider === 'openai' ? (oKey || gKey) : (gKey || oKey);
  const useOfflineFirst = Boolean(effSettings?.ollamaEnabled);

  const mp3Path = path.join(tempDir, `transcribe_${Date.now()}.mp3`);
  try {
    if (onProgress) onProgress({ percent: 5, stage: 'audio' });
    await extractAudioMp3(videoPath, mp3Path);
    if (onProgress) onProgress({ percent: 12, stage: 'transcribe' });

    if (useOfflineFirst || !activeKey) {
      if (useOfflineFirst) {
        await ensureOllamaRunning(effSettings?.ollamaUrl || 'http://localhost:11434').catch(() => {});
      }
      const localSegs = await callLocalWhisper({
        mp3Path,
        onProgress: (wpct) => {
          if (onProgress) onProgress({ percent: Math.min(55, Math.round(12 + (wpct / 100) * 43)), stage: 'transcribe' });
        },
      });
      if (onProgress) onProgress({ percent: 58, stage: 'translate' });
      const res = await formatSegmentsToSrt({ segs: localSegs, targetLang, effSettings, onProgress });
      if (onProgress) onProgress({ percent: 100, stage: 'done' });
      return res;
    }

    try {
      if (isGroq || activeKey.startsWith('gsk_')) {
        if (onProgress) onProgress({ percent: 30, stage: 'transcribe' });
        const whisperRes = await callGroqWhisper({ apiKey: activeKey, mp3Path });
        let segs = Array.isArray(whisperRes?.segments) ? whisperRes.segments : [];
        if (!segs.length && whisperRes?.text) {
          segs = [{ start: 0, end: 5, text: whisperRes.text }];
        }
        if (onProgress) onProgress({ percent: 58, stage: 'translate' });
        const res = await formatSegmentsToSrt({ segs, targetLang, effSettings, onProgress });
        if (onProgress) onProgress({ percent: 100, stage: 'done' });
        return res;
      }

      if (onProgress) onProgress({ percent: 25, stage: 'transcribe' });
      const gemKey = gKey || activeKey;
      const langHint =
        targetLang === 'km'
          ? 'Watch the video visuals (faces, lip movements, on-screen subtitles) AND listen to the audio carefully. Translate all spoken dialogue into natural spoken Khmer (Cambodian) matching drama tone, and prefix EVERY line with the exact speaker role tag: [ប្រុស], [ស្រី], [ក្មេងប្រុស], [ក្មេងស្រី], [ប្រុសចាស់], [ស្រីចាស់], [តួរងប្រុស], or [តួរងស្រី].'
          : targetLang === 'zh'
            ? 'Watch the video visuals AND listen to the audio. Transcribe or translate all spoken dialogue accurately into Simplified Chinese with speaker tags.'
            : 'Watch the video visuals AND listen to the audio. Transcribe/translate all spoken dialogue accurately into English and prefix each line with (Male) or (Female).';
      const sysPrompt = 'You are an expert multimodal drama subtitle & dubbing director. Output ONLY valid raw SRT subtitle format.';
      const userPrompt =
        `Analyze both the video frames and audio track, and output valid SRT subtitles with accurate HH:MM:SS,mmm --> HH:MM:SS,mmm timestamps.\n` +
        `${langHint}\nOutput ONLY raw SRT content without markdown code fences.`;

      let videoFileUri = null;
      let uploadedFileName = '';
      const proxyMp4 = path.join(tempDir, `vision_${Date.now()}.mp4`);
      try {
        await compressProxyVideoForVision(videoPath, proxyMp4);
        if (onProgress) onProgress({ percent: 42, stage: 'transcribe' });
        const up = await uploadGeminiVideoFile(gemKey, proxyMp4);
        videoFileUri = up.fileUri;
        uploadedFileName = up.fileName;
      } catch {
        // Fallback to audio-only if video proxy/upload fails
      } finally {
        try { fs.rmSync(proxyMp4, { force: true }); } catch {}
      }

      if (onProgress) onProgress({ percent: 60, stage: 'transcribe' });
      const audioBase64 = videoFileUri ? null : fs.readFileSync(mp3Path).toString('base64');
      const raw = await callGemini({
        apiKey: gemKey,
        model: effSettings?.geminiModel || 'auto',
        systemPrompt: sysPrompt,
        userPrompt,
        audioBase64,
        videoFileUri,
      });
      if (uploadedFileName) {
        fetch(`https://generativelanguage.googleapis.com/v1beta/${uploadedFileName}?key=${encodeURIComponent(gemKey)}`, { method: 'DELETE' }).catch(() => {});
      }
      if (onProgress) onProgress({ percent: 100, stage: 'done' });
      return stripCodeFences(raw);
    } catch (cloudErr) {
      // If offline / DNS error (e.g. ENOTFOUND api.groq.com), automatically fall back to local Whisper!
      if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|network|timeout/i.test(cloudErr?.message || '')) {
        const localSegs = await callLocalWhisper({
          mp3Path,
          onProgress: (wpct) => {
            if (onProgress) onProgress({ percent: Math.min(55, Math.round(12 + (wpct / 100) * 43)), stage: 'transcribe' });
          },
        });
        if (onProgress) onProgress({ percent: 58, stage: 'translate' });
        const res = await formatSegmentsToSrt({ segs: localSegs, targetLang, effSettings, onProgress });
        if (onProgress) onProgress({ percent: 100, stage: 'done' });
        return res;
      }
      throw cloudErr;
    }
  } finally {
    try {
      fs.rmSync(mp3Path, { force: true });
    } catch {}
  }
}

function maskKey(k) {
  const s = String(k || '').trim();
  if (s.length <= 10) return '****';
  return `${s.slice(0, 5)}***${s.slice(-4)}`;
}

async function pingEndpoint(url, headers = {}) {
  const t0 = Date.now();
  try {
    await httpsRequestJson(url, { method: 'GET', headers, timeoutMs: 12000 });
    return { ok: true, latencyMs: Date.now() - t0 };
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - t0, error: err.message };
  }
}

async function checkAiPool(settings = {}, { runLiveTest = false } = {}) {
  const nodes = [
    { id: 'engine_ffmpeg', label: 'FFmpeg Export', kind: 'Local', ok: true, statusText: 'Ready', latencyMs: 1 },
    { id: 'engine_tts', label: 'Edge-TTS', kind: 'Voice', ok: true, statusText: 'Ready', latencyMs: 1 },
    { id: 'engine_demucs', label: 'Demucs BGM', kind: 'Audio', ok: true, statusText: 'Ready', latencyMs: 1 },
  ];

  const gKeys = String(settings.geminiKeys || settings.geminiApiKey || '')
    .split(/\r?\n/)
    .map((k) => k.trim())
    .filter(Boolean);
  const oKeys = String(settings.openAiKeys || '')
    .split(/\r?\n/)
    .map((k) => k.trim())
    .filter(Boolean);

  for (let i = 0; i < gKeys.length; i++) {
    const k = gKeys[i];
    const isGroq = k.startsWith('gsk_');
    let res = { ok: true, latencyMs: 0 };
    if (runLiveTest) {
      res = isGroq
        ? await pingEndpoint('https://api.groq.com/openai/v1/models', { Authorization: `Bearer ${k}` })
        : await pingEndpoint(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(k)}`);
    }
    nodes.push({
      id: `g_${i}`,
      label: `${isGroq ? 'Groq' : 'Gemini'} ${maskKey(k)}`,
      kind: isGroq ? 'GROQ' : 'GEMINI',
      ok: res.ok,
      statusText: res.ok ? (runLiveTest ? `${res.latencyMs}ms` : 'Ready') : 'Error',
      latencyMs: res.latencyMs,
      error: res.error || '',
    });
  }

  const base = String(settings.openAiBaseUrl || 'https://api.groq.com/openai/v1').replace(/\/+$/, '');
  for (let i = 0; i < oKeys.length; i++) {
    const k = oKeys[i];
    const isGroq = k.startsWith('gsk_') || /groq\.com/i.test(base);
    let res = { ok: true, latencyMs: 0 };
    if (runLiveTest) {
      res = await pingEndpoint(`${base}/models`, { Authorization: `Bearer ${k}` });
    }
    nodes.push({
      id: `o_${i}`,
      label: `${isGroq ? 'Groq' : 'API'} ${maskKey(k)}`,
      kind: isGroq ? 'GROQ' : 'OPENAI',
      ok: res.ok,
      statusText: res.ok ? (runLiveTest ? `${res.latencyMs}ms` : 'Ready') : 'Error',
      latencyMs: res.latencyMs,
      error: res.error || '',
    });
  }

  if (settings?.ollamaEnabled) {
    let res = { ok: true, latencyMs: 0, models: [] };
    if (runLiveTest) {
      res = await checkOllamaStatus(settings?.ollamaUrl || 'http://localhost:11434');
    }
    nodes.push({
      id: 'ollama_local',
      label: `Ollama (${settings?.ollamaModel || 'qwen2.5:3b'})`,
      kind: 'OLLAMA',
      ok: res.ok,
      statusText: res.ok ? (runLiveTest ? `${res.latencyMs}ms` : 'Offline Ready') : 'Offline Down',
      latencyMs: res.latencyMs,
      error: res.error || '',
    });
  }

  return nodes;
}

module.exports = {
  autoTranslateCues,
  autoTranscribeVideo,
  checkAiPool,
  checkOllamaStatus,
  ensureOllamaRunning,
  setupOllamaOneClick,
};

