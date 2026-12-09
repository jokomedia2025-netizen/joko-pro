const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const ffmpegPath = require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked');
const { probeVideo } = require('../media');

function buildAtempoChain(speed) {
  let s = Math.max(0.25, Math.min(4.0, Number(speed) || 1));
  const filters = [];
  while (s > 2.0) {
    filters.push('atempo=2.0');
    s /= 2.0;
  }
  while (s < 0.5) {
    filters.push('atempo=0.5');
    s /= 0.5;
  }
  if (Math.abs(s - 1.0) > 0.005) {
    filters.push(`atempo=${s.toFixed(4)}`);
  }
  return filters.join(',');
}

function getFxFilter(fxPreset) {
  switch (fxPreset) {
    case 'cinematic':
      return 'eq=contrast=1.12:saturation=1.18:brightness=-0.02,vignette=PI/4';
    case 'vivid':
      return 'eq=contrast=1.08:saturation=1.35:brightness=0.03';
    case 'warm':
      return 'colorbalance=rs=0.06:gs=0.02:bs=-0.06,eq=saturation=1.12';
    case 'cool':
      return 'colorbalance=rs=-0.05:gs=0.0:bs=0.08,eq=contrast=1.05';
    case 'bw':
      return 'hue=s=0,eq=contrast=1.15';
    case 'vignette':
      return 'vignette=PI/3.5';
    default:
      return '';
  }
}

async function extractAudioFromVideo({ videoPath, tempDir }) {
  if (!videoPath || !fs.existsSync(videoPath)) {
    throw new Error('Video file not found');
  }
  const meta = await probeVideo(videoPath).catch(() => ({ hasAudio: true, durationSec: 5 }));
  if (meta.hasAudio === false) {
    throw new Error('វីដេអូនេះមិនមានសំឡេងទេ');
  }
  const outDir = path.join(tempDir, 'timeline_audio');
  fs.mkdirSync(outDir, { recursive: true });
  const outAudio = path.join(outDir, `extracted_${Date.now()}.m4a`);
  await new Promise((resolve, reject) => {
    const proc = spawn(
      ffmpegPath,
      ['-y', '-i', videoPath, '-vn', '-c:a', 'aac', '-b:a', '192k', outAudio],
      { windowsHide: true }
    );
    let err = '';
    proc.stderr.on('data', (d) => { err += d.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(outAudio)) resolve();
      else reject(new Error(`Extract audio failed: ${err.slice(-300)}`));
    });
  });
  return {
    ok: true,
    path: outAudio,
    name: `${path.parse(videoPath).name} (Audio)`,
    durationSec: meta.durationSec || 5,
  };
}

async function ensureBuiltinSfx(tempDir) {
  const sfxDir = path.join(tempDir, 'timeline_sfx');
  fs.mkdirSync(sfxDir, { recursive: true });
  const specs = [
    { name: 'Ding (សញ្ញា)', file: 'sfx_ding.wav', expr: 'sine=frequency=1046:duration=0.45', af: 'afade=t=out:st=0.08:d=0.35' },
    { name: 'Pop (លោត)', file: 'sfx_pop.wav', expr: 'sine=frequency=520:duration=0.14', af: 'afade=t=out:st=0.02:d=0.11' },
    { name: 'Alert (ភ្ញាក់ផ្អើល)', file: 'sfx_alert.wav', expr: 'sine=frequency=880:duration=0.35', af: 'tremolo=f=14:d=0.8,afade=t=out:st=0.15:d=0.2' },
    { name: 'Bass Hit (បុក)', file: 'sfx_bass.wav', expr: 'sine=frequency=75:duration=0.55', af: 'afade=t=out:st=0.05:d=0.48' },
  ];
  const out = [];
  for (const s of specs) {
    const fp = path.join(sfxDir, s.file);
    if (!fs.existsSync(fp)) {
      await new Promise((resolve) => {
        const p = spawn(ffmpegPath, ['-y', '-f', 'lavfi', '-i', s.expr, '-af', s.af, fp], { windowsHide: true });
        p.on('close', resolve);
        p.on('error', resolve);
      });
    }
    if (fs.existsSync(fp)) {
      const m = await probeVideo(fp).catch(() => ({ durationSec: 0.5 }));
      out.push({ name: s.name, path: fp, durationSec: m.durationSec || 0.5 });
    }
  }
  return out;
}

