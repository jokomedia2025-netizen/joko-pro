const VOICE_MALE = 'km-KH-PisethNeural';
const VOICE_FEMALE = 'km-KH-SreymomNeural';

const LANG_VOICES = {
  km: { male: VOICE_MALE, female: VOICE_FEMALE },
  zh: { male: 'zh-CN-YunxiNeural', female: 'zh-CN-XiaoxiaoNeural' },
  en: { male: 'en-US-AndrewNeural', female: 'en-US-JennyNeural' },
};

function buildCustomProfileMap(customVoices = []) {
  const map = {};
  (Array.isArray(customVoices) ? customVoices : []).forEach((cv) => {
    if (!cv || !cv.id) return;
    const p = Number(cv.pitch) || 0;
    map[cv.id] = {
      role: cv.id,
      gender: cv.gender === 'female' ? 'female' : 'male',
      voice: cv.gender === 'female' ? VOICE_FEMALE : VOICE_MALE,
      pitch: `${p >= 0 ? '+' : ''}${p}Hz`,
      rateOffset: 0,
      formantFactor: 1.0,
      lowpassHz: 0,
    };
  });
  return map;
}

function getVoiceForRole(role, ttsLang = 'km', customVoices = []) {
  const cmap = buildCustomProfileMap(customVoices);
  const profile = cmap[role] || ROLE_PROFILES[role] || ROLE_PROFILES.male;
  const pack = LANG_VOICES[ttsLang] || LANG_VOICES.km;
  return profile.gender === 'female' ? pack.female : pack.male;
}

const ROLE_PROFILES = {
  male: {
    role: 'male',
    gender: 'male',
    voice: VOICE_MALE,
    pitch: '+0Hz',
    rateOffset: 0,
    formantFactor: 1.0,
    lowpassHz: 0,
  },
  female: {
    role: 'female',
    gender: 'female',
    voice: VOICE_FEMALE,
    pitch: '+0Hz',
    rateOffset: 0,
    formantFactor: 1.0,
    lowpassHz: 0,
  },
  boy: {
    role: 'boy',
    gender: 'male',
    voice: VOICE_MALE,
    pitch: '+38Hz',
    rateOffset: 4,
    formantFactor: 1.0,
    lowpassHz: 0,
  },
  girl: {
    role: 'girl',
    gender: 'female',
    voice: VOICE_FEMALE,
    pitch: '+34Hz',
    rateOffset: 4,
    formantFactor: 1.0,
    lowpassHz: 0,
  },
  old_man: {
    role: 'old_man',
    gender: 'male',
    voice: VOICE_MALE,
    pitch: '-22Hz',
    rateOffset: -6,
    formantFactor: 1.0,
    lowpassHz: 4000,
  },
  old_woman: {
    role: 'old_woman',
    gender: 'female',
    voice: VOICE_FEMALE,
    pitch: '-22Hz',
    rateOffset: -6,
    formantFactor: 1.0,
    lowpassHz: 4200,
  },
  sub_male: {
    role: 'sub_male',
    gender: 'male',
    voice: VOICE_MALE,
    pitch: '-10Hz',
    rateOffset: 2,
    formantFactor: 1.0,
    lowpassHz: 0,
  },
  sub_female: {
    role: 'sub_female',
    gender: 'female',
    voice: VOICE_FEMALE,
    pitch: '-12Hz',
    rateOffset: 2,
    formantFactor: 1.0,
    lowpassHz: 0,
  },
};

const ROLE_TAG_PATTERNS = [
  { role: 'boy', words: ['ក្មេងប្រុស', 'boy', 'kid_male'] },
  { role: 'girl', words: ['ក្មេងស្រី', 'girl', 'kid_female'] },
  { role: 'old_man', words: ['ប្រុសចាស់', 'បុរសចំណាស់', 'តាចាស់', 'old_man', 'old man'] },
  { role: 'old_woman', words: ['ស្រីចាស់', 'ស្ត្រីចំណាស់', 'យាយចាស់', 'old_woman', 'old woman'] },
  { role: 'sub_male', words: ['តួរងប្រុស', 'sub_male', 'supporting_male'] },
  { role: 'sub_female', words: ['តួរងស្រី', 'sub_female', 'supporting_female'] },
  { role: 'female', words: ['តួឯកស្រី', 'ស្រី', 'female'] },
  { role: 'male', words: ['តួឯកប្រុស', 'ប្រុស', 'male'] },
];

const ALL_ROLE_WORDS = ROLE_TAG_PATTERNS.flatMap((p) => p.words)
  .sort((a, b) => b.length - a.length)
  .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');

const ROLE_MATCHERS = ROLE_TAG_PATTERNS.map(({ role, words }) => {
  const alt = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return {
    role,
    re: new RegExp(`(?:^|\\s)(?:\\(\\s*(?:${alt})\\s*\\)|\\[\\s*(?:${alt})\\s*\\]|(?:${alt})\\s*:)\\s*`, 'i'),
  };
});

const STRIP_ROLE_RE = new RegExp(
  `(?:\\(\\s*(?:${ALL_ROLE_WORDS})\\s*\\)|\\[\\s*(?:${ALL_ROLE_WORDS})\\s*\\]|(?:^|\\s)(?:${ALL_ROLE_WORDS})\\s*:)\\s*`,
  'gi'
);

function detectRole(text) {
  for (const matcher of ROLE_MATCHERS) {
    if (matcher.re.test(text)) {
      return matcher.role;
    }
  }
  return 'male';
}

function normalizeFullwidth(str) {
  return str
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/［/g, '[')
    .replace(/］/g, ']')
    .replace(/：/g, ':')
    .replace(/\u200B/g, '');
}

