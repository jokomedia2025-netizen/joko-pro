const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawn, execFileSync } = require('child_process');
const { parseSrt, ROLE_PROFILES, getVoiceForRole, serializeSrt } = require('./srt');
const { sanitizeFilename } = require('./clipboard');
const { resolvePython } = require('./python');
const {
  probeVideo,
  extractAudioWav,
  decodeAndTrimCueToPcm,
  applyAtempoToPcm,
  assembleMasterVoiceWav,
  muxVoiceOnly,
  muxVoiceWithBgm,
} = require('./media');

const GAP_MS = 80;
const TTS_CONCURRENCY = 3;
const TTS_CUE_TIMEOUT_MS = 40000;

let sharedTtsWorker = null;

function getSharedTtsWorker(scriptPath, rootDir) {
  if (sharedTtsWorker && !sharedTtsWorker.closed && sharedTtsWorker.proc && !sharedTtsWorker.proc.killed && sharedTtsWorker.proc.exitCode === null) {
    return sharedTtsWorker;
  }
  sharedTtsWorker = new EdgeTtsWorker(scriptPath, rootDir);
  return sharedTtsWorker;
}

function runVocalSeparation({ inputWav, outputWav, modelPath, scriptPath, rootDir, onProgress }) {
  const py = resolvePython('separate', rootDir);
  return new Promise((resolve, reject) => {
    const proc = spawn(
      py.exe,
      [scriptPath, '--input', inputWav, '--output', outputWav, '--model', modelPath],
      { windowsHide: true, env: py.env }
    );

    let stderr = '';
    const rl = readline.createInterface({ input: proc.stdout });
    rl.on('line', (line) => {
      const m = line.trim().match(/^PROGRESS:(\d+)/);
      if (m && onProgress) {
        onProgress(Math.max(0, Math.min(100, parseInt(m[1], 10))));
      }
    });

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 16000) stderr = stderr.slice(-8000);
    });

    proc.on('error', (err) => reject(err));
    proc.on('close', (code) => {
      rl.close();
      if (code === 0 && fs.existsSync(outputWav)) {
        resolve(outputWav);
      } else {
        reject(new Error(`Vocal separation failed (code ${code}): ${stderr.slice(-600)}`));
      }
    });
  });
}

class EdgeTtsWorker {
  constructor(scriptPath, rootDir) {
    const py = resolvePython('tts', rootDir);
    this.proc = spawn(py.exe, [scriptPath, '--worker'], {
      windowsHide: true,
      env: py.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = '';

    this.rl = readline.createInterface({ input: this.proc.stdout });
    this.rl.on('line', (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg.quit) return;
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      if (waiter.timer) clearTimeout(waiter.timer);
      if (msg.ok) {
        waiter.resolve({ out: msg.out, skipped: Boolean(msg.skipped) });
      } else {
        waiter.reject(new Error(msg.error || 'Edge-TTS worker error'));
      }
    });

    this.proc.stderr.on('data', (chunk) => {
      this.stderr += chunk.toString();
      if (this.stderr.length > 8000) this.stderr = this.stderr.slice(-4000);
    });

    this.proc.on('close', (code) => {
      this.closed = true;
      if (sharedTtsWorker === this) sharedTtsWorker = null;
      for (const [, waiter] of this.pending) {
        if (waiter.timer) clearTimeout(waiter.timer);
        waiter.reject(new Error(`Edge-TTS worker stopped (code ${code}): ${this.stderr.slice(-400)}`));
      }
      this.pending.clear();
    });
  }

  synthesize({ text, voice, rate, pitch = '+0Hz', out }) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        this.closed = true;
        if (sharedTtsWorker === this) sharedTtsWorker = null;
        try {
          if (!this.proc.killed) this.proc.kill();
        } catch {}
        reject(new Error('Edge-TTS cue synthesis timed out'));
      }, TTS_CUE_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      const payload = JSON.stringify({ id, text, voice, rate, pitch, out }) + '\n';
      this.proc.stdin.write(payload, 'utf8');
    });
  }

  close() {
    try {
      this.proc.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n');
      this.proc.stdin.end();
    } catch {}
    setTimeout(() => {
      try {
        if (!this.proc.killed) this.proc.kill();
      } catch {}
    }, 800);
  }
}

