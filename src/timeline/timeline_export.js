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

async function exportTimelineProject({ project, outputDir, onProgress }) {
  const videoClips = Array.isArray(project?.videoClips) ? project.videoClips.filter((c) => c && c.path && fs.existsSync(c.path)) : [];
  const audioClips = Array.isArray(project?.audioClips) ? project.audioClips.filter((c) => c && c.path && fs.existsSync(c.path)) : [];

  if (!videoClips.length) {
    throw new Error('សូមបន្ថែមវីដេអូយ៉ាងតិច ១ ទៅលើ Video Track ជាមុនសិន!');
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const outPath = path.join(outputDir, `Joko_Timeline_${stamp}.mp4`);

  // Probe inputs for stream presence & target resolution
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

  // Build Video Track clips
  videoClips.forEach((c, i) => {
    const inIdx = inputIndexMap.get(c.path);
    const meta = probedMeta.get(c.path) || {};
    const inSec = Math.max(0, Number(c.inSec) || 0);
    const outSec = Math.max(inSec + 0.1, Number(c.outSec) || Number(meta.durationSec) || 5);
    const speed = Math.max(0.25, Math.min(4.0, Number(c.speed) || 1));
    const clipDur = (outSec - inSec) / speed;
    totalTimelineSec += clipDur;

    const fxChain = getFxFilter(c.fxPreset || project?.fxPreset || 'none');
    const vSteps = [
      `trim=start=${inSec.toFixed(3)}:end=${outSec.toFixed(3)}`,
      'setpts=PTS-STARTPTS',
      speed !== 1 ? `setpts=PTS/${speed.toFixed(4)}` : '',
      `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease`,
      `pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2:black`,
      'setsar=1',
      'fps=30',
      'format=yuv420p',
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

    // Embedded audio of video clip (if not muted)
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

  if (vConcatLabels.length === 1) {
    filterParts.push(`${vConcatLabels[0]}copy[vout]`);
  } else {
    filterParts.push(`${vConcatLabels.join('')}concat=n=${vConcatLabels.length}:v=1:a=0[vout]`);
  }

  // Build Extra Audio / Voice Sync / BGM / SFX Track clips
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
    if (Number(a.fadeInSec) > 0) {
      aSteps.push(`afade=t=in:st=0:d=${Number(a.fadeInSec).toFixed(2)}`);
    }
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
};
