const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const ffmpegPath = require('ffmpeg-static');
const { probeVideo } = require('../media');

function runFfmpegSpawn(args, onProgress, totalDurationSec = 0) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderr += text;
      if (stderr.length > 32000) stderr = stderr.slice(-16000);
      if (onProgress && totalDurationSec > 0) {
        const m = text.match(/time=(\d+):(\d+):([\d.]+)/);
        if (m) {
          const sec = parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseFloat(m[3]);
          const pct = Math.max(0, Math.min(99, Math.round((sec / totalDurationSec) * 100)));
          onProgress({ percent: pct, timeSec: sec });
        }
      }
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve(stderr);
      else reject(new Error(`FFmpeg failed (${code}): ${stderr.slice(-900)}`));
    });
  });
}

function hashFileKey(filePath) {
  return crypto.createHash('md5').update(String(filePath)).digest('hex').slice(0, 12);
}

async function getMediaInfo(filePath) {
  return await probeVideo(filePath);
}

/**
 * Extract audio from a video file into a local WAV so Separate Audio (Ctrl+Shift+S)
 * produces an independent, scrubbable audio file with instant waveform rendering.
 */
async function extractAudioToWav(videoPath, cacheDir) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const key = hashFileKey(videoPath);
  const base = path.basename(videoPath, path.extname(videoPath)).replace(/[^\w\-\u1780-\u17FF]+/g, '_').slice(0, 40);
  const outWav = path.join(cacheDir, `${base}_${key}.wav`);
  if (fs.existsSync(outWav) && fs.statSync(outWav).size > 1024) {
    return outWav;
  }
  await runFfmpegSpawn([
    '-y', '-i', videoPath,
    '-vn', '-acodec', 'pcm_s16le', '-ar', '44100', '-ac', '2',
    outWav,
  ]);
  return outWav;
}

/**
 * Compute normalized waveform peaks (0..1) directly via FFmpeg 8kHz mono s16le pipe.
 */
function computeWaveformPeaks(filePath, bucketCount = 320) {
  return new Promise((resolve) => {
    const proc = spawn(ffmpegPath, [
      '-v', 'error',
      '-i', filePath,
      '-vn', '-ac', '1', '-ar', '8000',
      '-f', 's16le', 'pipe:1',
    ], { windowsHide: true });

    const chunks = [];
    proc.stdout.on('data', (d) => chunks.push(d));
    proc.on('error', () => resolve([]));
    proc.on('close', (code) => {
      if (code !== 0 || !chunks.length) {
        resolve([]);
        return;
      }
      const buf = Buffer.concat(chunks);
      const totalSamples = Math.floor(buf.length / 2);
      if (totalSamples <= 0) {
        resolve([]);
        return;
      }
      const count = Math.max(32, Math.min(2000, bucketCount));
      const step = Math.max(1, Math.floor(totalSamples / count));
      const peaks = [];
      let globalMax = 1;
      for (let i = 0; i < count; i++) {
        const start = i * step;
        const end = Math.min(totalSamples, start + step);
        let maxAbs = 0;
        for (let s = start; s < end; s += Math.max(1, Math.floor((end - start) / 24))) {
          const val = Math.abs(buf.readInt16LE(s * 2));
          if (val > maxAbs) maxAbs = val;
        }
        if (maxAbs > globalMax) globalMax = maxAbs;
        peaks.push(maxAbs);
      }
      const norm = peaks.map((p) => Number((p / globalMax).toFixed(3)));
      resolve(norm);
    });
  });
}

/**
 * Generate lightweight filmstrip JPEG thumbnails for video clips in timeline.
 */