function estimateInitialRatePct(text, availableMs) {
  const estNormalMs = Math.max(550, text.length * 76);
  if (estNormalMs <= availableMs * 0.92) {
    return 8;
  }
  const neededPct = Math.round(((estNormalMs / availableMs) - 1) * 100);
  return Math.max(12, Math.min(65, neededPct));
}

function formatRate(pct) {
  const rounded = Math.max(-25, Math.min(65, Math.round(pct)));
  return rounded >= 0 ? `+${rounded}%` : `${rounded}%`;
}

let cachedRvcOnnxBackend = null;

function hasRvcOnnxBackend(rvcScript, rootDir) {
  if (cachedRvcOnnxBackend !== null) return cachedRvcOnnxBackend;
  try {
    const py = resolvePython('rvc', rootDir);
    execFileSync(py.exe, [rvcScript, '--check'], {
      windowsHide: true,
      env: py.env,
      timeout: 5000,
      stdio: 'ignore',
    });
    cachedRvcOnnxBackend = true;
  } catch {
    cachedRvcOnnxBackend = false;
  }
  return cachedRvcOnnxBackend;
}

function runRvcOnnxConvert({ inputAudio, outputWav, modelPath, scriptPath, rootDir }) {
  const py = resolvePython('rvc', rootDir);
  return new Promise((resolve, reject) => {
    const proc = spawn(
      py.exe,
      [scriptPath, '--input', inputAudio, '--output', outputWav, '--model', modelPath],
      { windowsHide: true, env: py.env }
    );
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 4000) stderr = stderr.slice(-2000);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(outputWav)) {
        resolve(outputWav);
      } else {
        reject(new Error(`RVC ONNX failed (code ${code}): ${stderr.slice(-400)}`));
      }
    });
  });
}

async function runPool(items, concurrency, workerFn) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function runner() {
    while (true) {
      const i = nextIndex++;
      if (i >= items.length) break;
      results[i] = await workerFn(items[i], i);
    }
  }

  const runners = [];
  const count = Math.min(concurrency, items.length);
  for (let r = 0; r < count; r++) {
    runners.push(runner());
  }
  await Promise.all(runners);
  return results;
}

