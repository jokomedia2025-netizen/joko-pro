const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const ffmpegPath = require('ffmpeg-static');
const ffprobePath = require('ffprobe-static').path;

const SAMPLE_RATE = 44100;
const CHANNELS = 2;
const BYTES_PER_SAMPLE = 2;
const BYTES_PER_FRAME = CHANNELS * BYTES_PER_SAMPLE; // 4

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 32000) stderr = stderr.slice(-16000);
    });
    proc.on('error', (err) => reject(err));
    proc.on('close', (code) => {
      if (code === 0) {
        resolve(stderr);
      } else {
        reject(new Error(`FFmpeg exited with code ${code}: ${stderr.slice(-800)}`));
      }
    });
  });
}

function probeVideo(filePath) {
  return new Promise((resolve, reject) => {
    execFile(
      ffprobePath,
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          reject(new Error(`FFprobe failed: ${err.message}`));
          return;
        }
        try {
          const data = JSON.parse(stdout || '{}');
          const streams = data.streams || [];
          const vStream = streams.find((s) => s.codec_type === 'video') || {};
          const aStream = streams.find((s) => s.codec_type === 'audio') || null;
          const durationSec = parseFloat(data.format?.duration || vStream.duration || 0) || 0;
          resolve({
            durationSec,
            width: parseInt(vStream.width, 10) || 0,
            height: parseInt(vStream.height, 10) || 0,
            videoCodec: vStream.codec_name || '',
            hasAudio: Boolean(aStream),
            audioCodec: aStream?.codec_name || '',
            sampleRate: parseInt(aStream?.sample_rate, 10) || 0,
            size: parseInt(data.format?.size, 10) || 0,
          });
        } catch (parseErr) {
          reject(parseErr);
        }
      }
    );
  });
}

async function extractAudioWav(videoPath, outWavPath) {
  await runFfmpeg([
    '-y',
    '-i', videoPath,
    '-vn',
    '-acodec', 'pcm_s16le',
    '-ar', String(SAMPLE_RATE),
    '-ac', String(CHANNELS),
    outWavPath,
  ]);
  return outWavPath;
}

function pcmDurationMs(pcmPath) {
  if (!fs.existsSync(pcmPath)) return 0;
  const size = fs.statSync(pcmPath).size;
  return (size / (SAMPLE_RATE * BYTES_PER_FRAME)) * 1000;
}

function buildCharacterFilter(profile) {
  if (!profile) return '';
  const parts = [];
  const factor = Number(profile.formantFactor) || 1.0;
  if (Math.abs(factor - 1.0) > 0.01) {
    const newRate = Math.round(SAMPLE_RATE * factor);
    const invTempo = Math.max(0.5, Math.min(2.0, 1.0 / factor));
    parts.push(`asetrate=${newRate}`, `aresample=${SAMPLE_RATE}`, `atempo=${invTempo.toFixed(4)}`);
  }
  const lowpassHz = Number(profile.lowpassHz) || 0;
  if (lowpassHz > 0) {
    parts.push(`lowpass=f=${Math.round(lowpassHz)}`);
  }
  return parts.join(',');
}

async function decodeAndTrimCueToPcm(inputAudioPath, outPcmPath, profile = null) {
  const charFilter = buildCharacterFilter(profile);
  const trimFilter =
    'silenceremove=start_periods=1:start_silence=0.02:start_threshold=-40dB:detection=peak,' +
    'areverse,' +
    'silenceremove=start_periods=1:start_silence=0.02:start_threshold=-40dB:detection=peak,' +
    'areverse';
  const filter = charFilter ? `${trimFilter},${charFilter}` : trimFilter;

  await runFfmpeg([
    '-y',
    '-i', inputAudioPath,
    '-af', filter,
    '-ar', String(SAMPLE_RATE),
    '-ac', String(CHANNELS),
    '-f', 's16le',
    outPcmPath,
  ]);

  let durMs = pcmDurationMs(outPcmPath);
  if (durMs < 80) {
    // Fallback without aggressive silence trimming for ultra-short interjections
    const fallbackArgs = ['-y', '-i', inputAudioPath];
    if (charFilter) {
      fallbackArgs.push('-af', charFilter);
    }
    fallbackArgs.push(
      '-ar', String(SAMPLE_RATE),
      '-ac', String(CHANNELS),
      '-f', 's16le',
      outPcmPath
    );
    await runFfmpeg(fallbackArgs);
    durMs = pcmDurationMs(outPcmPath);
  }
  return durMs;
}

