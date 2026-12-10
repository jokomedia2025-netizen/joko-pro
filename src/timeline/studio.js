(() => {
  'use strict';

  const joko = window.joko;
  let uidCounter = 1;
  const nextId = (p = 'clip') => `${p}_${Date.now().toString(36)}_${uidCounter++}`;

  const state = {
    title: 'គម្រោងថ្មី',
    width: 1080,
    height: 1920,
    fps: 30,
    zoom: 65, // px per second
    snap: true,
    playhead: 0,
    playing: false,
    selectedClipId: null,
    clipboardClip: null,
    clipboardAttr: null,
    mediaItems: [],
    srtCues: [],
    tracks: [
      { id: 't1', name: 'អក្សរ / Text', type: 'text', icon: '𝐓', locked: false, hidden: false, muted: false, solo: false },
      { id: 'v1', name: 'វីដេអូ / Video', type: 'video', icon: '🎬', locked: false, hidden: false, muted: false, solo: false },
      { id: 'a1', name: 'សំឡេង / Audio', type: 'audio', icon: '🔊', locked: false, hidden: false, muted: false, solo: false },
    ],
    clips: [],
    undoStack: [],
    redoStack: [],
  };

  // DOM refs
  const previewVideo = document.getElementById('previewVideo');
  const previewImage = document.getElementById('previewImage');
  const previewTextOverlay = document.getElementById('previewTextOverlay');
  const playerEmptyHint = document.getElementById('playerEmptyHint');
  const playerViewport = document.getElementById('playerViewport');
  const timecodeDisplay = document.getElementById('timecodeDisplay');
  const btnPlayPause = document.getElementById('btnPlayPause');
  const tlHeaders = document.getElementById('tlHeaders');
  const tlScroll = document.getElementById('tlScroll');
  const tlCanvasWrap = document.getElementById('tlCanvasWrap');
  const tlRuler = document.getElementById('tlRuler');
  const tlTracks = document.getElementById('tlTracks');
  const tlPlayhead = document.getElementById('tlPlayhead');
  const clipCtxMenu = document.getElementById('clipCtxMenu');
  const mediaBin = document.getElementById('mediaBin');
  const audioBin = document.getElementById('audioBin');
  const srtCueList = document.getElementById('srtCueList');
  const projectTitle = document.getElementById('projectTitle');

  // Audio playback pool for separated / independent audio clips
  const audioPlayers = new Map();
  let lastVideoSrc = '';
  let rafId = null;
  let lastFrameTs = 0;

  function pushUndo() {
    const snap = JSON.stringify({ tracks: state.tracks, clips: state.clips });
    if (state.undoStack[state.undoStack.length - 1] !== snap) {
      state.undoStack.push(snap);
      if (state.undoStack.length > 40) state.undoStack.shift();
      state.redoStack = [];
    }
  }

  function undo() {
    if (!state.undoStack.length) return;
    state.redoStack.push(JSON.stringify({ tracks: state.tracks, clips: state.clips }));
    const prev = JSON.parse(state.undoStack.pop());
    state.tracks = prev.tracks;
    state.clips = prev.clips;
    renderAll();
  }

  function redo() {
    if (!state.redoStack.length) return;
    state.undoStack.push(JSON.stringify({ tracks: state.tracks, clips: state.clips }));
    const next = JSON.parse(state.redoStack.pop());
    state.tracks = next.tracks;
    state.clips = next.clips;
    renderAll();
  }

  function formatTime(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = Math.floor(s % 60);
    const tenths = Math.floor((s % 1) * 10);
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
  }

  function getTotalDuration() {
    let maxEnd = 10;
    for (const c of state.clips) {
      const end = c.start + c.duration;
      if (end > maxEnd) maxEnd = end;
    }
    return maxEnd;
  }

  function getSelectedClip() {
    return state.clips.find((c) => c.id === state.selectedClipId) || null;
  }

  function getTrackEnd(trackId) {
    let end = 0;
    for (const c of state.clips) {
      if (c.trackId === trackId) end = Math.max(end, c.start + c.duration);
    }
    return end;
  }

  function makeClipDefaults(base) {
    return {
      id: nextId(base.type || 'clip'),
      trackId: base.trackId || 'v1',
      type: base.type || 'video',
      name: base.name || 'Clip',
      filePath: base.filePath || '',
      start: base.start ?? 0,
      duration: base.duration ?? 5,
      trimStart: base.trimStart ?? 0,
      sourceDuration: base.sourceDuration ?? base.duration ?? 5,
      hasAudio: base.hasAudio ?? true,
      audioDetached: base.audioDetached ?? false,
      disabled: false,
      muted: false,
      scale: 100,
      posX: 0,
      posY: base.type === 'text' ? 82 : 0,
      rotation: 0,
      flipH: false,
      volume: 100,
      fadeIn: 0,
      fadeOut: 0,
      speed: 1,
      brightness: 0,
      contrast: 0,
      saturation: 0,
      filterPreset: '',
      colorTag: '',
      text: base.text || '',
      fontSize: base.fontSize || 44,
      color: base.color || '#ffffff',
      thumbs: base.thumbs || [],
      peaks: base.peaks || [],
    };
  }

  async function addMediaFileToProject(filePath, autoAddToTimeline = true) {
    if (!filePath) return null;
    const ext = filePath.split('.').pop().toLowerCase();
    const isAudio = ['mp3', 'wav', 'aac', 'm4a', 'ogg', 'flac'].includes(ext);
    const isImage = ['png', 'jpg', 'jpeg', 'webp'].includes(ext);
    const type = isAudio ? 'audio' : isImage ? 'image' : 'video';
    const name = filePath.split(/[\\/]/).pop();

    let info = { duration: isImage ? 4 : 10, hasAudio: !isImage };
    try {
      const probed = await joko.timelineProbe(filePath);
      if (probed) info = { ...info, ...probed };
    } catch {}

    const item = {
      id: nextId('media'),
      type,
      name,
      filePath,
      duration: Math.max(0.5, Number(info.duration) || 5),
      hasAudio: info.hasAudio !== false,
      thumbs: [],
      peaks: [],
    };

    state.mediaItems.push(item);
    renderMediaBins();

    // Load filmstrip / waveform asynchronously so UI stays snappy
    if (type === 'video') {
      joko.timelineThumbnails(filePath, 10).then((thumbs) => {
        item.thumbs = thumbs || [];
        state.clips.forEach((c) => { if (c.filePath === filePath && !c.thumbs.length) c.thumbs = item.thumbs; });
        renderMediaBins();
        renderTracks();
      }).catch(() => {});
    } else if (type === 'audio') {
      joko.timelineWaveform(filePath, 320).then((peaks) => {
        item.peaks = peaks || [];
        state.clips.forEach((c) => { if (c.filePath === filePath && !c.peaks.length) c.peaks = item.peaks; });
        renderTracks();
      }).catch(() => {});
    }

    if (autoAddToTimeline) {
      pushUndo();
      const targetTrack = type === 'audio' ? 'a1' : 'v1';
      const startPos = getTrackEnd(targetTrack);
      const clip = makeClipDefaults({
        trackId: targetTrack,
        type,
        name,
        filePath,
        start: startPos,
        duration: item.duration,
        sourceDuration: item.duration,
        hasAudio: item.hasAudio,
        thumbs: item.thumbs,
        peaks: item.peaks,
      });
      state.clips.push(clip);
      state.selectedClipId = clip.id;
      renderAll();
      syncPreviewAtPlayhead(true);
    }
    return item;
  }

  function renderMediaBins() {
    mediaBin.innerHTML = '';
    audioBin.innerHTML = '';
    for (const m of state.mediaItems) {
      const card = document.createElement('div');
      card.className = 'media-card';
      const thumbHtml = m.thumbs?.[0]
        ? `<img src="${joko.toMediaUrl(m.thumbs[0])}" />`
        : (m.type === 'image' ? `<img src="${joko.toMediaUrl(m.filePath)}" />` : (m.type === 'audio' ? '🎵' : '🎬'));
      card.innerHTML = `
        <div class="mc-thumb">${thumbHtml}</div>
        <div class="mc-name" title="${m.name}">${m.name}</div>
        <div class="mc-dur">${formatTime(m.duration)}</div>
      `;
      card.addEventListener('click', () => {
        pushUndo();
        const trackId = m.type === 'audio' ? 'a1' : 'v1';
        const clip = makeClipDefaults({
          trackId,
          type: m.type,
          name: m.name,
          filePath: m.filePath,
          start: state.playhead,
          duration: m.duration,
          sourceDuration: m.duration,
          hasAudio: m.hasAudio,
          thumbs: m.thumbs,
          peaks: m.peaks,
        });
        state.clips.push(clip);
        state.selectedClipId = clip.id;
        renderAll();
      });
      if (m.type === 'audio') audioBin.appendChild(card);
      else mediaBin.appendChild(card);
    }
  }

  function renderSrtList() {
    srtCueList.innerHTML = '';
    state.srtCues.forEach((cue, i) => {
      const el = document.createElement('div');
      el.className = 'srt-cue-item';
      el.innerHTML = `<div class="srt-cue-time">#${i + 1} · ${formatTime(cue.startSec)} → ${formatTime(cue.endSec)}</div><div>${cue.text || ''}</div>`;
      el.addEventListener('click', () => {
        state.playhead = cue.startSec;
        updatePlayheadUI();
        syncPreviewAtPlayhead(true);
      });
      srtCueList.appendChild(el);
    });
  }

  function pushSrtCuesToTextTrack() {
    if (!state.srtCues.length) {
      alert('មិនទាន់មានឃ្លា SRT ទេ! សូមនាំចូលឯកសារ .SRT ជាមុនសិន។');
      return;
    }
    pushUndo();
    state.clips = state.clips.filter((c) => c.trackId !== 't1');
    for (const cue of state.srtCues) {
      const dur = Math.max(0.2, (cue.endSec || 0) - (cue.startSec || 0));
      state.clips.push(makeClipDefaults({
        trackId: 't1',
        type: 'text',
        name: (cue.text || '').slice(0, 24),
        start: cue.startSec || 0,
        duration: dur,
        sourceDuration: dur,
        text: cue.text || '',
        fontSize: 44,
        posY: 82,
      }));
    }
    renderAll();
    syncPreviewAtPlayhead(true);
  }

  // ==================== SEPARATE AUDIO & LIP-SYNC SPLIT ====================
  async function separateOrRestoreAudio(clip) {
    if (!clip || clip.type !== 'video') return;
    if (clip.audioDetached) {
      pushUndo();
      clip.audioDetached = false;
      renderAll();
      syncPreviewAtPlayhead(true);
      return;
    }
    try {
      const wavPath = await joko.timelineExtractAudio(clip.filePath);
      const peaks = await joko.timelineWaveform(wavPath, 360);
      pushUndo();
      clip.audioDetached = true;
      const aClip = makeClipDefaults({
        trackId: 'a1',
        type: 'audio',
        name: `🔊 ${clip.name}`,
        filePath: wavPath,
        start: clip.start,
        duration: clip.duration,
        trimStart: clip.trimStart,
        sourceDuration: clip.sourceDuration,
        speed: clip.speed,
        volume: clip.volume,
        peaks,
      });
      state.clips.push(aClip);
      state.selectedClipId = aClip.id;
      renderAll();
      syncPreviewAtPlayhead(true);
    } catch (err) {
      alert(`ផ្ដាច់សំឡេងមិនបានជោគជ័យ៖ ${err.message}`);
    }
  }

  async function splitAudioBySrtForLipSync() {
    if (!state.srtCues.length) {
      alert('មិនទាន់មានឃ្លា SRT ទេ! សូមនាំចូលឯកសារ .SRT ឬបើកពី Joko Pro ដែលមាន Subtitle សិន។');
      return;
    }
    // Auto-detach audio from main video if no audio clip exists yet
    let audioClips = state.clips.filter((c) => c.type === 'audio' && !c.disabled);
    if (!audioClips.length) {
      const vClip = state.clips.find((c) => c.type === 'video' && !c.disabled);
      if (vClip) {
        await separateOrRestoreAudio(vClip);
        audioClips = state.clips.filter((c) => c.type === 'audio' && !c.disabled);
      }
    }
    if (!audioClips.length) {
      alert('សូមនាំចូលវីដេអូ ឬសំឡេងជាមុនសិន!');
      return;
    }

    pushUndo();
    const target = audioClips[0];
    const remaining = state.clips.filter((c) => c.id !== target.id);

    for (let i = 0; i < state.srtCues.length; i++) {
      const cue = state.srtCues[i];
      const s = Math.max(target.start, cue.startSec);
      const e = Math.min(target.start + target.duration, cue.endSec);
      if (e - s < 0.1) continue;
      const offsetInTarget = (s - target.start) * (target.speed || 1);
      const segDur = e - s;
      remaining.push(makeClipDefaults({
        trackId: target.trackId,
        type: 'audio',
        name: `#${i + 1} ${(cue.text || '').slice(0, 22)}`,
        filePath: target.filePath,
        start: s,
        duration: segDur,
        trimStart: target.trimStart + offsetInTarget,
        sourceDuration: target.sourceDuration,
        speed: target.speed || 1,
        volume: target.volume ?? 100,
        peaks: target.peaks,
      }));
    }
    state.clips = remaining;
    // Also ensure text track has SRT cues for visual reference
    if (!state.clips.some((c) => c.trackId === 't1')) {
      for (const cue of state.srtCues) {
        const dur = Math.max(0.2, cue.endSec - cue.startSec);
        state.clips.push(makeClipDefaults({
          trackId: 't1',
          type: 'text',
          name: (cue.text || '').slice(0, 24),
          start: cue.startSec,
          duration: dur,
          sourceDuration: dur,
          text: cue.text || '',
        }));
      }
    }
    renderAll();
    alert(`បានបំបែកសំឡេងជា ${state.srtCues.length} ឃ្លារួចរាល់!\nបងអាចអូសឃ្លាសំឡេងឆ្វេង/ស្ដាំ ឬកែល្បឿននៅផ្ទាំងខាងស្ដាំ ដើម្បីតម្រឹមមាត់ (Lip-Sync)។`);
  }

  // ==================== TIMELINE RENDERING ====================
  function renderHeaders() {
    tlHeaders.innerHTML = '<div class="tl-corner">Tracks</div>';
    for (const tr of state.tracks) {
      const row = document.createElement('div');
      row.className = `th-row track-${tr.type}`;
      row.innerHTML = `
        <span class="th-name">${tr.icon} ${tr.name}</span>
        <div class="th-ctrls">
          <button class="th-btn ${tr.locked ? 'active' : ''}" data-act="lock" title="Lock">🔒</button>
          <button class="th-btn ${tr.hidden ? 'active' : ''}" data-act="hide" title="Hide">👁</button>
          <button class="th-btn ${tr.muted ? 'active' : ''}" data-act="mute" title="Mute">🔇</button>
        </div>
      `;
      row.querySelector('[data-act="lock"]').addEventListener('click', () => { tr.locked = !tr.locked; renderAll(); });
      row.querySelector('[data-act="hide"]').addEventListener('click', () => { tr.hidden = !tr.hidden; renderAll(); syncPreviewAtPlayhead(true); });
      row.querySelector('[data-act="mute"]').addEventListener('click', () => { tr.muted = !tr.muted; renderAll(); syncPreviewAtPlayhead(true); });
      tlHeaders.appendChild(row);
    }
  }

  function renderRuler() {
    const total = getTotalDuration() + 8;
    const widthPx = Math.max(tlScroll.clientWidth, Math.ceil(total * state.zoom));
    tlCanvasWrap.style.width = `${widthPx}px`;
    tlRuler.innerHTML = '';
    const stepSec = state.zoom >= 100 ? 1 : state.zoom >= 45 ? 2 : 5;
    for (let s = 0; s <= total; s += stepSec) {
      const tick = document.createElement('div');
      tick.className = 'ruler-tick';
      tick.style.left = `${s * state.zoom}px`;
      tick.textContent = formatTime(s).slice(3, 8);
      tlRuler.appendChild(tick);
    }
  }

  function drawWaveformOnCanvas(canvas, peaks, widthPx) {
    canvas.width = Math.max(10, Math.round(widthPx));
    canvas.height = 50;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!peaks || !peaks.length) {
      // Fallback visual bars if still computing
      ctx.fillStyle = 'rgba(56, 189, 248, 0.35)';
      for (let x = 0; x < canvas.width; x += 4) {
        const h = 8 + Math.abs(Math.sin(x * 0.18)) * 22;
        ctx.fillRect(x, (50 - h) / 2, 2, h);
      }
      return;
    }
    ctx.fillStyle = '#7dd3fc';
    const barW = 2;
    const gap = 1;
    const stepPx = barW + gap;
    for (let x = 0; x < canvas.width; x += stepPx) {
      const idx = Math.min(peaks.length - 1, Math.floor((x / canvas.width) * peaks.length));
      const amp = Math.max(0.08, peaks[idx]);
      const h = amp * 42;
      ctx.fillRect(x, 46 - h, barW, h);
    }
  }

  function renderTracks() {
    tlTracks.innerHTML = '';
    for (const tr of state.tracks) {
      const lane = document.createElement('div');
      lane.className = `tl-track-lane track-${tr.type} ${tr.locked ? 'locked' : ''}`;
      lane.dataset.trackId = tr.id;

      const laneClips = state.clips.filter((c) => c.trackId === tr.id);
      for (const clip of laneClips) {
        const el = document.createElement('div');
        const wPx = Math.max(14, clip.duration * state.zoom);
        el.className = `tl-clip type-${clip.type} ${clip.id === state.selectedClipId ? 'selected' : ''} ${clip.disabled ? 'disabled' : ''}`;
        el.style.left = `${clip.start * state.zoom}px`;
        el.style.width = `${wPx}px`;
        if (clip.colorTag) el.style.borderColor = clip.colorTag;

        if ((clip.type === 'video' || clip.type === 'image') && clip.thumbs?.length) {
          const thumbsWrap = document.createElement('div');
          thumbsWrap.className = 'clip-thumbs';
          const count = Math.max(1, Math.ceil(wPx / 52));
          for (let i = 0; i < count; i++) {
            const tIdx = Math.min(clip.thumbs.length - 1, Math.floor((i / count) * clip.thumbs.length));
            const img = document.createElement('img');
            img.src = joko.toMediaUrl(clip.thumbs[tIdx]);
            thumbsWrap.appendChild(img);
          }
          el.appendChild(thumbsWrap);
        }

        if (clip.type === 'audio') {
          const cvs = document.createElement('canvas');
          cvs.className = 'clip-wave';
          el.appendChild(cvs);
          drawWaveformOnCanvas(cvs, clip.peaks, wPx);
        }

        const lbl = document.createElement('div');
        lbl.className = 'clip-label';
        lbl.textContent = clip.type === 'text' ? (clip.text || clip.name) : clip.name;
        el.appendChild(lbl);

        if (Math.abs((clip.speed || 1) - 1) > 0.02) {
          const badge = document.createElement('span');
          badge.className = 'clip-badge';
          badge.textContent = `${Number(clip.speed).toFixed(2)}x`;
          el.appendChild(badge);
        }

        const hLeft = document.createElement('div');
        hLeft.className = 'trim-handle left';
        const hRight = document.createElement('div');
        hRight.className = 'trim-handle right';
        el.appendChild(hLeft);
        el.appendChild(hRight);

        attachClipInteractions(el, hLeft, hRight, clip);
        lane.appendChild(el);
      }

      tlTracks.appendChild(lane);
    }
  }

  function snapTime(t, ignoreClipId) {
    if (!state.snap) return Math.max(0, t);
    const threshold = 8 / state.zoom;
    const candidates = [0, state.playhead];
    for (const c of state.clips) {
      if (c.id === ignoreClipId) continue;
      candidates.push(c.start, c.start + c.duration);
    }
    for (const target of candidates) {
      if (Math.abs(t - target) <= threshold) return Math.max(0, target);
    }
    return Math.max(0, t);
  }

  function attachClipInteractions(el, hLeft, hRight, clip) {
    el.addEventListener('mousedown', (e) => {
      if (e.button === 2) return;
      e.stopPropagation();
      state.selectedClipId = clip.id;
      renderTracks();
      updateInspector();

      if (e.target === hLeft || e.target === hRight) return;
      const startX = e.clientX;
      const origStart = clip.start;
      let moved = false;
      pushUndo();

      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        if (Math.abs(dx) > 2) moved = true;
        clip.start = snapTime(origStart + dx / state.zoom, clip.id);
        el.style.left = `${clip.start * state.zoom}px`;
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        if (moved) {
          renderRuler();
          syncPreviewAtPlayhead(true);
        }
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    hLeft.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      pushUndo();
      const startX = e.clientX;
      const origStart = clip.start;
      const origDur = clip.duration;
      const origTrim = clip.trimStart;
      const onMove = (ev) => {
        const dt = (ev.clientX - startX) / state.zoom;
        const maxShift = origDur - 0.15;
        const minShift = -origTrim / (clip.speed || 1);
        const clamped = Math.max(minShift, Math.min(maxShift, dt));
        clip.start = Math.max(0, origStart + clamped);
        clip.duration = origDur - clamped;
        clip.trimStart = origTrim + clamped * (clip.speed || 1);
        renderTracks();
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        syncPreviewAtPlayhead(true);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    hRight.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      pushUndo();
      const startX = e.clientX;
      const origDur = clip.duration;
      const onMove = (ev) => {
        const dt = (ev.clientX - startX) / state.zoom;
        clip.duration = Math.max(0.15, origDur + dt);
        renderTracks();
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        renderRuler();
        syncPreviewAtPlayhead(true);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      state.selectedClipId = clip.id;
      renderTracks();
      updateInspector();
      clipCtxMenu.style.left = `${Math.min(window.innerWidth - 250, e.clientX)}px`;
      clipCtxMenu.style.top = `${Math.min(window.innerHeight - 360, e.clientY)}px`;
      clipCtxMenu.classList.remove('hidden');
    });
  }

  function updatePlayheadUI() {
    tlPlayhead.style.left = `${state.playhead * state.zoom}px`;
    timecodeDisplay.textContent = `${formatTime(state.playhead)} / ${formatTime(getTotalDuration())}`;
  }

  function renderAll() {
    renderHeaders();
    renderRuler();
    renderTracks();
    updatePlayheadUI();
    updateInspector();
  }

  // ==================== REALTIME PREVIEW SYNC ====================
  function buildCssFilter(clip) {
    const b = 1 + (Number(clip.brightness) || 0) / 100;
    const c = 1 + (Number(clip.contrast) || 0) / 100;
    const s = 1 + (Number(clip.saturation) || 0) / 100;
    let extra = '';
    if (clip.filterPreset === 'warm') extra = ' sepia(0.22) saturate(1.12)';
    else if (clip.filterPreset === 'cool') extra = ' hue-rotate(12deg) saturate(0.95)';
    else if (clip.filterPreset === 'vivid') extra = ' saturate(1.38) contrast(1.08)';
    else if (clip.filterPreset === 'cinema') extra = ' contrast(1.14) saturate(0.88)';
    else if (clip.filterPreset === 'bw') extra = ' grayscale(1)';
    return `brightness(${b}) contrast(${c}) saturation(${s})${extra}`;
  }

  function syncPreviewAtPlayhead(forceSeek = false) {
    const t = state.playhead;
    const vTrack = state.tracks.find((tr) => tr.id === 'v1');
    const aTrack = state.tracks.find((tr) => tr.id === 'a1');
    const tTrack = state.tracks.find((tr) => tr.id === 't1');

    const activeV = (!vTrack?.hidden)
      ? state.clips.find((c) => (c.type === 'video' || c.type === 'image') && !c.disabled && t >= c.start && t < c.start + c.duration)
      : null;

    if (!activeV) {
      previewVideo.classList.add('hidden');
      previewImage.classList.add('hidden');
      if (!previewVideo.paused) previewVideo.pause();
      playerEmptyHint.classList.toggle('hidden', state.clips.length > 0);
    } else {
      playerEmptyHint.classList.add('hidden');
      const transformCss = `translate(${activeV.posX || 0}px, ${activeV.posY || 0}px) scale(${(activeV.scale || 100) / 100}) scaleX(${activeV.flipH ? -1 : 1}) rotate(${activeV.rotation || 0}deg)`;
      const filterCss = buildCssFilter(activeV);

      if (activeV.type === 'image') {
        previewVideo.classList.add('hidden');
        if (!previewVideo.paused) previewVideo.pause();
        previewImage.classList.remove('hidden');
        previewImage.src = joko.toMediaUrl(activeV.filePath);
        previewImage.style.transform = transformCss;
        previewImage.style.filter = filterCss;
      } else {
        previewImage.classList.add('hidden');
        previewVideo.classList.remove('hidden');
        const targetSrc = joko.toMediaUrl(activeV.filePath);
        if (lastVideoSrc !== activeV.filePath) {
          lastVideoSrc = activeV.filePath;
          previewVideo.src = targetSrc;
        }
        previewVideo.style.transform = transformCss;
        previewVideo.style.filter = filterCss;
        previewVideo.playbackRate = Math.max(0.25, Math.min(4.0, Number(activeV.speed) || 1));
        const shouldMute = Boolean(activeV.audioDetached || activeV.muted || vTrack?.muted);
        previewVideo.muted = shouldMute;
        previewVideo.volume = Math.max(0, Math.min(1, (Number(activeV.volume ?? 100)) / 100));

        const srcTime = Math.max(0, activeV.trimStart + (t - activeV.start) * (activeV.speed || 1));
        if (forceSeek || Math.abs((previewVideo.currentTime || 0) - srcTime) > 0.25) {
          try { previewVideo.currentTime = srcTime; } catch {}
        }
        if (state.playing && previewVideo.paused) previewVideo.play().catch(() => {});
        if (!state.playing && !previewVideo.paused) previewVideo.pause();
      }
    }

    // Sync independent / separated audio clips
    const activeAudioIds = new Set();
    if (!aTrack?.muted) {
      for (const ac of state.clips) {
        if (ac.type !== 'audio' || ac.disabled || ac.muted) continue;
        if (t >= ac.start && t < ac.start + ac.duration) {
          activeAudioIds.add(ac.id);
          let ap = audioPlayers.get(ac.id);
          if (!ap) {
            ap = new Audio(joko.toMediaUrl(ac.filePath));
            audioPlayers.set(ac.id, ap);
          }
          ap.playbackRate = Math.max(0.25, Math.min(4.0, Number(ac.speed) || 1));
          ap.volume = Math.max(0, Math.min(1, (Number(ac.volume ?? 100)) / 100));
          const srcTime = Math.max(0, ac.trimStart + (t - ac.start) * (ac.speed || 1));
          if (forceSeek || Math.abs((ap.currentTime || 0) - srcTime) > 0.22) {
            try { ap.currentTime = srcTime; } catch {}
          }
          if (state.playing && ap.paused) ap.play().catch(() => {});
          if (!state.playing && !ap.paused) ap.pause();
        }
      }
    }
    for (const [id, ap] of audioPlayers.entries()) {
      if (!activeAudioIds.has(id) && !ap.paused) ap.pause();
    }

    // Sync Text / Subtitle overlay
    const activeTxt = (!tTrack?.hidden)
      ? state.clips.find((c) => c.type === 'text' && !c.disabled && t >= c.start && t < c.start + c.duration)
      : null;
    if (activeTxt && activeTxt.text) {
      previewTextOverlay.classList.remove('hidden');
      previewTextOverlay.textContent = activeTxt.text;
      previewTextOverlay.style.color = activeTxt.color || '#ffffff';
      previewTextOverlay.style.fontSize = `${Math.max(14, Math.round((activeTxt.fontSize || 44) * 0.42))}px`;
      previewTextOverlay.style.top = `${activeTxt.posY || 82}%`;
      previewTextOverlay.style.transform = 'translateY(-50%)';
    } else {
      previewTextOverlay.classList.add('hidden');
    }
  }

  function tickPlayback(ts) {
    if (!state.playing) return;
    if (!lastFrameTs) lastFrameTs = ts;
    const dt = (ts - lastFrameTs) / 1000;
    lastFrameTs = ts;
    state.playhead += dt;
    if (state.playhead >= getTotalDuration()) {
      state.playhead = 0;
      togglePlay(false);
      return;
    }
    updatePlayheadUI();
    syncPreviewAtPlayhead(false);
    rafId = requestAnimationFrame(tickPlayback);
  }

  function togglePlay(forceState) {
    state.playing = typeof forceState === 'boolean' ? forceState : !state.playing;
    btnPlayPause.textContent = state.playing ? '❚❚' : '▶';
    if (state.playing) {
      lastFrameTs = 0;
      syncPreviewAtPlayhead(true);
      rafId = requestAnimationFrame(tickPlayback);
    } else {
      if (rafId) cancelAnimationFrame(rafId);
      syncPreviewAtPlayhead(false);
    }
  }

  // ==================== INSPECTOR ====================
  function updateInspector() {
    const clip = getSelectedClip();
    const inspEmpty = document.getElementById('inspEmpty');
    const panes = document.querySelectorAll('.insp-pane');
    if (!clip) {
      inspEmpty.classList.remove('hidden');
      panes.forEach((p) => p.classList.add('hidden'));
      return;
    }
    inspEmpty.classList.add('hidden');

    // Auto-switch inspector tab if text clip is selected
    const activeTabBtn = document.querySelector('.insp-tab.active');
    let tab = activeTabBtn ? activeTabBtn.dataset.itab : 'video';
    if (clip.type === 'text' && tab === 'video') tab = 'text';
    if (clip.type === 'audio' && tab === 'video') tab = 'audio';
    document.querySelectorAll('.insp-tab').forEach((b) => b.classList.toggle('active', b.dataset.itab === tab));
    panes.forEach((p) => p.classList.toggle('hidden', p.id !== `itab-${tab}`));

    document.getElementById('inpScale').value = clip.scale ?? 100;
    document.getElementById('valScale').textContent = `${clip.scale ?? 100}%`;
    document.getElementById('inpPosX').value = clip.posX ?? 0;
    document.getElementById('inpPosY').value = clip.posY ?? 0;
    document.getElementById('inpRot').value = clip.rotation ?? 0;
    document.getElementById('valRot').textContent = `${clip.rotation ?? 0}°`;

    document.getElementById('inpVol').value = clip.volume ?? 100;
    document.getElementById('valVol').textContent = `${clip.volume ?? 100}%`;
    document.getElementById('inpFadeIn').value = clip.fadeIn ?? 0;
    document.getElementById('inpFadeOut').value = clip.fadeOut ?? 0;

    document.getElementById('inpSpeed').value = clip.speed ?? 1;
    document.getElementById('valSpeed').textContent = `${Number(clip.speed ?? 1).toFixed(2)}x`;

    document.getElementById('inpBright').value = clip.brightness ?? 0;
    document.getElementById('valBright').textContent = clip.brightness ?? 0;
    document.getElementById('inpContrast').value = clip.contrast ?? 0;
    document.getElementById('valContrast').textContent = clip.contrast ?? 0;
    document.getElementById('inpSat').value = clip.saturation ?? 0;
    document.getElementById('valSat').textContent = clip.saturation ?? 0;

    document.getElementById('inpTextContent').value = clip.text ?? '';
    document.getElementById('inpFontSize').value = clip.fontSize ?? 44;
    document.getElementById('inpTextColor').value = clip.color || '#ffffff';
    document.getElementById('inpTextY').value = clip.posY ?? 82;
    document.getElementById('valTextY').textContent = `${clip.posY ?? 82}%`;
  }

  function applySpeedToClip(clip, newSpeed) {
    if (!clip) return;
    const oldSpeed = clip.speed || 1;
    const clamped = Math.max(0.25, Math.min(4.0, Number(newSpeed) || 1));
    const sourceSpan = clip.duration * oldSpeed;
    clip.speed = clamped;
    clip.duration = Math.max(0.15, sourceSpan / clamped);
    renderAll();
    syncPreviewAtPlayhead(true);
  }

  // ==================== EDIT ACTIONS ====================
  function splitSelectedAtPlayhead() {
    const t = state.playhead;
    const targets = state.selectedClipId
      ? state.clips.filter((c) => c.id === state.selectedClipId && t > c.start + 0.05 && t < c.start + c.duration - 0.05)
      : state.clips.filter((c) => t > c.start + 0.05 && t < c.start + c.duration - 0.05);
    if (!targets.length) return;
    pushUndo();
    for (const c of targets) {
      const leftDur = t - c.start;
      const rightDur = c.duration - leftDur;
      const clone = { ...c, id: nextId(c.type), start: t, duration: rightDur, trimStart: c.trimStart + leftDur * (c.speed || 1) };
      c.duration = leftDur;
      state.clips.push(clone);
    }
    renderAll();
  }

  function deleteSelectedClip() {
    if (!state.selectedClipId) return;
    pushUndo();
    state.clips = state.clips.filter((c) => c.id !== state.selectedClipId);
    state.selectedClipId = null;
    renderAll();
    syncPreviewAtPlayhead(true);
  }

  // ==================== WIRE EVENTS ====================
  document.querySelectorAll('.ln-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.ln-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.ltab-pane').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(`ltab-${btn.dataset.ltab}`).classList.add('active');
    });
  });

  document.querySelectorAll('.insp-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.insp-tab').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      updateInspector();
    });
  });

  document.getElementById('btnImportMedia').addEventListener('click', async () => {
    const files = await joko.timelineSelectMedia('media');
    for (const f of files || []) await addMediaFileToProject(f, true);
  });

  document.getElementById('btnImportAudio').addEventListener('click', async () => {
    const files = await joko.timelineSelectMedia('audio');
    for (const f of files || []) await addMediaFileToProject(f, true);
  });

  document.getElementById('btnImportSrt').addEventListener('click', async () => {
    const files = await joko.timelineSelectMedia('srt');
    if (files && files[0]) {
      const cues = await joko.timelineReadSrt(files[0]);
      if (cues && cues.length) {
        state.srtCues = cues;
        renderSrtList();
      }
    }
  });

  document.getElementById('btnPushSrtToTrack').addEventListener('click', pushSrtCuesToTextTrack);
  document.getElementById('btnTopLipSync').addEventListener('click', splitAudioBySrtForLipSync);

  document.getElementById('btnAddText').addEventListener('click', () => {
    pushUndo();
    const clip = makeClipDefaults({
      trackId: 't1',
      type: 'text',
      name: 'អក្សរថ្មី',
      start: state.playhead,
      duration: 3,
      text: 'អក្សរថ្មី',
    });
    state.clips.push(clip);
    state.selectedClipId = clip.id;
    renderAll();
    syncPreviewAtPlayhead(true);
  });

  document.querySelectorAll('.flt-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      const clip = getSelectedClip();
      if (!clip) return;
      pushUndo();
      clip.filterPreset = btn.dataset.preset || '';
      syncPreviewAtPlayhead(false);
    });
  });

  document.getElementById('aspectSelect').addEventListener('change', (e) => {
    const [w, h] = e.target.value.split('x').map(Number);
    state.width = w;
    state.height = h;
    playerViewport.className = 'player-viewport ' + (w > h ? 'ratio-16-9' : w === h ? 'ratio-1-1' : 'ratio-9-16');
    document.getElementById('ratioTag').textContent = w > h ? '16:9' : w === h ? '1:1' : '9:16';
  });

  // Inspector bindings
  const bindRange = (id, prop, suffix, cb) => {
    document.getElementById(id).addEventListener('input', (e) => {
      const clip = getSelectedClip();
      if (!clip) return;
      clip[prop] = Number(e.target.value);
      if (suffix !== null) document.getElementById(id.replace('inp', 'val')).textContent = `${clip[prop]}${suffix}`;
      if (cb) cb(clip);
      syncPreviewAtPlayhead(false);
    });
  };
  bindRange('inpScale', 'scale', '%');
  bindRange('inpRot', 'rotation', '°');
  bindRange('inpVol', 'volume', '%');
  bindRange('inpBright', 'brightness', '');
  bindRange('inpContrast', 'contrast', '');
  bindRange('inpSat', 'saturation', '');
  bindRange('inpTextY', 'posY', '%');

  document.getElementById('inpPosX').addEventListener('input', (e) => {
    const c = getSelectedClip(); if (c) { c.posX = Number(e.target.value) || 0; syncPreviewAtPlayhead(false); }
  });
  document.getElementById('inpPosY').addEventListener('input', (e) => {
    const c = getSelectedClip(); if (c) { c.posY = Number(e.target.value) || 0; syncPreviewAtPlayhead(false); }
  });
  document.getElementById('inpFadeIn').addEventListener('input', (e) => {
    const c = getSelectedClip(); if (c) c.fadeIn = Math.max(0, Number(e.target.value) || 0);
  });
  document.getElementById('inpFadeOut').addEventListener('input', (e) => {
    const c = getSelectedClip(); if (c) c.fadeOut = Math.max(0, Number(e.target.value) || 0);
  });
  document.getElementById('inpSpeed').addEventListener('change', (e) => {
    const c = getSelectedClip(); if (c) { pushUndo(); applySpeedToClip(c, e.target.value); }
  });
  document.querySelectorAll('.spd-pill').forEach((p) => {
    p.addEventListener('click', () => {
      const c = getSelectedClip(); if (c) { pushUndo(); applySpeedToClip(c, p.dataset.spd); }
    });
  });
  document.getElementById('inpTextContent').addEventListener('input', (e) => {
    const c = getSelectedClip(); if (c) { c.text = e.target.value; c.name = e.target.value.slice(0, 24); renderTracks(); syncPreviewAtPlayhead(false); }
  });
  document.getElementById('inpFontSize').addEventListener('input', (e) => {
    const c = getSelectedClip(); if (c) { c.fontSize = Number(e.target.value) || 44; syncPreviewAtPlayhead(false); }
  });
  document.getElementById('inpTextColor').addEventListener('input', (e) => {
    const c = getSelectedClip(); if (c) { c.color = e.target.value; syncPreviewAtPlayhead(false); }
  });

  document.getElementById('btnInspMirror').addEventListener('click', () => {
    const c = getSelectedClip(); if (c) { pushUndo(); c.flipH = !c.flipH; syncPreviewAtPlayhead(false); }
  });
  document.getElementById('btnInspResetVideo').addEventListener('click', () => {
    const c = getSelectedClip(); if (c) { pushUndo(); c.scale = 100; c.posX = 0; c.posY = 0; c.rotation = 0; c.flipH = false; updateInspector(); syncPreviewAtPlayhead(false); }
  });
  document.getElementById('btnInspMute').addEventListener('click', () => {
    const c = getSelectedClip(); if (c) { pushUndo(); c.muted = !c.muted; syncPreviewAtPlayhead(false); }
  });
  document.getElementById('btnInspSeparate').addEventListener('click', () => separateOrRestoreAudio(getSelectedClip()));

  // Transport & Toolbar
  btnPlayPause.addEventListener('click', () => togglePlay());
  document.getElementById('btnStepBack').addEventListener('click', () => { state.playhead = Math.max(0, state.playhead - 1); updatePlayheadUI(); syncPreviewAtPlayhead(true); });
  document.getElementById('btnStepFwd').addEventListener('click', () => { state.playhead = Math.min(getTotalDuration(), state.playhead + 1); updatePlayheadUI(); syncPreviewAtPlayhead(true); });
  document.getElementById('btnUndo').addEventListener('click', undo);
  document.getElementById('btnRedo').addEventListener('click', redo);
  document.getElementById('btnSplit').addEventListener('click', splitSelectedAtPlayhead);
  document.getElementById('btnDelete').addEventListener('click', deleteSelectedClip);
  document.getElementById('btnSeparateAudio').addEventListener('click', () => separateOrRestoreAudio(getSelectedClip()));
  document.getElementById('btnMirror').addEventListener('click', () => {
    const c = getSelectedClip(); if (c) { pushUndo(); c.flipH = !c.flipH; syncPreviewAtPlayhead(false); }
  });
  document.getElementById('btnRotate').addEventListener('click', () => {
    const c = getSelectedClip(); if (c) { pushUndo(); c.rotation = ((c.rotation || 0) + 90) % 360; updateInspector(); syncPreviewAtPlayhead(false); }
  });
  document.getElementById('btnDisableClip').addEventListener('click', () => {
    const c = getSelectedClip(); if (c) { pushUndo(); c.disabled = !c.disabled; renderTracks(); syncPreviewAtPlayhead(true); }
  });
  document.getElementById('btnTrimLeft').addEventListener('click', () => {
    const c = getSelectedClip();
    if (c && state.playhead > c.start && state.playhead < c.start + c.duration - 0.1) {
      pushUndo();
      const dt = state.playhead - c.start;
      c.trimStart += dt * (c.speed || 1);
      c.start = state.playhead;
      c.duration -= dt;
      renderAll();
      syncPreviewAtPlayhead(true);
    }
  });
  document.getElementById('btnTrimRight').addEventListener('click', () => {
    const c = getSelectedClip();
    if (c && state.playhead > c.start + 0.1 && state.playhead < c.start + c.duration) {
      pushUndo();
      c.duration = state.playhead - c.start;
      renderAll();
      syncPreviewAtPlayhead(true);
    }
  });

  const btnMagnet = document.getElementById('btnMagnet');
  btnMagnet.addEventListener('click', () => {
    state.snap = !state.snap;
    btnMagnet.classList.toggle('active', state.snap);
  });

  const zoomSlider = document.getElementById('zoomSlider');
  zoomSlider.addEventListener('input', (e) => {
    state.zoom = Number(e.target.value);
    renderRuler();
    renderTracks();
    updatePlayheadUI();
  });
  document.getElementById('btnZoomOut').addEventListener('click', () => {
    zoomSlider.value = Math.max(15, state.zoom - 15);
    zoomSlider.dispatchEvent(new Event('input'));
  });
  document.getElementById('btnZoomIn').addEventListener('click', () => {
    zoomSlider.value = Math.min(220, state.zoom + 15);
    zoomSlider.dispatchEvent(new Event('input'));
  });

  // Ruler scrubbing
  const scrubFromEvent = (e) => {
    const rect = tlRuler.getBoundingClientRect();
    const x = Math.max(0, e.clientX - rect.left);
    state.playhead = Math.max(0, x / state.zoom);
    updatePlayheadUI();
    syncPreviewAtPlayhead(true);
  };
  tlRuler.addEventListener('mousedown', (e) => {
    scrubFromEvent(e);
    const onMove = (ev) => scrubFromEvent(ev);
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });

  // Context Menu actions
  window.addEventListener('click', () => clipCtxMenu.classList.add('hidden'));
  clipCtxMenu.querySelectorAll('.cdot').forEach((dot) => {
    dot.addEventListener('click', () => {
      const c = getSelectedClip();
      if (c) { pushUndo(); c.colorTag = dot.dataset.color || ''; renderTracks(); }
    });
  });
  clipCtxMenu.querySelectorAll('.ctx-item').forEach((item) => {
    item.addEventListener('click', () => {
      const act = item.dataset.act;
      const c = getSelectedClip();
      if (act === 'copy' && c) state.clipboardClip = JSON.parse(JSON.stringify(c));
      else if (act === 'cut' && c) { state.clipboardClip = JSON.parse(JSON.stringify(c)); deleteSelectedClip(); }
      else if (act === 'paste' && state.clipboardClip) {
        pushUndo();
        const copy = { ...JSON.parse(JSON.stringify(state.clipboardClip)), id: nextId(state.clipboardClip.type), start: state.playhead };
        state.clips.push(copy);
        state.selectedClipId = copy.id;
        renderAll();
      } else if (act === 'copyAttr' && c) {
        state.clipboardAttr = { scale: c.scale, posX: c.posX, posY: c.posY, rotation: c.rotation, flipH: c.flipH, volume: c.volume, speed: c.speed, brightness: c.brightness, contrast: c.contrast, saturation: c.saturation, filterPreset: c.filterPreset };
      } else if (act === 'pasteAttr' && c && state.clipboardAttr) {
        pushUndo();
        Object.assign(c, state.clipboardAttr);
        renderAll();
        syncPreviewAtPlayhead(true);
      } else if (act === 'split') splitSelectedAtPlayhead();
      else if (act === 'separate') separateOrRestoreAudio(c);
      else if (act === 'splitSrt') splitAudioBySrtForLipSync();
      else if (act === 'disable' && c) { pushUndo(); c.disabled = !c.disabled; renderTracks(); syncPreviewAtPlayhead(true); }
      else if (act === 'delete') deleteSelectedClip();
    });
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.ctrlKey && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
    else if (e.ctrlKey && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 's') { e.preventDefault(); separateOrRestoreAudio(getSelectedClip()); }
    else if (e.ctrlKey && e.key.toLowerCase() === 'b') { e.preventDefault(); splitSelectedAtPlayhead(); }
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelectedClip(); }
    else if (e.key.toLowerCase() === 'v' && !e.ctrlKey) {
      const c = getSelectedClip(); if (c) { pushUndo(); c.disabled = !c.disabled; renderTracks(); syncPreviewAtPlayhead(true); }
    }
  });

  // Export MP4
  document.getElementById('btnExport').addEventListener('click', async () => {
    if (!state.clips.length) {
      alert('Timeline ទទេ! សូមនាំចូលវីដេអូជាមុនសិន។');
      return;
    }
    const defaultName = `${(state.title || 'JokoStudio').replace(/[^\w\-\u1780-\u17FF]+/g, '_')}_Edited.mp4`;
    const savePath = await joko.timelineSaveDialog(defaultName);
    if (!savePath) return;

    const modal = document.getElementById('exportModal');
    const expFill = document.getElementById('expFill');
    const expStatus = document.getElementById('expStatus');
    modal.classList.remove('hidden');
    expFill.style.width = '5%';
    expStatus.textContent = 'កំពុងដំណើរការ FFmpeg Render...';

    try {
      await joko.timelineExport({
        width: state.width,
        height: state.height,
        fps: state.fps,
        tracks: state.tracks,
        clips: state.clips,
      }, savePath);
      modal.classList.add('hidden');
      alert(`នាំចេញវីដេអូជោគជ័យ!\n${savePath}`);
      joko.showInFolder(savePath);
    } catch (err) {
      modal.classList.add('hidden');
      alert(`នាំចេញបរាជ័យ៖ ${err.message}`);
    }
  });

  joko.onTimelineExportProgress((data) => {
    const pct = Math.max(0, Math.min(100, Number(data?.percent) || 0));
    document.getElementById('expFill').style.width = `${pct}%`;
    document.getElementById('expStatus').textContent = `កំពុងដំណើរការ Render... ${pct}%`;
  });

  document.getElementById('btnCloseStudio').addEventListener('click', () => window.close());

  // Receive initial project payload from Joko Pro main window
  joko.onTimelineInit(async (payload) => {
    if (!payload) return;
    if (payload.title) {
      state.title = payload.title;
      projectTitle.textContent = payload.title;
    }
    if (Array.isArray(payload.srtCues) && payload.srtCues.length) {
      state.srtCues = payload.srtCues;
      renderSrtList();
    }
    const videoToLoad = payload.outputVideoPath || payload.videoPath;
    if (videoToLoad) {
      await addMediaFileToProject(videoToLoad, true);
    }
    if (Array.isArray(payload.extraFiles)) {
      for (const f of payload.extraFiles) {
        if (f && f !== videoToLoad) await addMediaFileToProject(f, false);
      }
    }
  });

  renderAll();
})();