async function runDubbingPipeline({
  videoPath,
  videoLabel,
  srtText,
  keepBgm,
  bgmVolume,
  videoEditor = null,
  ttsLang = 'km',
  rootDir,
  onProgress,
}) {
  let lastReported = 0;
  const report = (pct, stage) => {
    const clamped = Math.max(lastReported, Math.min(100, Math.round(pct)));
    lastReported = clamped;
    if (onProgress) onProgress(clamped, stage);
  };

  if (!videoPath || !fs.existsSync(videoPath)) {
    throw new Error('Video file does not exist.');
  }

  const cues = parseSrt(srtText, { keepCjk: ttsLang === 'zh', ttsLang });
  if (cues.length === 0) {
    throw new Error('INVALID_SRT');
  }

  report(2, 'analyzing');
  const meta = await probeVideo(videoPath);
  const videoDurationMs = Math.round((meta.durationSec || 0) * 1000);

  const jobDir = path.join(rootDir, 'temp', `dub_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  fs.mkdirSync(jobDir, { recursive: true });

  const modelPath = path.join(rootDir, 'models', 'demucs');
  const rvcDir = path.join(rootDir, 'models', 'rvc');
  const sepScript = path.join(rootDir, 'scripts', 'separate_vocals.py');
  const ttsScript = path.join(rootDir, 'scripts', 'edge_tts_synth.py');
  const rvcScript = path.join(rootDir, 'scripts', 'rvc_onnx_convert.py');
  const rvcEnabled = fs.existsSync(rvcDir) && hasRvcOnnxBackend(rvcScript, rootDir);

  const doVocalSep = Boolean(keepBgm && meta.hasAudio);
  let sepPct = doVocalSep ? 0 : 100;
  let ttsPct = 0;

  const emitCombined = (stage) => {
    // 5% base + (25% VocalSep + 60% TTS when BGM ON, or 85% TTS when BGM OFF) -> reaches 90% before muxing
    const combined = doVocalSep
      ? 5 + sepPct * 0.25 + ttsPct * 0.60
      : 5 + ttsPct * 0.85;
    report(combined, stage);
  };

  try {
    if (doVocalSep && !fs.existsSync(modelPath)) {
      fs.mkdirSync(modelPath, { recursive: true });
    }

    report(5, doVocalSep ? 'separating_and_synthesizing' : 'synthesizing');

    // Run GPU Vocal Separation AND Parallel Edge-TTS simultaneously!
    const vocalSepPromise = doVocalSep
      ? (async () => {
          const rawWav = path.join(jobDir, 'orig_audio.wav');
          await extractAudioWav(videoPath, rawWav);
          sepPct = 10;
          emitCombined('separating_vocals');

          const bgmOut = path.join(jobDir, 'instrumental.wav');
          await runVocalSeparation({
            inputWav: rawWav,
            outputWav: bgmOut,
            modelPath,
            scriptPath: sepScript,
            rootDir,
            onProgress: (p) => {
              sepPct = 10 + p * 0.9;
              emitCombined('separating_vocals');
            },
          });
          sepPct = 100;
          emitCombined('synthesizing');
          return bgmOut;
        })()
      : Promise.resolve(null);

    const ttsPromise = (async () => {
      getSharedTtsWorker(ttsScript, rootDir);
      let completedCount = 0;

      return await runPool(cues, TTS_CONCURRENCY, async (cue, i) => {
          const nextCue = cues[i + 1];
          const availableMs = nextCue
            ? Math.max(450, nextCue.startMs - cue.startMs - GAP_MS)
            : Math.max(900, cue.endMs - cue.startMs + 400);

          const profile = cue.profile || { role: 'male', pitch: '+0Hz', rateOffset: 0, formantFactor: 1.0, lowpassHz: 0 };
          const rvcModelFile = path.join(rvcDir, `${profile.role}.onnx`);
          const useRvcForCue = rvcEnabled && fs.existsSync(rvcModelFile);

          const baseRatePct = estimateInitialRatePct(cue.text, availableMs);
          const ratePct = useRvcForCue
            ? baseRatePct
            : Math.max(-25, Math.min(65, baseRatePct + (profile.rateOffset || 0)));
          const cuePitch = useRvcForCue ? '+0Hz' : (profile.pitch || '+0Hz');

          const mp3Path = path.join(jobDir, `cue_${i}_a.mp3`);
          let pcmPath = path.join(jobDir, `cue_${i}_a.pcm`);

          let synthRes;
          try {
            synthRes = await getSharedTtsWorker(ttsScript, rootDir).synthesize({
              text: cue.text,
              voice: cue.voice,
              rate: formatRate(ratePct),
              pitch: cuePitch,
              out: mp3Path,
            });
          } catch {
            // Respawn fresh worker and retry once if a single cue timed out or worker died
            synthRes = await getSharedTtsWorker(ttsScript, rootDir).synthesize({
              text: cue.text,
              voice: cue.voice,
              rate: formatRate(ratePct),
              pitch: cuePitch,
              out: mp3Path,
            }).catch(() => ({ skipped: true }));
          }

          if (synthRes.skipped) {
            completedCount++;
            ttsPct = (completedCount / cues.length) * 100;
            emitCombined('synthesizing');
            return null;
          }

          let audioForDecode = mp3Path;
          let decodeProfile = profile;
          if (useRvcForCue) {
            const rvcWav = path.join(jobDir, `cue_${i}_rvc_a.wav`);
            try {
              await runRvcOnnxConvert({
                inputAudio: mp3Path,
                outputWav: rvcWav,
                modelPath: rvcModelFile,
                scriptPath: rvcScript,
                rootDir,
              });
              audioForDecode = rvcWav;
              decodeProfile = null;
            } catch {
              // Fallback to Edge-TTS + FFmpeg Formant if RVC conversion fails for a cue
              audioForDecode = mp3Path;
              decodeProfile = profile;
            }
          }

          let durMs = await decodeAndTrimCueToPcm(audioForDecode, pcmPath, decodeProfile);

          // Only do a second network TTS call when significantly over slot (> 1.28x);
          // mild overruns (<= 1.28x) are instantly fixed locally by pitch-preserving atempo!
          if (durMs > availableMs * 1.28 && ratePct < 65) {
            const ratio = durMs / availableMs;
            const boostedRate = Math.min(
              65,
              Math.max(ratePct + 15, Math.round(((1 + ratePct / 100) * ratio - 1) * 100))
            );
            if (boostedRate > ratePct) {
              const mp3Retry = path.join(jobDir, `cue_${i}_b.mp3`);
              const pcmRetry = path.join(jobDir, `cue_${i}_b.pcm`);
              const retryRes = await getSharedTtsWorker(ttsScript, rootDir).synthesize({
                text: cue.text,
                voice: cue.voice,
                rate: formatRate(boostedRate),
                pitch: cuePitch,
                out: mp3Retry,
              }).catch(() => ({ skipped: true }));
              if (!retryRes.skipped) {
                let retryAudio = mp3Retry;
                let retryProfile = profile;
                if (useRvcForCue) {
                  const rvcRetryWav = path.join(jobDir, `cue_${i}_rvc_b.wav`);
                  try {
                    await runRvcOnnxConvert({
                      inputAudio: mp3Retry,
                      outputWav: rvcRetryWav,
                      modelPath: rvcModelFile,
                      scriptPath: rvcScript,
                      rootDir,
                    });
                    retryAudio = rvcRetryWav;
                    retryProfile = null;
                  } catch {
                    retryAudio = mp3Retry;
                    retryProfile = profile;
                  }
                }
                const retryDur = await decodeAndTrimCueToPcm(retryAudio, pcmRetry, retryProfile);
                if (retryDur > 0 && retryDur < durMs) {
                  pcmPath = pcmRetry;
                  durMs = retryDur;
                }
              }
            }
          }

          if (durMs > availableMs) {
            const neededFactor = Math.min(1.32, durMs / availableMs);
            if (neededFactor > 1.03) {
              const tempoPcm = path.join(jobDir, `cue_${i}_t.pcm`);
              const tempoDur = await applyAtempoToPcm(pcmPath, tempoPcm, neededFactor);
              if (tempoDur > 0) {
                pcmPath = tempoPcm;
                durMs = tempoDur;
              }
            }
          }

          completedCount++;
          ttsPct = (completedCount / cues.length) * 100;
          emitCombined('synthesizing');

          return {
            index: cue.index,
            startMs: cue.startMs,
            pcmPath,
            durationMs: durMs,
          };
        });
    })();

    const [bgmWavPath, rawCueResults] = await Promise.all([vocalSepPromise, ttsPromise]);

    // Apply HARD ZERO-OVERLAP TIMELINE RULE strictly in cue order
    const placedCues = [];
    let cursorMs = 0;
    for (const item of rawCueResults) {
      if (!item) continue;
      const actualStartMs = Math.max(item.startMs, cursorMs);
      cursorMs = actualStartMs + item.durationMs + GAP_MS;
      placedCues.push({
        index: item.index,
        pcmPath: item.pcmPath,
        actualStartMs,
        durationMs: item.durationMs,
      });
    }

    if (placedCues.length === 0) {
      throw new Error('Edge-TTS could not synthesize any cues. Please check internet connection or SRT content.');
    }

    report(91, 'muxing');
    const masterVoiceWav = path.join(jobDir, 'master_voice.wav');
    assembleMasterVoiceWav(placedCues, videoDurationMs, masterVoiceWav);
    report(94, 'muxing');

    const outputDir = path.join(rootDir, 'output');
    fs.mkdirSync(outputDir, { recursive: true });
    const rawName = sanitizeFilename(path.parse(videoPath).name);
    const outMp4Path = path.join(outputDir, `${rawName}_dubbed.mp4`);

    let subtitleSrtPath = null;
    if (videoEditor && videoEditor.subtitle && videoEditor.subtitle.enabled) {
      subtitleSrtPath = path.join(jobDir, 'burn_subtitles.srt');
      fs.writeFileSync(subtitleSrtPath, serializeSrt(cues, { includeRoleTags: false }), 'utf8');
    }

    const muxOpts = { videoEditor, subtitleSrtPath, meta };
    if (doVocalSep && bgmWavPath) {
      await muxVoiceWithBgm(videoPath, masterVoiceWav, bgmWavPath, bgmVolume, outMp4Path, muxOpts);
    } else {
      await muxVoiceOnly(videoPath, masterVoiceWav, outMp4Path, muxOpts);
    }

    const outMeta = await probeVideo(outMp4Path).catch(() => ({ durationSec: meta.durationSec }));
    report(100, 'done');

    return {
      outputPath: outMp4Path,
      cueCount: placedCues.length,
      cues: cues.map((c) => ({
        index: c.index,
        startMs: c.startMs,
        endMs: c.endMs,
        role: c.role || 'male',
        text: c.text,
      })),
      durationSec: outMeta.durationSec || meta.durationSec,
      usedBgm: doVocalSep,
      label: videoLabel,
    };
  } finally {
    try {
      fs.rmSync(jobDir, { recursive: true, force: true });
    } catch {}
  }
}

async function synthesizeSingleCue({ text, role = 'male', startMs = 0, endMs = 2000, ttsLang = 'km', rootDir }) {
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    throw new Error('EMPTY_CUE_TEXT');
  }
  const profile = ROLE_PROFILES[role] || ROLE_PROFILES.male;
  const ttsScript = path.join(rootDir, 'scripts', 'edge_tts_synth.py');
  const rvcScript = path.join(rootDir, 'scripts', 'rvc_onnx_convert.py');
  const rvcDir = path.join(rootDir, 'models', 'rvc');
  const rvcEnabled = fs.existsSync(rvcDir) && hasRvcOnnxBackend(rvcScript, rootDir);
  const rvcModelFile = path.join(rvcDir, `${profile.role}.onnx`);
  const useRvc = rvcEnabled && fs.existsSync(rvcModelFile);

  const previewDir = path.join(rootDir, 'temp', 'cue_preview');
  fs.mkdirSync(previewDir, { recursive: true });
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const mp3Path = path.join(previewDir, `cue_${stamp}.mp3`);
  const pcmPath = path.join(previewDir, `cue_${stamp}.pcm`);
  const wavPath = path.join(previewDir, `cue_${stamp}.wav`);

  const availableMs = Math.max(600, (Number(endMs) || 2000) - (Number(startMs) || 0));
  const baseRatePct = estimateInitialRatePct(cleanText, availableMs);
  const ratePct = useRvc ? baseRatePct : Math.max(-25, Math.min(65, baseRatePct + (profile.rateOffset || 0)));
  const pitch = useRvc ? '+0Hz' : (profile.pitch || '+0Hz');

  const worker = getSharedTtsWorker(ttsScript, rootDir);
  const res = await worker.synthesize({
    text: cleanText,
    voice: getVoiceForRole(profile.role, ttsLang),
    rate: formatRate(ratePct),
    pitch,
    out: mp3Path,
  });
  if (res.skipped) {
    throw new Error('Edge-TTS returned empty audio for this cue.');
  }

  let audioForDecode = mp3Path;
  let decodeProfile = profile;
  if (useRvc) {
    const rvcWav = path.join(previewDir, `cue_${stamp}_rvc.wav`);
    try {
      await runRvcOnnxConvert({
        inputAudio: mp3Path,
        outputWav: rvcWav,
        modelPath: rvcModelFile,
        scriptPath: rvcScript,
        rootDir,
      });
      audioForDecode = rvcWav;
      decodeProfile = null;
    } catch {
      audioForDecode = mp3Path;
      decodeProfile = profile;
    }
  }

  const durMs = await decodeAndTrimCueToPcm(audioForDecode, pcmPath, decodeProfile);
  assembleMasterVoiceWav([{ pcmPath, actualStartMs: 0, durationMs: durMs }], Math.max(300, durMs), wavPath);
  try {
    if (fs.existsSync(mp3Path)) fs.unlinkSync(mp3Path);
    if (fs.existsSync(pcmPath)) fs.unlinkSync(pcmPath);
  } catch {}
  return { audioPath: wavPath, durationMs: durMs };
}

function shutdownTtsWorker() {
  if (sharedTtsWorker) {
    sharedTtsWorker.close();
    sharedTtsWorker = null;
  }
}

module.exports = {
  runDubbingPipeline,
  synthesizeSingleCue,
  shutdownTtsWorker,
};
