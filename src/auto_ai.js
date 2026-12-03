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
      req.write(typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.end();
  });
}

async function freeGoogleTranslate(text, targetLang = 'km') {
  const clean = String(text || '').trim();
  if (!clean) return clean;
  const tl = targetLang === 'en' ? 'en' : 'km';
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${tl}&dt=t&q=${encodeURIComponent(clean)}`;
  const data = await httpsRequestJson(url, { timeoutMs: 20000 });
  if (!Array.isArray(data) || !Array.isArray(data[0])) return clean;
  return data[0].map((c) => (Array.isArray(c) && c[0] ? c[0] : '')).join('').trim() || clean;
}

async function callGemini({ apiKey, systemPrompt, userPrompt, audioBase64 = null }) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('MISSING_API_KEY');
  const models = ['gemini-2.5-flash', 'gemini-2.0-flash'];
  let lastErr = null;
  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`;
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

async function autoTranslateCues({ cues = [], targetLang = 'km', apiKey = '' }) {
  const langName = targetLang === 'en' ? 'English' : 'Khmer (Cambodian)';
  const key = String(apiKey || '').trim();

  if (!key) {
    const out = [];
    for (const c of cues) {
      const translated = await freeGoogleTranslate(c.text, targetLang === 'en' ? 'en' : 'km');
      out.push({ ...c, text: translated });
    }
    return { cues: out, mode: 'free' };
  }

  const batchSize = 25;
  const out = [];
  for (let i = 0; i < cues.length; i += batchSize) {
    const batch = cues.slice(i, i + batchSize);
    const payload = batch.map((c, idx) => ({ idx, text: c.text }));
    const sysPrompt =
      `You are a professional video dubbing translator. Translate each item's 'text' into natural, ` +
      `spoken ${langName} suitable for voiceover dubbing. Keep it concise to match video timing. ` +
      `Return ONLY a valid JSON array of objects with keys "idx" and "text".`;
    const raw = await callGemini({
      apiKey: key,
      systemPrompt: sysPrompt,
      userPrompt: JSON.stringify(payload),
    });
    const parsed = JSON.parse(stripCodeFences(raw));
    const map = new Map(parsed.map((item) => [item.idx, item.text]));
    batch.forEach((c, idx) => {
      out.push({ ...c, text: map.get(idx) || c.text });
    });
  }
  return { cues: out, mode: 'gemini' };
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

async function autoTranscribeVideo({ videoPath, tempDir, apiKey, targetLang = 'km' }) {
  const key = String(apiKey || '').trim();
  if (!key) {
    throw new Error('MISSING_API_KEY');
  }
  const mp3Path = path.join(tempDir, `transcribe_${Date.now()}.mp3`);
  try {
    await extractAudioMp3(videoPath, mp3Path);
    const audioBase64 = fs.readFileSync(mp3Path).toString('base64');
    const langHint =
      targetLang === 'km'
        ? 'Translate all spoken dialogue directly into natural spoken Khmer (Cambodian) and include speaker gender tag like (ប្រុស) or (ស្រី) at the start of each line if clear.'
        : 'Transcribe all spoken dialogue accurately into English and include speaker gender tag like (Male) or (Female) at the start of each line if clear.';
    const sysPrompt = 'You are an expert video subtitle & dubbing transcriber. Output ONLY valid raw SRT subtitle format.';
    const userPrompt =
      `Listen to this audio and output valid SRT subtitles with accurate HH:MM:SS,mmm --> HH:MM:SS,mmm timestamps.\n` +
      `${langHint}\nOutput ONLY raw SRT content without markdown code fences.`;
    const raw = await callGemini({
      apiKey: key,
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

module.exports = {
  autoTranslateCues,
  autoTranscribeVideo,
};