async function generateFilmstripThumbnails(videoPath, cacheDir, count = 10) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const key = hashFileKey(videoPath);
  const thumbDir = path.join(cacheDir, `thumbs_${key}`);
  fs.mkdirSync(thumbDir, { recursive: true });

  const existing = fs.readdirSync(thumbDir).filter((f) => f.endsWith('.jpg')).sort();
  if (existing.length >= Math.min(4, count)) {
    return existing.map((f) => path.join(thumbDir, f));
  }

  let duration = 10;
  try {
    const info = await probeVideo(videoPath);
    if (info && info.duration > 0) duration = info.duration;
  } catch {}

  const fpsVal = Math.max(0.1, count / Math.max(1, duration));
  const outPattern = path.join(thumbDir, 'frame_%03d.jpg');
  await runFfmpegSpawn([
    '-y', '-i', videoPath,
    '-vf', `fps=${fpsVal.toFixed(4)},scale=120:-1`,
    '-q:v', '6',
    '-frames:v', String(count),
    outPattern,
  ]).catch(() => {});

  return fs.readdirSync(thumbDir)
    .filter((f) => f.endsWith('.jpg'))
    .sort()
    .map((f) => path.join(thumbDir, f));
}

function buildAtempoChain(speed) {
  const s = Math.max(0.25, Math.min(4.0, Number(speed) || 1));
  if (Math.abs(s - 1) < 0.01) return [];
  const parts = [];
  let rem = s;
  while (rem > 2.0) {
    parts.push('atempo=2.0');
    rem /= 2.0;
  }
  while (rem < 0.5) {
    parts.push('atempo=0.5');
    rem /= 0.5;
  }
  parts.push(`atempo=${rem.toFixed(4)}`);
  return parts;
}

function escapeDrawtext(text) {
  return String(text || '')
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/\n/g, ' ');
}

function getFilterPresetExpr(preset) {
  switch (preset) {
    case 'warm': return 'colorbalance=rs=0.08:gs=0.02:bs=-0.06';
    case 'cool': return 'colorbalance=rs=-0.06:gs=0.0:bs=0.08';
    case 'vivid': return 'eq=saturation=1.35:contrast=1.08';
    case 'bw': return 'hue=s=0';
    case 'cinema': return 'eq=contrast=1.12:saturation=0.92,colorbalance=rs=0.04:bs=-0.04';
    default: return '';
  }
}

/**
 * Export full multi-track timeline (video clips, separated/independent audio clips,
 * transforms, speed, volume, fades, filters, and text overlays) via FFmpeg.
 */