function stripCitations(str) {
  return str
    .replace(/\[cite:[^\]]*\]/gi, '')
    .replace(/\[\d+(?:\s*,\s*\d+)*\]/g, '')
    .replace(/【[^】]*】/g, '');
}

function parseTimestampMs(raw) {
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':');
  if (parts.length === 3) {
    const h = parseInt(parts[0], 10) || 0;
    const m = parseInt(parts[1], 10) || 0;
    const s = parseFloat(parts[2]) || 0;
    return Math.round((h * 3600 + m * 60 + s) * 1000);
  }
  if (parts.length === 2) {
    const m = parseInt(parts[0], 10) || 0;
    const s = parseFloat(parts[1]) || 0;
    return Math.round((m * 60 + s) * 1000);
  }
  return NaN;
}

function parseSrt(rawInput, options = {}) {
  if (!rawInput || typeof rawInput !== 'string') return [];
  const keepCjk = Boolean(options.keepCjk);

  let text = rawInput.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // Extract content from markdown code block if present
  const fenceMatch = text.match(/```(?:srt|subrip|text)?\s*\n([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    text = fenceMatch[1];
  } else {
    text = text.replace(/^```(?:srt|subrip|text)?\s*$/gim, '');
  }

  text = normalizeFullwidth(text);

  const blocks = text.split(/\n{2,}/);
  const cues = [];
  const tsRegex = /(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}|\d{1,2}:\d{2}[,.]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}|\d{1,2}:\d{2}[,.]\d{1,3})/;

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length < 2) continue;

    let tsLineIdx = -1;
    let tsMatch = null;
    for (let i = 0; i < Math.min(lines.length, 3); i++) {
      const m = lines[i].match(tsRegex);
      if (m) {
        tsLineIdx = i;
        tsMatch = m;
        break;
      }
    }
    if (tsLineIdx === -1 || !tsMatch) continue;

    const startMs = parseTimestampMs(tsMatch[1]);
    const endMs = parseTimestampMs(tsMatch[2]);
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) continue;

    const dialogueLines = lines.slice(tsLineIdx + 1);
    const joinedRaw = dialogueLines.join(' ');

    const cmap = buildCustomProfileMap(options.customVoices);
    const customMatch = joinedRaw.match(/^\s*\(\s*(custom_[a-z0-9]+)\s*\)/i);
    const role = (customMatch && cmap[customMatch[1]]) ? customMatch[1] : detectRole(joinedRaw);
    const profile = cmap[role] || ROLE_PROFILES[role] || ROLE_PROFILES.male;
    const gender = profile.gender;

    const cleanedLines = dialogueLines
      .map((line) => stripCitations(line).replace(/^\s*\(\s*custom_[a-z0-9]+\s*\)\s*/i, '').replace(STRIP_ROLE_RE, ' ').trim())
      .filter(Boolean);

    let spokenText = cleanedLines
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .replace(/[*_`~#♪♫🎵🎶]/g, ' ');
    if (!keepCjk) {
      spokenText = spokenText.replace(/[\u4E00-\u9FFF\u3400-\u4DBF\u3000-\u303F\uFF00-\uFFEF]/g, ' ');
    }
    spokenText = spokenText
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const safeText = typeof spokenText.toWellFormed === 'function'
      ? spokenText.toWellFormed().replace(/\uFFFD/g, '')
      : spokenText.replace(/[\uD800-\uDFFF]/g, '');

    // Must contain at least one pronounceable Khmer, Latin, digit, or (when keepCjk) CJK character
    const validRe = keepCjk ? /[\u1780-\u17FFA-Za-z0-9\u4E00-\u9FFF]/ : /[\u1780-\u17FFA-Za-z0-9]/;
    if (!safeText || !validRe.test(safeText)) continue;

    cues.push({
      index: cues.length + 1,
      startMs,
      endMs,
      role: profile.role,
      gender,
      voice: getVoiceForRole(profile.role, options.ttsLang || 'km', options.customVoices),
      profile,
      text: safeText,
    });
  }

  cues.sort((a, b) => a.startMs - b.startMs);
  cues.forEach((c, idx) => {
    c.index = idx + 1;
  });

  return cues;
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

function formatSrtTimestamp(ms) {
  const safe = Math.max(0, Math.round(Number(ms) || 0));
  const h = Math.floor(safe / 3600000);
  const m = Math.floor((safe % 3600000) / 60000);
  const s = Math.floor((safe % 60000) / 1000);
  const rem = safe % 1000;
  return (
    String(h).padStart(2, '0') + ':' +
    String(m).padStart(2, '0') + ':' +
    String(s).padStart(2, '0') + ',' +
    String(rem).padStart(3, '0')
  );
}

function serializeSrt(cues, { includeRoleTags = true } = {}) {
  return (cues || [])
    .map((cue, idx) => {
      const start = formatSrtTimestamp(cue.startMs);
      const end = formatSrtTimestamp(Math.max(cue.startMs + 200, cue.endMs));
      const tag = includeRoleTags ? `${ROLE_TO_TAG[cue.role] || '(ប្រុស)'} ` : '';
      return `${idx + 1}\n${start} --> ${end}\n${tag}${(cue.text || '').trim()}`;
    })
    .join('\n\n') + '\n';
}

module.exports = {
  VOICE_MALE,
  VOICE_FEMALE,
  ROLE_PROFILES,
  ROLE_TO_TAG,
  buildCustomProfileMap,
  getVoiceForRole,
  parseSrt,
  formatSrtTimestamp,
  serializeSrt,
};
