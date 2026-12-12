(() => {
  const api = window.joko;
  const t = (k, v) => (window.jokoI18n ? window.jokoI18n.t(k, v) : k);

  // Global button click sound effect
  let clickSoundEnabled = true;
  const clickAudioBase = new Audio('../Effect/matthewvakaliuk73627-mouse-click-290204.mp3');
  clickAudioBase.preload = 'auto';
  clickAudioBase.volume = 0.65;

  function playClickSound() {
    if (!clickSoundEnabled) return;
    try {
      const sfx = clickAudioBase.cloneNode();
      sfx.volume = 0.65;
      sfx.play().catch(() => {});
    } catch {
      // ignore audio playback errors
    }
  }

  document.addEventListener(
    'click',
    (e) => {
      const btn = e.target.closest('button, [role="button"], input[type="button"], input[type="submit"], select');
      if (!btn || btn.disabled) return;
      playClickSound();
    },
    true
  );

  // App state
  let videos = []; // { id, path, fileName, episodeNum, chunkNum, label, durationSec, status, progress, dubbedPath, parentId }
  let selectedId = null;
  let previewMode = 'original'; // 'original' | 'dubbed'
  let activePreviewPath = '';
  let mergedPreviewItem = null;
  let isSeeking = false;
  let dragDepth = 0;

  // DOM refs
  const appShell = document.getElementById('appShell');
  const btnMinimize = document.getElementById('btnMinimize');
  const btnMaximize = document.getElementById('btnMaximize');
  const btnClose = document.getElementById('btnClose');

  const videoPlayer = document.getElementById('videoPlayer');
  const playerEmpty = document.getElementById('playerEmpty');
  const playerTopHud = document.getElementById('playerTopHud');
  const playerTitle = document.getElementById('playerTitle');
  const playerTag = document.getElementById('playerTag');
  const playerCenterBtn = document.getElementById('playerCenterBtn');
  const seekWrap = document.getElementById('seekWrap');
  const seekFill = document.getElementById('seekFill');
  const seekThumb = document.getElementById('seekThumb');
  const btnPlayPause = document.getElementById('btnPlayPause');
  const iconPlay = document.getElementById('iconPlay');
  const iconPause = document.getElementById('iconPause');
  const timeReadout = document.getElementById('timeReadout');
  const btnMute = document.getElementById('btnMute');
  const iconVolOn = document.getElementById('iconVolOn');
  const iconVolOff = document.getElementById('iconVolOff');
  const volumeSlider = document.getElementById('volumeSlider');
  const sourceToggle = document.getElementById('sourceToggle');
  const btnSrcOriginal = document.getElementById('btnSrcOriginal');
  const btnSrcDubbed = document.getElementById('btnSrcDubbed');
  const btnOpenFolder = document.getElementById('btnOpenFolder');

  const btnAddVideos = document.getElementById('btnAddVideos');
  const btnSplitModal = document.getElementById('btnSplitModal');
  const btnAutoMerge = document.getElementById('btnAutoMerge');
  const mergeBtnText = document.getElementById('mergeBtnText');
  const btnClearList = document.getElementById('btnClearList');
  const toggleKeepBgm = document.getElementById('toggleKeepBgm');
  const bgmSliderWrap = document.getElementById('bgmSliderWrap');
  const bgmVolSlider = document.getElementById('bgmVolSlider');
  const bgmVolLabel = document.getElementById('bgmVolLabel');
  const aiStatusPill = document.getElementById('aiStatusPill');

  const queueEmpty = document.getElementById('queueEmpty');
  const queueList = document.getElementById('queueList');
  const dropOverlay = document.getElementById('dropOverlay');

  const splitModal = document.getElementById('splitModal');
  const splitVideoList = document.getElementById('splitVideoList');
  const customSplitMin = document.getElementById('customSplitMin');
  const btnCloseSplitModal = document.getElementById('btnCloseSplitModal');
  const btnCancelSplit = document.getElementById('btnCancelSplit');
  const btnConfirmSplit = document.getElementById('btnConfirmSplit');
  const toastStack = document.getElementById('toastStack');

  // Utilities
  function uid() {
    return `v_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) {
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
    }
    return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function extractEpisodeNumber(fileName) {
    const base = fileName.replace(/\.[^/.]+$/, '').trim();
    // Explicit episode markers first (Ep01, Episode 5, ភាគ 3, Part 2, #4)
    const explicit = base.match(/(?:episode|ep|ភាគ|part|vol|ch|#|e)\s*[-_.]?\s*(\d+)/i);
    if (explicit) return parseInt(explicit[1], 10);

    // Pure leading/standalone number (e.g. "1.mp4", "09 - drama.mp4", "10.mp4")
    const leading = base.match(/^(\d+)(?:\D|$)/);
    if (leading) return parseInt(leading[1], 10);

    // Trailing number (e.g. "drama_10.mp4")
    const trailing = base.match(/(\d+)$/);
    if (trailing) return parseInt(trailing[1], 10);

    // Any number in filename
    const anyNum = base.match(/(\d+)/);
    if (anyNum) return parseInt(anyNum[1], 10);

    return null;
  }

  function makeLabel(epNum, chunkNum) {
    const ep = `វីដេអូ ${pad2(epNum)}`;
    if (chunkNum && chunkNum > 0) {
      return `${ep}(${pad2(chunkNum)})`;
    }
    return ep;
  }

  function formatDisplayLabel(item) {
    if (!item) return '';
    const prefix = (window.jokoI18n && window.jokoI18n.t('videoPrefix')) || 'វីដេអូ';
    const base = `${prefix} ${pad2(item.episodeNum)}`;
    return (item.chunkNum && item.chunkNum > 0) ? `${base}(${pad2(item.chunkNum)})` : base;
  }

  function sortVideosNaturally() {
    videos.sort((a, b) => {
      if (a.episodeNum !== b.episodeNum) return a.episodeNum - b.episodeNum;
      const ca = a.chunkNum || 0;
      const cb = b.chunkNum || 0;
      if (ca !== cb) return ca - cb;
      return a.fileName.localeCompare(b.fileName, undefined, { numeric: true, sensitivity: 'base' });
    });
  }

  function showToast(message, type = 'info', duration = 3600) {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    const icon = type === 'success' ? '✅' : type === 'warning' ? '⚠️' : type === 'error' ? '❌' : '✨';
    el.innerHTML = `<span>${icon}</span><span>${escapeHtml(message)}</span>`;
    toastStack.appendChild(el);
    setTimeout(() => {
      el.classList.add('fade-out');
      setTimeout(() => el.remove(), 260);
    }, duration);
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ================= WINDOW CONTROLS =================
  btnMinimize.addEventListener('click', () => api.minimize());
  btnMaximize.addEventListener('click', () => api.toggleMaximize());
  btnClose.addEventListener('click', () => api.close());
  api.onWindowState(({ maximized }) => {
    appShell.classList.toggle('maximized', Boolean(maximized));
    btnMaximize.textContent = maximized ? '❐' : '□';
  });

  // ================= BGM TOGGLE & STATUS =================
  function updateBgmUi() {
    bgmVolLabel.textContent = `${bgmVolSlider.value}%`;
    bgmSliderWrap.classList.toggle('dimmed', !toggleKeepBgm.checked);
  }
  toggleKeepBgm.addEventListener('change', updateBgmUi);
  bgmVolSlider.addEventListener('input', updateBgmUi);
  updateBgmUi();

  api.getStatus().then(({ vocalSepReady }) => {
    if (vocalSepReady) {
      aiStatusPill.textContent = 'រួចរាល់';
      aiStatusPill.classList.remove('offline');
    } else {
      aiStatusPill.textContent = 'មិនទាន់មាន';
      aiStatusPill.classList.add('offline');
    }
  });

  // ================= LEFT 9:16 VIDEO PLAYER =================
  function updatePlayIcons() {
    const paused = videoPlayer.paused;
    iconPlay.classList.toggle('hidden', !paused);
    iconPause.classList.toggle('hidden', paused);
  }

  function flashCenterIcon(isPlaying) {
    playerCenterBtn.classList.remove('hidden');
    playerCenterBtn.innerHTML = isPlaying
      ? '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.14v14l11-7-11-7z"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h4v14H6V5zm8 0h4v14h-4V5z"/></svg>';
    playerCenterBtn.style.animation = 'none';
    void playerCenterBtn.offsetWidth;
    playerCenterBtn.style.animation = '';
    setTimeout(() => playerCenterBtn.classList.add('hidden'), 430);
  }

  function loadVideoIntoPlayer(item, preferredMode = null) {
    if (!item) {
      videoPlayer.pause();
      videoPlayer.removeAttribute('src');
      videoPlayer.load();
      activePreviewPath = '';
      playerEmpty.classList.remove('hidden');
      playerTopHud.classList.add('hidden');
      sourceToggle.classList.add('hidden');
      timeReadout.textContent = '00:00 / 00:00';
      seekFill.style.width = '0%';
      seekThumb.style.left = '0%';
      updatePlayIcons();
      return;
    }

    const hasDubbed = Boolean(item.dubbedPath && item.status === 'done');
    if (preferredMode === 'dubbed' && hasDubbed) {
      previewMode = 'dubbed';
    } else if (preferredMode === 'original') {
      previewMode = 'original';
    } else {
      previewMode = hasDubbed ? 'dubbed' : 'original';
    }

    const targetPath = previewMode === 'dubbed' && hasDubbed ? item.dubbedPath : item.path;
    activePreviewPath = targetPath;

    playerEmpty.classList.add('hidden');
    playerTopHud.classList.remove('hidden');
    playerTitle.textContent = formatDisplayLabel(item);
    const origLabel = (window.jokoI18n && window.jokoI18n.t('srcOriginal')) || 'ដើម';
    playerTag.textContent = previewMode === 'dubbed' ? 'Dubbed' : origLabel;
    playerTag.classList.toggle('dubbed', previewMode === 'dubbed');

    if (hasDubbed) {
      sourceToggle.classList.remove('hidden');
      btnSrcOriginal.classList.toggle('active', previewMode === 'original');
      btnSrcDubbed.classList.toggle('active', previewMode === 'dubbed');
    } else {
      sourceToggle.classList.add('hidden');
    }

    const mediaUrl = api.toMediaUrl(targetPath);
    videoPlayer.src = mediaUrl;
    videoPlayer.load();
    videoPlayer.play().catch(() => {});
  }

  function togglePlayPause() {
    if (!activePreviewPath) return;
    if (videoPlayer.paused) {
      videoPlayer.play().catch(() => {});
      flashCenterIcon(true);
    } else {
      videoPlayer.pause();
      flashCenterIcon(false);
    }
  }

  btnPlayPause.addEventListener('click', togglePlayPause);
  videoPlayer.addEventListener('click', togglePlayPause);
  videoPlayer.addEventListener('play', updatePlayIcons);
  videoPlayer.addEventListener('pause', updatePlayIcons);
  videoPlayer.addEventListener('ended', updatePlayIcons);

  videoPlayer.addEventListener('timeupdate', () => {
    if (isSeeking) return;
    const dur = videoPlayer.duration || 0;
    const cur = videoPlayer.currentTime || 0;
    const pct = dur > 0 ? Math.min(100, (cur / dur) * 100) : 0;
    seekFill.style.width = `${pct}%`;
    seekThumb.style.left = `${pct}%`;
    timeReadout.textContent = `${formatTime(cur)} / ${formatTime(dur)}`;
  });

  videoPlayer.addEventListener('loadedmetadata', () => {
    const dur = videoPlayer.duration || 0;
    timeReadout.textContent = `${formatTime(videoPlayer.currentTime || 0)} / ${formatTime(dur)}`;
  });

  function seekFromEvent(e) {
    const rect = seekWrap.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const dur = videoPlayer.duration || 0;
    seekFill.style.width = `${ratio * 100}%`;
    seekThumb.style.left = `${ratio * 100}%`;
    if (dur > 0) {
      videoPlayer.currentTime = ratio * dur;
      timeReadout.textContent = `${formatTime(videoPlayer.currentTime)} / ${formatTime(dur)}`;
    }
  }

  seekWrap.addEventListener('mousedown', (e) => {
    if (!activePreviewPath) return;
    isSeeking = true;
    seekFromEvent(e);
  });
  window.addEventListener('mousemove', (e) => {
    if (isSeeking) seekFromEvent(e);
  });
  window.addEventListener('mouseup', () => {
    isSeeking = false;
  });

  function updateVolIcons() {
    const muted = videoPlayer.muted || videoPlayer.volume === 0;
    iconVolOn.classList.toggle('hidden', muted);
    iconVolOff.classList.toggle('hidden', !muted);
  }

  volumeSlider.addEventListener('input', () => {
    videoPlayer.volume = parseFloat(volumeSlider.value);
    videoPlayer.muted = videoPlayer.volume === 0;
    updateVolIcons();
  });

  btnMute.addEventListener('click', () => {
    videoPlayer.muted = !videoPlayer.muted;
    updateVolIcons();
  });

  btnSrcOriginal.addEventListener('click', () => {
    const item = videos.find((v) => v.id === selectedId);
    if (item) loadVideoIntoPlayer(item, 'original');
  });

  btnSrcDubbed.addEventListener('click', () => {
    const item = videos.find((v) => v.id === selectedId);
    if (item && item.dubbedPath) loadVideoIntoPlayer(item, 'dubbed');
  });

  btnOpenFolder.addEventListener('click', () => {
    if (mergedPreviewItem && activePreviewPath === mergedPreviewItem.path) {
      api.showInFolder(mergedPreviewItem.path);
      return;
    }
    const item = videos.find((v) => v.id === selectedId);
    const target = item?.dubbedPath || item?.path || '';
    api.showInFolder(target);
  });

  // ================= ADD VIDEOS & DRAG-DROP =================
  async function addVideoPaths(rawPaths) {
    if (!rawPaths || !rawPaths.length) return;
    const existingSet = new Set(videos.map((v) => v.path.toLowerCase()));
    const freshPaths = rawPaths.filter((p) => p && !existingSet.has(p.toLowerCase()));
    if (!freshPaths.length) {
      showToast('វីដេអូទាំងនេះមាននៅក្នុងបញ្ជីរួចហើយ!', 'warning');
      return;
    }

    const probed = await api.probeFiles(freshPaths);
    if (!probed.length) {
      showToast('រកមិនឃើញឯកសារវីដេអូត្រឹមត្រូវទេ (.mp4, .mkv, .mov)', 'warning');
      return;
    }

    // Track max episode number for unnumbered files
    let nextAutoEp = videos.reduce((max, v) => Math.max(max, v.episodeNum || 0), 0) + 1;
    const usedStandaloneEps = new Set(videos.filter((v) => !v.chunkNum).map((v) => v.episodeNum));

    // Pre-sort incoming naturally so unnumbered files keep natural order
    probed.sort((a, b) => a.fileName.localeCompare(b.fileName, undefined, { numeric: true, sensitivity: 'base' }));

    let firstAdded = null;
    for (const info of probed) {
      let epNum = extractEpisodeNumber(info.fileName);
      if (epNum === null || epNum <= 0) {
        while (usedStandaloneEps.has(nextAutoEp)) nextAutoEp++;
        epNum = nextAutoEp++;
      }
      usedStandaloneEps.add(epNum);

      const item = {
        id: uid(),
        path: info.path,
        fileName: info.fileName,
        episodeNum: epNum,
        chunkNum: 0,
        label: makeLabel(epNum, 0),
        durationSec: info.durationSec || 0,
        status: 'idle', // idle | processing | done | error
        progress: 0,
        dubbedPath: null,
        parentId: null,
      };
      videos.push(item);
      if (!firstAdded) firstAdded = item;
    }

    sortVideosNaturally();
    renderQueue();

    if (!selectedId && firstAdded) {
      mergedPreviewItem = null;
      selectedId = firstAdded.id;
      renderQueue();
      loadVideoIntoPlayer(firstAdded);
    }

    showToast(t('addedVideosToast', { n: probed.length }), 'success', 2400);
  }

  btnAddVideos.addEventListener('click', async () => {
    const paths = await api.selectVideos();
    await addVideoPaths(paths);
  });

  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    dropOverlay.classList.remove('hidden');
  });

  window.addEventListener('dragover', (e) => {
    e.preventDefault();
  });

  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.classList.add('hidden');
  });

  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.classList.add('hidden');
    const files = Array.from(e.dataTransfer?.files || []);
    const paths = files.map((f) => api.getPathForFile(f)).filter(Boolean);
    await addVideoPaths(paths);
  });

  // ================= QUEUE RENDERING & ROW ACTIONS =================
  function renderQueue() {
    queueEmpty.classList.toggle('hidden', videos.length > 0);
    queueList.innerHTML = '';

    for (const item of videos) {
      const row = document.createElement('div');
      row.className = 'video-row';
      row.dataset.id = item.id;
      if (item.id === selectedId) row.classList.add('selected');
      if (item.chunkNum > 0) row.classList.add('is-chunk');
      if (item.status === 'processing') row.classList.add('processing');

      const pctText =
        item.status === 'error'
          ? 'Err'
          : `${Math.max(0, Math.min(100, Math.round(item.progress || 0)))}%`;

      const pctClass =
        item.status === 'done'
          ? 'done'
          : item.status === 'processing'
          ? 'working'
          : item.status === 'error'
          ? 'error'
          : '';

      const playReady = item.status === 'done' && Boolean(item.dubbedPath);
      const isBusy = item.status === 'processing';

      const tFn = (k, fallback) => (window.jokoI18n && window.jokoI18n.t(k)) || fallback;
      row.innerHTML = `
        <div class="row-info" title="${escapeHtml(item.fileName)}">
          <div class="row-title">${escapeHtml(formatDisplayLabel(item))}</div>
          <div class="row-sub">${formatTime(item.durationSec)}</div>
        </div>
        <button class="pill-btn pill-gender" data-action="gender" title="${escapeHtml(tFn('pillGenderTitle', 'Copy វីដេអូ + Prompt ប្រុស/ស្រី'))}">${escapeHtml(tFn('pillGender', 'ប្រុស/ស្រី'))}</button>
        <button class="pill-btn pill-summary" data-action="summary" title="${escapeHtml(tFn('pillSummaryTitle', 'Copy វីដេអូ + Prompt សម្រាយ'))}">${escapeHtml(tFn('pillSummary', 'សម្រាយ'))}</button>
        <button class="pill-btn pill-dub" data-action="dub" ${isBusy ? 'disabled' : ''} title="${escapeHtml(tFn('pillDubTitle', 'បញ្ចូល SRT ពី Clipboard ដើម្បីបញ្ចូលសម្លេង'))}">${escapeHtml(tFn('pillDub', 'បញ្ចូល'))}</button>
        <button class="pill-btn pill-auto" data-action="auto" ${isBusy ? 'disabled' : ''} style="background:linear-gradient(135deg,rgba(16,185,129,0.22),rgba(56,189,248,0.22));border-color:rgba(16,185,129,0.5);color:#6ee7b7;" title="${escapeHtml(tFn('pillAutoTitle', '1-Click Auto Dub'))}">${escapeHtml(tFn('pillAuto', '⚡ Auto'))}</button>
        <div class="row-pct ${pctClass}" data-role="pct">${pctText}</div>
        <button class="row-play-btn ${playReady ? 'ready' : ''}" data-action="play" title="${playReady ? 'ចាក់វីដេអូ Dubbed' : 'ចាក់វីដេអូ'}">
          <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.14v14l11-7-11-7z"/></svg>
        </button>
        <button class="row-del-btn" data-action="remove" title="ដកវីដេអូនេះចេញពីបញ្ជី">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"/>
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
            <path d="M10 11v6"/><path d="M14 11v6"/>
          </svg>
        </button>
        <div class="row-progress-track">
          <div class="row-progress-fill" data-role="bar" style="width:${item.progress || 0}%"></div>
        </div>
      `;

      row.addEventListener('click', () => {
        mergedPreviewItem = null;
        selectedId = item.id;
        updateSelectedRowVisual();
        loadVideoIntoPlayer(item);
      });

      row.querySelector('[data-action="gender"]').addEventListener('click', (e) => {
        e.stopPropagation();
        handleCopyPrompt(item, 'gender');
      });

      row.querySelector('[data-action="summary"]').addEventListener('click', (e) => {
        e.stopPropagation();
        handleCopyPrompt(item, 'summary');
      });

      row.querySelector('[data-action="dub"]').addEventListener('click', (e) => {
        e.stopPropagation();
        handleDubVideo(item);
      });

      row.querySelector('[data-action="auto"]').addEventListener('click', (e) => {
        e.stopPropagation();
        handleOneClickAutoDub(item);
      });

      row.querySelector('[data-action="play"]').addEventListener('click', (e) => {
        e.stopPropagation();
        mergedPreviewItem = null;
        selectedId = item.id;
        updateSelectedRowVisual();
        loadVideoIntoPlayer(item, playReady ? 'dubbed' : 'original');
      });

      row.querySelector('[data-action="remove"]').addEventListener('click', (e) => {
        e.stopPropagation();
        if (item.status === 'processing') {
          showToast('កំពុងដំណើរការបញ្ចូលសម្លេង មិនអាចដកចេញបានទេ!', 'warning');
          return;
        }
        videos = videos.filter((v) => v.id !== item.id);
        if (selectedId === item.id) {
          const next = videos[0] || null;
          selectedId = next ? next.id : null;
          loadVideoIntoPlayer(next);
        }
        renderQueue();
      });

      queueList.appendChild(row);
    }
  }

  function updateSelectedRowVisual() {
    queueList.querySelectorAll('.video-row').forEach((el) => {
      el.classList.toggle('selected', el.dataset.id === selectedId);
    });
  }

  function updateRowProgressDom(id, percent) {
    const row = queueList.querySelector(`.video-row[data-id="${id}"]`);
    if (!row) return;
    const pctEl = row.querySelector('[data-role="pct"]');
    const barEl = row.querySelector('[data-role="bar"]');
    if (pctEl) {
      pctEl.textContent = `${percent}%`;
      pctEl.className = `row-pct ${percent >= 100 ? 'done' : 'working'}`;
    }
    if (barEl) {
      barEl.style.width = `${percent}%`;
    }
  }

  // Feature A: Copy Video + Prompt.txt to Windows Clipboard
  async function handleCopyPrompt(item, mode) {
    try {
      await api.copyPrompt({ videoPath: item.path, mode });
      showToast(t('copyPromptOkToast'), 'success', 4000);
    } catch (err) {
      showToast(`${t('copyFailToast')}: ${err.message}`, 'error', 4200);
    }
  }

  // Feature B: Instant Paste SRT -> Vocal Sep -> Edge-TTS -> Dubbed MP4
  api.onDubProgress(({ id, percent }) => {
    const item = videos.find((v) => v.id === id);
    if (!item) return;
    item.progress = percent;
    updateRowProgressDom(id, percent);
  });

  async function handleOneClickAutoDub(item) {
    if (!item || item.status === 'processing') return;
    mergedPreviewItem = null;
    selectedId = item.id;
    updateSelectedRowVisual();
    loadVideoIntoPlayer(item);

    item.status = 'processing';
    item.progress = 2;
    renderQueue();
    activeAiTask = 'srt';
    try {
      const targetLang = (autoAiTargetLang && autoAiTargetLang.value) || 'km';
      const res = await api.autoSrt({ videoPath: item.path, targetLang });
      activeAiTask = null;
      if (!res || !res.ok || !res.srtText) {
        item.status = 'error';
        renderQueue();
        showToast(`${t('autoSrtFailToast')}: ${(res && res.error) || 'Error'}`, 'error', 4200);
        return;
      }
      const parsed = await api.parseSrtText(res.srtText);
      if (!Array.isArray(parsed) || !parsed.length) {
        item.status = 'error';
        renderQueue();
        showToast(t('autoSrtFailToast'), 'warning', 3200);
        return;
      }
      srtCues = parsed;
      renderSrtTable();
      // Proceed straight to dubbing without needing extra clicks!
      item.status = 'idle';
      await handleDubVideo(item, { source: 'table', ttsLang: targetLang });
    } catch (err) {
      activeAiTask = null;
      item.status = 'error';
      renderQueue();
      showToast(`${t('autoSrtFailToast')}: ${err.message}`, 'error', 4200);
    }
  }

  async function handleDubVideo(item, { source = 'clipboard', ttsLang = 'km' } = {}) {
    if (item.status === 'processing') return;

    let srtTextForDub = '';
    if (source === 'table') {
      if (!srtCues.length) {
        showToast('សូមបញ្ចូល ឬបង្កើត SRT ក្នុងតារាងជាមុនសិន!', 'warning', 3200);
        return;
      }
      srtTextForDub = serializeCuesForDub(srtCues);
    } else {
      // Original top button behavior: always read from Windows Clipboard
      const clip = await api.readClipboardText();
      if (!clip || !clip.trim()) {
        showToast(t('needCopySrtToast'), 'warning', 4200);
        return;
      }
      srtTextForDub = clip;
    }

    item.status = 'processing';
    item.progress = 1;
    renderQueue();

    try {
      const res = await api.startDubbing({
        id: item.id,
        videoPath: item.path,
        videoLabel: item.label,
        keepBgm: toggleKeepBgm.checked,
        bgmVolume: Number(bgmVolSlider.value) / 100,
        srtText: srtTextForDub,
        ttsLang,
        videoEditor: getVideoEditorPayload(),
      });

      if (!res.ok) {
        if (res.code === 'EMPTY_CLIPBOARD' || res.code === 'INVALID_SRT') {
          item.status = item.dubbedPath ? 'done' : 'idle';
          item.progress = item.dubbedPath ? 100 : 0;
          renderQueue();
          showToast(t('needCopySrtToast'), 'warning', 4200);
          return;
        }
        item.status = 'error';
        renderQueue();
        showToast(`បញ្ចូលសម្លេងបរាជ័យ: ${res.error || 'Unknown error'}`, 'error', 5000);
        return;
      }

      item.status = 'done';
      item.progress = 100;
      item.dubbedPath = res.outputPath;
      if (res.durationSec) item.durationSec = res.durationSec;
      if (res.cues && res.cues.length) {
        srtCues = res.cues.map((c, idx) => ({
          index: idx + 1,
          startMs: c.startMs,
          endMs: c.endMs,
          role: c.role || 'male',
          text: c.text || '',
          status: 'done',
          audioUrl: '',
        }));
        renderSrtTable();
      } else if (srtCues.length) {
        srtCues.forEach((c) => { c.status = 'done'; });
        renderSrtTable();
      }
      renderQueue();

      showToast(t('dubDoneToast', { label: formatDisplayLabel(item), n: res.cueCount }), 'success', 3800);

      // Auto-load finished dubbed video if this row is selected
      if (selectedId === item.id) {
        loadVideoIntoPlayer(item, 'dubbed');
      }
    } catch (err) {
      item.status = 'error';
      renderQueue();
      showToast(`មានបញ្ហា: ${err.message}`, 'error', 4800);
    }
  }

  // ================= SPLIT CHUNKS MODAL =================
  function openSplitModal() {
    const splittable = videos.filter((v) => v.chunkNum === 0);
    if (!splittable.length) {
      showToast('សូមបញ្ចូលវីដេអូជាមុនសិន!', 'warning');
      return;
    }

    splitVideoList.innerHTML = '';
    for (const v of splittable) {
      const lbl = document.createElement('label');
      lbl.className = 'split-check-item';
      const checked = v.id === selectedId || splittable.length === 1;
      lbl.innerHTML = `
        <input type="checkbox" value="${v.id}" ${checked ? 'checked' : ''} />
        <span>${escapeHtml(v.label)}</span>
        <span class="split-check-dur">${formatTime(v.durationSec)}</span>
      `;
      splitVideoList.appendChild(lbl);
    }
    splitModal.classList.remove('hidden');
  }

  function closeSplitModal() {
    splitModal.classList.add('hidden');
  }

  btnSplitModal.addEventListener('click', openSplitModal);
  btnCloseSplitModal.addEventListener('click', closeSplitModal);
  btnCancelSplit.addEventListener('click', closeSplitModal);
  splitModal.addEventListener('click', (e) => {
    if (e.target === splitModal) closeSplitModal();
  });

  document.querySelectorAll('.chip-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.chip-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      customSplitMin.value = btn.dataset.min;
    });
  });

  customSplitMin.addEventListener('input', () => {
    const val = customSplitMin.value;
    document.querySelectorAll('.chip-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.min === val);
    });
  });

  btnConfirmSplit.addEventListener('click', async () => {
    const selectedIds = Array.from(splitVideoList.querySelectorAll('input:checked')).map((el) => el.value);
    const minutes = parseFloat(customSplitMin.value);

    if (!selectedIds.length) {
      showToast('សូមជ្រើសរើសវីដេអូយ៉ាងតិច ១ ដើម្បីកាត់!', 'warning');
      return;
    }
    if (!minutes || minutes <= 0) {
      showToast('សូមបញ្ចូលរយៈពេលនាទីឱ្យត្រឹមត្រូវ!', 'warning');
      return;
    }

    closeSplitModal();
    btnSplitModal.disabled = true;

    try {
      let totalChunksCreated = 0;
      for (const vidId of selectedIds) {
        const parent = videos.find((v) => v.id === vidId);
        if (!parent) continue;

        showToast(`កំពុងកាត់ ${parent.label} (${minutes} នាទី/កង់)...`, 'info', 2500);
        const chunks = await api.splitVideo({
          id: parent.id,
          videoPath: parent.path,
          chunkMinutes: minutes,
        });

        // Remove older chunks of the same parent episode if re-splitting
        videos = videos.filter((v) => v.parentId !== parent.id);

        const chunkItems = chunks.map((ch) => ({
          id: uid(),
          path: ch.path,
          fileName: `${parent.label}(${pad2(ch.partNumber)}).mp4`,
          episodeNum: parent.episodeNum,
          chunkNum: ch.partNumber,
          label: makeLabel(parent.episodeNum, ch.partNumber),
          durationSec: ch.durationSec || 0,
          status: 'idle',
          progress: 0,
          dubbedPath: null,
          parentId: parent.id,
        }));

        // Insert directly underneath parent
        const pIdx = videos.findIndex((v) => v.id === parent.id);
        videos.splice(pIdx + 1, 0, ...chunkItems);
        totalChunksCreated += chunkItems.length;
      }

      sortVideosNaturally();
      renderQueue();
      showToast(`កាត់វីដេអូរួចរាល់! បង្កើតបាន ${totalChunksCreated} កង់`, 'success', 3500);
    } catch (err) {
      showToast(`កាត់វីដេអូបរាជ័យ: ${err.message}`, 'error', 4500);
    } finally {
      btnSplitModal.disabled = false;
    }
  });

  // ================= AUTO MERGE =================
  api.onMergeProgress(({ percent }) => {
    mergeBtnText.textContent = `កំពុងផ្គុំ ${percent}%`;
  });

  btnAutoMerge.addEventListener('click', async () => {
    if (videos.length < 2) {
      showToast('ត្រូវការវីដេអូយ៉ាងតិច ២ ដើម្បីផ្គុំចូលគ្នា!', 'warning');
      return;
    }

    sortVideosNaturally();

    // If a parent episode has split chunks, merge the chunks instead of duplicating the uncut parent
    const parentsWithChunks = new Set(videos.filter((v) => v.parentId).map((v) => v.parentId));
    const orderedItems = videos.filter((v) => !(v.chunkNum === 0 && parentsWithChunks.has(v.id)));

    // Strictly prioritize 100% Dubbed outputs when available
    const filePaths = orderedItems.map((v) => (v.status === 'done' && v.dubbedPath ? v.dubbedPath : v.path));
    if (filePaths.length < 2) {
      showToast('ត្រូវការវីដេអូយ៉ាងតិច ២ ដើម្បីផ្គុំចូលគ្នា!', 'warning');
      return;
    }

    btnAutoMerge.disabled = true;
    mergeBtnText.textContent = 'កំពុងផ្គុំ...';

    try {
      const res = await api.mergeVideos({ filePaths });
      mergedPreviewItem = {
        id: 'merged',
        path: res.outputPath,
        label: 'វីដេអូផ្គុំរួច',
        durationSec: res.durationSec,
        status: 'done',
        dubbedPath: res.outputPath,
      };
      selectedId = null;
      updateSelectedRowVisual();
      loadVideoIntoPlayer(mergedPreviewItem, 'dubbed');
      sourceToggle.classList.add('hidden');
      showToast(`ផ្គុំវីដេអូ ${filePaths.length} ភាគរួចរាល់! កំពុងចាក់ក្នុង Player`, 'success', 4200);
    } catch (err) {
      showToast(`ផ្គុំវីដេអូបរាជ័យ: ${err.message}`, 'error', 5000);
    } finally {
      btnAutoMerge.disabled = false;
      mergeBtnText.textContent = 'ផ្គុំចូលគ្នា';
    }
  });

  // ================= CLEAR LIST =================
  btnClearList.addEventListener('click', () => {
    if (!videos.length && !srtCues.length) return;
    if (videos.some((v) => v.status === 'processing')) {
      showToast('កំពុងដំណើរការបញ្ចូលសម្លេង សូមរង់ចាំបន្តិច!', 'warning');
      return;
    }
    videos = [];
    selectedId = null;
    mergedPreviewItem = null;
    srtCues = [];
    renderQueue();
    renderSrtTable();
    loadVideoIntoPlayer(null);
    showToast(t('clearedListToast'), 'info', 2200);
  });

  // ================= RED CIRCLE 1: VIDEO EDITOR LOGIC =================
  const previewBlurBox = document.getElementById('previewBlurBox');
  const previewBlurLayer = document.getElementById('previewBlurLayer');
  const previewLogoImg = document.getElementById('previewLogoImg');
  const previewLogoText = document.getElementById('previewLogoText');
  const previewAdsImg = document.getElementById('previewAdsImg');
  const previewAdsVideo = document.getElementById('previewAdsVideo');
  const previewAdsText = document.getElementById('previewAdsText');
  const previewSubtitleBox = document.getElementById('previewSubtitleBox');

  const btnEditorReset = document.getElementById('btnEditorReset');
  const editorTabs = document.querySelectorAll('.editor-tab');
  const edPanes = {
    color: document.getElementById('edPaneColor'),
    blur: document.getElementById('edPaneBlur'),
    logo: document.getElementById('edPaneLogo'),
    ads: document.getElementById('edPaneAds'),
    subtitle: document.getElementById('edPaneSubtitle'),
  };

  const edBrightness = document.getElementById('edBrightness');
  const edContrast = document.getElementById('edContrast');
  const edSaturation = document.getElementById('edSaturation');
  const edSharpen = document.getElementById('edSharpen');
  const edDenoise = document.getElementById('edDenoise');
  const edScale = document.getElementById('edScale');
  const valEdBrightness = document.getElementById('valEdBrightness');
  const valEdContrast = document.getElementById('valEdContrast');
  const valEdSaturation = document.getElementById('valEdSaturation');
  const valEdSharpen = document.getElementById('valEdSharpen');
  const valEdDenoise = document.getElementById('valEdDenoise');
  const valEdScale = document.getElementById('valEdScale');
  const btnEdFlip = document.getElementById('btnEdFlip');
  const badgeEdFlip = document.getElementById('badgeEdFlip');
  const btnEdCrop = document.getElementById('btnEdCrop');
  const badgeEdCrop = document.getElementById('badgeEdCrop');
  const presetBtns = document.querySelectorAll('.preset-btn[data-preset]');

  const btnEdBlurEnable = document.getElementById('btnEdBlurEnable');
  const badgeEdBlur = document.getElementById('badgeEdBlur');
  const blurBoxChips = document.getElementById('blurBoxChips');
  const btnAddBlurBox = document.getElementById('btnAddBlurBox');
  const btnDelBlurBox = document.getElementById('btnDelBlurBox');
  const edBlurX = document.getElementById('edBlurX');
  const edBlurY = document.getElementById('edBlurY');
  const edBlurW = document.getElementById('edBlurW');
  const edBlurH = document.getElementById('edBlurH');
  const edBlurStrength = document.getElementById('edBlurStrength');
  const valBlurX = document.getElementById('valBlurX');
  const valBlurY = document.getElementById('valBlurY');
  const valBlurW = document.getElementById('valBlurW');
  const valBlurH = document.getElementById('valBlurH');
  const valBlurStrength = document.getElementById('valBlurStrength');

  const btnEdAdsEnable = document.getElementById('btnEdAdsEnable');
  const badgeEdAds = document.getElementById('badgeEdAds');
  const btnSelectAds = document.getElementById('btnSelectAds');
  const edAdsFileName = document.getElementById('edAdsFileName');
  const adsPosBtns = document.querySelectorAll('.preset-btn[data-adspos]');
  const edAdsSize = document.getElementById('edAdsSize');
  const edAdsOpacity = document.getElementById('edAdsOpacity');
  const edAdsSpeed = document.getElementById('edAdsSpeed');
  const valAdsSize = document.getElementById('valAdsSize');
  const valAdsOpacity = document.getElementById('valAdsOpacity');
  const valAdsSpeed = document.getElementById('valAdsSpeed');

  const btnEdAdsTextEnable = document.getElementById('btnEdAdsTextEnable');
  const badgeEdAdsText = document.getElementById('badgeEdAdsText');
  const btnEdAdsTextBg = document.getElementById('btnEdAdsTextBg');
  const badgeEdAdsTextBg = document.getElementById('badgeEdAdsTextBg');
  const edAdsTextInput = document.getElementById('edAdsTextInput');
  const adsTextPosBtns = document.querySelectorAll('.preset-btn[data-adstextpos]');
  const edAdsTextSize = document.getElementById('edAdsTextSize');
  const edAdsTextSpeed = document.getElementById('edAdsTextSpeed');
  const edAdsTextColor = document.getElementById('edAdsTextColor');
  const edAdsTextBgColor = document.getElementById('edAdsTextBgColor');
  const valAdsTextSize = document.getElementById('valAdsTextSize');
  const valAdsTextSpeed = document.getElementById('valAdsTextSpeed');

  const btnEdLogoEnable = document.getElementById('btnEdLogoEnable');
  const badgeEdLogo = document.getElementById('badgeEdLogo');
  const logoModeBtns = document.querySelectorAll('.logo-mode-btn[data-logomode]');
  const logoTextControls = document.getElementById('logoTextControls');
  const logoImageControls = document.getElementById('logoImageControls');
  const edLogoTextInput = document.getElementById('edLogoTextInput');
  const btnSelectLogo = document.getElementById('btnSelectLogo');
  const edLogoFileName = document.getElementById('edLogoFileName');
  const logoPosBtns = document.querySelectorAll('.preset-btn[data-logopos]');
  const edLogoSize = document.getElementById('edLogoSize');
  const edLogoOpacity = document.getElementById('edLogoOpacity');
  const valLogoSize = document.getElementById('valLogoSize');
  const valLogoOpacity = document.getElementById('valLogoOpacity');

  const btnEdSubEnable = document.getElementById('btnEdSubEnable');
  const badgeEdSub = document.getElementById('badgeEdSub');
  const btnEdSubBox = document.getElementById('btnEdSubBox');
  const badgeEdSubBox = document.getElementById('badgeEdSubBox');
  const edSubSize = document.getElementById('edSubSize');
  const edSubBottom = document.getElementById('edSubBottom');
  const edSubColor = document.getElementById('edSubColor');
  const edSubOutline = document.getElementById('edSubOutline');
  const edSubFont = document.getElementById('edSubFont');
  const subPresetCards = document.querySelectorAll('.sub-preset-card[data-subpreset]');
  const subAnimBtns = document.querySelectorAll('.preset-btn[data-subanim]');
  const subColorSwatches = document.querySelectorAll('.sub-swatch[data-color]');
  const valSubSize = document.getElementById('valSubSize');
  const valSubBottom = document.getElementById('valSubBottom');

  const DEFAULT_EDITOR = () => ({
    brightness: 0,
    contrast: 100,
    saturation: 100,
    sharpen: 0,
    denoise: 0,
    scale: 1.0,
    flip: false,
    cropEdges: false,
    blur: { enabled: false, x: 10, y: 76, w: 80, h: 14, strength: 18 },
    blurBoxes: [{ x: 10, y: 76, w: 80, h: 14, strength: 18 }],
    logo: { enabled: false, mode: 'image', text: '', path: '', position: 'top-right', xPct: null, yPct: null, size: 18, opacity: 85 },
    ads: { enabled: false, path: '', isVideo: false, position: 'bottom-center', xPct: null, yPct: 82, size: 45, opacity: 95, speed: 3 },
    adsText: { enabled: false, text: '', position: 'bottom-center', xPct: null, yPct: 76, fontSize: 18, color: '#fde047', bgBox: true, bgColor: '#0f172a', speed: 3 },
    subtitle: { enabled: false, preset: '', fontName: 'Kantumruy Pro', animation: 'none', fontSize: 18, bottomPct: 10, color: '#ffffff', outlineColor: '#000000', bgBox: true },
  });

  const SUB_PRESETS = {
    cinema:  { fontSize: 22, color: '#ffffff', outlineColor: '#000000', bgBox: false, animation: 'fade' },
    viral:   { fontSize: 24, color: '#fde047', outlineColor: '#000000', bgBox: false, animation: 'pop' },
    drama:   { fontSize: 20, color: '#ffffff', outlineColor: '#000000', bgBox: true,  animation: 'none' },
    romance: { fontSize: 22, color: '#f9a8d4', outlineColor: '#831843', bgBox: false, animation: 'fade' },
    action:  { fontSize: 24, color: '#fb923c', outlineColor: '#431407', bgBox: true,  animation: 'pop' },
    neon:    { fontSize: 22, color: '#93c5fd', outlineColor: '#1d4ed8', bgBox: false, animation: 'fade' },
    mint:    { fontSize: 20, color: '#86efac', outlineColor: '#064e3b', bgBox: true,  animation: 'none' },
    gold:    { fontSize: 23, color: '#fde047', outlineColor: '#422006', bgBox: true,  animation: 'pop' },
  };

  let videoEditor = DEFAULT_EDITOR();
  let activeBlurIdx = 0;

  const COLOR_PRESETS = {
    original: { brightness: 0, contrast: 100, saturation: 100 },
    vivid: { brightness: 4, contrast: 112, saturation: 132 },
    cinema: { brightness: -4, contrast: 118, saturation: 85 },
    warm: { brightness: 4, contrast: 105, saturation: 116 },
    cool: { brightness: 0, contrast: 108, saturation: 92 },
  };

  function renderAdsTextPngBase64(cfg) {
    const text = String(cfg?.text || '').trim();
    if (!text) return '';
    const scale = 2.4;
    const fontPx = Math.round((Number(cfg.fontSize) || 18) * scale);
    const padX = Math.round(14 * scale);
    const padY = Math.round(7 * scale);
    const font = `700 ${fontPx}px "Kantumruy Pro", "Noto Sans Khmer", "Microsoft YaHei", "Segoe UI", sans-serif`;

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    ctx.font = font;
    const metrics = ctx.measureText(text);
    const textW = Math.ceil(metrics.width);
    const textH = Math.ceil(fontPx * 1.38);

    canvas.width = Math.max(16, textW + padX * 2);
    canvas.height = Math.max(16, textH + padY * 2);
    ctx.font = font;
    ctx.textBaseline = 'middle';

    if (cfg.bgBox !== false) {
      ctx.save();
      ctx.globalAlpha = 0.78;
      ctx.fillStyle = cfg.bgColor || '#0f172a';
      const r = Math.round(8 * scale);
      ctx.beginPath();
      ctx.roundRect(0, 0, canvas.width, canvas.height, r);
      ctx.fill();
      ctx.restore();
    } else {
      ctx.lineWidth = Math.max(2, Math.round(2.5 * scale));
      ctx.strokeStyle = 'rgba(0,0,0,0.85)';
      ctx.strokeText(text, padX, canvas.height / 2);
    }

    ctx.fillStyle = cfg.color || '#fde047';
    ctx.fillText(text, padX, canvas.height / 2);
    return canvas.toDataURL('image/png');
  }

  function getVideoEditorPayload() {
    const payload = JSON.parse(JSON.stringify(videoEditor));
    if (Array.isArray(payload.blurBoxes) && payload.blurBoxes.length > 0) {
      payload.blur = { ...payload.blur, ...payload.blurBoxes[0] };
    }
    if (payload.logo && payload.logo.enabled && payload.logo.mode === 'text' && String(payload.logo.text || '').trim()) {
      payload.logo.pngBase64 = renderAdsTextPngBase64({
        text: payload.logo.text,
        fontSize: Math.max(14, Math.round((Number(payload.logo.size) || 18) * 1.15)),
        color: '#ffffff',
        bgBox: false,
      });
    }
    if (payload.adsText && payload.adsText.enabled && String(payload.adsText.text || '').trim()) {
      payload.adsText.pngBase64 = renderAdsTextPngBase64(payload.adsText);
    }
    return payload;
  }

  function renderBlurBoxChips() {
    if (!blurBoxChips) return;
    blurBoxChips.innerHTML = '';
    videoEditor.blurBoxes.forEach((_, idx) => {
      const btn = document.createElement('button');
      btn.className = `blur-chip ${idx === activeBlurIdx ? 'active' : ''}`;
      btn.textContent = `Box ${idx + 1}`;
      btn.addEventListener('click', () => {
        activeBlurIdx = idx;
        syncEditorUiAndPreview();
      });
      blurBoxChips.appendChild(btn);
    });
    if (btnDelBlurBox) {
      btnDelBlurBox.classList.toggle('hidden', videoEditor.blurBoxes.length <= 1);
    }
  }

  function setToggleVisual(btn, badge, on) {
    btn.classList.toggle('active', Boolean(on));
    badge.textContent = on ? 'ON' : 'OFF';
  }

  function syncEditorUiAndPreview() {
    edBrightness.value = videoEditor.brightness;
    edContrast.value = videoEditor.contrast;
    edSaturation.value = videoEditor.saturation;
    edSharpen.value = videoEditor.sharpen;
    edDenoise.value = videoEditor.denoise;
    edScale.value = videoEditor.scale;

    valEdBrightness.textContent = `${videoEditor.brightness > 0 ? '+' : ''}${videoEditor.brightness}%`;
    valEdContrast.textContent = `${videoEditor.contrast}%`;
    valEdSaturation.textContent = `${videoEditor.saturation}%`;
    valEdSharpen.textContent = Number(videoEditor.sharpen).toFixed(1);
    valEdDenoise.textContent = String(videoEditor.denoise);
    valEdScale.textContent = `${Number(videoEditor.scale).toFixed(2)}x`;

    setToggleVisual(btnEdFlip, badgeEdFlip, videoEditor.flip);
    setToggleVisual(btnEdCrop, badgeEdCrop, videoEditor.cropEdges);

    if (activeBlurIdx >= videoEditor.blurBoxes.length) activeBlurIdx = 0;
    const activeBox = videoEditor.blurBoxes[activeBlurIdx] || videoEditor.blur;
    videoEditor.blur.x = videoEditor.blurBoxes[0].x;
    videoEditor.blur.y = videoEditor.blurBoxes[0].y;
    videoEditor.blur.w = videoEditor.blurBoxes[0].w;
    videoEditor.blur.h = videoEditor.blurBoxes[0].h;
    videoEditor.blur.strength = videoEditor.blurBoxes[0].strength;

    setToggleVisual(btnEdBlurEnable, badgeEdBlur, videoEditor.blur.enabled);
    renderBlurBoxChips();
    edBlurX.value = activeBox.x;
    edBlurY.value = activeBox.y;
    edBlurW.value = activeBox.w;
    edBlurH.value = activeBox.h;
    edBlurStrength.value = activeBox.strength;
    valBlurX.textContent = `${activeBox.x}%`;
    valBlurY.textContent = `${activeBox.y}%`;
    valBlurW.textContent = `${activeBox.w}%`;
    valBlurH.textContent = `${activeBox.h}%`;
    valBlurStrength.textContent = String(activeBox.strength);

    setToggleVisual(btnEdAdsEnable, badgeEdAds, videoEditor.ads.enabled);
    edAdsSize.value = videoEditor.ads.size;
    edAdsOpacity.value = videoEditor.ads.opacity;
    if (edAdsSpeed) edAdsSpeed.value = videoEditor.ads.speed;
    valAdsSize.textContent = `${videoEditor.ads.size}%`;
    valAdsOpacity.textContent = `${videoEditor.ads.opacity}%`;
    if (valAdsSpeed) valAdsSpeed.textContent = String(videoEditor.ads.speed);
    adsPosBtns.forEach((b) => b.classList.toggle('active', b.dataset.adspos === videoEditor.ads.position));

    if (btnEdAdsTextEnable) {
      setToggleVisual(btnEdAdsTextEnable, badgeEdAdsText, videoEditor.adsText.enabled);
      setToggleVisual(btnEdAdsTextBg, badgeEdAdsTextBg, videoEditor.adsText.bgBox);
      if (edAdsTextInput && edAdsTextInput.value !== videoEditor.adsText.text) {
        edAdsTextInput.value = videoEditor.adsText.text;
      }
      edAdsTextSize.value = videoEditor.adsText.fontSize;
      edAdsTextSpeed.value = videoEditor.adsText.speed;
      edAdsTextColor.value = videoEditor.adsText.color;
      edAdsTextBgColor.value = videoEditor.adsText.bgColor;
      valAdsTextSize.textContent = `${videoEditor.adsText.fontSize}px`;
      valAdsTextSpeed.textContent = String(videoEditor.adsText.speed);
      adsTextPosBtns.forEach((b) => b.classList.toggle('active', b.dataset.adstextpos === videoEditor.adsText.position));
    }

    setToggleVisual(btnEdLogoEnable, badgeEdLogo, videoEditor.logo.enabled);
    logoModeBtns.forEach((b) => b.classList.toggle('active', b.dataset.logomode === videoEditor.logo.mode));
    if (logoTextControls) logoTextControls.classList.toggle('hidden', videoEditor.logo.mode !== 'text');
    if (logoImageControls) logoImageControls.classList.toggle('hidden', videoEditor.logo.mode === 'text');
    if (edLogoTextInput && edLogoTextInput.value !== videoEditor.logo.text) {
      edLogoTextInput.value = videoEditor.logo.text;
    }
    edLogoSize.value = videoEditor.logo.size;
    edLogoOpacity.value = videoEditor.logo.opacity;
    valLogoSize.textContent = `${videoEditor.logo.size}%`;
    valLogoOpacity.textContent = `${videoEditor.logo.opacity}%`;
    logoPosBtns.forEach((b) => b.classList.toggle('active', b.dataset.logopos === videoEditor.logo.position));

    setToggleVisual(btnEdSubEnable, badgeEdSub, videoEditor.subtitle.enabled);
    setToggleVisual(btnEdSubBox, badgeEdSubBox, videoEditor.subtitle.bgBox);
    edSubSize.value = videoEditor.subtitle.fontSize;
    edSubBottom.value = videoEditor.subtitle.bottomPct;
    edSubColor.value = videoEditor.subtitle.color;
    if (edSubOutline) edSubOutline.value = videoEditor.subtitle.outlineColor || '#000000';
    if (edSubFont) edSubFont.value = videoEditor.subtitle.fontName || 'Kantumruy Pro';
    subPresetCards.forEach((c) => c.classList.toggle('active', c.dataset.subpreset === videoEditor.subtitle.preset));
    subAnimBtns.forEach((b) => b.classList.toggle('active', b.dataset.subanim === videoEditor.subtitle.animation));
    subColorSwatches.forEach((s) => s.classList.toggle('active', s.dataset.color.toLowerCase() === String(videoEditor.subtitle.color).toLowerCase()));
    valSubSize.textContent = `${videoEditor.subtitle.fontSize}px`;
    valSubBottom.textContent = `${videoEditor.subtitle.bottomPct}%`;

    // Live CSS filter + transform on 9:16 videoPlayer
    const cssBright = 1 + videoEditor.brightness / 100;
    const cssContrast = videoEditor.contrast / 100;
    const cssSat = videoEditor.saturation / 100;
    videoPlayer.style.filter = `brightness(${cssBright.toFixed(2)}) contrast(${cssContrast.toFixed(2)}) saturate(${cssSat.toFixed(2)})`;

    const cropBoost = videoEditor.cropEdges ? 1.08 : 1.0;
    const totalScale = videoEditor.scale * cropBoost;
    const scaleX = videoEditor.flip ? -totalScale : totalScale;
    videoPlayer.style.transform = `scale(${scaleX.toFixed(3)}, ${totalScale.toFixed(3)})`;

    // Live Multi-Blur overlays
    if (previewBlurLayer) {
      previewBlurLayer.querySelectorAll('.preview-blur-box-extra').forEach((el) => el.remove());
    }
    if (videoEditor.blur.enabled) {
      const boxes = videoEditor.blurBoxes;
      const b0 = boxes[0] || videoEditor.blur;
      previewBlurBox.classList.remove('hidden');
      previewBlurBox.style.left = `${b0.x}%`;
      previewBlurBox.style.top = `${b0.y}%`;
      previewBlurBox.style.width = `${b0.w}%`;
      previewBlurBox.style.height = `${b0.h}%`;
      const blurPx0 = Math.max(4, Math.round(b0.strength * 0.7));
      previewBlurBox.style.backdropFilter = `blur(${blurPx0}px)`;
      previewBlurBox.style.webkitBackdropFilter = `blur(${blurPx0}px)`;

      if (previewBlurLayer && boxes.length > 1) {
        for (let i = 1; i < boxes.length; i++) {
          const bx = boxes[i];
          const div = document.createElement('div');
          div.className = 'preview-blur-box-extra';
          div.dataset.bluridx = String(i);
          div.style.left = `${bx.x}%`;
          div.style.top = `${bx.y}%`;
          div.style.width = `${bx.w}%`;
          div.style.height = `${bx.h}%`;
          const px = Math.max(4, Math.round(bx.strength * 0.7));
          div.style.backdropFilter = `blur(${px}px)`;
          div.style.webkitBackdropFilter = `blur(${px}px)`;
          const handle = document.createElement('div');
          handle.className = 'blur-resize-handle';
          handle.dataset.bluridx = String(i);
          div.appendChild(handle);
          attachBlurBoxInteraction(div, i);
          previewBlurLayer.appendChild(div);
        }
      }
    } else {
      previewBlurBox.classList.add('hidden');
    }

    // Live Ads / Banner overlay
    const applyAdsPos = (el) => {
      const pos = videoEditor.ads.position || 'bottom-center';
      el.style.width = `${videoEditor.ads.size}%`;
      el.style.opacity = String(videoEditor.ads.opacity / 100);
      if (pos === 'scroll-left' || pos === 'scroll-right') {
        el.style.top = `${videoEditor.ads.yPct ?? 82}%`;
        el.style.bottom = 'auto';
        el.style.right = 'auto';
        el.style.transform = 'none';
        return;
      }
      if (pos === 'custom' && videoEditor.ads.xPct !== null && videoEditor.ads.yPct !== null) {
        el.style.left = `${videoEditor.ads.xPct}%`;
        el.style.top = `${videoEditor.ads.yPct}%`;
        el.style.right = 'auto';
        el.style.bottom = 'auto';
        el.style.transform = 'none';
        return;
      }
      el.style.top = pos.startsWith('top') ? '10px' : 'auto';
      el.style.bottom = pos.startsWith('bottom') ? '10px' : 'auto';
      if (pos.endsWith('center')) {
        el.style.left = '50%';
        el.style.right = 'auto';
        el.style.transform = 'translateX(-50%)';
      } else {
        el.style.transform = 'none';
        el.style.left = pos.endsWith('left') ? '10px' : 'auto';
        el.style.right = pos.endsWith('right') ? '10px' : 'auto';
      }
    };
    if (videoEditor.ads.enabled && videoEditor.ads.path) {
      if (videoEditor.ads.isVideo) {
        previewAdsImg.classList.add('hidden');
        previewAdsVideo.classList.remove('hidden');
        applyAdsPos(previewAdsVideo);
      } else {
        previewAdsVideo.classList.add('hidden');
        previewAdsImg.classList.remove('hidden');
        applyAdsPos(previewAdsImg);
      }
    } else {
      previewAdsImg.classList.add('hidden');
      previewAdsVideo.classList.add('hidden');
    }

    // Live Promo Text overlay
    if (previewAdsText) {
      const txt = String(videoEditor.adsText.text || '').trim();
      if (videoEditor.adsText.enabled && txt) {
        previewAdsText.classList.remove('hidden');
        previewAdsText.textContent = txt;
        previewAdsText.style.fontSize = `${Math.max(10, Math.round(videoEditor.adsText.fontSize * 0.72))}px`;
        previewAdsText.style.color = videoEditor.adsText.color;
        previewAdsText.style.background = videoEditor.adsText.bgBox ? `${videoEditor.adsText.bgColor}c7` : 'transparent';
        previewAdsText.style.textShadow = videoEditor.adsText.bgBox ? 'none' : '0 1px 3px rgba(0,0,0,0.9)';
        const tpos = videoEditor.adsText.position || 'bottom-center';
        if (tpos === 'scroll-left' || tpos === 'scroll-right') {
          previewAdsText.style.top = `${videoEditor.adsText.yPct ?? 76}%`;
          previewAdsText.style.bottom = 'auto';
          previewAdsText.style.right = 'auto';
          previewAdsText.style.transform = 'none';
        } else if (tpos === 'custom' && videoEditor.adsText.xPct !== null && videoEditor.adsText.yPct !== null) {
          previewAdsText.style.left = `${videoEditor.adsText.xPct}%`;
          previewAdsText.style.top = `${videoEditor.adsText.yPct}%`;
          previewAdsText.style.right = 'auto';
          previewAdsText.style.bottom = 'auto';
          previewAdsText.style.transform = 'none';
        } else {
          previewAdsText.style.top = tpos.startsWith('top') ? '10px' : 'auto';
          previewAdsText.style.bottom = tpos.startsWith('bottom') ? '10px' : 'auto';
          if (tpos.endsWith('center')) {
            previewAdsText.style.left = '50%';
            previewAdsText.style.right = 'auto';
            previewAdsText.style.transform = 'translateX(-50%)';
          } else {
            previewAdsText.style.transform = 'none';
            previewAdsText.style.left = tpos.endsWith('left') ? '10px' : 'auto';
            previewAdsText.style.right = tpos.endsWith('right') ? '10px' : 'auto';
          }
        }
      } else {
        previewAdsText.classList.add('hidden');
      }
    }

    // Live Logo overlay (Image or Channel Text)
    const applyLogoPlacement = (el) => {
      el.style.opacity = String(videoEditor.logo.opacity / 100);
      if (videoEditor.logo.position === 'custom' && videoEditor.logo.xPct !== null && videoEditor.logo.yPct !== null) {
        el.style.left = `${videoEditor.logo.xPct}%`;
        el.style.top = `${videoEditor.logo.yPct}%`;
        el.style.right = 'auto';
        el.style.bottom = 'auto';
      } else {
        el.style.top = videoEditor.logo.position.startsWith('top') ? '10px' : 'auto';
        el.style.bottom = videoEditor.logo.position.startsWith('bottom') ? '10px' : 'auto';
        el.style.left = videoEditor.logo.position.endsWith('left') ? '10px' : 'auto';
        el.style.right = videoEditor.logo.position.endsWith('right') ? '10px' : 'auto';
      }
    };
    if (videoEditor.logo.enabled && videoEditor.logo.mode === 'text' && String(videoEditor.logo.text || '').trim()) {
      previewLogoImg.classList.add('hidden');
      if (previewLogoText) {
        previewLogoText.classList.remove('hidden');
        previewLogoText.textContent = videoEditor.logo.text.trim();
        previewLogoText.style.fontSize = `${Math.max(11, Math.round(videoEditor.logo.size * 0.85))}px`;
        applyLogoPlacement(previewLogoText);
      }
    } else if (videoEditor.logo.enabled && videoEditor.logo.mode !== 'text' && videoEditor.logo.path) {
      if (previewLogoText) previewLogoText.classList.add('hidden');
      previewLogoImg.classList.remove('hidden');
      previewLogoImg.style.width = `${videoEditor.logo.size}%`;
      applyLogoPlacement(previewLogoImg);
    } else {
      previewLogoImg.classList.add('hidden');
      if (previewLogoText) previewLogoText.classList.add('hidden');
    }

    updateLiveSubtitleOverlay();
  }

  editorTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      editorTabs.forEach((t) => t.classList.toggle('active', t === tab));
      Object.entries(edPanes).forEach(([k, pane]) => {
        pane.classList.toggle('active', k === tab.dataset.edtab);
      });
    });
  });

  presetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = COLOR_PRESETS[btn.dataset.preset];
      if (!p) return;
      presetBtns.forEach((b) => b.classList.toggle('active', b === btn));
      videoEditor.brightness = p.brightness;
      videoEditor.contrast = p.contrast;
      videoEditor.saturation = p.saturation;
      syncEditorUiAndPreview();
    });
  });

  [
    [edBrightness, 'brightness', Number],
    [edContrast, 'contrast', Number],
    [edSaturation, 'saturation', Number],
    [edSharpen, 'sharpen', Number],
    [edDenoise, 'denoise', Number],
    [edScale, 'scale', Number],
  ].forEach(([el, key, cast]) => {
    el.addEventListener('input', () => {
      videoEditor[key] = cast(el.value);
      syncEditorUiAndPreview();
    });
  });

  btnEdFlip.addEventListener('click', () => {
    videoEditor.flip = !videoEditor.flip;
    syncEditorUiAndPreview();
  });
  btnEdCrop.addEventListener('click', () => {
    videoEditor.cropEdges = !videoEditor.cropEdges;
    syncEditorUiAndPreview();
  });

  btnEdBlurEnable.addEventListener('click', () => {
    videoEditor.blur.enabled = !videoEditor.blur.enabled;
    syncEditorUiAndPreview();
  });
  btnAddBlurBox.addEventListener('click', () => {
    videoEditor.blur.enabled = true;
    const offset = (videoEditor.blurBoxes.length * 8) % 50;
    videoEditor.blurBoxes.push({ x: 10, y: Math.max(8, 16 + offset), w: 80, h: 12, strength: 18 });
    activeBlurIdx = videoEditor.blurBoxes.length - 1;
    syncEditorUiAndPreview();
  });
  btnDelBlurBox.addEventListener('click', () => {
    if (videoEditor.blurBoxes.length <= 1) return;
    videoEditor.blurBoxes.splice(activeBlurIdx, 1);
    activeBlurIdx = Math.max(0, activeBlurIdx - 1);
    syncEditorUiAndPreview();
  });
  [
    [edBlurX, 'x'],
    [edBlurY, 'y'],
    [edBlurW, 'w'],
    [edBlurH, 'h'],
    [edBlurStrength, 'strength'],
  ].forEach(([el, key]) => {
    el.addEventListener('input', () => {
      const box = videoEditor.blurBoxes[activeBlurIdx] || videoEditor.blur;
      box[key] = Number(el.value);
      syncEditorUiAndPreview();
    });
  });

  btnEdAdsEnable.addEventListener('click', () => {
    videoEditor.ads.enabled = !videoEditor.ads.enabled;
    if (videoEditor.ads.enabled && !videoEditor.ads.path) {
      showToast(t('noAdsSelected'), 'warning', 2800);
    }
    syncEditorUiAndPreview();
  });
  btnSelectAds.addEventListener('click', async () => {
    const fp = await api.selectAds();
    if (!fp) return;
    videoEditor.ads.path = fp;
    videoEditor.ads.isVideo = /\.(mp4|mov|webm|mkv|avi)$/i.test(fp);
    videoEditor.ads.enabled = true;
    edAdsFileName.textContent = fp.split(/[\\/]/).pop();
    const url = api.toMediaUrl(fp);
    if (videoEditor.ads.isVideo) {
      previewAdsImg.removeAttribute('src');
      previewAdsVideo.src = url;
    } else {
      previewAdsVideo.removeAttribute('src');
      previewAdsImg.src = url;
    }
    syncEditorUiAndPreview();
  });
  adsPosBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      videoEditor.ads.position = btn.dataset.adspos;
      if (btn.dataset.adspos !== 'scroll-left' && btn.dataset.adspos !== 'scroll-right') {
        videoEditor.ads.xPct = null;
      }
      syncEditorUiAndPreview();
    });
  });
  edAdsSize.addEventListener('input', () => {
    videoEditor.ads.size = Number(edAdsSize.value);
    syncEditorUiAndPreview();
  });
  edAdsOpacity.addEventListener('input', () => {
    videoEditor.ads.opacity = Number(edAdsOpacity.value);
    syncEditorUiAndPreview();
  });
  if (edAdsSpeed) {
    edAdsSpeed.addEventListener('input', () => {
      videoEditor.ads.speed = Number(edAdsSpeed.value);
      syncEditorUiAndPreview();
    });
  }

  // Live Ads & Promo Text scroll animation loop
  let adsScrollX = null;
  let adsTextScrollX = null;
  let lastAdsAnimTs = performance.now();
  function stepAdsScroll(ts) {
    const dt = Math.min(0.1, (ts - lastAdsAnimTs) / 1000);
    lastAdsAnimTs = ts;
    const boxW = playerContainer ? playerContainer.clientWidth : 300;

    const pos = videoEditor.ads.position;
    if (videoEditor.ads.enabled && videoEditor.ads.path && (pos === 'scroll-left' || pos === 'scroll-right')) {
      const el = videoEditor.ads.isVideo ? previewAdsVideo : previewAdsImg;
      const elW = el.clientWidth || (boxW * videoEditor.ads.size) / 100;
      const pxPerSec = (Number(videoEditor.ads.speed) || 3) * 28;
      if (adsScrollX === null) adsScrollX = pos === 'scroll-left' ? boxW : -elW;
      if (pos === 'scroll-left') {
        adsScrollX -= pxPerSec * dt;
        if (adsScrollX < -elW) adsScrollX = boxW;
      } else {
        adsScrollX += pxPerSec * dt;
        if (adsScrollX > boxW) adsScrollX = -elW;
      }
      el.style.left = `${adsScrollX.toFixed(1)}px`;
    } else {
      adsScrollX = null;
    }

    const tpos = videoEditor.adsText.position;
    if (previewAdsText && videoEditor.adsText.enabled && String(videoEditor.adsText.text || '').trim() && (tpos === 'scroll-left' || tpos === 'scroll-right')) {
      const elW = previewAdsText.clientWidth || 120;
      const pxPerSec = (Number(videoEditor.adsText.speed) || 3) * 28;
      if (adsTextScrollX === null) adsTextScrollX = tpos === 'scroll-left' ? boxW : -elW;
      if (tpos === 'scroll-left') {
        adsTextScrollX -= pxPerSec * dt;
        if (adsTextScrollX < -elW) adsTextScrollX = boxW;
      } else {
        adsTextScrollX += pxPerSec * dt;
        if (adsTextScrollX > boxW) adsTextScrollX = -elW;
      }
      previewAdsText.style.left = `${adsTextScrollX.toFixed(1)}px`;
    } else {
      adsTextScrollX = null;
    }

    requestAnimationFrame(stepAdsScroll);
  }
  requestAnimationFrame(stepAdsScroll);

  if (btnEdAdsTextEnable) {
    btnEdAdsTextEnable.addEventListener('click', () => {
      videoEditor.adsText.enabled = !videoEditor.adsText.enabled;
      syncEditorUiAndPreview();
    });
    btnEdAdsTextBg.addEventListener('click', () => {
      videoEditor.adsText.bgBox = !videoEditor.adsText.bgBox;
      syncEditorUiAndPreview();
    });
    edAdsTextInput.addEventListener('input', () => {
      videoEditor.adsText.text = edAdsTextInput.value;
      if (edAdsTextInput.value.trim() && !videoEditor.adsText.enabled) {
        videoEditor.adsText.enabled = true;
      }
      syncEditorUiAndPreview();
    });
    adsTextPosBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        videoEditor.adsText.position = btn.dataset.adstextpos;
        if (btn.dataset.adstextpos !== 'scroll-left' && btn.dataset.adstextpos !== 'scroll-right') {
          videoEditor.adsText.xPct = null;
        }
        syncEditorUiAndPreview();
      });
    });
    edAdsTextSize.addEventListener('input', () => {
      videoEditor.adsText.fontSize = Number(edAdsTextSize.value);
      syncEditorUiAndPreview();
    });
    edAdsTextSpeed.addEventListener('input', () => {
      videoEditor.adsText.speed = Number(edAdsTextSpeed.value);
      syncEditorUiAndPreview();
    });
    edAdsTextColor.addEventListener('input', () => {
      videoEditor.adsText.color = edAdsTextColor.value;
      syncEditorUiAndPreview();
    });
    edAdsTextBgColor.addEventListener('input', () => {
      videoEditor.adsText.bgColor = edAdsTextBgColor.value;
      syncEditorUiAndPreview();
    });
  }

  // Mouse drag to move Logo & Ads directly on the 9:16 preview
  function makePreviewDraggable(el, kind) {
    if (!el) return;
    el.addEventListener('click', (e) => {
      e.stopPropagation();
    });
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !playerContainer) return;
      e.preventDefault();
      e.stopPropagation();
      const containerRect = playerContainer.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const offsetX = e.clientX - elRect.left;
      const offsetY = e.clientY - elRect.top;

      const onMove = (mv) => {
        const maxX = Math.max(1, containerRect.width - elRect.width);
        const maxY = Math.max(1, containerRect.height - elRect.height);
        const rawX = Math.max(0, Math.min(maxX, mv.clientX - containerRect.left - offsetX));
        const rawY = Math.max(0, Math.min(maxY, mv.clientY - containerRect.top - offsetY));
        const xPct = Number(((rawX / containerRect.width) * 100).toFixed(1));
        const yPct = Number(((rawY / containerRect.height) * 100).toFixed(1));

        if (kind === 'logo') {
          videoEditor.logo.position = 'custom';
          videoEditor.logo.xPct = xPct;
          videoEditor.logo.yPct = yPct;
        } else if (kind === 'adsText') {
          const isScrolling = videoEditor.adsText.position === 'scroll-left' || videoEditor.adsText.position === 'scroll-right';
          videoEditor.adsText.yPct = yPct;
          if (!isScrolling) {
            videoEditor.adsText.position = 'custom';
            videoEditor.adsText.xPct = xPct;
          }
        } else {
          const isScrolling = videoEditor.ads.position === 'scroll-left' || videoEditor.ads.position === 'scroll-right';
          videoEditor.ads.yPct = yPct;
          if (!isScrolling) {
            videoEditor.ads.position = 'custom';
            videoEditor.ads.xPct = xPct;
          }
        }
        syncEditorUiAndPreview();
      };

      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  }
  makePreviewDraggable(previewLogoImg, 'logo');
  makePreviewDraggable(previewLogoText, 'logo');
  makePreviewDraggable(previewAdsImg, 'ads');
  makePreviewDraggable(previewAdsVideo, 'ads');
  makePreviewDraggable(previewAdsText, 'adsText');

  function attachBlurBoxInteraction(boxEl, boxIdx) {
    if (!boxEl) return;
    boxEl.addEventListener('click', (e) => e.stopPropagation());
    boxEl.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !playerContainer) return;
      e.preventDefault();
      e.stopPropagation();
      activeBlurIdx = boxIdx;
      const box = videoEditor.blurBoxes[boxIdx];
      if (!box) return;
      const isResize = e.target.classList.contains('blur-resize-handle');
      const rect = playerContainer.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const origX = box.x;
      const origY = box.y;
      const origW = box.w;
      const origH = box.h;

      const onMove = (mv) => {
        const dxPct = ((mv.clientX - startX) / rect.width) * 100;
        const dyPct = ((mv.clientY - startY) / rect.height) * 100;
        if (isResize) {
          box.w = Math.round(Math.max(8, Math.min(100 - origX, origW + dxPct)));
          box.h = Math.round(Math.max(5, Math.min(100 - origY, origH + dyPct)));
        } else {
          box.x = Math.round(Math.max(0, Math.min(100 - origW, origX + dxPct)));
          box.y = Math.round(Math.max(0, Math.min(100 - origH, origY + dyPct)));
        }
        syncEditorUiAndPreview();
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  }
  attachBlurBoxInteraction(previewBlurBox, 0);

  btnEdLogoEnable.addEventListener('click', () => {
    videoEditor.logo.enabled = !videoEditor.logo.enabled;
    if (videoEditor.logo.enabled && videoEditor.logo.mode !== 'text' && !videoEditor.logo.path) {
      showToast('សូមចុច «ជ្រើសរើស Logo» ជាមុនសិន!', 'warning', 2800);
    }
    syncEditorUiAndPreview();
  });

  logoModeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      videoEditor.logo.mode = btn.dataset.logomode;
      syncEditorUiAndPreview();
    });
  });

  if (edLogoTextInput) {
    edLogoTextInput.addEventListener('input', () => {
      videoEditor.logo.text = edLogoTextInput.value;
      if (edLogoTextInput.value.trim() && !videoEditor.logo.enabled) {
        videoEditor.logo.enabled = true;
      }
      syncEditorUiAndPreview();
    });
  }

  btnSelectLogo.addEventListener('click', async () => {
    const fp = await api.selectLogo();
    if (!fp) return;
    videoEditor.logo.path = fp;
    videoEditor.logo.enabled = true;
    edLogoFileName.textContent = fp.split(/[\\/]/).pop();
    previewLogoImg.src = api.toMediaUrl(fp);
    syncEditorUiAndPreview();
  });

  logoPosBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      videoEditor.logo.position = btn.dataset.logopos;
      syncEditorUiAndPreview();
    });
  });

  edLogoSize.addEventListener('input', () => {
    videoEditor.logo.size = Number(edLogoSize.value);
    syncEditorUiAndPreview();
  });
  edLogoOpacity.addEventListener('input', () => {
    videoEditor.logo.opacity = Number(edLogoOpacity.value);
    syncEditorUiAndPreview();
  });

  btnEdSubEnable.addEventListener('click', () => {
    videoEditor.subtitle.enabled = !videoEditor.subtitle.enabled;
    syncEditorUiAndPreview();
  });
  btnEdSubBox.addEventListener('click', () => {
    videoEditor.subtitle.bgBox = !videoEditor.subtitle.bgBox;
    syncEditorUiAndPreview();
  });
  edSubSize.addEventListener('input', () => {
    videoEditor.subtitle.fontSize = Number(edSubSize.value);
    syncEditorUiAndPreview();
  });
  edSubBottom.addEventListener('input', () => {
    videoEditor.subtitle.bottomPct = Number(edSubBottom.value);
    syncEditorUiAndPreview();
  });
  edSubColor.addEventListener('input', () => {
    videoEditor.subtitle.color = edSubColor.value;
    videoEditor.subtitle.preset = '';
    syncEditorUiAndPreview();
  });
  if (edSubOutline) {
    edSubOutline.addEventListener('input', () => {
      videoEditor.subtitle.outlineColor = edSubOutline.value;
      videoEditor.subtitle.preset = '';
      syncEditorUiAndPreview();
    });
  }
  if (edSubFont) {
    edSubFont.addEventListener('change', () => {
      videoEditor.subtitle.fontName = edSubFont.value;
      syncEditorUiAndPreview();
    });
  }
  subPresetCards.forEach((card) => {
    card.addEventListener('click', () => {
      const p = SUB_PRESETS[card.dataset.subpreset];
      if (!p) return;
      videoEditor.subtitle.enabled = true;
      videoEditor.subtitle.preset = card.dataset.subpreset;
      videoEditor.subtitle.fontSize = p.fontSize;
      videoEditor.subtitle.color = p.color;
      videoEditor.subtitle.outlineColor = p.outlineColor;
      videoEditor.subtitle.bgBox = p.bgBox;
      videoEditor.subtitle.animation = p.animation;
      syncEditorUiAndPreview();
    });
  });
  subAnimBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      videoEditor.subtitle.animation = btn.dataset.subanim;
      syncEditorUiAndPreview();
    });
  });
  subColorSwatches.forEach((sw) => {
    sw.addEventListener('click', () => {
      videoEditor.subtitle.color = sw.dataset.color;
      videoEditor.subtitle.preset = '';
      syncEditorUiAndPreview();
    });
  });

  btnEditorReset.addEventListener('click', () => {
    videoEditor = DEFAULT_EDITOR();
    activeBlurIdx = 0;
    edLogoFileName.textContent = t('noLogoSelected');
    edAdsFileName.textContent = t('noAdsSelected');
    previewLogoImg.removeAttribute('src');
    previewAdsImg.removeAttribute('src');
    previewAdsVideo.removeAttribute('src');
    presetBtns.forEach((b) => b.classList.toggle('active', b.dataset.preset === 'original'));
    syncEditorUiAndPreview();
    showToast('បានកំណត់ Video Editor ទៅដើមវិញ', 'info', 2000);
  });

  // ================= RED CIRCLE 2: SRT TABLE LOGIC =================
  const srtCueCount = document.getElementById('srtCueCount');
  const srtTableBody = document.getElementById('srtTableBody');
  const btnSrtPaste = document.getElementById('btnSrtPaste');
  const btnSrtSave = document.getElementById('btnSrtSave');
  const btnSrtTranslate = document.getElementById('btnSrtTranslate');
  const btnSrtRecap = document.getElementById('btnSrtRecap');
  const btnSrtDubAll = document.getElementById('btnSrtDubAll');
  const cueAudioPlayer = document.getElementById('cueAudioPlayer');

  const srtModal = document.getElementById('srtModal');
  const srtModalTextarea = document.getElementById('srtModalTextarea');
  const btnCloseSrtModal = document.getElementById('btnCloseSrtModal');
  const btnCancelSrtModal = document.getElementById('btnCancelSrtModal');
  const btnApplySrtModal = document.getElementById('btnApplySrtModal');

  const ROLE_OPTIONS = [
    { value: 'male', label: '♂ ប្រុស' },
    { value: 'female', label: '♀ ស្រី' },
    { value: 'boy', label: '👦 ក្មេងប្រុស' },
    { value: 'girl', label: '👧 ក្មេងស្រី' },
    { value: 'old_man', label: '👴 ប្រុសចាស់' },
    { value: 'old_woman', label: '👵 ស្រីចាស់' },
    { value: 'sub_male', label: '🧑 តួរងប្រុស' },
    { value: 'sub_female', label: '👩 តួរងស្រី' },
  ];

  const ROLE_TAGS = {
    male: '(ប្រុស)',
    female: '(ស្រី)',
    boy: '(ក្មេងប្រុស)',
    girl: '(ក្មេងស្រី)',
    old_man: '(ប្រុសចាស់)',
    old_woman: '(ស្រីចាស់)',
    sub_male: '(តួរងប្រុស)',
    sub_female: '(តួរងស្រី)',
  };

  let srtCues = []; // { index, startMs, endMs, role, text, status, audioUrl }
  let activePlayingCueIdx = -1;

  function fmtSrtMs(ms) {
    const safe = Math.max(0, Math.round(Number(ms) || 0));
    const h = Math.floor(safe / 3600000);
    const m = Math.floor((safe % 3600000) / 60000);
    const s = Math.floor((safe % 60000) / 1000);
    const rem = safe % 1000;
    return `${pad2(h)}:${pad2(m)}:${pad2(s)},${String(rem).padStart(3, '0')}`;
  }

  function serializeCuesForDub(cues) {
    return cues
      .map((c, idx) => `${idx + 1}\n${fmtSrtMs(c.startMs)} --> ${fmtSrtMs(Math.max(c.startMs + 200, c.endMs))}\n${ROLE_TAGS[c.role] || (String(c.role || '').startsWith('custom_') ? `(${c.role})` : '(ប្រុស)')} ${c.text.trim()}`)
      .join('\n\n') + '\n';
  }

  function getSelectedVideoItem() {
    if (selectedId) {
      const found = videos.find((v) => v.id === selectedId);
      if (found) return found;
    }
    return videos[0] || null;
  }

  let lastSubTextShown = '';
  function updateLiveSubtitleOverlay() {
    if (!videoEditor.subtitle.enabled || !srtCues.length) {
      previewSubtitleBox.classList.add('hidden');
      lastSubTextShown = '';
      return;
    }
    const nowMs = (videoPlayer.currentTime || 0) * 1000;
    const match = srtCues.find((c) => nowMs >= c.startMs && nowMs <= c.endMs);
    if (!match || !match.text) {
      previewSubtitleBox.classList.add('hidden');
      lastSubTextShown = '';
      return;
    }
    previewSubtitleBox.classList.remove('hidden');
    if (match.text !== lastSubTextShown) {
      lastSubTextShown = match.text;
      previewSubtitleBox.textContent = match.text;
      previewSubtitleBox.classList.remove('anim-pop', 'anim-fade');
      if (videoEditor.subtitle.animation === 'pop') {
        void previewSubtitleBox.offsetWidth;
        previewSubtitleBox.classList.add('anim-pop');
      } else if (videoEditor.subtitle.animation === 'fade') {
        void previewSubtitleBox.offsetWidth;
        previewSubtitleBox.classList.add('anim-fade');
      }
    }
    const oc = videoEditor.subtitle.outlineColor || '#000000';
    previewSubtitleBox.style.fontFamily = `"${videoEditor.subtitle.fontName || 'Kantumruy Pro'}", "Noto Sans Khmer", sans-serif`;
    previewSubtitleBox.style.fontSize = `${Math.max(10, Math.round(videoEditor.subtitle.fontSize * 0.72))}px`;
    previewSubtitleBox.style.bottom = `${videoEditor.subtitle.bottomPct}%`;
    previewSubtitleBox.style.color = videoEditor.subtitle.color;
    previewSubtitleBox.style.textShadow = `0 1px 3px ${oc}, 0 0 2px ${oc}`;
    previewSubtitleBox.style.background = videoEditor.subtitle.bgBox ? 'rgba(0, 0, 0, 0.62)' : 'transparent';
  }

  videoPlayer.addEventListener('timeupdate', () => {
    updateLiveSubtitleOverlay();
    if (!srtCues.length) return;
    const nowMs = (videoPlayer.currentTime || 0) * 1000;
    const rows = srtTableBody.querySelectorAll('tr[data-cue-idx]');
    rows.forEach((tr) => {
      const idx = Number(tr.dataset.cueIdx);
      const c = srtCues[idx];
      tr.classList.toggle('active-cue', Boolean(c && nowMs >= c.startMs && nowMs <= c.endMs));
    });
  });

  async function synthAndUpdateCue(idx, autoPlay = false) {
    const cue = srtCues[idx];
    if (!cue || !cue.text.trim()) return;
    cue.status = 'busy';
    renderSrtTable();
    try {
      const res = await api.synthCue({
        text: cue.text,
        role: cue.role,
        startMs: cue.startMs,
        endMs: cue.endMs,
        ttsLang: (autoAiTargetLang && autoAiTargetLang.value) || 'km',
      });
      if (!res.ok) {
        cue.status = 'err';
        renderSrtTable();
        showToast(`បំលែងឃ្លាទី ${idx + 1} បរាជ័យ: ${res.error}`, 'error', 3500);
        return;
      }
      cue.status = 'done';
      cue.audioUrl = api.toMediaUrl(res.audioPath);
      renderSrtTable();
      if (autoPlay) playCueAudio(idx);
    } catch (err) {
      cue.status = 'err';
      renderSrtTable();
      showToast(`បំលែងឃ្លាទី ${idx + 1} បរាជ័យ: ${err.message}`, 'error', 3500);
    }
  }

  function playCueAudio(idx) {
    const cue = srtCues[idx];
    if (!cue) return;
    if (!cue.audioUrl) {
      synthAndUpdateCue(idx, true);
      return;
    }
    if (activePlayingCueIdx === idx && !cueAudioPlayer.paused) {
      cueAudioPlayer.pause();
      activePlayingCueIdx = -1;
      renderSrtTable();
      return;
    }
    activePlayingCueIdx = idx;
    cueAudioPlayer.src = cue.audioUrl;
    cueAudioPlayer.play().catch(() => {});
    renderSrtTable();
  }

  cueAudioPlayer.addEventListener('ended', () => {
    activePlayingCueIdx = -1;
    renderSrtTable();
  });

  function renderSrtTable() {
    srtCueCount.textContent = t('cueCount', { n: srtCues.length });
    if (!srtCues.length) {
      srtTableBody.innerHTML = `<tr class="srt-empty-row"><td colspan="5">${t('srtEmptyHtml')}</td></tr>`;
      updateLiveSubtitleOverlay();
      return;
    }

    srtTableBody.innerHTML = '';
    srtCues.forEach((cue, idx) => {
      const tr = document.createElement('tr');
      tr.dataset.cueIdx = String(idx);

      const tdIdx = document.createElement('td');
      tdIdx.innerHTML = `<div class="srt-idx-col"><span>${idx + 1}</span><button class="srt-del-btn" title="លុបឃ្លានេះ">✕</button></div>`;
      tdIdx.querySelector('.srt-del-btn').addEventListener('click', () => {
        srtCues.splice(idx, 1);
        renderSrtTable();
      });

      const tdTime = document.createElement('td');
      tdTime.innerHTML = `
        <div class="srt-time-text">${fmtSrtMs(cue.startMs).slice(0, 11)}<br>→ ${fmtSrtMs(cue.endMs).slice(0, 11)}</div>
        <div class="srt-time-nudge">
          <button class="srt-nudge-btn" data-d="-200">-0.2</button>
          <button class="srt-nudge-btn" data-d="200">+0.2</button>
        </div>
      `;
      tdTime.querySelectorAll('.srt-nudge-btn').forEach((nb) => {
        nb.addEventListener('click', () => {
          const delta = Number(nb.dataset.d);
          cue.startMs = Math.max(0, cue.startMs + delta);
          cue.endMs = Math.max(cue.startMs + 250, cue.endMs + delta);
          renderSrtTable();
        });
      });

      const tdRole = document.createElement('td');
      const sel = document.createElement('select');
      sel.className = 'srt-role-select';
      getAllRoleOptions().forEach((opt) => {
        const o = document.createElement('option');
        o.value = opt.value;
        o.textContent = opt.displayLabel;
        if (opt.value === cue.role) o.selected = true;
        sel.appendChild(o);
      });
      sel.addEventListener('change', () => {
        cue.role = sel.value;
        cue.audioUrl = '';
        cue.status = 'pending';
        renderSrtTable();
      });
      tdRole.appendChild(sel);

      const tdText = document.createElement('td');
      const ta = document.createElement('textarea');
      ta.className = 'srt-text-input';
      ta.value = cue.text;
      ta.addEventListener('input', () => {
        cue.text = ta.value;
        cue.audioUrl = '';
        cue.status = 'pending';
        updateLiveSubtitleOverlay();
      });
      tdText.appendChild(ta);

      const tdStatus = document.createElement('td');
      const badgeCls = cue.status === 'done' ? 'done' : cue.status === 'busy' ? 'busy' : cue.status === 'err' ? 'err' : '';
      const waveHtml = '<span class="srt-wave"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>';
      const badgeText = cue.status === 'done' ? t('statusDone') : cue.status === 'busy' ? waveHtml : cue.status === 'err' ? t('statusError') : t('statusPending');
      const isPlaying = activePlayingCueIdx === idx && !cueAudioPlayer.paused;
      tdStatus.innerHTML = `
        <div class="srt-status-cell">
          <button class="srt-icon-btn btn-cue-regen" title="${t('cueRegenTitle')}">↻</button>
          <span class="srt-badge ${badgeCls}">${badgeText}</span>
          <button class="srt-icon-btn btn-cue-play ${isPlaying ? 'playing' : ''}" title="${t('cuePlayTitle')}">${isPlaying ? '⏸' : '▶'}</button>
        </div>
      `;
      tdStatus.querySelector('.btn-cue-regen').addEventListener('click', () => synthAndUpdateCue(idx, false));
      tdStatus.querySelector('.btn-cue-play').addEventListener('click', () => playCueAudio(idx));

      tr.append(tdIdx, tdTime, tdRole, tdText, tdStatus);
      srtTableBody.appendChild(tr);
    });
    updateLiveSubtitleOverlay();
  }

  async function loadSrtIntoTable(rawText) {
    const parsed = await api.parseSrtText(rawText);
    if (!parsed || !parsed.length) {
      return false;
    }
    srtCues = parsed.map((c, idx) => ({
      index: idx + 1,
      startMs: c.startMs,
      endMs: c.endMs,
      role: c.role || 'male',
      text: c.text || '',
      status: 'pending',
      audioUrl: '',
    }));
    renderSrtTable();
    return true;
  }

  btnSrtPaste.addEventListener('click', async () => {
    const clip = await api.readClipboardText();
    if (clip && clip.trim()) {
      const ok = await loadSrtIntoTable(clip);
      if (ok) {
        showToast(`បានបញ្ចូល SRT ${srtCues.length} ឃ្លាពី Clipboard!`, 'success', 2800);
        return;
      }
    }
    srtModalTextarea.value = srtCues.length ? serializeCuesForDub(srtCues) : (clip || '');
    srtModal.classList.remove('hidden');
  });

  function closeSrtModal() {
    srtModal.classList.add('hidden');
  }
  btnCloseSrtModal.addEventListener('click', closeSrtModal);
  btnCancelSrtModal.addEventListener('click', closeSrtModal);
  btnApplySrtModal.addEventListener('click', async () => {
    const ok = await loadSrtIntoTable(srtModalTextarea.value);
    if (!ok) {
      showToast('ទម្រង់ SRT មិនត្រឹមត្រូវទេ សូមពិនិត្យម្តងទៀត!', 'warning', 3200);
      return;
    }
    closeSrtModal();
    showToast(`បានបញ្ចូល SRT ${srtCues.length} ឃ្លា!`, 'success', 2800);
  });

  btnSrtSave.addEventListener('click', async () => {
    if (!srtCues.length) {
      showToast('មិនទាន់មានឃ្លា SRT សម្រាប់រក្សាទុកទេ!', 'warning');
      return;
    }
    const sel = getSelectedVideoItem();
    const res = await api.saveSrtFile({
      cues: srtCues,
      defaultName: sel ? sel.fileName.replace(/\.[^/.]+$/, '') : 'subtitles',
    });
    if (res && res.ok) {
      showToast('បានរក្សាទុកឯកសារ .SRT រួចរាល់!', 'success', 3000);
    }
  });

  if (btnSrtTranslate) {
    btnSrtTranslate.addEventListener('click', () => {
      const sel = getSelectedVideoItem();
      if (!sel) {
        showToast('សូមបញ្ចូល និងជ្រើសរើសវីដេអូជាមុនសិន!', 'warning');
        return;
      }
      handleCopyPrompt(sel, 'gender');
    });
  }

  if (btnSrtRecap) {
    btnSrtRecap.addEventListener('click', () => {
      const sel = getSelectedVideoItem();
      if (!sel) {
        showToast('សូមបញ្ចូល និងជ្រើសរើសវីដេអូជាមុនសិន!', 'warning');
        return;
      }
      handleCopyPrompt(sel, 'summary');
    });
  }

  if (btnSrtDubAll) {
    btnSrtDubAll.addEventListener('click', async () => {
      const sel = getSelectedVideoItem();
      if (!sel) {
        showToast('សូមបញ្ចូល និងជ្រើសរើសវីដេអូជាមុនសិន!', 'warning');
        return;
      }
      if (!srtCues.length) {
        showToast('សូមចុច «បម្លែងអក្សរ» ឬ «✨ Auto SRT» ជាមុនសិន!', 'warning', 3500);
        return;
      }
      const lang = (autoAiTargetLang && autoAiTargetLang.value) || 'km';
      // If Khmer is selected but table only has Chinese, auto-translate to Khmer first
      const hasOnlyCjk = lang === 'km' && srtCues.every((c) => /[\u4E00-\u9FFF]/.test(c.text) && !/[\u1780-\u17FF]/.test(c.text));
      if (hasOnlyCjk) {
        showToast('កំពុងបកប្រែអក្សរចិនទៅខ្មែរ និងបែងចែកតួអង្គមុនបំលែងសំឡេង...', 'info', 3000);
        const tr = await api.autoTranslate({
          cues: srtCues.map((c) => ({ index: c.index, text: c.text })),
          targetLang: 'km',
        });
        if (tr && tr.ok && Array.isArray(tr.cues)) {
          tr.cues.forEach((item, i) => {
            if (srtCues[i]) {
              srtCues[i].text = item.text;
              if (item.role) srtCues[i].role = item.role;
            }
          });
        }
      }
      srtCues.forEach((c) => { c.status = 'busy'; });
      renderSrtTable();
      await handleDubVideo(sel, { source: 'table', ttsLang: lang });
      srtCues.forEach((c) => { c.status = sel.status === 'done' ? 'done' : 'err'; });
      renderSrtTable();
    });
  }

  // ================= AUTO SRT, AUTO TRANSLATE & AI SETTINGS =================
  const autoAiTargetLang = document.getElementById('autoAiTargetLang');
  const btnAutoSrt = document.getElementById('btnAutoSrt');
  const btnAutoTranslate = document.getElementById('btnAutoTranslate');
  const btnAiSettings = document.getElementById('btnAiSettings');
  const aiSettingsModal = document.getElementById('aiSettingsModal');
  const btnCloseAiModal = document.getElementById('btnCloseAiModal');
  const btnCancelAiModal = document.getElementById('btnCancelAiModal');
  const btnSaveAiModal = document.getElementById('btnSaveAiModal');

  const settingsNavBtns = document.querySelectorAll('.settings-nav-btn[data-settab]');
  const settingsPanes = {
    ai: document.getElementById('setPaneAi'),
    voice: document.getElementById('setPaneVoice'),
    theme: document.getElementById('setPaneTheme'),
  };
  const aiProviderBtns = document.querySelectorAll('#aiProviderSwitch .logo-mode-btn[data-provider]');
  const aiGeminiGroup = document.getElementById('aiGeminiGroup');
  const aiOpenAiGroup = document.getElementById('aiOpenAiGroup');
  const aiGeminiModelBtns = document.querySelectorAll('#aiGeminiModelRow .preset-btn[data-gmodel]');
  const aiGeminiKeysInput = document.getElementById('aiGeminiKeysInput');
  const aiOpenAiPresetBtns = document.querySelectorAll('#aiOpenAiPresetRow .preset-btn[data-oapreset]');
  const aiBaseUrlInput = document.getElementById('aiBaseUrlInput');
  const aiModelNameInput = document.getElementById('aiModelNameInput');
  const aiOpenAiKeysInput = document.getElementById('aiOpenAiKeysInput');

  const setVoiceGrid = document.getElementById('setVoiceGrid');
  const btnAddCustomVoice = document.getElementById('btnAddCustomVoice');
  const setVoiceRate = document.getElementById('setVoiceRate');
  const setVoicePitch = document.getElementById('setVoicePitch');
  const btnRateMinus = document.getElementById('btnRateMinus');
  const btnRatePlus = document.getElementById('btnRatePlus');
  const btnPitchMinus = document.getElementById('btnPitchMinus');
  const btnPitchPlus = document.getElementById('btnPitchPlus');
  const valSetVoiceRate = document.getElementById('valSetVoiceRate');
  const valSetVoicePitch = document.getElementById('valSetVoicePitch');
  const setAppFont = document.getElementById('setAppFont');
  const btnSetClickSfx = document.getElementById('btnSetClickSfx');
  const badgeSetClickSfx = document.getElementById('badgeSetClickSfx');

  const themeCards = document.querySelectorAll('#themeCardGrid .theme-card[data-theme]');
  const setCornerRadius = document.getElementById('setCornerRadius');
  const setRadiusPresetBtns = document.querySelectorAll('#setRadiusPresetRow .preset-btn[data-radius]');
  const valSetRadius = document.getElementById('valSetRadius');

  const OA_PRESETS = {
    groq: { url: 'https://api.groq.com/openai/v1', model: 'auto' },
    openai: { url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
    openrouter: { url: 'https://openrouter.ai/api/v1', model: 'google/gemini-2.0-flash-001' },
    deepseek: { url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
    ollama: { url: 'http://127.0.0.1:11434/v1', model: 'llama3.1' },
  };

  const THEME_PALETTES = {
    midnight: { accent: '#6366f1', orb1: 'rgba(99, 102, 241, 0.25)', orb2: 'rgba(168, 85, 247, 0.22)' },
    emerald: { accent: '#10b981', orb1: 'rgba(16, 185, 129, 0.24)', orb2: 'rgba(6, 182, 212, 0.2)' },
    crimson: { accent: '#f43f5e', orb1: 'rgba(244, 63, 94, 0.24)', orb2: 'rgba(168, 85, 247, 0.2)' },
    amber: { accent: '#f59e0b', orb1: 'rgba(245, 158, 11, 0.24)', orb2: 'rgba(234, 88, 12, 0.2)' },
    ocean: { accent: '#06b6d4', orb1: 'rgba(6, 182, 212, 0.26)', orb2: 'rgba(59, 130, 246, 0.22)' },
    violet: { accent: '#a855f7', orb1: 'rgba(168, 85, 247, 0.26)', orb2: 'rgba(236, 72, 153, 0.22)' },
    quantum: { accent: '#22d3ee', orb1: 'rgba(34, 211, 238, 0.25)', orb2: 'rgba(236, 72, 153, 0.25)' },
    holo: { accent: '#00f0ff', orb1: 'rgba(0, 240, 255, 0.25)', orb2: 'rgba(99, 102, 241, 0.25)' },
  };

  let appSettings = {
    provider: 'gemini',
    geminiModel: 'auto',
    geminiKeys: '',
    openAiPreset: 'groq',
    openAiBaseUrl: 'https://api.groq.com/openai/v1',
    openAiModel: 'auto',
    openAiKeys: '',
    ollamaEnabled: false,
    ollamaUrl: 'http://localhost:11434',
    ollamaModel: 'gemma2:2b',
    voiceRateOffset: 0,
    voicePitchOffset: 0,
    appFont: 'Kantumruy Pro',
    clickSound: true,
    theme: 'midnight',
    cornerRadius: 16,
    roleOverrides: {},
    customVoices: [],
    hiddenRoles: [],
  };

  function getAllRoleOptions() {
    const ov = appSettings.roleOverrides || {};
    const hidden = new Set(Array.isArray(appSettings.hiddenRoles) ? appSettings.hiddenRoles : []);
    const base = ROLE_OPTIONS.filter((opt) => !hidden.has(opt.value)).map((opt) => {
      const defFull = t(`role_${opt.value}`) || opt.label;
      const parts = defFull.split(' ');
      const defIcon = parts[0] || '';
      const defName = parts.slice(1).join(' ') || defFull;
      const cur = ov[opt.value] || {};
      const icon = cur.icon !== undefined ? cur.icon : defIcon;
      const name = cur.name !== undefined ? cur.name : defName;
      return {
        value: opt.value,
        icon,
        name,
        displayLabel: `${icon} ${name}`.trim(),
        sampleUrl: cur.sampleUrl || `../models/voices/${opt.value}.mp3`,
        isCustom: false,
      };
    });
    const customs = (Array.isArray(appSettings.customVoices) ? appSettings.customVoices : []).map((cv) => ({
      value: cv.value,
      icon: cv.icon || '🎤',
      name: cv.name || 'Custom',
      displayLabel: `${cv.icon || '🎤'} ${cv.name || 'Custom'}`.trim(),
      sampleUrl: cv.sampleUrl || '',
      isCustom: true,
    }));
    return [...base, ...customs];
  }

  function applyAppThemeAndPrefs(s) {
    clickSoundEnabled = s.clickSound !== false;
    const rad = Math.max(0, Math.min(28, Number(s.cornerRadius ?? 16)));
    const btnRad = rad === 0 ? 0 : Math.max(4, Math.round(rad * 0.65));
    document.documentElement.setAttribute('data-theme', s.theme || 'midnight');
    document.documentElement.style.setProperty('--radius-md', `${rad}px`);
    document.documentElement.style.setProperty('--radius-lg', `${rad === 0 ? 0 : Math.min(32, rad + 4)}px`);
    document.documentElement.style.setProperty('--radius-btn', `${btnRad}px`);
    if (s.appFont) {
      document.documentElement.style.setProperty('--font-khmer', `"${s.appFont}", "Kantumruy Pro", "Noto Sans Khmer", sans-serif`);
    }
    const pal = THEME_PALETTES[s.theme] || THEME_PALETTES.midnight;
    const orb1 = document.querySelector('.orb-1');
    const orb2 = document.querySelector('.orb-2');
    if (orb1) orb1.style.background = pal.orb1;
    if (orb2) orb2.style.background = pal.orb2;
  }

  let voiceSamplePlayer = null;
  function renderSettingsVoiceList() {
    if (!setVoiceGrid) return;
    setVoiceGrid.innerHTML = '';
    const roles = getAllRoleOptions();
    roles.forEach((role) => {
      const chip = document.createElement('div');
      chip.className = 'set-voice-chip';
      chip.innerHTML = `
        <input class="voice-icon-in" type="text" value="${role.icon}" maxlength="4" title="Icon" />
        <input class="voice-name-in" type="text" value="${role.name}" title="ឈ្មោះតួអង្គ" />
        <button class="srt-icon-btn btn-v-play" title="ស្តាប់សំឡេង">▶</button>
        <button class="srt-icon-btn btn-v-import" title="នាំចូលសំឡេង (.onnx / .mp3 / .wav)">📁</button>
        <button class="srt-icon-btn btn-v-del" title="លុបតួអង្គនេះ">✕</button>
      `;

      const iconIn = chip.querySelector('.voice-icon-in');
      const nameIn = chip.querySelector('.voice-name-in');
      const saveRoleField = () => {
        if (role.isCustom) {
          const item = (appSettings.customVoices || []).find((c) => c.value === role.value);
          if (item) {
            item.icon = iconIn.value.trim() || '🎤';
            item.name = nameIn.value.trim() || 'Custom';
          }
        } else {
          if (!appSettings.roleOverrides) appSettings.roleOverrides = {};
          appSettings.roleOverrides[role.value] = {
            ...(appSettings.roleOverrides[role.value] || {}),
            icon: iconIn.value.trim(),
            name: nameIn.value.trim(),
          };
        }
      };
      iconIn.addEventListener('input', saveRoleField);
      nameIn.addEventListener('input', saveRoleField);

      chip.querySelector('.btn-v-play').addEventListener('click', async () => {
        try {
          if (voiceSamplePlayer) {
            voiceSamplePlayer.pause();
            voiceSamplePlayer = null;
          }
          if (role.sampleUrl) {
            voiceSamplePlayer = new Audio(role.sampleUrl);
            voiceSamplePlayer.play().catch(() => {});
          } else {
            const lang = (autoAiTargetLang && autoAiTargetLang.value) || 'km';
            const sampleText = lang === 'zh' ? '你好，这是测试声音。' : lang === 'en' ? 'Hello, this is a voice test.' : 'សួស្តី នេះជាសំឡេងសាកល្បង។';
            const res = await api.synthCue({ text: sampleText, role: role.isCustom ? 'male' : role.value, ttsLang: lang });
            if (res && res.ok && res.audioPath) {
              voiceSamplePlayer = new Audio(api.toMediaUrl(res.audioPath));
              voiceSamplePlayer.play().catch(() => {});
            }
          }
        } catch {}
      });

      chip.querySelector('.btn-v-import').addEventListener('click', async () => {
        const res = await api.importLocalVoice({ roleId: role.value });
        if (!res || !res.ok) return;
        if (res.kind === 'audio') {
          const url = api.toMediaUrl(res.path);
          if (role.isCustom) {
            const item = (appSettings.customVoices || []).find((c) => c.value === role.value);
            if (item) item.sampleUrl = url;
          } else {
            if (!appSettings.roleOverrides) appSettings.roleOverrides = {};
            appSettings.roleOverrides[role.value] = {
              ...(appSettings.roleOverrides[role.value] || {}),
              sampleUrl: url,
            };
          }
          renderSettingsVoiceList();
        }
        showToast(`បាននាំចូលសំឡេង ${res.fileName} សម្រាប់ ${role.name}!`, 'success', 2800);
      });

      const delBtn = chip.querySelector('.btn-v-del');
      if (delBtn) {
        delBtn.addEventListener('click', () => {
          if (role.isCustom) {
            appSettings.customVoices = (appSettings.customVoices || []).filter((c) => c.value !== role.value);
          } else {
            if (!Array.isArray(appSettings.hiddenRoles)) appSettings.hiddenRoles = [];
            if (!appSettings.hiddenRoles.includes(role.value)) {
              appSettings.hiddenRoles.push(role.value);
            }
          }
          renderSettingsVoiceList();
        });
      }

      setVoiceGrid.appendChild(chip);
    });
  }
  renderSettingsVoiceList();

  if (btnAddCustomVoice) {
    btnAddCustomVoice.addEventListener('click', () => {
      if (!Array.isArray(appSettings.customVoices)) appSettings.customVoices = [];
      const id = `custom_${Date.now().toString(36).slice(-4)}`;
      appSettings.customVoices.push({ value: id, icon: '🎤', name: `តួថ្មី ${appSettings.customVoices.length + 1}`, sampleUrl: '' });
      renderSettingsVoiceList();
    });
  }

  function syncSettingsUi() {
    aiProviderBtns.forEach((b) => b.classList.toggle('active', b.dataset.provider === appSettings.provider));
    if (aiGeminiGroup) aiGeminiGroup.classList.toggle('hidden', appSettings.provider === 'openai');
    if (aiOpenAiGroup) aiOpenAiGroup.classList.toggle('hidden', appSettings.provider !== 'openai');
    aiGeminiModelBtns.forEach((b) => b.classList.toggle('active', b.dataset.gmodel === appSettings.geminiModel));
    if (aiGeminiKeysInput) aiGeminiKeysInput.value = appSettings.geminiKeys || '';
    aiOpenAiPresetBtns.forEach((b) => b.classList.toggle('active', b.dataset.oapreset === appSettings.openAiPreset));
    if (aiBaseUrlInput) aiBaseUrlInput.value = appSettings.openAiBaseUrl || '';
    if (aiModelNameInput) aiModelNameInput.value = appSettings.openAiModel || '';
    if (aiOpenAiKeysInput) aiOpenAiKeysInput.value = appSettings.openAiKeys || '';

    if (setVoiceRate) setVoiceRate.value = appSettings.voiceRateOffset || 0;
    if (setVoicePitch) setVoicePitch.value = appSettings.voicePitchOffset || 0;
    if (valSetVoiceRate) valSetVoiceRate.textContent = `${appSettings.voiceRateOffset >= 0 ? '+' : ''}${appSettings.voiceRateOffset || 0}%`;
    if (valSetVoicePitch) valSetVoicePitch.textContent = `${appSettings.voicePitchOffset >= 0 ? '+' : ''}${appSettings.voicePitchOffset || 0}Hz`;
    if (setAppFont && appSettings.appFont) setAppFont.value = appSettings.appFont;
    if (btnSetClickSfx && badgeSetClickSfx) setToggleVisual(btnSetClickSfx, badgeSetClickSfx, appSettings.clickSound !== false);

    themeCards.forEach((c) => c.classList.toggle('active', c.dataset.theme === appSettings.theme));
    const curRad = Number(appSettings.cornerRadius ?? 16);
    if (setCornerRadius) setCornerRadius.value = curRad;
    if (valSetRadius) valSetRadius.textContent = `${curRad}px`;
    setRadiusPresetBtns.forEach((b) => b.classList.toggle('active', Number(b.dataset.radius) === curRad));
  }

  api.getAiSettings().then((s) => {
    if (s) {
      appSettings = { ...appSettings, ...s };
      applyAppThemeAndPrefs(appSettings);
      renderSettingsVoiceList();
      syncSettingsUi();
      renderSrtTable();
      if (typeof updateOllamaPill === 'function') updateOllamaPill();
    }
  }).catch(() => {});

  settingsNavBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      settingsNavBtns.forEach((b) => b.classList.toggle('active', b === btn));
      Object.entries(settingsPanes).forEach(([k, pane]) => {
        if (pane) pane.classList.toggle('active', k === btn.dataset.settab);
      });
    });
  });

  aiProviderBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      appSettings.provider = btn.dataset.provider;
      syncSettingsUi();
    });
  });
  aiGeminiModelBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      appSettings.geminiModel = btn.dataset.gmodel;
      syncSettingsUi();
    });
  });
  aiOpenAiPresetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = OA_PRESETS[btn.dataset.oapreset];
      appSettings.openAiPreset = btn.dataset.oapreset;
      if (p) {
        appSettings.openAiBaseUrl = p.url;
        appSettings.openAiModel = p.model;
      }
      syncSettingsUi();
    });
  });
  if (setVoiceRate) {
    setVoiceRate.addEventListener('input', () => {
      appSettings.voiceRateOffset = Number(setVoiceRate.value);
      syncSettingsUi();
    });
  }
  if (btnRateMinus) {
    btnRateMinus.addEventListener('click', () => {
      appSettings.voiceRateOffset = Math.max(-20, (appSettings.voiceRateOffset || 0) - 2);
      syncSettingsUi();
    });
  }
  if (btnRatePlus) {
    btnRatePlus.addEventListener('click', () => {
      appSettings.voiceRateOffset = Math.min(30, (appSettings.voiceRateOffset || 0) + 2);
      syncSettingsUi();
    });
  }
  if (setVoicePitch) {
    setVoicePitch.addEventListener('input', () => {
      appSettings.voicePitchOffset = Number(setVoicePitch.value);
      syncSettingsUi();
    });
  }
  if (btnPitchMinus) {
    btnPitchMinus.addEventListener('click', () => {
      appSettings.voicePitchOffset = Math.max(-20, (appSettings.voicePitchOffset || 0) - 2);
      syncSettingsUi();
    });
  }
  if (btnPitchPlus) {
    btnPitchPlus.addEventListener('click', () => {
      appSettings.voicePitchOffset = Math.min(20, (appSettings.voicePitchOffset || 0) + 2);
      syncSettingsUi();
    });
  }
  if (setAppFont) {
    setAppFont.addEventListener('change', () => {
      appSettings.appFont = setAppFont.value;
      applyAppThemeAndPrefs(appSettings);
      syncSettingsUi();
    });
  }
  if (btnSetClickSfx) {
    btnSetClickSfx.addEventListener('click', () => {
      appSettings.clickSound = !appSettings.clickSound;
      applyAppThemeAndPrefs(appSettings);
      syncSettingsUi();
    });
  }
  themeCards.forEach((card) => {
    card.addEventListener('click', () => {
      appSettings.theme = card.dataset.theme;
      applyAppThemeAndPrefs(appSettings);
      syncSettingsUi();
    });
  });
  if (setCornerRadius) {
    setCornerRadius.addEventListener('input', () => {
      appSettings.cornerRadius = Number(setCornerRadius.value);
      applyAppThemeAndPrefs(appSettings);
      syncSettingsUi();
    });
  }
  setRadiusPresetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      appSettings.cornerRadius = Number(btn.dataset.radius);
      applyAppThemeAndPrefs(appSettings);
      syncSettingsUi();
    });
  });

  async function openAiSettingsModal() {
    try {
      const s = await api.getAiSettings();
      if (s) appSettings = { ...appSettings, ...s };
      renderSettingsVoiceList();
      syncSettingsUi();
    } catch {}
    aiSettingsModal.classList.remove('hidden');
  }
  function closeAiSettingsModal() {
    aiSettingsModal.classList.add('hidden');
  }
  if (btnAiSettings) btnAiSettings.addEventListener('click', openAiSettingsModal);
  if (btnCloseAiModal) btnCloseAiModal.addEventListener('click', closeAiSettingsModal);
  if (btnCancelAiModal) btnCancelAiModal.addEventListener('click', closeAiSettingsModal);
  if (btnSaveAiModal) {
    btnSaveAiModal.addEventListener('click', async () => {
      appSettings.geminiKeys = (aiGeminiKeysInput && aiGeminiKeysInput.value) || '';
      appSettings.openAiBaseUrl = (aiBaseUrlInput && aiBaseUrlInput.value.trim()) || appSettings.openAiBaseUrl;
      appSettings.openAiModel = (aiModelNameInput && aiModelNameInput.value.trim()) || appSettings.openAiModel;
      appSettings.openAiKeys = (aiOpenAiKeysInput && aiOpenAiKeysInput.value) || '';
      await api.saveAiSettings(appSettings);
      applyAppThemeAndPrefs(appSettings);
      renderSrtTable();
      closeAiSettingsModal();
      showToast(t('aiSavedToast'), 'success', 2600);
    });
  }

  let activeAiTask = '';
  if (api.onAiProgress) {
    api.onAiProgress((data) => {
      if (!data) return;
      const pct = Math.max(0, Math.min(100, Number(data.percent) || 0));
      if (data.task === 'srt' && activeAiTask === 'srt' && btnAutoSrt) {
        btnAutoSrt.textContent = `${pct}%`;
      } else if (data.task === 'trans' && activeAiTask === 'trans' && btnAutoTranslate) {
        btnAutoTranslate.textContent = `${pct}%`;
      }
    });
  }

  if (btnAutoSrt) {
    btnAutoSrt.addEventListener('click', async () => {
      const sel = getSelectedVideoItem();
      if (!sel) {
        showToast(t('selectVideoFirst'), 'warning', 2800);
        return;
      }
      const origLabel = btnAutoSrt.textContent;
      activeAiTask = 'srt';
      btnAutoSrt.disabled = true;
      btnAutoSrt.textContent = '0%';
      try {
        const lang = (autoAiTargetLang && autoAiTargetLang.value) || 'km';
        const res = await api.autoSrt({ videoPath: sel.path, targetLang: lang });
        if (!res || !res.ok) {
          if (res && res.error === 'MISSING_API_KEY') {
            showToast(t('needGeminiKeyToast'), 'warning', 3600);
            openAiSettingsModal();
          } else {
            showToast(`${t('autoSrtFailToast')}: ${(res && res.error) || 'Error'}`, 'error', 4000);
          }
          return;
        }
        const ok = await loadSrtIntoTable(res.srtText);
        if (ok) {
          showToast(t('autoSrtOkToast', { n: srtCues.length }), 'success', 3200);
        } else {
          showToast(t('autoSrtFailToast'), 'warning', 3200);
        }
      } finally {
        activeAiTask = '';
        btnAutoSrt.disabled = false;
        btnAutoSrt.textContent = origLabel;
      }
    });
  }

  if (btnAutoTranslate) {
    btnAutoTranslate.addEventListener('click', async () => {
      if (!srtCues.length) {
        showToast(t('needSrtFirstToast'), 'warning', 2800);
        return;
      }
      const origLabel = btnAutoTranslate.textContent;
      activeAiTask = 'trans';
      btnAutoTranslate.disabled = true;
      btnAutoTranslate.textContent = '0%';
      try {
        const lang = (autoAiTargetLang && autoAiTargetLang.value) || 'km';
        const res = await api.autoTranslate({
          cues: srtCues.map((c) => ({ index: c.index, text: c.text })),
          targetLang: lang,
        });
        if (!res || !res.ok || !Array.isArray(res.cues)) {
          showToast(`${t('autoTransFailToast')}: ${(res && res.error) || 'Error'}`, 'error', 4000);
          return;
        }
        res.cues.forEach((item, i) => {
          if (srtCues[i]) {
            srtCues[i].text = item.text;
            if (item.role) srtCues[i].role = item.role;
            srtCues[i].audioUrl = '';
            srtCues[i].status = 'pending';
          }
        });
        renderSrtTable();
        showToast(t('autoTransOkToast'), 'success', 3000);
      } finally {
        activeAiTask = '';
        btnAutoTranslate.disabled = false;
        btnAutoTranslate.textContent = origLabel;
      }
    });
  }

  syncEditorUiAndPreview();

  window.addEventListener('joko:langchange', () => {
    renderSrtTable();
  });

  // ================= AI CORE OBSERVATORY (ORBIT & CARDS) =================
  const btnAiCore = document.getElementById('btnAiCore');
  const aiCoreModal = document.getElementById('aiCoreModal');
  const btnCloseCoreModal = document.getElementById('btnCloseCoreModal');
  const btnCloseCoreModalFoot = document.getElementById('btnCloseCoreModalFoot');
  const coreViewBtns = document.querySelectorAll('#coreViewSwitch .logo-mode-btn[data-coreview]');
  const coreOrbitStage = document.getElementById('coreOrbitStage');
  const coreOrbitSvg = document.getElementById('coreOrbitSvg');
  const coreNodesLayer = document.getElementById('coreNodesLayer');
  const coreCardsStage = document.getElementById('coreCardsStage');
  const coreOrbSub = document.getElementById('coreOrbSub');
  const coreSummaryChip = document.getElementById('coreSummaryChip');
  const btnCoreTest = document.getElementById('btnCoreTest');
  const coreStrategyBtns = document.querySelectorAll('#coreStrategyRow .preset-btn[data-strategy]');

  let coreNodes = [];
  let coreViewMode = 'orbit';

  function renderCoreObservatory() {
    const readyCount = coreNodes.filter((n) => n.ok).length;
    if (coreOrbSub) coreOrbSub.textContent = `${readyCount} of ${coreNodes.length} ready`;
    if (coreSummaryChip) coreSummaryChip.textContent = `${readyCount}/${coreNodes.length} Ready`;

    if (coreOrbitStage) coreOrbitStage.classList.toggle('hidden', coreViewMode !== 'orbit');
    if (coreCardsStage) coreCardsStage.classList.toggle('hidden', coreViewMode !== 'cards');

    if (coreOrbitSvg && coreNodesLayer) {
      coreOrbitSvg.innerHTML = '';
      coreNodesLayer.innerHTML = '';
      const total = Math.max(1, coreNodes.length);
      const cx = 380;
      const cy = 200;
      const rx = 265;
      const ry = 142;

      coreNodes.forEach((node, idx) => {
        const angle = (idx / total) * Math.PI * 2 - Math.PI / 2;
        const nx = cx + Math.cos(angle) * rx;
        const ny = cy + Math.sin(angle) * ry;

        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', String(cx));
        line.setAttribute('y1', String(cy));
        line.setAttribute('x2', String(nx.toFixed(1)));
        line.setAttribute('y2', String(ny.toFixed(1)));
        line.setAttribute('class', `core-orbit-line ${node.ok ? '' : 'err'}`);
        coreOrbitSvg.appendChild(line);

        const pill = document.createElement('div');
        pill.className = `core-node-pill ${node.ok ? '' : 'err'}`;
        pill.style.left = `${((nx / 760) * 100).toFixed(2)}%`;
        pill.style.top = `${((ny / 400) * 100).toFixed(2)}%`;
        if (node.error) pill.title = node.error;
        pill.innerHTML = `
          <span class="core-dot"></span>
          <span>${node.label}</span>
          <span class="core-badge">${node.statusText || (node.ok ? 'Ready' : 'Error')}</span>
        `;
        coreNodesLayer.appendChild(pill);
      });
    }

    if (coreCardsStage) {
      coreCardsStage.innerHTML = '';
      coreNodes.forEach((node) => {
        const card = document.createElement('div');
        card.className = `core-card-item ${node.ok ? '' : 'err'}`;
        card.innerHTML = `
          <div style="display:flex;align-items:center;gap:8px;">
            <span class="core-dot" style="background:${node.ok ? '#10b981' : '#f43f5e'};box-shadow:0 0 8px ${node.ok ? '#10b981' : '#f43f5e'};"></span>
            <div>
              <div style="font-weight:700;font-size:12px;color:#f8fafc;">${node.label}</div>
              <div style="font-size:10px;color:#94a3b8;">${node.kind}${node.error ? ' · ' + node.error : ''}</div>
            </div>
          </div>
          <span class="core-badge" style="background:${node.ok ? 'rgba(16,185,129,0.22)' : 'rgba(244,63,94,0.22)'};color:${node.ok ? '#6ee7b7' : '#fda4af'};">${node.statusText}</span>
        `;
        coreCardsStage.appendChild(card);
      });
    }
  }

  async function refreshCorePool(runLiveTest = false) {
    if (btnCoreTest) btnCoreTest.disabled = true;
    try {
      const res = await api.checkAiPool({ runLiveTest });
      if (res && Array.isArray(res.nodes)) {
        coreNodes = res.nodes;
        renderCoreObservatory();
      }
      if (runLiveTest) {
        const okN = coreNodes.filter((n) => n.ok).length;
        showToast(`AI Core Test: ${okN}/${coreNodes.length} Nodes Ready!`, 'success', 2600);
      }
    } finally {
      if (btnCoreTest) btnCoreTest.disabled = false;
    }
  }

  if (btnAiCore && aiCoreModal) {
    btnAiCore.addEventListener('click', () => {
      aiCoreModal.classList.remove('hidden');
      refreshCorePool(false);
    });
  }
  const closeCoreModal = () => aiCoreModal && aiCoreModal.classList.add('hidden');
  if (btnCloseCoreModal) btnCloseCoreModal.addEventListener('click', closeCoreModal);
  if (btnCloseCoreModalFoot) btnCloseCoreModalFoot.addEventListener('click', closeCoreModal);
  if (btnCoreTest) btnCoreTest.addEventListener('click', () => refreshCorePool(true));

  coreViewBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      coreViewMode = btn.dataset.coreview;
      coreViewBtns.forEach((b) => b.classList.toggle('active', b === btn));
      renderCoreObservatory();
    });
  });

  coreStrategyBtns.forEach((btn) => {
    btn.addEventListener('click', async () => {
      coreStrategyBtns.forEach((b) => b.classList.toggle('active', b === btn));
      appSettings.routingStrategy = btn.dataset.strategy;
      await api.saveAiSettings(appSettings);
      showToast(`Routing: ${btn.textContent}`, 'info', 1800);
    });
  });

  // ================= OLLAMA OFFLINE AI (ZERO-CONFIG 1-CLICK) =================
  const btnOllamaPill = document.getElementById('btnOllamaPill');
  const ollamaPillText = document.getElementById('ollamaPillText');
  const ollamaModal = document.getElementById('ollamaModal');
  const btnCloseOllamaModal = document.getElementById('btnCloseOllamaModal');
  const btnCancelOllamaModal = document.getElementById('btnCancelOllamaModal');
  const ollamaEnabledToggle = document.getElementById('ollamaEnabledToggle');
  const ollamaModelSelect = document.getElementById('ollamaModelSelect');
  const ollamaConnBadge = document.getElementById('ollamaConnBadge');
  const ollamaSetupBox = document.getElementById('ollamaSetupBox');
  const ollamaSetupStatus = document.getElementById('ollamaSetupStatus');
  const btnOneClickOllamaSetup = document.getElementById('btnOneClickOllamaSetup');

  function updateOllamaPill() {
    if (!btnOllamaPill || !ollamaPillText) return;
    const on = Boolean(appSettings.ollamaEnabled);
    btnOllamaPill.classList.toggle('active', on);
    if (window.jokoI18n) {
      ollamaPillText.textContent = window.jokoI18n.t(on ? 'offlineOn' : 'offlineOff');
    } else {
      ollamaPillText.textContent = on ? 'ប្រើគ្មានអុីធឺណិត: ON' : 'ប្រើគ្មានអុីធឺណិត: OFF';
    }
  }
  window.addEventListener('joko:langchange', () => {
    updateOllamaPill();
    renderQueue();
    const active = getActiveItem();
    if (active && playerTitle) playerTitle.textContent = formatDisplayLabel(active);
    if (playerTag && !playerTag.classList.contains('dubbed')) {
      playerTag.textContent = (window.jokoI18n && window.jokoI18n.t('srcOriginal')) || 'ដើម';
    }
  });

  async function autoConnectOllama() {
    if (ollamaConnBadge) {
      ollamaConnBadge.className = 'ollama-conn-badge';
      ollamaConnBadge.textContent = 'កំពុងពិនិត្យ...';
    }
    const res = await api.checkOllama({ url: 'http://localhost:11434', autoStart: false });
    const detected = Array.isArray(res?.models) ? res.models : [];
    const options = detected.length ? detected : ['nllb-600m + whisper-base + mms-tts-khm'];
    if (ollamaModelSelect) {
      const curModel = appSettings.ollamaModel || options[0];
      ollamaModelSelect.innerHTML = '';
      Array.from(new Set([curModel, ...options])).forEach((m) => {
        const opt = document.createElement('option');
        opt.value = m;
        opt.textContent = m;
        if (m === curModel) opt.selected = true;
        ollamaModelSelect.appendChild(opt);
      });
    }
    const offlineReady = Boolean(res?.offlineReady);
    if (ollamaSetupBox) ollamaSetupBox.classList.toggle('hidden', offlineReady);
    if (ollamaConnBadge) {
      if (offlineReady) {
        ollamaConnBadge.className = 'ollama-conn-badge ok';
        ollamaConnBadge.textContent = 'រួចរាល់ · Offline AI 100%';
      } else {
        ollamaConnBadge.className = 'ollama-conn-badge err';
        ollamaConnBadge.textContent = 'មិនទាន់ដំឡើងម៉ូដែល Offline';
      }
    }
    return res;
  }

  if (ollamaEnabledToggle) {
    ollamaEnabledToggle.addEventListener('change', async () => {
      appSettings.ollamaEnabled = Boolean(ollamaEnabledToggle.checked);
      appSettings.ollamaUrl = 'http://localhost:11434';
      await api.saveAiSettings(appSettings);
      updateOllamaPill();
      if (appSettings.ollamaEnabled) {
        const st = await autoConnectOllama();
        if (st?.offlineReady) {
          showToast('បានបើក Offline AI (100% គ្មានអ៊ីនធឺណិត)', 'success', 2200);
        } else {
          showToast('សូមចុច "1-Click Setup" ខាងក្រោម ១ ដងដំបូង ដើម្បីទាញយកម៉ូដែល Offline', 'warning', 3500);
        }
      } else {
        showToast('បានបិទ Offline AI (ប្រើអ៊ីនធឺណិត)', 'info', 1800);
      }
    });
  }

  if (ollamaModelSelect) {
    ollamaModelSelect.addEventListener('change', async () => {
      appSettings.ollamaModel = ollamaModelSelect.value || 'qwen2.5:3b';
      await api.saveAiSettings(appSettings);
      updateOllamaPill();
      showToast(`បានជ្រើសរើស Model: ${appSettings.ollamaModel}`, 'success', 1800);
    });
  }

  if (api.onOllamaProgress) {
    api.onOllamaProgress((data) => {
      if (ollamaSetupStatus && data?.message) {
        ollamaSetupStatus.textContent = `⏳ ${data.message}`;
      }
    });
  }

  if (btnOneClickOllamaSetup) {
    btnOneClickOllamaSetup.addEventListener('click', async () => {
      btnOneClickOllamaSetup.disabled = true;
      btnOneClickOllamaSetup.textContent = '⏳ កំពុងទាញយក & ដំឡើងម៉ូដែល Offline...';
      try {
        const res = await api.setupOllama({ model: appSettings.ollamaModel || 'gemma2:2b' });
        if (res?.ok) {
          appSettings = { ...appSettings, ...(res.settings || {}), ollamaEnabled: true };
          if (ollamaEnabledToggle) ollamaEnabledToggle.checked = true;
          updateOllamaPill();
          await autoConnectOllama();
          showToast('ដំឡើងម៉ូដែល Offline ជោគជ័យ ១០០%!', 'success', 3200);
        } else {
          showToast(`មិនអាចដំឡើងបានទេ: ${res?.error || 'Unknown error'}`, 'error', 3800);
        }
      } finally {
        btnOneClickOllamaSetup.disabled = false;
        btnOneClickOllamaSetup.textContent = '🚀 ដំឡើងម៉ូដែល Offline ស្វ័យប្រវត្តិ (1-Click Setup)';
      }
    });
  }

  if (btnOllamaPill && ollamaModal) {
    btnOllamaPill.addEventListener('click', () => {
      if (ollamaEnabledToggle) ollamaEnabledToggle.checked = Boolean(appSettings.ollamaEnabled);
      ollamaModal.classList.remove('hidden');
      autoConnectOllama();
    });
  }

  const closeOllamaModal = () => ollamaModal && ollamaModal.classList.add('hidden');
  if (btnCloseOllamaModal) btnCloseOllamaModal.addEventListener('click', closeOllamaModal);
  if (btnCancelOllamaModal) btnCancelOllamaModal.addEventListener('click', closeOllamaModal);

  updateOllamaPill();

  // ================= VERSION & SILENT AUTO-UPDATER =================
  const versionBadge = document.getElementById('versionBadge');

  api.onUpdaterStatus((data) => {
    if (!data) return;
    if (data.version) {
      versionBadge.textContent = `V${data.version}`;
    }
    if (data.status === 'downloading' || data.status === 'installing') {
      showToast(`កំពុង Upgrade ទៅកំណែ V${data.latestVersion || ''} ដោយស្វ័យប្រវត្តិ...`, 'info', 4000);
    } else if (data.status === 'installed') {
      showToast(`Upgrade ទៅ V${data.latestVersion} ជោគជ័យ! កំពុងបើកកម្មវិធីឡើងវិញ...`, 'success', 4000);
    }
  });

  api.getUpdaterInfo().then((info) => {
    if (info && info.version) {
      versionBadge.textContent = `V${info.version}`;
    }
  }).catch(() => {});

  if (versionBadge) {
    versionBadge.style.cursor = 'pointer';
    versionBadge.addEventListener('click', async () => {
      try {
        const res = await api.checkForUpdates();
        if (!res) return;
        if (res.status === 'unconfigured') {
          showToast('មិនទាន់កំណត់ GitHub Repo ក្នុង package.json (jokoUpdater) ទេ', 'info', 3500);
        } else if (res.status === 'up-to-date') {
          showToast(`កម្មវិធីគឺជាកំណែចុងក្រោយបំផុតហើយ (V${res.version})`, 'success', 2800);
        } else if (res.status === 'error') {
          showToast(`ពិនិត្យកំណែថ្មីបរាជ័យ៖ ${res.error || 'Unknown error'}`, 'error', 3500);
        }
      } catch {}
    });
  }

  // ================= VIP VIDEO STUDIO (HONGGUO / DOUYIN / TIKTOK) =================
  const btnVipModal = document.getElementById('btnVipModal');
  const btnHuangguoDrama = document.getElementById('btnHuangguoDrama');
  if (btnHuangguoDrama && window.joko?.openHuangguoDrama) {
    btnHuangguoDrama.addEventListener('click', () => {
      window.joko.openHuangguoDrama();
    });
  }
  if (window.joko?.onHuangguoAddVideo) {
    window.joko.onHuangguoAddVideo(async (fileOrList) => {
      const list = Array.isArray(fileOrList) ? fileOrList : (fileOrList ? [fileOrList] : []);
      if (list.length) {
        await addVideoPaths(list);
        showToast(`បានបញ្ចូល ${list.length} វីដេអូពី HuangGuo Drama ទៅក្នុង Joko Pro រួចរាល់!`, 'success', 3200);
      }
    });
  }
  const vipModal = document.getElementById('vipModal');
  const btnCloseVipModal = document.getElementById('btnCloseVipModal');
  const vipPlatBtns = Array.from(document.querySelectorAll('.vip-plat-btn'));
  const vipUrlInput = document.getElementById('vipUrlInput');
  const btnVipFetch = document.getElementById('btnVipFetch');
  const btnVipPause = document.getElementById('btnVipPause');
  const btnVipRednoteLogin = document.getElementById('btnVipRednoteLogin');
  const vipSeriesTitle = document.getElementById('vipSeriesTitle');
  const vipSeriesSub = document.getElementById('vipSeriesSub');
  const vipEpGrid = document.getElementById('vipEpGrid');
  const vipChkMulti = document.getElementById('vipChkMulti');
  const vipLblMulti = document.getElementById('vipLblMulti');
  const vipChkAll = document.getElementById('vipChkAll');
  const btnVipUnselect = document.getElementById('btnVipUnselect');
  const btnVipOpenFolder = document.getElementById('btnVipOpenFolder');
  const btnVipDownload = document.getElementById('btnVipDownload');
  const vipBtnDlText = document.getElementById('vipBtnDlText');
  const vipSelCount = document.getElementById('vipSelCount');
  const vipStatusText = document.getElementById('vipStatusText');
  const vipProgressFill = document.getElementById('vipProgressFill');
  const vipPreviewVideo = document.getElementById('vipPreviewVideo');
  const vipPlayerEmpty = document.getElementById('vipPlayerEmpty');
  const btnVipPrevEp = document.getElementById('btnVipPrevEp');
  const btnVipNextEp = document.getElementById('btnVipNextEp');
  const vipQualitySelect = document.getElementById('vipQualitySelect');
  const btnVipSendToEditor = document.getElementById('btnVipSendToEditor');

  const VIP_I18N = {
    km: {
      pill: '📥 Downloader',
      urlPh: 'បិទភ្ជាប់ Link ឬ Series ID (Hongguo / Douyin / TikTok / RedNote)...',
      fetch: '🔍 Fetch EP',
      fetching: '⏳ កំពុងទាញយក...',
      pause: '⏸ ផ្អាក',
      paused: '⏸ បានផ្អាក!',
      seriesTitle: 'បញ្ចូល Link ឬ Series ID ខាងលើ រួចចុច Fetch EP',
      seriesSub: 'គាំទ្រ Hongguo, Douyin, TikTok និង RedNote (ទោល ឬ Profile)',
      rangeBtn: '✓ ជ្រើស',
      multi: 'រើសច្រើន',
      unselect: 'Unselect',
      openFolder: '📂 បើកថត',
      dlBtn: '⬇️ ទាញយក',
      statusReady: 'រួចរាល់ — រង់ចាំការបញ្ជា',
      playerEmpty: 'ជ្រើសរើសភាគ ដើម្បីចាក់មើល 9:16',
      prev: '⏮ មុន',
      next: 'បន្ទាប់ ⏭',
      send: '➕ បញ្ចូលទៅកាត់ត (Joko Pro)',
      sending: '⏳ កំពុងបញ្ចូល...',
    },
    en: {
      pill: '📥 Downloader',
      urlPh: 'Paste URL or Series ID (Hongguo / Douyin / TikTok / RedNote)...',
      fetch: '🔍 Fetch EP',
      fetching: '⏳ Fetching...',
      pause: '⏸ Pause',
      paused: '⏸ Paused!',
      seriesTitle: 'Enter URL or Series ID above and click Fetch EP',
      seriesSub: 'Supports Hongguo, Douyin, TikTok, and RedNote (Single or Profile)',
      rangeBtn: '✓ Select',
      multi: 'Multi EP',
      unselect: 'Unselect',
      openFolder: '📂 Open Folder',
      dlBtn: '⬇️ Download',
      statusReady: 'Ready — Waiting for input',
      playerEmpty: 'Select an episode to preview 9:16',
      prev: '⏮ Prev',
      next: 'Next ⏭',
      send: '➕ Send to Editor (Joko Pro)',
      sending: '⏳ Sending...',
    },
    zh: {
      pill: '📥 下载器',
      urlPh: '粘贴链接或剧集 ID (红果 / 抖音 / TikTok / 小红书)...',
      fetch: '🔍 获取剧集',
      fetching: '⏳ 获取中...',
      pause: '⏸ 暂停',
      paused: '⏸ 已暂停！',
      seriesTitle: '在上方输入链接或剧集 ID 并点击获取剧集',
      seriesSub: '支持红果、抖音、TikTok 和小红书 (单集或主页)',
      rangeBtn: '✓ 选择',
      multi: '多选剧集',
      unselect: '取消全选',
      openFolder: '📂 打开文件夹',
      dlBtn: '⬇️ 下载',
      statusReady: '就绪 — 等待输入',
      playerEmpty: '选择剧集以 9:16 预览播放',
      prev: '⏮ 上一集',
      next: '下一集 ⏭',
      send: '➕ 发送到剪辑 (Joko Pro)',
      sending: '⏳ 发送中...',
    },
  };

  function getVipStrings() {
    const lang = (window.jokoI18n && window.jokoI18n.getLang && window.jokoI18n.getLang()) || 'km';
    return VIP_I18N[lang] || VIP_I18N.km;
  }

  function applyVipLanguage() {
    const s = getVipStrings();
    if (btnVipModal) btnVipModal.textContent = s.pill;
    if (vipUrlInput) vipUrlInput.placeholder = s.urlPh;
    if (btnVipFetch && !btnVipFetch.disabled) btnVipFetch.textContent = s.fetch;
    if (btnVipPause) btnVipPause.textContent = s.pause;
    if (vipLblMulti) vipLblMulti.textContent = s.multi;
    if (btnVipUnselect) btnVipUnselect.textContent = s.unselect;
    if (btnVipOpenFolder) btnVipOpenFolder.textContent = s.openFolder;
    if (vipBtnDlText) vipBtnDlText.textContent = s.dlBtn;
    if (btnVipPrevEp) btnVipPrevEp.textContent = s.prev;
    if (btnVipNextEp) btnVipNextEp.textContent = s.next;
    if (btnVipSendToEditor && !btnVipSendToEditor.disabled) btnVipSendToEditor.textContent = s.send;
    if (!vipState.series && !vipState.video) {
      if (vipSeriesTitle) vipSeriesTitle.textContent = s.seriesTitle;
      if (vipSeriesSub) vipSeriesSub.textContent = s.seriesSub;
      if (vipStatusText) vipStatusText.textContent = s.statusReady;
    }
    const emptyTxt = vipPlayerEmpty && vipPlayerEmpty.querySelector('div:last-child');
    if (emptyTxt) emptyTxt.textContent = s.playerEmpty;
  }

  let vipPlatform = 'auto';
  let vipLastClickedEp = null;
  let vipDownloadInProgress = false;
  let vipState = { platform: 'hongguo', series: null, video: null, previewBaseUrl: '', selectedEps: new Set(), playingIdx: -1, lastFiles: [], lastSaveDir: '' };
  window.addEventListener('joko:langchange', applyVipLanguage);
  applyVipLanguage();

  function updateVipSelectionUi() {
    const count = vipState.series ? vipState.selectedEps.size : (vipState.video ? 1 : 0);
    if (vipSelCount) vipSelCount.textContent = String(count);
    if (btnVipDownload) btnVipDownload.disabled = count === 0;
    if (vipEpGrid) {
      vipEpGrid.querySelectorAll('.vip-ep-btn').forEach((b) => {
        const epNum = Number(b.dataset.ep);
        b.classList.toggle('selected', vipState.selectedEps.has(epNum));
        b.classList.toggle('playing', epNum === vipState.playingIdx + 1);
      });
    }
    const eps = vipState.series?.episodes || [];
    if (btnVipPrevEp) btnVipPrevEp.disabled = vipState.playingIdx <= 0;
    if (btnVipNextEp) btnVipNextEp.disabled = vipState.playingIdx < 0 || vipState.playingIdx >= eps.length - 1;
    if (btnVipSendToEditor) btnVipSendToEditor.disabled = !vipState.lastFiles.length && !vipState.series && !vipState.video;
  }

  function playVipEpisode(idx) {
    if (!vipState.series || !vipState.series.episodes[idx]) return;
    vipState.playingIdx = idx;
    const ep = vipState.series.episodes[idx];
    const q = (vipQualitySelect && vipQualitySelect.value) || 'auto';
    const url = vipState.platform === 'rednote'
      ? `${vipState.previewBaseUrl}?noteUrl=${encodeURIComponent(ep.noteUrl || '')}&noteId=${encodeURIComponent(ep.vidId || '')}&epNum=${encodeURIComponent(ep.epNum)}&mp4Url=${encodeURIComponent(ep.mp4Url || '')}&quality=${encodeURIComponent(q)}`
      : `${vipState.previewBaseUrl}?seriesId=${encodeURIComponent(vipState.series.id)}&vidId=${encodeURIComponent(ep.vidId || '')}&epNum=${encodeURIComponent(ep.epNum)}`;
    if (vipPlayerEmpty) vipPlayerEmpty.style.display = 'none';
    if (vipPreviewVideo) {
      vipPreviewVideo.src = url;
      vipPreviewVideo.play().catch(() => {});
    }
    if (vipStatusText) vipStatusText.textContent = `🎬 កំពុងចាក់មើល EP ${ep.epNum}...`;
    updateVipSelectionUi();
  }

  function renderVipEpisodes() {
    if (!vipEpGrid) return;
    vipEpGrid.innerHTML = '';
    const eps = vipState.series?.episodes || [];
    eps.forEach((ep, idx) => {
      const btn = document.createElement('button');
      btn.className = 'vip-ep-btn';
      btn.dataset.ep = String(ep.epNum);
      btn.textContent = `EP ${ep.epNum}`;
      btn.addEventListener('click', (ev) => {
        if (ev.shiftKey && vipLastClickedEp !== null) {
          if (vipChkMulti) vipChkMulti.checked = true;
          const a = Math.min(vipLastClickedEp, ep.epNum);
          const b = Math.max(vipLastClickedEp, ep.epNum);
          for (let n = a; n <= b; n++) vipState.selectedEps.add(n);
        } else if ((vipChkMulti && vipChkMulti.checked) || ev.ctrlKey || ev.metaKey) {
          if (vipChkMulti) vipChkMulti.checked = true;
          if (vipState.selectedEps.has(ep.epNum)) vipState.selectedEps.delete(ep.epNum);
          else vipState.selectedEps.add(ep.epNum);
        } else {
          vipState.selectedEps.clear();
          vipState.selectedEps.add(ep.epNum);
        }
        vipLastClickedEp = ep.epNum;
        if (vipChkAll) vipChkAll.checked = vipState.selectedEps.size === eps.length;
        playVipEpisode(idx);
      });
      vipEpGrid.appendChild(btn);
    });
    updateVipSelectionUi();
  }

  vipPlatBtns.forEach((b) => {
    b.addEventListener('click', () => {
      vipPlatform = b.dataset.plat || 'auto';
      vipPlatBtns.forEach((x) => x.classList.toggle('active', x === b));
    });
  });

  if (btnVipModal && vipModal) {
    btnVipModal.addEventListener('click', () => vipModal.classList.remove('hidden'));
  }
  if (btnCloseVipModal && vipModal) {
    btnCloseVipModal.addEventListener('click', () => {
      if (vipPreviewVideo) vipPreviewVideo.pause();
      vipModal.classList.add('hidden');
    });
  }

  if (api.onVipProgress) {
    api.onVipProgress((data) => {
      if (!data) return;
      if (data.saveDir) vipState.lastSaveDir = data.saveDir;
      if (data.completedFile && !vipState.lastFiles.includes(data.completedFile)) {
        vipState.lastFiles.push(data.completedFile);
      }
      if (vipStatusText && data.message) vipStatusText.textContent = data.message;
      if (vipProgressFill && typeof data.percent === 'number') {
        vipProgressFill.style.width = `${Math.max(0, Math.min(100, data.percent))}%`;
      }
    });
  }

  if (vipQualitySelect) {
    vipQualitySelect.addEventListener('change', () => {
      if (vipState.platform === 'rednote' && vipState.playingIdx >= 0) {
        playVipEpisode(vipState.playingIdx);
      }
    });
  }

  if (btnVipRednoteLogin) {
    btnVipRednoteLogin.addEventListener('click', async () => {
      btnVipRednoteLogin.disabled = true;
      btnVipRednoteLogin.textContent = '⏳ កំពុងបើក Browser...';
      showToast('សូម Login / ស្កេន QR RedNote រួចបិទផ្ទាំង Browser ដើម្បីរក្សាទុក!', 'info', 5000);
      try {
        const res = await api.vipRednoteLogin();
        if (res && res.ok) {
          showToast('បានរក្សាទុក Login RedNote ជោគជ័យ!', 'success', 3000);
        } else {
          showToast(`Login RedNote បរាជ័យ: ${(res && res.error) || 'Error'}`, 'error', 3600);
        }
      } finally {
        btnVipRednoteLogin.disabled = false;
        btnVipRednoteLogin.textContent = '🔑 Login RedNote';
      }
    });
  }

  if (btnVipPause) {
    btnVipPause.addEventListener('click', async () => {
      const s = getVipStrings();
      await api.vipCancel();
      btnVipPause.classList.add('hidden');
      if (btnVipFetch) {
        btnVipFetch.disabled = false;
        btnVipFetch.textContent = s.fetch;
      }
      if (vipStatusText) vipStatusText.textContent = s.paused;
      showToast(s.paused, 'warning', 2200);
    });
  }

  if (btnVipFetch) {
    btnVipFetch.addEventListener('click', async () => {
      const inputUrl = (vipUrlInput && vipUrlInput.value.trim()) || '';
      if (!inputUrl) {
        showToast('សូមបញ្ចូល Link ឬ Series ID ជាមុនសិន!', 'warning', 2400);
        return;
      }
      const s = getVipStrings();
      btnVipFetch.disabled = true;
      btnVipFetch.textContent = s.fetching;
      if (btnVipPause) btnVipPause.classList.remove('hidden');
      if (vipStatusText) vipStatusText.textContent = '⏳ កំពុងភ្ជាប់ និងទាញយកព័ត៌មាន...';
      if (vipProgressFill) vipProgressFill.style.width = '15%';
      try {
        const res = await api.vipParse({ inputUrl, platform: vipPlatform });
        if (!res || !res.ok) {
          if (res && res.error === 'ABORTED') return;
          showToast(`បរាជ័យ: ${(res && res.error) || 'Unknown error'}`, 'error', 3600);
          if (vipStatusText) vipStatusText.textContent = `❌ ${(res && res.error) || 'Error'}`;
          if (vipProgressFill) vipProgressFill.style.width = '0%';
          return;
        }
        vipState = {
          platform: res.platform,
          series: res.series || null,
          video: res.video || null,
          previewBaseUrl: res.previewBaseUrl || '',
          selectedEps: new Set(),
          playingIdx: -1,
          lastFiles: [],
          lastSaveDir: '',
        };
        if ((res.platform === 'hongguo' || res.platform === 'rednote') && res.series) {
          if (vipSeriesTitle) vipSeriesTitle.textContent = res.series.title || `Series ${res.series.id}`;
          const labelPlat = res.platform === 'rednote' ? 'RedNote' : 'Hongguo';
          if (vipSeriesSub) vipSeriesSub.textContent = `${labelPlat} · ${res.series.episodes.length} ភាគ · ${res.series.author || ''}`;
          if (res.series.episodes.length) {
            vipState.selectedEps.add(res.series.episodes[0].epNum);
          }
          renderVipEpisodes();
          if (res.series.episodes.length) playVipEpisode(0);
        } else if (res.video) {
          if (vipSeriesTitle) vipSeriesTitle.textContent = res.video.title || res.video.rawTitle || `${res.platform.toUpperCase()} Video`;
          if (vipSeriesSub) vipSeriesSub.textContent = `${res.platform.toUpperCase()} · ${res.video.author?.name || ''} · គ្មាន Logo HD`;
          if (vipEpGrid) vipEpGrid.innerHTML = '<div style="grid-column:1/-1;color:#94a3b8;font-size:12px;padding:12px;text-align:center;">វីដេអូទោល ១ ភាគ — អាចចាក់មើល ឬទាញយកភ្លាមៗ</div>';
          if (res.previewUrl && vipPreviewVideo) {
            if (vipPlayerEmpty) vipPlayerEmpty.style.display = 'none';
            vipPreviewVideo.src = res.previewUrl;
            vipPreviewVideo.play().catch(() => {});
          }
          updateVipSelectionUi();
        }
        if (vipProgressFill) vipProgressFill.style.width = '100%';
        if (vipStatusText) vipStatusText.textContent = '✅ ទាញយកបញ្ជីជោគជ័យ!';
      } finally {
        btnVipFetch.disabled = false;
        btnVipFetch.textContent = getVipStrings().fetch;
        if (btnVipPause) btnVipPause.classList.add('hidden');
      }
    });
  }

  if (vipChkAll) {
    vipChkAll.addEventListener('change', () => {
      const eps = vipState.series?.episodes || [];
      vipState.selectedEps.clear();
      if (vipChkAll.checked) eps.forEach((e) => vipState.selectedEps.add(e.epNum));
      updateVipSelectionUi();
    });
  }

  if (btnVipUnselect) {
    btnVipUnselect.addEventListener('click', () => {
      vipState.selectedEps.clear();
      if (vipChkAll) vipChkAll.checked = false;
      updateVipSelectionUi();
    });
  }

  if (btnVipPrevEp) btnVipPrevEp.addEventListener('click', () => playVipEpisode(vipState.playingIdx - 1));
  if (btnVipNextEp) btnVipNextEp.addEventListener('click', () => playVipEpisode(vipState.playingIdx + 1));
  if (btnVipOpenFolder) btnVipOpenFolder.addEventListener('click', () => api.vipOpenFolder(vipState.lastSaveDir));

  async function runVipDownload({ usePlayingFallback = false } = {}) {
    let eps = (vipState.series?.episodes || []).filter((e) => vipState.selectedEps.has(e.epNum));
    if ((vipState.platform === 'hongguo' || vipState.platform === 'rednote') && !eps.length && usePlayingFallback && vipState.playingIdx >= 0) {
      const curEp = vipState.series?.episodes?.[vipState.playingIdx];
      if (curEp) eps = [curEp];
    }
    if ((vipState.platform === 'hongguo' || vipState.platform === 'rednote') && !eps.length) return [];
    vipDownloadInProgress = true;
    if (btnVipDownload) btnVipDownload.disabled = true;
    if (btnVipPause) btnVipPause.classList.remove('hidden');
    if (vipProgressFill) vipProgressFill.style.width = '8%';
    const q = (vipQualitySelect && vipQualitySelect.value) || 'max';
    try {
      const res = await api.vipDownload({
        platform: vipState.platform,
        series: vipState.series,
        episodes: eps,
        video: vipState.video,
        quality: q === 'auto' ? 'max' : q,
      });
      if (!res || !res.ok) {
        showToast(`ទាញយកបរាជ័យ: ${(res && res.error) || 'Error'}`, 'error', 3600);
        return [];
      }
      vipState.lastFiles = res.files || [];
      vipState.lastSaveDir = res.saveDir || '';
      updateVipSelectionUi();
      return vipState.lastFiles;
    } finally {
      vipDownloadInProgress = false;
      if (btnVipPause) btnVipPause.classList.add('hidden');
      updateVipSelectionUi();
    }
  }

  function playVipDoneChime() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      const notes = [880, 1174.66, 1567.98];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.value = freq;
        const t0 = ctx.currentTime + i * 0.11;
        gain.gain.setValueAtTime(0.001, t0);
        gain.gain.exponentialRampToValueAtTime(0.38, t0 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.36);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + 0.38);
      });
      setTimeout(() => { try { ctx.close(); } catch {} }, 1500);
    } catch {}
  }

  if (btnVipDownload) {
    btnVipDownload.addEventListener('click', async () => {
      const files = await runVipDownload();
      if (files.length) {
        playVipDoneChime();
        showToast(`ទាញយកជោគជ័យ ${files.length} វីដេអូ!`, 'success', 3000);
      }
    });
  }

  if (btnVipSendToEditor) {
    btnVipSendToEditor.addEventListener('click', async () => {
      const s = getVipStrings();
      // If a batch download is already running, do NOT interrupt it — let it finish in background!
      if (vipDownloadInProgress) {
        if (vipPreviewVideo) vipPreviewVideo.pause();
        if (vipModal) vipModal.classList.add('hidden');
        if (vipState.lastFiles.length) {
          await addVideoPaths(vipState.lastFiles);
          showToast(`បានបញ្ចូល ${vipState.lastFiles.length} វីដេអូ (ការទាញយកនៅសល់កំពុងបន្តនៅផ្ទៃខាងក្រោយ!)`, 'success', 3600);
        } else {
          showToast('ការទាញយកកំពុងដំណើរការនៅផ្ទៃខាងក្រោយរហូតដល់ចប់!', 'info', 3400);
        }
        return;
      }
      btnVipSendToEditor.disabled = true;
      btnVipSendToEditor.textContent = s.sending;
      try {
        const files = await runVipDownload({ usePlayingFallback: true });
        if (!files.length) {
          showToast('សូមជ្រើសរើសភាគយ៉ាងតិច ១ ជាមុនសិន!', 'warning', 2600);
          return;
        }
        await addVideoPaths(files);
        if (vipPreviewVideo) vipPreviewVideo.pause();
        if (vipModal) vipModal.classList.add('hidden');
        showToast(`បានបញ្ចូល ${files.length} វីដេអូទៅក្នុង Joko Pro រួចរាល់!`, 'success', 3000);
      } finally {
        btnVipSendToEditor.textContent = s.send;
        updateVipSelectionUi();
      }
    });
  }
})();