function escapeDrawtext(txt) {
  return String(txt || '')
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/%/g, '\\%');
}

async function exportTimelineProject({ project, outputDir, onProgress }) {
  const videoClips = Array.isArray(project?.videoClips) ? project.videoClips.filter((c) => c && c.path && fs.existsSync(c.path)) : [];
  const audioClips = Array.isArray(project?.audioClips) ? project.audioClips.filter((c) => c && c.path && fs.existsSync(c.path)) : [];
  const textClips = Array.isArray(project?.textClips) ? project.textClips.filter((t) => t && String(t.text || '').trim()) : [];

  if (!videoClips.length) {
    throw new Error('សូមបន្ថែមវីដេអូយ៉ាងតិច ១ ទៅលើ Video Track ជាមុនសិន!');
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const outPath = path.join(outputDir, `Joko_Timeline_${stamp}.mp4`);

  const probedMeta = new Map();
  for (const c of videoClips) {
    if (!probedMeta.has(c.path)) {
      probedMeta.set(c.path, await probeVideo(c.path).catch(() => ({ width: 1080, height: 1920, hasAudio: true, durationSec: 10 })));
    }
  }
  for (const a of audioClips) {
    if (!probedMeta.has(a.path)) {
      probedMeta.set(a.path, await probeVideo(a.path).catch(() => ({ hasAudio: true, durationSec: 10 })));
    }
  }

  const firstMeta = probedMeta.get(videoClips[0].path) || {};
  const targetW = Number(project?.width) || Number(firstMeta.width) || 1080;
  const targetH = Number(project?.height) || Number(firstMeta.height) || 1920;

  const args = ['-y'];
  const inputIndexMap = new Map();
  let nextIdx = 0;
  const registerInput = (filePath) => {
    if (inputIndexMap.has(filePath)) return inputIndexMap.get(filePath);
    args.push('-i', filePath);
    const idx = nextIdx++;
    inputIndexMap.set(filePath, idx);
    return idx;
  };

  videoClips.forEach((c) => registerInput(c.path));
  audioClips.forEach((a) => registerInput(a.path));

  const filterParts = [];
  const vConcatLabels = [];
  const mixAudioLabels = [];
  let totalTimelineSec = 0;

  videoClips.forEach((c, i) => {
    const inIdx = inputIndexMap.get(c.path);
    const meta = probedMeta.get(c.path) || {};
    const inSec = Math.max(0, Number(c.inSec) || 0);
    const outSec = Math.max(inSec + 0.1, Number(c.outSec) || Number(meta.durationSec) || 5);
    const speed = Math.max(0.25, Math.min(4.0, Number(c.speed) || 1));
    const clipDur = (outSec - inSec) / speed;
    totalTimelineSec += clipDur;

    const fxChain = getFxFilter(c.fxPreset || project?.fxPreset || 'none');
    const br = Number(c.brightness || 0);
    const ct = Number(c.contrast ?? 1);
    const sat = Number(c.saturation ?? 1);
    const eqManual = (Math.abs(br) > 0.005 || Math.abs(ct - 1) > 0.01 || Math.abs(sat - 1) > 0.01)
      ? `eq=brightness=${br.toFixed(2)}:contrast=${ct.toFixed(2)}:saturation=${sat.toFixed(2)}`
      : '';

    const scaleZoom = Math.max(1, Math.min(2.5, Number(c.scale) || 1));
    const zoomFilter = scaleZoom > 1.01
      ? `scale=iw*${scaleZoom.toFixed(2)}:ih*${scaleZoom.toFixed(2)},crop=iw/${scaleZoom.toFixed(2)}:ih/${scaleZoom.toFixed(2)}`
      : '';

    const vSteps = [
      `trim=start=${inSec.toFixed(3)}:end=${outSec.toFixed(3)}`,
      'setpts=PTS-STARTPTS',
      speed !== 1 ? `setpts=PTS/${speed.toFixed(4)}` : '',
      c.flipH ? 'hflip' : '',
      c.rotate === 90 ? 'transpose=1' : c.rotate === 180 ? 'transpose=1,transpose=1' : c.rotate === 270 ? 'transpose=2' : '',
      zoomFilter,
      `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease`,
      `pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2:black`,
      'setsar=1',
      'fps=30',
      'format=yuv420p',
      eqManual,
      fxChain,
    ];
    if (Number(c.fadeInSec) > 0) {
      vSteps.push(`fade=t=in:st=0:d=${Number(c.fadeInSec).toFixed(2)}`);
    }
    if (Number(c.fadeOutSec) > 0 && clipDur > Number(c.fadeOutSec)) {
      vSteps.push(`fade=t=out:st=${(clipDur - Number(c.fadeOutSec)).toFixed(2)}:d=${Number(c.fadeOutSec).toFixed(2)}`);
    }
    const vLbl = `vclip${i}`;
    filterParts.push(`[${inIdx}:v]${vSteps.filter(Boolean).join(',')}[${vLbl}]`);
    vConcatLabels.push(`[${vLbl}]`);

    const vol = c.muted ? 0 : Math.max(0, Math.min(3, Number(c.volume ?? 1)));
    if (meta.hasAudio && vol > 0.001) {
      const clipStartMs = Math.max(0, Math.round((totalTimelineSec - clipDur) * 1000));
      const atempo = buildAtempoChain(speed);
      const aSteps = [
        `atrim=start=${inSec.toFixed(3)}:end=${outSec.toFixed(3)}`,
        'asetpts=PTS-STARTPTS',
        atempo,
        `volume=${vol.toFixed(3)}`,
        'aresample=44100',
        'aformat=channel_layouts=stereo',
        clipStartMs > 0 ? `adelay=${clipStartMs}|${clipStartMs}` : '',
      ].filter(Boolean);
      const aLbl = `vaud${i}`;
      filterParts.push(`[${inIdx}:a]${aSteps.join(',')}[${aLbl}]`);
      mixAudioLabels.push(`[${aLbl}]`);
    }
  });

  let vBaseLabel = vConcatLabels.length === 1 ? 'vbase0' : 'vbase';
  if (vConcatLabels.length === 1) {
    filterParts.push(`${vConcatLabels[0]}copy[${vBaseLabel}]`);
  } else {
    filterParts.push(`${vConcatLabels.join('')}concat=n=${vConcatLabels.length}:v=1:a=0[${vBaseLabel}]`);
  }

  // Burn in Text Overlays from Track 3
  let curV = vBaseLabel;
  textClips.forEach((tc, ti) => {
    const startSec = Math.max(0, Number(tc.startSec) || 0);
    const endSec = Math.max(startSec + 0.2, Number(tc.endSec) || startSec + 3);
    const fontSize = Math.max(18, Math.min(120, Number(tc.fontSize) || 44));
    const color = String(tc.color || '#ffffff').replace('#', '0x');
    const yPos = tc.pos === 'top' ? 'h*0.12' : tc.pos === 'middle' ? '(h-text_h)/2' : 'h*0.80';
    const nextV = ti === textClips.length - 1 ? 'vout' : `vtxt${ti}`;
    const txt = escapeDrawtext(tc.text);
    const boxPart = tc.bgBox !== false ? ':box=1:boxcolor=black@0.55:boxborderw=10' : '';
    filterParts.push(
      `[${curV}]drawtext=text='${txt}':fontsize=${fontSize}:fontcolor=${color}:x=(w-text_w)/2:y=${yPos}${boxPart}:enable='between(t,${startSec.toFixed(2)},${endSec.toFixed(2)})'[${nextV}]`
    );
    curV = nextV;
  });
  if (curV !== 'vout') {
    filterParts.push(`[${curV}]copy[vout]`);
  }

  audioClips.forEach((a, i) => {
    const meta = probedMeta.get(a.path) || {};
    if (meta.hasAudio === false) return;
    const vol = a.muted ? 0 : Math.max(0, Math.min(3, Number(a.volume ?? 1)));
    if (vol <= 0.001) return;

    const inIdx = inputIndexMap.get(a.path);
    const startSec = Math.max(0, Number(a.startSec) || 0);
    const inSec = Math.max(0, Number(a.inSec) || 0);
    const outSec = Math.max(inSec + 0.1, Number(a.outSec) || Number(meta.durationSec) || 5);
    const clipDur = outSec - inSec;
    const delayMs = Math.round(startSec * 1000);

    const aSteps = [
      `atrim=start=${inSec.toFixed(3)}:end=${outSec.toFixed(3)}`,
      'asetpts=PTS-STARTPTS',
      `volume=${vol.toFixed(3)}`,
    ];
    if (Number(a.fadeInSec) > 0) aSteps.push(`afade=t=in:st=0:d=${Number(a.fadeInSec).toFixed(2)}`);
    if (Number(a.fadeOutSec) > 0 && clipDur > Number(a.fadeOutSec)) {
      aSteps.push(`afade=t=out:st=${(clipDur - Number(a.fadeOutSec)).toFixed(2)}:d=${Number(a.fadeOutSec).toFixed(2)}`);
    }
    aSteps.push('aresample=44100', 'aformat=channel_layouts=stereo');
    if (delayMs > 0) aSteps.push(`adelay=${delayMs}|${delayMs}`);
    const aLbl = `xaud${i}`;
    filterParts.push(`[${inIdx}:a]${aSteps.join(',')}[${aLbl}]`);
    mixAudioLabels.push(`[${aLbl}]`);
  });

  if (mixAudioLabels.length === 0) {
    filterParts.push(`anullsrc=r=44100:cl=stereo:d=${Math.max(1, totalTimelineSec).toFixed(3)}[aout]`);
  } else if (mixAudioLabels.length === 1) {
    filterParts.push(`${mixAudioLabels[0]}apad=whole_dur=${Math.max(1, totalTimelineSec).toFixed(3)},atrim=0:${Math.max(1, totalTimelineSec).toFixed(3)}[aout]`);
  } else {
    filterParts.push(
      `${mixAudioLabels.join('')}amix=inputs=${mixAudioLabels.length}:duration=longest:normalize=0,apad=whole_dur=${Math.max(1, totalTimelineSec).toFixed(3)},atrim=0:${Math.max(1, totalTimelineSec).toFixed(3)}[aout]`
    );
  }

  args.push(
    '-filter_complex', filterParts.join(';'),
    '-map', '[vout]',
    '-map', '[aout]',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '20',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-movflags', '+faststart',
    outPath
  );

  if (onProgress) onProgress({ percent: 5, message: 'កំពុងរៀបចំ Render...' });

  await new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      const s = chunk.toString();
      stderr += s;
      if (stderr.length > 12000) stderr = stderr.slice(-6000);
      const m = s.match(/time=(\d+):(\d+):([\d.]+)/);
      if (m && totalTimelineSec > 0 && onProgress) {
        const cur = parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseFloat(m[3]);
        const pct = Math.min(98, Math.max(5, Math.round((cur / totalTimelineSec) * 95)));
        onProgress({ percent: pct, message: `កំពុង Export... ${pct}%` });
      }
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(outPath)) resolve();
      else reject(new Error(`Timeline Export failed (${code}): ${stderr.slice(-400)}`));
    });
  });

  if (onProgress) onProgress({ percent: 100, message: 'Export ជោគជ័យ ១០០%!' });
  return {
    ok: true,
    outputPath: outPath,
    fileName: path.basename(outPath),
    durationSec: totalTimelineSec,
  };
}

module.exports = {
  exportTimelineProject,
  extractAudioFromVideo,
  ensureBuiltinSfx,
};