async function applyAtempoToPcm(inPcmPath, outPcmPath, factor) {
  const clamped = Math.max(1.0, Math.min(1.32, factor));
  await runFfmpeg([
    '-y',
    '-f', 's16le',
    '-ar', String(SAMPLE_RATE),
    '-ac', String(CHANNELS),
    '-i', inPcmPath,
    '-af', `atempo=${clamped.toFixed(4)}`,
    '-ar', String(SAMPLE_RATE),
    '-ac', String(CHANNELS),
    '-f', 's16le',
    outPcmPath,
  ]);
  return pcmDurationMs(outPcmPath);
}

function createWavHeader(dataBytes) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(CHANNELS, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * BYTES_PER_FRAME, 28);
  header.writeUInt16LE(BYTES_PER_FRAME, 32);
  header.writeUInt16LE(BYTES_PER_SAMPLE * 8, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

function assembleMasterVoiceWav(placedCues, minDurationMs, outWavPath) {
  let maxEndMs = Math.max(minDurationMs, 500);
  for (const cue of placedCues) {
    const end = cue.actualStartMs + cue.durationMs;
    if (end > maxEndMs) maxEndMs = end;
  }

  const totalFrames = Math.ceil((maxEndMs / 1000) * SAMPLE_RATE) + 4410;
  const dataBytes = totalFrames * BYTES_PER_FRAME;
  const header = createWavHeader(dataBytes);

  const fd = fs.openSync(outWavPath, 'w');
  try {
    fs.writeSync(fd, header, 0, header.length, 0);

    // Zero-fill audio body in 1MB chunks
    const zeroChunk = Buffer.alloc(1024 * 1024);
    let written = 0;
    while (written < dataBytes) {
      const toWrite = Math.min(zeroChunk.length, dataBytes - written);
      fs.writeSync(fd, zeroChunk, 0, toWrite, 44 + written);
      written += toWrite;
    }

    // Write each non-overlapping cue at exact sample offset
    for (const cue of placedCues) {
      if (!cue.pcmPath || !fs.existsSync(cue.pcmPath)) continue;
      const pcm = fs.readFileSync(cue.pcmPath);
      if (pcm.length === 0) continue;
      const frameOffset = Math.max(0, Math.round((cue.actualStartMs / 1000) * SAMPLE_RATE));
      const byteOffset = frameOffset * BYTES_PER_FRAME;
      const avail = dataBytes - byteOffset;
      if (avail <= 0) continue;
      const writeLen = Math.min(pcm.length, avail);
      fs.writeSync(fd, pcm, 0, writeLen, 44 + byteOffset);
    }
  } finally {
    fs.closeSync(fd);
  }

  return outWavPath;
}

function escapeFfmpegFilterPath(filePath) {
  return String(filePath || '')
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'");
}

function hexToAssBgr(hex) {
  const clean = String(hex || '#ffffff').replace('#', '');
  if (clean.length !== 6) return 'FFFFFF';
  const r = clean.slice(0, 2);
  const g = clean.slice(2, 4);
  const b = clean.slice(4, 6);
  return `${b}${g}${r}`.toUpperCase();
}

function hasActiveVideoEdits(videoEditor, subtitleSrtPath) {
  if (!videoEditor) return Boolean(subtitleSrtPath);
  if (Math.abs(Number(videoEditor.brightness) || 0) > 0.5) return true;
  if (Math.abs((Number(videoEditor.contrast) || 100) - 100) > 0.5) return true;
  if (Math.abs((Number(videoEditor.saturation) || 100) - 100) > 0.5) return true;
  if ((Number(videoEditor.sharpen) || 0) > 0.05) return true;
  if ((Number(videoEditor.denoise) || 0) > 0.1) return true;
  if ((Number(videoEditor.scale) || 1.0) > 1.01) return true;
  if (videoEditor.flip || videoEditor.cropEdges) return true;
  if (videoEditor.blur && videoEditor.blur.enabled) return true;
  if (videoEditor.logo && videoEditor.logo.enabled && videoEditor.logo.path && fs.existsSync(videoEditor.logo.path)) return true;
  if (videoEditor.ads && videoEditor.ads.enabled && videoEditor.ads.path && fs.existsSync(videoEditor.ads.path)) return true;
  if (videoEditor.adsText && videoEditor.adsText.enabled && videoEditor.adsText.path && fs.existsSync(videoEditor.adsText.path)) return true;
  if (videoEditor.subtitle && videoEditor.subtitle.enabled && subtitleSrtPath && fs.existsSync(subtitleSrtPath)) return true;
  return false;
}

function buildVideoFilterGraph({ videoEditor, subtitleSrtPath, logoInputIndex, adsInputIndex, adsIsLooping, adsTextInputIndex, meta }) {
  const ed = videoEditor || {};
  const chain = [];

  if (ed.cropEdges) {
    chain.push('crop=iw*0.92:ih*0.92:iw*0.04:ih*0.04');
  }
  if (ed.flip) {
    chain.push('hflip');
  }
  const scale = Number(ed.scale) || 1.0;
  if (scale > 1.01) {
    const s = Math.min(1.6, Math.max(1.0, scale));
    chain.push(`scale=trunc(iw*${s.toFixed(3)}/2)*2:trunc(ih*${s.toFixed(3)}/2)*2:flags=lanczos`);
    chain.push(`crop=trunc(iw/${s.toFixed(3)}/2)*2:trunc(ih/${s.toFixed(3)}/2)*2`);
  }

  const b = Math.max(-0.5, Math.min(0.5, (Number(ed.brightness) || 0) / 100));
  const c = Math.max(0.5, Math.min(1.5, (Number(ed.contrast) || 100) / 100));
  const sat = Math.max(0.0, Math.min(2.0, (Number(ed.saturation) || 100) / 100));
  if (Math.abs(b) > 0.005 || Math.abs(c - 1.0) > 0.005 || Math.abs(sat - 1.0) > 0.005) {
    chain.push(`eq=brightness=${b.toFixed(3)}:contrast=${c.toFixed(3)}:saturation=${sat.toFixed(3)}`);
  }

  const sharpen = Number(ed.sharpen) || 0;
  if (sharpen > 0.05) {
    chain.push(`unsharp=5:5:${Math.min(3.0, sharpen).toFixed(2)}:5:5:0`);
  }

  const denoise = Number(ed.denoise) || 0;
  if (denoise > 0.1) {
    const d = Math.min(10, denoise);
    chain.push(`hqdn3d=${d.toFixed(1)}:${d.toFixed(1)}:${(d * 0.75).toFixed(1)}:${(d * 0.75).toFixed(1)}`);
  }

  const filterParts = [];
  let curLabel = '0:v:0';
  if (chain.length > 0) {
    filterParts.push(`[${curLabel}]${chain.join(',')}[vpre]`);
    curLabel = 'vpre';
  }

  if (ed.blur && ed.blur.enabled) {
    const boxes = Array.isArray(ed.blurBoxes) && ed.blurBoxes.length > 0 ? ed.blurBoxes : [ed.blur];
    boxes.forEach((box, idx) => {
      const bx = Math.max(0, Math.min(0.95, (Number(box.x) || 0) / 100));
      const by = Math.max(0, Math.min(0.95, (Number(box.y) || 0) / 100));
      const bw = Math.max(0.05, Math.min(1.0 - bx, (Number(box.w) || 50) / 100));
      const bh = Math.max(0.05, Math.min(1.0 - by, (Number(box.h) || 15) / 100));
      const strength = Math.max(2, Math.min(40, Math.round(Number(box.strength) || 16)));
      filterParts.push(
        `[${curLabel}]split[vbase_${idx}][vmask_${idx}];` +
        `[vmask_${idx}]crop=w=max(4\\,trunc(iw*${bw.toFixed(3)}/2)*2):h=max(4\\,trunc(ih*${bh.toFixed(3)}/2)*2):x=trunc(iw*${bx.toFixed(3)}):y=trunc(ih*${by.toFixed(3)}),boxblur=${strength}:1[vblurred_${idx}];` +
        `[vbase_${idx}][vblurred_${idx}]overlay=x=trunc(W*${bx.toFixed(3)}):y=trunc(H*${by.toFixed(3)})[vblur_out_${idx}]`
      );
      curLabel = `vblur_out_${idx}`;
    });
  }

  if (logoInputIndex !== null && ed.logo && ed.logo.enabled) {
    const vidW = (meta && meta.width) || 720;
    const sizePct = Math.max(5, Math.min(50, Number(ed.logo.size) || 16));
    const logoW = Math.max(24, Math.round((vidW * sizePct) / 100 / 2) * 2);
    const scaleExpr = ed.logo.mode === 'text' ? `scale=trunc(iw*${(vidW / 720).toFixed(3)}/2)*2:-1` : `scale=${logoW}:-1`;
    const alpha = Math.max(0.1, Math.min(1.0, (Number(ed.logo.opacity) || 85) / 100));
    const posMap = {
      'top-left': 'x=18:y=18',
      'top-right': 'x=W-w-18:y=18',
      'bottom-left': 'x=18:y=H-h-18',
      'bottom-right': 'x=W-w-18:y=H-h-18',
    };
    let posExpr = posMap[ed.logo.position] || posMap['top-right'];
    if (ed.logo.position === 'custom' && ed.logo.xPct !== null && ed.logo.xPct !== undefined && ed.logo.yPct !== null && ed.logo.yPct !== undefined) {
      const xp = Math.max(0, Math.min(0.98, Number(ed.logo.xPct) / 100)).toFixed(3);
      const yp = Math.max(0, Math.min(0.98, Number(ed.logo.yPct) / 100)).toFixed(3);
      posExpr = `x=min(W-w\\,max(0\\,trunc(W*${xp}))):y=min(H-h\\,max(0\\,trunc(H*${yp})))`;
    }
    filterParts.push(
      `[${logoInputIndex}:v]format=rgba,colorchannelmixer=aa=${alpha.toFixed(2)},${scaleExpr}[vlogo];` +
      `[${curLabel}][vlogo]overlay=${posExpr}[vlogo_out]`
    );
    curLabel = 'vlogo_out';
  }

  if (adsInputIndex !== null && adsInputIndex !== undefined && ed.ads && ed.ads.enabled) {
    const vidW = (meta && meta.width) || 720;
    const sizePct = Math.max(10, Math.min(100, Number(ed.ads.size) || 40));
    const adsW = Math.max(32, Math.round((vidW * sizePct) / 100 / 2) * 2);
    const alpha = Math.max(0.1, Math.min(1.0, (Number(ed.ads.opacity) || 95) / 100));
    const posMap = {
      'top-left': 'x=16:y=16',
      'top-center': 'x=(W-w)/2:y=16',
      'top-right': 'x=W-w-16:y=16',
      'bottom-left': 'x=16:y=H-h-16',
      'bottom-center': 'x=(W-w)/2:y=H-h-16',
      'bottom-right': 'x=W-w-16:y=H-h-16',
    };
    let posExpr = posMap[ed.ads.position] || posMap['bottom-center'];
    const yp = Math.max(0, Math.min(0.98, (Number(ed.ads.yPct ?? 82)) / 100)).toFixed(3);
    if (ed.ads.position === 'scroll-left') {
      const pxPerSec = Math.max(25, Math.round((Number(ed.ads.speed) || 3) * 55));
      posExpr = `x='W-mod(t*${pxPerSec}\\,W+w)':y=min(H-h\\,max(0\\,trunc(H*${yp})))`;
    } else if (ed.ads.position === 'scroll-right') {
      const pxPerSec = Math.max(25, Math.round((Number(ed.ads.speed) || 3) * 55));
      posExpr = `x='-w+mod(t*${pxPerSec}\\,W+w)':y=min(H-h\\,max(0\\,trunc(H*${yp})))`;
    } else if (ed.ads.position === 'custom' && ed.ads.xPct !== null && ed.ads.xPct !== undefined && ed.ads.yPct !== null && ed.ads.yPct !== undefined) {
      const xp = Math.max(0, Math.min(0.98, Number(ed.ads.xPct) / 100)).toFixed(3);
      posExpr = `x=min(W-w\\,max(0\\,trunc(W*${xp}))):y=min(H-h\\,max(0\\,trunc(H*${yp})))`;
    }
    const shortestOpt = adsIsLooping ? ':shortest=1' : '';
    filterParts.push(
      `[${adsInputIndex}:v]format=rgba,colorchannelmixer=aa=${alpha.toFixed(2)},scale=${adsW}:-1[vads];` +
      `[${curLabel}][vads]overlay=${posExpr}${shortestOpt}[vads_out]`
    );
    curLabel = 'vads_out';
  }

  if (adsTextInputIndex !== null && adsTextInputIndex !== undefined && ed.adsText && ed.adsText.enabled) {
    const vidW = (meta && meta.width) || 720;
    const scaleFactor = (vidW / 720).toFixed(3);
    const posMap = {
      'top-left': 'x=16:y=16',
      'top-center': 'x=(W-w)/2:y=16',
      'top-right': 'x=W-w-16:y=16',
      'bottom-left': 'x=16:y=H-h-16',
      'bottom-center': 'x=(W-w)/2:y=H-h-16',
      'bottom-right': 'x=W-w-16:y=H-h-16',
    };
    let posExpr = posMap[ed.adsText.position] || posMap['bottom-center'];
    const yp = Math.max(0, Math.min(0.98, (Number(ed.adsText.yPct ?? 76)) / 100)).toFixed(3);
    if (ed.adsText.position === 'scroll-left') {
      const pxPerSec = Math.max(25, Math.round((Number(ed.adsText.speed) || 3) * 55));
      posExpr = `x='W-mod(t*${pxPerSec}\\,W+w)':y=min(H-h\\,max(0\\,trunc(H*${yp})))`;
    } else if (ed.adsText.position === 'scroll-right') {
      const pxPerSec = Math.max(25, Math.round((Number(ed.adsText.speed) || 3) * 55));
      posExpr = `x='-w+mod(t*${pxPerSec}\\,W+w)':y=min(H-h\\,max(0\\,trunc(H*${yp})))`;
    } else if (ed.adsText.position === 'custom' && ed.adsText.xPct !== null && ed.adsText.xPct !== undefined && ed.adsText.yPct !== null && ed.adsText.yPct !== undefined) {
      const xp = Math.max(0, Math.min(0.98, Number(ed.adsText.xPct) / 100)).toFixed(3);
      posExpr = `x=min(W-w\\,max(0\\,trunc(W*${xp}))):y=min(H-h\\,max(0\\,trunc(H*${yp})))`;
    }
    filterParts.push(
      `[${adsTextInputIndex}:v]format=rgba,scale=trunc(iw*${scaleFactor}/2)*2:-1[vadstxt];` +
      `[${curLabel}][vadstxt]overlay=${posExpr}[vadstxt_out]`
    );
    curLabel = 'vadstxt_out';
  }

  if (ed.subtitle && ed.subtitle.enabled && subtitleSrtPath && fs.existsSync(subtitleSrtPath)) {
    const fontSize = Math.max(12, Math.min(48, Math.round(Number(ed.subtitle.fontSize) || 22)));
    const bottomPct = Math.max(2, Math.min(40, Number(ed.subtitle.bottomPct) || 8));
    const vidW = (meta && meta.width) || 720;
    const vidH = (meta && meta.height) || 1280;
    const marginV = Math.round((vidH * bottomPct) / 100 / 3);
    const fontName = String(ed.subtitle.fontName || 'Kantumruy Pro').replace(/[,']/g, '');
    const bgr = hexToAssBgr(ed.subtitle.color || '#ffffff');
    const outBgr = hexToAssBgr(ed.subtitle.outlineColor || '#000000');
    const bgBox = ed.subtitle.bgBox !== false;
    const anim = ed.subtitle.animation || 'none';

    if (anim === 'pop' || anim === 'fade') {
      const assPath = subtitleSrtPath.replace(/\.srt$/i, '') + '_anim.ass';
      const srtRaw = fs.readFileSync(subtitleSrtPath, 'utf8').replace(/\r\n/g, '\n');
      const blocks = srtRaw.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
      const tag = anim === 'pop' ? '{\\fscx85\\fscy85\\t(0,140,\\fscx100\\fscy100)}' : '{\\fad(160,100)}';
      const toAssTs = (ts) => {
        const m = ts.trim().match(/^(\d+):(\d{2}):(\d{2})[,.](\d{3})$/);
        if (!m) return '0:00:00.00';
        return `${Number(m[1])}:${m[2]}:${m[3]}.${m[4].slice(0, 2)}`;
      };
      const assHeader = [
        '[Script Info]',
        'ScriptType: v4.00+',
        `PlayResX: ${vidW}`,
        `PlayResY: ${vidH}`,
        '',
        '[V4+ Styles]',
        'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
        `Style: Default,${fontName},${Math.round(fontSize * 1.4)},&H00${bgr},&H00${bgr},&H00${outBgr},&H90000000,1,0,0,0,100,100,0,0,${bgBox ? 3 : 1},${bgBox ? 1 : 2},0,2,20,20,${Math.round((vidH * bottomPct) / 100)},1`,
        '',
        '[Events]',
        'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      ];
      const events = [];
      for (const blk of blocks) {
        const lines = blk.split('\n');
        const tsIdx = lines.findIndex((l) => l.includes('-->'));
        if (tsIdx === -1) continue;
        const [sTs, eTs] = lines[tsIdx].split('-->');
        const txt = lines.slice(tsIdx + 1).join('\\N').trim();
        if (!txt) continue;
        events.push(`Dialogue: 0,${toAssTs(sTs)},${toAssTs(eTs)},Default,,0,0,0,,${tag}${txt}`);
      }
      fs.writeFileSync(assPath, [...assHeader, ...events].join('\n'), 'utf8');
      const escAss = escapeFfmpegFilterPath(assPath);
      filterParts.push(`[${curLabel}]subtitles=filename='${escAss}'[vsub_out]`);
    } else {
      const esc = escapeFfmpegFilterPath(subtitleSrtPath);
      const style = `FontName=${fontName},FontSize=${fontSize},PrimaryColour=&H00${bgr},OutlineColour=&H00${outBgr},BackColour=&H90000000,BorderStyle=${bgBox ? 3 : 1},Outline=${bgBox ? 1 : 2},Shadow=0,MarginV=${marginV}`;
      filterParts.push(`[${curLabel}]subtitles=filename='${esc}':force_style='${style}'[vsub_out]`);
    }
    curLabel = 'vsub_out';
  }

  return {
    filterParts,
    videoOutLabel: curLabel === '0:v:0' ? '0:v:0' : `[${curLabel}]`,
  };
}

async function muxVoiceOnly(videoPath, voiceWavPath, outMp4Path, options = {}) {
  fs.mkdirSync(path.dirname(outMp4Path), { recursive: true });
  const { videoEditor = null, subtitleSrtPath = null, meta = null } = options;
  const useEdits = hasActiveVideoEdits(videoEditor, subtitleSrtPath);

  if (!useEdits) {
    await runFfmpeg([
      '-y',
      '-i', videoPath,
      '-i', voiceWavPath,
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-c:v', 'copy',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-ar', String(SAMPLE_RATE),
      '-ac', String(CHANNELS),
      '-movflags', '+faststart',
      outMp4Path,
    ]);
    return outMp4Path;
  }

  const args = ['-y', '-i', videoPath, '-i', voiceWavPath];
  let nextIdx = 2;
  let logoInputIndex = null;
  if (videoEditor && videoEditor.logo && videoEditor.logo.enabled && videoEditor.logo.path && fs.existsSync(videoEditor.logo.path)) {
    logoInputIndex = nextIdx++;
    args.push('-i', videoEditor.logo.path);
  }
  let adsInputIndex = null;
  let adsIsLooping = false;
  if (videoEditor && videoEditor.ads && videoEditor.ads.enabled && videoEditor.ads.path && fs.existsSync(videoEditor.ads.path)) {
    adsInputIndex = nextIdx++;
    const p = videoEditor.ads.path;
    if (/\.gif$/i.test(p)) {
      adsIsLooping = true;
      args.push('-ignore_loop', '0', '-i', p);
    } else if (/\.(mp4|mov|webm|mkv|avi)$/i.test(p)) {
      adsIsLooping = true;
      args.push('-stream_loop', '-1', '-i', p);
    } else {
      args.push('-i', p);
    }
  }

  let adsTextInputIndex = null;
  if (videoEditor && videoEditor.adsText && videoEditor.adsText.enabled && videoEditor.adsText.path && fs.existsSync(videoEditor.adsText.path)) {
    adsTextInputIndex = nextIdx++;
    args.push('-i', videoEditor.adsText.path);
  }

  const { filterParts, videoOutLabel } = buildVideoFilterGraph({
    videoEditor,
    subtitleSrtPath,
    logoInputIndex,
    adsInputIndex,
    adsIsLooping,
    adsTextInputIndex,
    meta,
  });

  if (filterParts.length > 0) {
    args.push('-filter_complex', filterParts.join(';'));
  }
  args.push(
    '-map', videoOutLabel,
    '-map', '1:a:0',
    '-c:v', 'libx264',
    '-preset', 'superfast',
    '-crf', '19',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-ar', String(SAMPLE_RATE),
    '-ac', String(CHANNELS),
    '-movflags', '+faststart',
    outMp4Path
  );
  await runFfmpeg(args);
  return outMp4Path;
}

async function muxVoiceWithBgm(videoPath, voiceWavPath, bgmWavPath, bgmVolume, outMp4Path, options = {}) {
  fs.mkdirSync(path.dirname(outMp4Path), { recursive: true });
  const { videoEditor = null, subtitleSrtPath = null, meta = null } = options;
  const clampedBgm = Math.max(0.05, Math.min(0.70, Number(bgmVolume) || 0.28));
  const audioFilter =
    `[1:a]volume=1.70[v];` +
    `[2:a]volume=${clampedBgm.toFixed(3)}[b];` +
    `[v][b]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.96[aout]`;

  const useEdits = hasActiveVideoEdits(videoEditor, subtitleSrtPath);
  if (!useEdits) {
    await runFfmpeg([
      '-y',
      '-i', videoPath,
      '-i', voiceWavPath,
      '-i', bgmWavPath,
      '-filter_complex', audioFilter,
      '-map', '0:v:0',
      '-map', '[aout]',
      '-c:v', 'copy',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-ar', String(SAMPLE_RATE),
      '-ac', String(CHANNELS),
      '-movflags', '+faststart',
      outMp4Path,
    ]);
    return outMp4Path;
  }

  const args = ['-y', '-i', videoPath, '-i', voiceWavPath, '-i', bgmWavPath];
  let nextIdx = 3;
  let logoInputIndex = null;
  if (videoEditor && videoEditor.logo && videoEditor.logo.enabled && videoEditor.logo.path && fs.existsSync(videoEditor.logo.path)) {
    logoInputIndex = nextIdx++;
    args.push('-i', videoEditor.logo.path);
  }
  let adsInputIndex = null;
  let adsIsLooping = false;
  if (videoEditor && videoEditor.ads && videoEditor.ads.enabled && videoEditor.ads.path && fs.existsSync(videoEditor.ads.path)) {
    adsInputIndex = nextIdx++;
    const p = videoEditor.ads.path;
    if (/\.gif$/i.test(p)) {
      adsIsLooping = true;
      args.push('-ignore_loop', '0', '-i', p);
    } else if (/\.(mp4|mov|webm|mkv|avi)$/i.test(p)) {
      adsIsLooping = true;
      args.push('-stream_loop', '-1', '-i', p);
    } else {
      args.push('-i', p);
    }
  }

  let adsTextInputIndex = null;
  if (videoEditor && videoEditor.adsText && videoEditor.adsText.enabled && videoEditor.adsText.path && fs.existsSync(videoEditor.adsText.path)) {
    adsTextInputIndex = nextIdx++;
    args.push('-i', videoEditor.adsText.path);
  }

  const { filterParts, videoOutLabel } = buildVideoFilterGraph({
    videoEditor,
    subtitleSrtPath,
    logoInputIndex,
    adsInputIndex,
    adsIsLooping,
    adsTextInputIndex,
    meta,
  });

  const combinedFilter = [...filterParts, audioFilter].join(';');
  args.push(
    '-filter_complex', combinedFilter,
    '-map', videoOutLabel,
    '-map', '[aout]',
    '-c:v', 'libx264',
    '-preset', 'superfast',
    '-crf', '19',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-ar', String(SAMPLE_RATE),
    '-ac', String(CHANNELS),
    '-movflags', '+faststart',
    outMp4Path
  );
  await runFfmpeg(args);
  return outMp4Path;
}

async function splitVideoIntoChunks(videoPath, chunkMinutes, outDir, baseName, onProgress) {
  fs.mkdirSync(outDir, { recursive: true });
  const meta = await probeVideo(videoPath);
  const totalSec = meta.durationSec;
  if (!totalSec || totalSec <= 0) {
    throw new Error('Could not determine video duration for splitting.');
  }

  const chunkSec = Math.max(2, Number(chunkMinutes) * 60);
  const expectedCount = Math.max(1, Math.ceil(totalSec / chunkSec));
  const pattern = path.join(outDir, `${baseName}_part%02d.mp4`);

  // Fast zero-duplication keyframe segment split
  await runFfmpeg([
    '-y',
    '-i', videoPath,
    '-map', '0:v:0',
    '-map', '0:a?',
    '-c', 'copy',
    '-f', 'segment',
    '-segment_time', chunkSec.toFixed(3),
    '-reset_timestamps', '1',
    '-segment_start_number', '1',
    '-movflags', '+faststart',
    pattern,
  ]);

  let files = fs
    .readdirSync(outDir)
    .filter((f) => f.startsWith(`${baseName}_part`) && f.endsWith('.mp4'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((f) => path.join(outDir, f));

  // If video has only a single keyframe GOP and produced 1 file despite needing multiple chunks, re-encode cleanly
  if (expectedCount > 1 && files.length <= 1) {
    for (const f of files) {
      try { fs.unlinkSync(f); } catch {}
    }
    files = [];
    for (let i = 0; i < expectedCount; i++) {
      const startSec = i * chunkSec;
      const remaining = totalSec - startSec;
      if (remaining < 0.5 && i > 0) break;
      const durSec = Math.min(chunkSec, remaining);
      const partNum = String(i + 1).padStart(2, '0');
      const outPath = path.join(outDir, `${baseName}_part${partNum}.mp4`);
      await runFfmpeg([
        '-y',
        '-i', videoPath,
        '-ss', startSec.toFixed(3),
        '-t', durSec.toFixed(3),
        '-map', '0:v:0',
        '-map', '0:a?',
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', '20',
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        '-b:a', '192k',
        '-movflags', '+faststart',
        outPath,
      ]);
      files.push(outPath);
      if (onProgress) onProgress(Math.round(((i + 1) / expectedCount) * 100));
    }
  }

  const chunks = [];
  for (let i = 0; i < files.length; i++) {
    const fp = files[i];
    const chunkMeta = await probeVideo(fp).catch(() => ({ durationSec: 0 }));
    if (i > 0 && chunkMeta.durationSec > 0 && chunkMeta.durationSec < 0.4) {
      try { fs.unlinkSync(fp); } catch {}
      continue;
    }
    chunks.push({
      path: fp,
      durationSec: chunkMeta.durationSec || 0,
      partNumber: chunks.length + 1,
    });
  }

  if (onProgress) onProgress(100);
  return chunks;
}

async function mergeVideos(filePaths, outMp4Path, tempDir, onProgress) {
  if (!filePaths || filePaths.length < 2) {
    throw new Error('Select at least 2 videos to merge.');
  }
  fs.mkdirSync(path.dirname(outMp4Path), { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });

  const metas = [];
  for (const fp of filePaths) {
    metas.push(await probeVideo(fp));
  }

  const first = metas[0];
  const allCompatible = metas.every(
    (m) =>
      m.videoCodec === first.videoCodec &&
      m.width === first.width &&
      m.height === first.height &&
      m.hasAudio === first.hasAudio &&
      (!first.hasAudio || (m.audioCodec === first.audioCodec && m.sampleRate === first.sampleRate))
  );

  if (onProgress) onProgress(15);

  if (allCompatible) {
    const listFile = path.join(tempDir, `merge_${Date.now()}.txt`);
    const lines = filePaths.map((fp) => `file '${fp.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`);
    fs.writeFileSync(listFile, lines.join('\n'), 'utf8');
    try {
      await runFfmpeg([
        '-y',
        '-f', 'concat',
        '-safe', '0',
        '-i', listFile,
        '-c', 'copy',
        '-movflags', '+faststart',
        outMp4Path,
      ]);
      if (onProgress) onProgress(100);
      return outMp4Path;
    } catch {
      // Fall through to normalized re-encode concat
    } finally {
      try { fs.unlinkSync(listFile); } catch {}
    }
  }

  // Normalized re-encode concat fallback (handles mixed resolutions/codecs/audio)
  const targetW = Math.max(2, (first.width || 720) - ((first.width || 720) % 2));
  const targetH = Math.max(2, (first.height || 1280) - ((first.height || 1280) % 2));

  const args = ['-y'];
  const filterParts = [];
  const concatInputs = [];

  filePaths.forEach((fp, i) => {
    args.push('-i', fp);
    filterParts.push(
      `[${i}:v]scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,` +
      `pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p[v${i}]`
    );
    if (metas[i].hasAudio) {
      filterParts.push(
        `[${i}:a]aresample=${SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`
      );
    } else {
      const dur = Math.max(0.5, metas[i].durationSec || 1);
      filterParts.push(
        `anullsrc=channel_layout=stereo:sample_rate=${SAMPLE_RATE}:d=${dur.toFixed(3)}[a${i}]`
      );
    }
    concatInputs.push(`[v${i}][a${i}]`);
  });

  filterParts.push(`${concatInputs.join('')}concat=n=${filePaths.length}:v=1:a=1[vout][aout]`);
  args.push(
    '-filter_complex', filterParts.join(';'),
    '-map', '[vout]',
    '-map', '[aout]',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '20',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-movflags', '+faststart',
    outMp4Path
  );

  if (onProgress) onProgress(45);
  await runFfmpeg(args);
  if (onProgress) onProgress(100);
  return outMp4Path;
}

module.exports = {
  ffmpegPath,
  ffprobePath,
  runFfmpeg,
  probeVideo,
  extractAudioWav,
  decodeAndTrimCueToPcm,
  applyAtempoToPcm,
  assembleMasterVoiceWav,
  muxVoiceOnly,
  muxVoiceWithBgm,
  splitVideoIntoChunks,
  mergeVideos,
};