async function exportTimelineProject(project, outputPath, onProgress) {
  const width = Number(project.width) || 1080;
  const height = Number(project.height) || 1920;
  const fps = Number(project.fps) || 30;
  const tracks = Array.isArray(project.tracks) ? project.tracks : [];
  const trackMap = new Map(tracks.map((t) => [t.id, t]));

  const clips = (Array.isArray(project.clips) ? project.clips : []).filter((c) => {
    if (c.disabled) return false;
    const t = trackMap.get(c.trackId);
    if (!t || t.hidden) return false;
    return true;
  });

  const videoClips = clips
    .filter((c) => c.type === 'video' || c.type === 'image')
    .sort((a, b) => a.start - b.start);

  const textClips = clips
    .filter((c) => c.type === 'text' && (c.text || '').trim())
    .sort((a, b) => a.start - b.start);

  const audioClips = clips
    .filter((c) => {
      const t = trackMap.get(c.trackId);
      if (t && t.muted) return false;
      if (c.muted) return false;
      if (c.type === 'audio') return true;
      if (c.type === 'video' && !c.audioDetached && c.hasAudio !== false) return true;
      return false;
    })
    .sort((a, b) => a.start - b.start);

  if (!videoClips.length && !audioClips.length) {
    throw new Error('Timeline ទទេ! សូមបន្ថែមវីដេអូ ឬសំឡេងជាមុនសិន។');
  }

  let totalDuration = 0;
  for (const c of clips) {
    const end = (Number(c.start) || 0) + (Number(c.duration) || 0);
    if (end > totalDuration) totalDuration = end;
  }
  totalDuration = Math.max(0.5, totalDuration);

  const args = ['-y'];
  const inputIndexByClip = new Map();
  let nextInputIdx = 0;

  // Deduplicate file inputs per clip (each clip gets its own input for clean seek/trim)
  for (const c of [...videoClips, ...audioClips]) {
    if (inputIndexByClip.has(c.id)) continue;
    if (!c.filePath || !fs.existsSync(c.filePath)) continue;
    if (c.type === 'image') {
      args.push('-loop', '1', '-t', String((Number(c.duration) || 3).toFixed(3)), '-i', c.filePath);
    } else {
      args.push('-i', c.filePath);
    }
    inputIndexByClip.set(c.id, nextInputIdx++);
  }

  const filterParts = [];
  // Base black canvas for full timeline duration
  filterParts.push(`color=c=black:s=${width}x${height}:r=${fps}:d=${totalDuration.toFixed(3)}[base0]`);
  let prevVLabel = 'base0';
  let stepIdx = 0;

  for (const c of videoClips) {
    const idx = inputIndexByClip.get(c.id);
    if (idx === undefined) continue;
    const trimStart = Math.max(0, Number(c.trimStart) || 0);
    const speed = Math.max(0.25, Math.min(4.0, Number(c.speed) || 1));
    const dur = Math.max(0.1, Number(c.duration) || 1);
    const srcDur = dur * speed;
    const start = Math.max(0, Number(c.start) || 0);
    const end = start + dur;

    const vChain = [];
    if (c.type !== 'image') {
      vChain.push(`trim=start=${trimStart.toFixed(3)}:duration=${srcDur.toFixed(3)}`);
      vChain.push(`setpts=(PTS-STARTPTS)/${speed.toFixed(4)}`);
    } else {
      vChain.push(`trim=duration=${dur.toFixed(3)}`, 'setpts=PTS-STARTPTS');
    }

    const scalePct = Math.max(10, Math.min(400, Number(c.scale) || 100)) / 100;
    const targetW = Math.max(2, Math.round((width * scalePct) / 2) * 2);
    const targetH = Math.max(2, Math.round((height * scalePct) / 2) * 2);
    vChain.push(`scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease`);
    if (c.flipH) vChain.push('hflip');

    const rotDeg = Number(c.rotation) || 0;
    if (Math.abs(rotDeg) > 0.1) {
      const rad = (rotDeg * Math.PI) / 180;
      vChain.push(`rotate=${rad.toFixed(5)}:ow=rotw(${rad.toFixed(5)}):oh=roth(${rad.toFixed(5)}):c=none`);
    }

    // Color adjustments
    const b = ((Number(c.brightness) || 0) / 100).toFixed(3);
    const ct = (1 + (Number(c.contrast) || 0) / 100).toFixed(3);
    const sat = (1 + (Number(c.saturation) || 0) / 100).toFixed(3);
    if (b !== '0.000' || ct !== '1.000' || sat !== '1.000') {
      vChain.push(`eq=brightness=${b}:contrast=${ct}:saturation=${sat}`);
    }
    const presetExpr = getFilterPresetExpr(c.filterPreset);
    if (presetExpr) vChain.push(presetExpr);

    // Shift PTS to timeline start so overlay matches timeline position
    vChain.push(`setpts=PTS+${start.toFixed(3)}/TB`);

    const clipVLabel = `vc_${stepIdx}`;
    filterParts.push(`[${idx}:v]${vChain.join(',')}[${clipVLabel}]`);

    const offX = Number(c.posX) || 0;
    const offY = Number(c.posY) || 0;
    const nextVLabel = `base_${++stepIdx}`;
    filterParts.push(
      `[${prevVLabel}][${clipVLabel}]overlay=x=(W-w)/2+${offX}:y=(H-h)/2+${offY}:enable='between(t,${start.toFixed(3)},${end.toFixed(3)})'[${nextVLabel}]`
    );
    prevVLabel = nextVLabel;
  }

  // Burn in text/subtitle clips
  for (const tc of textClips) {
    const start = Math.max(0, Number(tc.start) || 0);
    const end = start + Math.max(0.1, Number(tc.duration) || 1);
    const fontSize = Math.max(16, Math.min(140, Number(tc.fontSize) || 44));
    const fontColor = (tc.color || '#ffffff').replace('#', '0x');
    const yPct = Math.max(5, Math.min(95, Number(tc.posY) || 80));
    const nextVLabel = `txt_${++stepIdx}`;
    const txtEsc = escapeDrawtext(tc.text);
    filterParts.push(
      `[${prevVLabel}]drawtext=text='${txtEsc}':fontsize=${fontSize}:fontcolor=${fontColor}:borderw=3:bordercolor=black:x=(w-text_w)/2:y=(h*${(yPct / 100).toFixed(3)})-text_h/2:enable='between(t,${start.toFixed(3)},${end.toFixed(3)})'[${nextVLabel}]`
    );
    prevVLabel = nextVLabel;
  }

  filterParts.push(`[${prevVLabel}]format=yuv420p[vout]`);

  // Audio mixing graph
  const audioOutLabels = [];
  let aIdx = 0;
  for (const ac of audioClips) {
    const idx = inputIndexByClip.get(ac.id);
    if (idx === undefined) continue;
    const trimStart = Math.max(0, Number(ac.trimStart) || 0);
    const speed = Math.max(0.25, Math.min(4.0, Number(ac.speed) || 1));
    const dur = Math.max(0.05, Number(ac.duration) || 1);
    const srcDur = dur * speed;
    const startMs = Math.max(0, Math.round((Number(ac.start) || 0) * 1000));
    const vol = Math.max(0, Math.min(2.5, (Number(ac.volume ?? 100)) / 100));

    const aChain = [
      `atrim=start=${trimStart.toFixed(3)}:duration=${srcDur.toFixed(3)}`,
      'asetpts=PTS-STARTPTS',
      ...buildAtempoChain(speed),
      `volume=${vol.toFixed(3)}`,
    ];
    const fadeIn = Math.max(0, Number(ac.fadeIn) || 0);
    const fadeOut = Math.max(0, Number(ac.fadeOut) || 0);
    if (fadeIn > 0.02) aChain.push(`afade=t=in:st=0:d=${Math.min(dur / 2, fadeIn).toFixed(3)}`);
    if (fadeOut > 0.02) aChain.push(`afade=t=out:st=${Math.max(0, dur - fadeOut).toFixed(3)}:d=${Math.min(dur / 2, fadeOut).toFixed(3)}`);
    aChain.push(`adelay=${startMs}|${startMs}`);
    aChain.push('aresample=async=1');

    const label = `ac_${aIdx++}`;
    filterParts.push(`[${idx}:a]${aChain.join(',')}[${label}]`);
    audioOutLabels.push(`[${label}]`);
  }

  if (audioOutLabels.length > 0) {
    filterParts.push(`${audioOutLabels.join('')}amix=inputs=${audioOutLabels.length}:duration=longest:normalize=0[aout]`);
  } else {
    filterParts.push(`anullsrc=channel_layout=stereo:sample_rate=44100:d=${totalDuration.toFixed(3)}[aout]`);
  }

  args.push(
    '-filter_complex', filterParts.join(';'),
    '-map', '[vout]',
    '-map', '[aout]',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '18',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-movflags', '+faststart',
    '-t', totalDuration.toFixed(3),
    outputPath
  );

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  await runFfmpegSpawn(args, onProgress, totalDuration);
  if (onProgress) onProgress({ percent: 100, timeSec: totalDuration });
  return outputPath;
}

module.exports = {
  getMediaInfo,
  extractAudioToWav,
  computeWaveformPeaks,
  generateFilmstripThumbnails,
  exportTimelineProject,
};
