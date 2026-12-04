const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawn } = require('child_process');
const ffmpegPath = require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked');

function httpsRequestJson(url, { method = 'GET', headers = {}, body = null, timeoutMs = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers, timeout: timeoutMs }, (res) => {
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
  const data = await httpsRequestJson(url, { timeoutMs: 20000 });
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

async function callGemini({ apiKey, model = 'auto', systemPrompt, userPrompt, audioBase64 = null }) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('MISSING_API_KEY');
  const models = model && model !== 'auto' ? [model] : ['gemini-2.5-flash', 'gemini-2.0-flash'];
  let lastErr = null;
  for (const mdl of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${mdl}:generateContent?key=${encodeURIComponent(key)}`;
      const parts = [{ text: `${systemPrompt}\n\n${userPrompt}` }];
      if (audioBase64) {
        parts.push({ inline_data: { mime_type: 'audio/mp3', data: audioBase64 } });
      }
      const res = await httpsRequestJson(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: {
          contents: [{ parts }],
          generationConfig: { temperature: 0.25 },
        },
        timeoutMs: 120000,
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
  const m = s.match(/\[[\s\S]*\]/);
  return JSON.parse(m ? m[0] : s);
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

async function translateAndClassifyWithLlm({ items, targetLang, settings }) {
  const langName = targetLang === 'en' ? 'English' : targetLang === 'zh' ? 'Simplified Chinese' : 'Khmer (Cambodian)';
  const provider = settings?.provider || 'gemini';
  const gKey = pickRandomKey(settings?.geminiKeys || settings?.geminiApiKey);
  const oKey = pickRandomKey(settings?.openAiKeys || '');
  const useOpenAi = provider === 'openai' || (!gKey && oKey) || gKey.startsWith('gsk_');
  const activeKey = useOpenAi ? (oKey || gKey) : gKey;

  const batchSize = 25;
  const out = [];
  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    const payload = batch.map((c, idx) => ({ idx, text: c.text }));
    const sysPrompt =
      `You are a professional video dubbing translator & dialogue analyst. For each item:\n` +
      `1. Translate 'text' into natural, spoken ${langName} suitable for video dubbing.\n` +
      `2. Identify the most likely speaker 'role' from ONLY these 8 exact values:\n` +
      `   "male", "female", "boy", "girl", "old_man", "old_woman", "sub_male", "sub_female".\n` +
      `   Use dialogue context (e.g. calling mom/dad, elderly tone, main/supporting speaker). Default to "male" or "female" if unsure.\n` +
      `Return ONLY a valid JSON array of objects with keys "idx", "role", and "text".`;
    const raw = useOpenAi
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
    const parsed = extractJsonArray(raw);
    const map = new Map(parsed.map((item) => [item.idx, item]));
    batch.forEach((c, idx) => {
      const m = map.get(idx);
      const role = m && ROLE_TO_TAG[m.role] ? m.role : (c.role || 'male');
      out.push({ ...c, role, text: (m && m.text) || c.text });
    });
  }
  return out;
}

async function autoTranslateCues({ cues = [], targetLang = 'km', settings = {}, apiKey = '' }) {
  const effSettings = apiKey && !settings.geminiKeys && !settings.openAiKeys
    ? { ...settings, geminiKeys: apiKey }
    : settings;
  const hasAnyKey = Boolean(
    pickRandomKey(effSettings?.geminiKeys || effSettings?.geminiApiKey) ||
    pickRandomKey(effSettings?.openAiKeys) ||
    /localhost|127\.0\.0\.1/i.test(effSettings?.openAiBaseUrl || '')
  );

  if (hasAnyKey) {
    try {
      const out = await translateAndClassifyWithLlm({ items: cues, targetLang, settings: effSettings });
      return { cues: out, mode: effSettings.provider || 'ai' };
    } catch {
      // Fallback to free Google Translate if LLM model/quota fails
    }
  }

  const out = [];
  for (const c of cues) {
    const translated = await freeGoogleTranslate(c.text, targetLang);
    out.push({ ...c, text: translated });
  }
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

async function autoTranscribeVideo({ videoPath, tempDir, settings = {}, apiKey = '', targetLang = 'km' }) {
  const effSettings = apiKey && !settings.geminiKeys && !settings.openAiKeys
    ? { ...settings, geminiKeys: apiKey }
    : settings;
  const gKey = pickRandomKey(effSettings?.geminiKeys || effSettings?.geminiApiKey);
  const oKey = pickRandomKey(effSettings?.openAiKeys);
  const isGroq = (oKey && (/groq\.com/i.test(effSettings?.openAiBaseUrl || '') || oKey.startsWith('gsk_'))) || gKey.startsWith('gsk_');
  const activeKey = effSettings?.provider === 'openai' ? (oKey || gKey) : (gKey || oKey);
  if (!activeKey) {
    throw new Error('MISSING_API_KEY');
  }
  const mp3Path = path.join(tempDir, `transcribe_${Date.now()}.mp3`);
  try {
    await extractAudioMp3(videoPath, mp3Path);

    if (isGroq || activeKey.startsWith('gsk_')) {
      const whisperRes = await callGroqWhisper({ apiKey: activeKey, mp3Path });
      let segs = Array.isArray(whisperRes?.segments) ? whisperRes.segments : [];
      if (!segs.length && whisperRes?.text) {
        segs = [{ start: 0, end: 5, text: whisperRes.text }];
      }
      const cleanSegs = segs
        .map((s) => ({ start: s.start, end: Math.max(s.start + 0.4, s.end), text: String(s.text || '').trim() }))
        .filter((s) => s.text.length > 0);
      if (!cleanSegs.length) {
        return '';
      }

      let classified = cleanSegs;
      try {
        classified = await translateAndClassifyWithLlm({ items: cleanSegs, targetLang, settings: effSettings });
      } catch {
        const tl = targetLang === 'en' ? 'en' : targetLang === 'zh' ? 'zh' : 'km';
        classified = [];
        for (const s of cleanSegs) {
          classified.push({ ...s, role: 'male', text: await freeGoogleTranslate(s.text, tl) });
        }
      }

      const lines = classified.map((seg, i) => {
        const tag = ROLE_TO_TAG[seg.role] || '(ប្រុស)';
        return `${i + 1}\n${fmtSrtTs(seg.start)} --> ${fmtSrtTs(seg.end)}\n${tag} ${seg.text}`;
      });
      return lines.join('\n\n') + '\n';
    }

    const audioBase64 = fs.readFileSync(mp3Path).toString('base64');
    const langHint =
      targetLang === 'km'
        ? 'Translate all spoken dialogue directly into natural spoken Khmer (Cambodian) and include speaker gender tag like (ប្រុស) or (ស្រី) at the start of each line if clear.'
        : targetLang === 'zh'
          ? 'Transcribe or translate all spoken dialogue accurately into Simplified Chinese.'
          : 'Transcribe all spoken dialogue accurately into English and include speaker gender tag like (Male) or (Female) at the start of each line if clear.';
    const sysPrompt = 'You are an expert video subtitle & dubbing transcriber. Output ONLY valid raw SRT subtitle format.';
    const userPrompt =
      `Listen to this audio and output valid SRT subtitles with accurate HH:MM:SS,mmm --> HH:MM:SS,mmm timestamps.\n` +
      `${langHint}\nOutput ONLY raw SRT content without markdown code fences.`;
    const raw = await callGemini({
      apiKey: gKey || activeKey,
      model: effSettings?.geminiModel || 'auto',
      systemPrompt: sysPrompt,
      userPrompt,
      audioBase64,
    });
    return stripCodeFences(raw);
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

  return nodes;
}

module.exports = {
  autoTranslateCues,
  autoTranscribeVideo,
  checkAiPool,
};

