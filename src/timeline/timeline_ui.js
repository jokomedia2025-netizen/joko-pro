(() => {
  const api = window.joko;
  if (!api) return;

  const btnOpen = document.getElementById('btnTimelineModal');
  const modal = document.getElementById('timelineModal');
  const btnClose = document.getElementById('btnCloseTimelineModal');
  const btnImportCurrent = document.getElementById('btnTlImportCurrent');
  const btnAddVideo = document.getElementById('btnTlAddVideo');
  const btnAddAudio = document.getElementById('btnTlAddAudio');
  const btnBrowseAudio = document.getElementById('btnTlBrowseAudio');
  const btnExport = document.getElementById('btnTlExport');

  const insTabs = Array.from(document.querySelectorAll('.tl-ins-tab'));
  const insPanes = {
    clip: document.getElementById('tlPaneClip'),
    fx: document.getElementById('tlPaneFx'),
    sfx: document.getElementById('tlPaneSfx'),
  };

  const tlClipNone = document.getElementById('tlClipNone');
  const tlClipFields = document.getElementById('tlClipFields');
  const tlSelName = document.getElementById('tlSelName');
  const tlInpVol = document.getElementById('tlInpVol');
  const tlValVol = document.getElementById('tlValVol');
  const tlRowSpeed = document.getElementById('tlRowSpeed');
  const tlInpSpeed = document.getElementById('tlInpSpeed');
  const tlValSpeed = document.getElementById('tlValSpeed');
  const tlInpFadeIn = document.getElementById('tlInpFadeIn');
  const tlValFadeIn = document.getElementById('tlValFadeIn');
  const tlInpFadeOut = document.getElementById('tlInpFadeOut');
  const tlValFadeOut = document.getElementById('tlValFadeOut');
  const tlRowSync = document.getElementById('tlRowSync');
  const tlValStart = document.getElementById('tlValStart');
  const btnNudgeLeft = document.getElementById('btnTlNudgeLeft');
  const btnNudgeRight = document.getElementById('btnTlNudgeRight');
  const btnMuteClip = document.getElementById('btnTlMuteClip');

  const fxCards = Array.from(document.querySelectorAll('.tl-fx-card'));
  const sfxList = document.getElementById('tlSfxList');

  const previewVideo = document.getElementById('tlPreviewVideo');
  const playerEmpty = document.getElementById('tlPlayerEmpty');
  const btnToStart = document.getElementById('btnTlToStart');
  const btnPlayPause = document.getElementById('btnTlPlayPause');
  const timecodeEl = document.getElementById('tlTimecode');
  const exportStatusEl = document.getElementById('tlExportStatus');
  const exportFillEl = document.getElementById('tlExportFill');

  const btnSplit = document.getElementById('btnTlSplit');
  const btnDelete = document.getElementById('btnTlDelete');
  const btnBarSyncLeft = document.getElementById('btnTlBarSyncLeft');
  const btnBarSyncRight = document.getElementById('btnTlBarSyncRight');
  const zoomSlider = document.getElementById('tlZoomSlider');
  const tracksScroll = document.getElementById('tlTracksScroll');
  const rulerEl = document.getElementById('tlRuler');
  const playheadEl = document.getElementById('tlPlayhead');
  const laneVideo = document.getElementById('tlLaneVideo');
  const laneAudio = document.getElementById('tlLaneAudio');

  if (!modal) return;

  const state = {
    videoClips: [],
    audioClips: [],
    fxPreset: 'none',
    pxPerSec: 48,
    playheadSec: 0,
    isPlaying: false,
    selected: null, // { type: 'video'|'audio', id }
    activeVideoClipId: null,
  };

  let nextId = 1;
  let rafId = null;
  let lastTickMs = 0;
  const audioPlayers = new Map();

  function fmtSec(s) {
    const v = Math.max(0, Number(s) || 0);
    const m = Math.floor(v / 60);
    const sec = (v % 60).toFixed(1).padStart(4, '0');
    return `${String(m).padStart(2, '0')}:${sec}`;
  }

  function getTotalDuration() {
    let vDur = 0;
    for (const c of state.videoClips) {
      vDur += Math.max(0.1, (c.outSec - c.inSec) / (c.speed || 1));
    }
    let aDur = 0;
    for (const a of state.audioClips) {
      aDur = Math.max(aDur, (a.startSec || 0) + Math.max(0.1, a.outSec - a.inSec));
    }
    return Math.max(vDur, aDur, 0.1);
  }

  function getVideoTimelineLayout() {
    let cursor = 0;
    return state.videoClips.map((c) => {
      const dur = Math.max(0.1, (c.outSec - c.inSec) / (c.speed || 1));
      const item = { clip: c, start: cursor, end: cursor + dur, dur };
      cursor += dur;
      return item;
    });
  }

  function getSelectedClip() {
    if (!state.selected) return null;
    const list = state.selected.type === 'video' ? state.videoClips : state.audioClips;
    return list.find((x) => x.id === state.selected.id) || null;
  }

  function applyPreviewFilterCss() {
    if (!previewVideo) return;
    const map = {
      none: 'none',
      cinematic: 'contrast(1.12) saturate(1.18) brightness(0.98)',
      vivid: 'contrast(1.08) saturate(1.35) brightness(1.03)',
      warm: 'sepia(0.18) saturate(1.15)',
      cool: 'hue-rotate(12deg) contrast(1.05)',
      bw: 'grayscale(1) contrast(1.15)',
      vignette: 'contrast(1.08) brightness(0.95)',
    };
    previewVideo.style.filter = map[state.fxPreset] || 'none';
  }

  function syncAudioElements(forceSeek = false) {
    for (const [id, aud] of audioPlayers.entries()) {
      if (!state.audioClips.some((a) => a.id === id)) {
        aud.pause();
        audioPlayers.delete(id);
      }
    }
    for (const a of state.audioClips) {
      let aud = audioPlayers.get(a.id);
      if (!aud) {
        aud = new Audio(api.toMediaUrl(a.path));
        audioPlayers.set(a.id, aud);
      }
      aud.volume = a.muted ? 0 : Math.max(0, Math.min(1, Number(a.volume ?? 1)));
      const inRange = state.playheadSec >= a.startSec && state.playheadSec < a.startSec + (a.outSec - a.inSec);
      if (state.isPlaying && inRange) {
        const targetOffset = a.inSec + (state.playheadSec - a.startSec);
        if (forceSeek || Math.abs(aud.currentTime - targetOffset) > 0.25) {
          aud.currentTime = Math.max(0, targetOffset);
        }
        if (aud.paused) aud.play().catch(() => {});
      } else {
        if (!aud.paused) aud.pause();
      }
    }
  }

  function syncVideoPreview(forceSeek = false) {
    if (!previewVideo) return;
    const layout = getVideoTimelineLayout();
    if (!layout.length) {
      previewVideo.removeAttribute('src');
      if (playerEmpty) playerEmpty.style.display = 'flex';
      return;
    }
    if (playerEmpty) playerEmpty.style.display = 'none';
    const found = layout.find((x) => state.playheadSec >= x.start && state.playheadSec < x.end) || layout[layout.length - 1];
    const c = found.clip;
    if (state.activeVideoClipId !== c.id || !previewVideo.src) {
      state.activeVideoClipId = c.id;
      previewVideo.src = api.toMediaUrl(c.path);
    }
    previewVideo.volume = c.muted ? 0 : Math.max(0, Math.min(1, Number(c.volume ?? 1)));
    previewVideo.playbackRate = Math.max(0.5, Math.min(2.0, Number(c.speed) || 1));
    const localTime = Math.max(c.inSec, Math.min(c.outSec, c.inSec + (state.playheadSec - found.start) * (c.speed || 1)));
    if (forceSeek || Math.abs(previewVideo.currentTime - localTime) > 0.25) {
      try { previewVideo.currentTime = localTime; } catch {}
    }
    if (state.isPlaying) {
      if (previewVideo.paused) previewVideo.play().catch(() => {});
    } else {
      if (!previewVideo.paused) previewVideo.pause();
    }
    applyPreviewFilterCss();
  }

  function updatePlayheadDom() {
    const total = getTotalDuration();
    if (playheadEl) {
      playheadEl.style.left = `${105 + state.playheadSec * state.pxPerSec}px`;
    }
    if (timecodeEl) {
      timecodeEl.textContent = `${fmtSec(state.playheadSec)} / ${fmtSec(total)}`;
    }
  }

  function stopPlayback() {
    state.isPlaying = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = null;
    if (btnPlayPause) btnPlayPause.textContent = '▶ Play';
    if (previewVideo && !previewVideo.paused) previewVideo.pause();
    for (const aud of audioPlayers.values()) {
      if (!aud.paused) aud.pause();
    }
  }

  function startPlayback() {
    if (!state.videoClips.length && !state.audioClips.length) return;
    if (state.playheadSec >= getTotalDuration() - 0.05) state.playheadSec = 0;
    state.isPlaying = true;
    if (btnPlayPause) btnPlayPause.textContent = '⏸ Pause';
    syncVideoPreview(true);
    syncAudioElements(true);
    lastTickMs = performance.now();
    const tick = (now) => {
      if (!state.isPlaying) return;
      const dt = (now - lastTickMs) / 1000;
      lastTickMs = now;
      state.playheadSec += dt;
      const total = getTotalDuration();
      if (state.playheadSec >= total) {
        state.playheadSec = total;
        updatePlayheadDom();
        stopPlayback();
        return;
      }
      syncVideoPreview(false);
      syncAudioElements(false);
      updatePlayheadDom();
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  function renderInspector() {
    const clip = getSelectedClip();
    if (!clip) {
      if (tlClipNone) tlClipNone.classList.remove('hidden');
      if (tlClipFields) tlClipFields.classList.add('hidden');
      return;
    }
    if (tlClipNone) tlClipNone.classList.add('hidden');
    if (tlClipFields) tlClipFields.classList.remove('hidden');
    if (tlSelName) tlSelName.textContent = clip.name;
    const volPct = Math.round((clip.volume ?? 1) * 100);
    if (tlInpVol) tlInpVol.value = String(volPct);
    if (tlValVol) tlValVol.textContent = clip.muted ? 'Muted' : `${volPct}%`;
    if (tlInpFadeIn) tlInpFadeIn.value = String(clip.fadeInSec || 0);
    if (tlValFadeIn) tlValFadeIn.textContent = `${Number(clip.fadeInSec || 0).toFixed(1)}s`;
    if (tlInpFadeOut) tlInpFadeOut.value = String(clip.fadeOutSec || 0);
    if (tlValFadeOut) tlValFadeOut.textContent = `${Number(clip.fadeOutSec || 0).toFixed(1)}s`;

    const isVideo = state.selected.type === 'video';
    if (tlRowSpeed) tlRowSpeed.classList.toggle('hidden', !isVideo);
    if (tlRowSync) tlRowSync.classList.toggle('hidden', isVideo);
    if (isVideo) {
      if (tlInpSpeed) tlInpSpeed.value = String(clip.speed || 1);
      if (tlValSpeed) tlValSpeed.textContent = `${Number(clip.speed || 1).toFixed(2)}x`;
    } else {
      if (tlValStart) tlValStart.textContent = `${Number(clip.startSec || 0).toFixed(2)}s`;
    }
  }

  function renderTimeline() {
    const total = Math.max(10, getTotalDuration() + 4);
    const laneWidth = Math.max(900, Math.ceil(total * state.pxPerSec));

    if (rulerEl) {
      rulerEl.style.width = `${laneWidth}px`;
      rulerEl.innerHTML = '';
      const step = state.pxPerSec >= 60 ? 1 : state.pxPerSec >= 30 ? 2 : 5;
      for (let s = 0; s <= total; s += step) {
        const tick = document.createElement('div');
        tick.className = 'tl-ruler-tick';
        tick.style.left = `${s * state.pxPerSec}px`;
        tick.textContent = `${s}s`;
        rulerEl.appendChild(tick);
      }
    }

    if (laneVideo) {
      laneVideo.style.width = `${laneWidth}px`;
      laneVideo.innerHTML = '';
      for (const item of getVideoTimelineLayout()) {
        const c = item.clip;
        const el = document.createElement('div');
        el.className = 'tl-clip tl-clip-video' + (state.selected?.type === 'video' && state.selected?.id === c.id ? ' selected' : '');
        el.style.left = `${item.start * state.pxPerSec}px`;
        el.style.width = `${Math.max(24, item.dur * state.pxPerSec)}px`;
        el.innerHTML = `<span>🎬 ${c.name}</span><span style="opacity:0.75;font-size:10px;">${item.dur.toFixed(1)}s</span>`;
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          state.selected = { type: 'video', id: c.id };
          renderTimeline();
          renderInspector();
        });
        laneVideo.appendChild(el);
      }
    }

    if (laneAudio) {
      laneAudio.style.width = `${laneWidth}px`;
      laneAudio.innerHTML = '';
      for (const a of state.audioClips) {
        const dur = Math.max(0.1, a.outSec - a.inSec);
        const el = document.createElement('div');
        el.className = 'tl-clip tl-clip-audio' + (state.selected?.type === 'audio' && state.selected?.id === a.id ? ' selected' : '');
        el.style.left = `${(a.startSec || 0) * state.pxPerSec}px`;
        el.style.width = `${Math.max(24, dur * state.pxPerSec)}px`;
        el.innerHTML = `<span>🎵 ${a.name}</span><span style="opacity:0.75;font-size:10px;">${dur.toFixed(1)}s</span>`;

        el.addEventListener('mousedown', (ev) => {
          ev.stopPropagation();
          state.selected = { type: 'audio', id: a.id };
          renderTimeline();
          renderInspector();
          const startX = ev.clientX;
          const origStart = a.startSec || 0;
          const onMove = (mv) => {
            const dx = mv.clientX - startX;
            a.startSec = Math.max(0, Number((origStart + dx / state.pxPerSec).toFixed(2)));
            el.style.left = `${a.startSec * state.pxPerSec}px`;
            if (tlValStart) tlValStart.textContent = `${a.startSec.toFixed(2)}s`;
          };
          const onUp = () => {
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
            updatePlayheadDom();
          };
          window.addEventListener('mousemove', onMove);
          window.addEventListener('mouseup', onUp);
        });
        laneAudio.appendChild(el);
      }
    }

    updatePlayheadDom();
    syncVideoPreview(true);
  }

  function addVideoClip(info) {
    const dur = Math.max(0.5, Number(info.durationSec) || 5);
    const clip = {
      id: nextId++,
      path: info.path,
      name: info.fileName || 'Video',
      inSec: 0,
      outSec: dur,
      speed: 1.0,
      volume: 1.0,
      muted: false,
      fadeInSec: 0,
      fadeOutSec: 0,
    };
    state.videoClips.push(clip);
    state.selected = { type: 'video', id: clip.id };
    renderTimeline();
    renderInspector();
  }

  function addAudioClip(info, atSec = null) {
    const dur = Math.max(0.2, Number(info.durationSec) || 2);
    const clip = {
      id: nextId++,
      path: info.path,
      name: info.name || info.fileName || 'Audio',
      startSec: atSec !== null ? atSec : Number(state.playheadSec.toFixed(2)),
      inSec: 0,
      outSec: dur,
      volume: 0.85,
      muted: false,
      fadeInSec: 0,
      fadeOutSec: 0,
    };
    state.audioClips.push(clip);
    state.selected = { type: 'audio', id: clip.id };
    renderTimeline();
    renderInspector();
  }

  async function loadSfxLibrary() {
    if (!sfxList) return;
    const items = await api.timelineListEffects().catch(() => []);
    sfxList.innerHTML = '';
    if (!items.length) {
      sfxList.innerHTML = '<div class="tl-ins-empty">ចុចប៊ូតុងខាងក្រោម ដើម្បីបញ្ចូលភ្លេង MP3 ឬ Sound Effect</div>';
      return;
    }
    items.forEach((it) => {
      const row = document.createElement('div');
      row.className = 'tl-sfx-item';
      row.innerHTML = `<span>🔊 ${it.name} (${Number(it.durationSec || 1).toFixed(1)}s)</span>`;
      const btn = document.createElement('button');
      btn.className = 'vip-mini-btn';
      btn.textContent = '➕ ដាក់ចូល';
      btn.addEventListener('click', () => addAudioClip(it));
      row.appendChild(btn);
      sfxList.appendChild(row);
    });
  }

  if (btnOpen) {
    btnOpen.addEventListener('click', () => {
      modal.classList.remove('hidden');
      loadSfxLibrary();
      if (!state.videoClips.length && typeof window.jokoGetActiveVideo === 'function') {
        const active = window.jokoGetActiveVideo();
        if (active && active.path) addVideoClip(active);
      } else {
        renderTimeline();
      }
    });
  }

  if (btnClose) {
    btnClose.addEventListener('click', () => {
      stopPlayback();
      modal.classList.add('hidden');
    });
  }

  if (btnImportCurrent) {
    btnImportCurrent.addEventListener('click', () => {
      const active = typeof window.jokoGetActiveVideo === 'function' ? window.jokoGetActiveVideo() : null;
      if (!active || !active.path) return;
      addVideoClip(active);
    });
  }

  if (btnAddVideo) {
    btnAddVideo.addEventListener('click', async () => {
      const picked = await api.timelineSelectMedia('video');
      (picked || []).forEach(addVideoClip);
    });
  }

  const pickAudio = async () => {
    const picked = await api.timelineSelectMedia('audio');
    (picked || []).forEach((it) => addAudioClip(it));
  };
  if (btnAddAudio) btnAddAudio.addEventListener('click', pickAudio);
  if (btnBrowseAudio) btnBrowseAudio.addEventListener('click', pickAudio);

  insTabs.forEach((b) => {
    b.addEventListener('click', () => {
      const k = b.dataset.tltab;
      insTabs.forEach((x) => x.classList.toggle('active', x === b));
      Object.entries(insPanes).forEach(([pk, p]) => p && p.classList.toggle('active', pk === k));
    });
  });

  fxCards.forEach((c) => {
    c.addEventListener('click', () => {
      state.fxPreset = c.dataset.fx || 'none';
      fxCards.forEach((x) => x.classList.toggle('active', x === c));
      applyPreviewFilterCss();
    });
  });

  if (tlInpVol) {
    tlInpVol.addEventListener('input', () => {
      const clip = getSelectedClip();
      if (!clip) return;
      clip.muted = false;
      clip.volume = Number(tlInpVol.value) / 100;
      if (tlValVol) tlValVol.textContent = `${tlInpVol.value}%`;
      syncVideoPreview(false);
      syncAudioElements(false);
    });
  }
  if (tlInpSpeed) {
    tlInpSpeed.addEventListener('input', () => {
      const clip = getSelectedClip();
      if (!clip || state.selected?.type !== 'video') return;
      clip.speed = Number(tlInpSpeed.value);
      if (tlValSpeed) tlValSpeed.textContent = `${clip.speed.toFixed(2)}x`;
      renderTimeline();
    });
  }
  if (tlInpFadeIn) {
    tlInpFadeIn.addEventListener('input', () => {
      const clip = getSelectedClip();
      if (!clip) return;
      clip.fadeInSec = Number(tlInpFadeIn.value);
      if (tlValFadeIn) tlValFadeIn.textContent = `${clip.fadeInSec.toFixed(1)}s`;
    });
  }
  if (tlInpFadeOut) {
    tlInpFadeOut.addEventListener('input', () => {
      const clip = getSelectedClip();
      if (!clip) return;
      clip.fadeOutSec = Number(tlInpFadeOut.value);
      if (tlValFadeOut) tlValFadeOut.textContent = `${clip.fadeOutSec.toFixed(1)}s`;
    });
  }
  if (btnMuteClip) {
    btnMuteClip.addEventListener('click', () => {
      const clip = getSelectedClip();
      if (!clip) return;
      clip.muted = !clip.muted;
      renderInspector();
      syncVideoPreview(false);
      syncAudioElements(false);
    });
  }

  function nudgeSelected(deltaSec) {
    const clip = getSelectedClip();
    if (!clip || state.selected?.type !== 'audio') return;
    clip.startSec = Math.max(0, Number(((clip.startSec || 0) + deltaSec).toFixed(2)));
    renderTimeline();
    renderInspector();
  }
  if (btnNudgeLeft) btnNudgeLeft.addEventListener('click', () => nudgeSelected(-0.1));
  if (btnNudgeRight) btnNudgeRight.addEventListener('click', () => nudgeSelected(0.1));
  if (btnBarSyncLeft) btnBarSyncLeft.addEventListener('click', () => nudgeSelected(-0.1));
  if (btnBarSyncRight) btnBarSyncRight.addEventListener('click', () => nudgeSelected(0.1));

  if (btnSplit) {
    btnSplit.addEventListener('click', () => {
      const t = state.playheadSec;
      const layout = getVideoTimelineLayout();
      const hit = layout.find((x) => t > x.start + 0.15 && t < x.end - 0.15);
      if (hit) {
        const c = hit.clip;
        const splitSrc = c.inSec + (t - hit.start) * (c.speed || 1);
        const right = { ...c, id: nextId++, inSec: splitSrc };
        c.outSec = splitSrc;
        const idx = state.videoClips.findIndex((x) => x.id === c.id);
        state.videoClips.splice(idx + 1, 0, right);
        state.selected = { type: 'video', id: right.id };
        renderTimeline();
        renderInspector();
      }
    });
  }

  if (btnDelete) {
    btnDelete.addEventListener('click', () => {
      if (!state.selected) return;
      if (state.selected.type === 'video') {
        state.videoClips = state.videoClips.filter((c) => c.id !== state.selected.id);
      } else {
        state.audioClips = state.audioClips.filter((a) => a.id !== state.selected.id);
      }
      state.selected = null;
      renderTimeline();
      renderInspector();
    });
  }

  if (rulerEl) {
    rulerEl.addEventListener('click', (e) => {
      const rect = rulerEl.getBoundingClientRect();
      const x = Math.max(0, e.clientX - rect.left);
      state.playheadSec = Math.min(getTotalDuration(), Number((x / state.pxPerSec).toFixed(2)));
      updatePlayheadDom();
      syncVideoPreview(true);
      syncAudioElements(true);
    });
  }

  if (zoomSlider) {
    zoomSlider.addEventListener('input', () => {
      state.pxPerSec = Number(zoomSlider.value) || 48;
      renderTimeline();
    });
  }

  if (btnToStart) {
    btnToStart.addEventListener('click', () => {
      state.playheadSec = 0;
      updatePlayheadDom();
      syncVideoPreview(true);
      syncAudioElements(true);
    });
  }

  if (btnPlayPause) {
    btnPlayPause.addEventListener('click', () => {
      if (state.isPlaying) stopPlayback();
      else startPlayback();
    });
  }

  if (api.onTimelineProgress) {
    api.onTimelineProgress((data) => {
      if (!data) return;
      if (exportStatusEl && data.message) exportStatusEl.textContent = data.message;
      if (exportFillEl && typeof data.percent === 'number') {
        exportFillEl.style.width = `${Math.max(0, Math.min(100, data.percent))}%`;
      }
    });
  }

  if (btnExport) {
    btnExport.addEventListener('click', async () => {
      if (!state.videoClips.length) return;
      stopPlayback();
      btnExport.disabled = true;
      btnExport.textContent = '⏳ Exporting...';
      if (exportFillEl) exportFillEl.style.width = '4%';
      try {
        const res = await api.timelineExport({
          videoClips: state.videoClips,
          audioClips: state.audioClips,
          fxPreset: state.fxPreset,
        });
        if (res && res.ok) {
          if (exportStatusEl) exportStatusEl.textContent = `✅ រួចរាល់: ${res.fileName}`;
          if (exportFillEl) exportFillEl.style.width = '100%';
          api.showInFolder(res.outputPath);
        } else {
          if (exportStatusEl) exportStatusEl.textContent = `❌ ${(res && res.error) || 'Error'}`;
        }
      } finally {
        btnExport.disabled = false;
        btnExport.textContent = '🚀 Export MP4';
      }
    });
  }
})();
