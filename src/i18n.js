(() => {
  const STORAGE_KEY = 'joko_lang';

  const DICT = {
    km: {
      // Titlebar & Queue
      addVideos: 'បញ្ចូលវីដេអូ',
      splitTitle: 'កាត់វីដេអូជាកង់ៗ',
      splitBtn: 'កាត់ជាកង់',
      mergeTitle: 'ផ្គុំវីដេអូតាមលំដាប់ភាគ',
      mergeBtn: 'ផ្គុំចូលគ្នា',
      clearTitle: 'សម្អាតបញ្ជី',
      clearBtn: 'សម្អាត',
      keepBgmLabel: '🎵 ទុកភ្លេងដើម (ដកសម្លេងតួ)',
      bgmVolTitle: 'កម្រិតសំឡេងភ្លេងដើម',
      aiReady: 'រួចរាល់',
      queueEmptyTitle: 'មិនទាន់មានវីដេអូនៅឡើយទេ',
      queueEmptySub: 'ចុច <b>+ បញ្ចូលវីដេអូ</b> ឬអូសវីដេអូជាច្រើនទម្លាក់ទីនេះ',

      // Video Editor
      editorTitle: '🎛️ កែសម្រួលវីដេអូ & អក្សររត់ (Video Editor)',
      editorResetTitle: 'ត្រឡប់ទៅដើមវិញ',
      editorResetBtn: '↺ ដើម',
      tabColor: '☀️ ពណ៌ & Crop',
      tabBlur: '💧 Blur / Mask',
      tabLogo: '🖼️ Logo',
      tabAds: '📢 Ads',
      tabSubtitle: '𝐓 Subtitle',
      colorPresetsLabel: 'ស្តង់ដារពណ៌ (Color Presets)',
      presetOriginal: '↺ ដើម',
      brightnessLabel: '☀️ ពន្លឺ (Brightness)',
      contrastLabel: '◐ Contrast',
      saturationLabel: '🎨 Saturation',
      sharpenLabel: '✨ ភាពច្បាស់ (Sharpen)',
      denoiseLabel: '🔇 កាត់ Noise (Denoise)',
      scaleLabel: '🔍 ពង្រីកវីដេអូ (Scale)',
      cropEdgeLabel: '✂️ Crop គែម',
      blurEnableLabel: '💧 បើក Blur / Mask បិទអក្សរចិន',
      addBlurBoxBtn: '+ បន្ថែមប្រអប់',
      posXLabel: 'ទីតាំង X (%)',
      posYLabel: 'ទីតាំង Y (%)',
      widthLabel: 'ទទឹង Width (%)',
      heightLabel: 'កម្ពស់ Height (%)',
      blurStrengthLabel: 'កម្រិតព្រិល (Strength)',
      blurDragHint: '💡 អាច អូសផ្លាស់ទី និង ទាញជ្រុង ប្រអប់នីមួយៗផ្ទាល់លើ Video Preview!',
      logoEnableLabel: '🖼️ បើក Logo / ឈ្មោះ Channel',
      logoModeText: 'ឈ្មោះ Channel (Text)',
      logoModeImage: 'រូប Logo (.png)',
      logoTextPlaceholder: 'ឧ. @MyChannelKH',
      selectLogoBtn: '📁 ជ្រើសរើស Logo',
      noLogoSelected: 'មិនទាន់ជ្រើសរើសរូបភាព Logo ទេ',
      logoPosLabel: 'ទីតាំង Logo',
      posTopLeft: 'លើ-ឆ្វេង',
      posTopCenter: 'លើ-កណ្តាល',
      posTopRight: 'លើ-ស្តាំ',
      posBottomLeft: 'ក្រោម-ឆ្វេង',
      posBottomCenter: 'ក្រោម-កណ្តាល',
      posBottomRight: 'ក្រោម-ស្តាំ',
      logoSizeLabel: 'ទំហំ Logo (%)',
      logoOpacityLabel: 'ភាពច្បាស់ Opacity (%)',
      adsEnableLabel: '📢 បើក Ads / Banner',
      selectAdsBtn: '📁 ជ្រើសរើស Ads',
      noAdsSelected: 'មិនទាន់ជ្រើសរើស Ads (GIF / រូបភាព / Video) ទេ',
      adsPosLabel: 'ទីតាំង Ads',
      adsScrollLeft: '⬅️ រំកិលឆ្វេង',
      adsScrollRight: '➡️ រំកិលស្តាំ',
      adsSizeLabel: 'ទំហំ Ads (%)',
      adsOpacityLabel: 'ភាពច្បាស់ Opacity (%)',
      adsSpeedLabel: '⚡ ល្បឿនរំកិល (Speed)',
      adsTextEnableLabel: '✍️ បើកអក្សរផ្សាយ (Promo Text)',
      adsTextPlaceholder: 'វាយអក្សរផ្សាយ (ខ្មែរ / 中文 / English)...',
      adsTextBgColorLabel: 'ពណ៌ផ្ទៃ',
      subEnableLabel: '𝐓 បង្ហាញអក្សររត់លើវីដេអូ',
      subBoxLabel: '⬛ ផ្ទៃខាងក្រោយ',
      subSizeLabel: 'ទំហំអក្សរ (px)',
      subBottomLabel: 'ទីតាំងពីក្រោម (%)',
      subColorLabel: 'ពណ៌អក្សរ',
      subPresetsLabel: 'គំរូរចនាអក្សរស្រាប់ៗ (8 Presets)',
      subFontLabel: 'ពុម្ពអក្សរ (Font)',
      subAnimLabel: 'ចលនាអក្សរ (Subtitle Animation)',
      subAnimNone: 'ធម្មតា (None)',
      subAnimPop: 'លោត (Pop-in)',
      subAnimFade: 'រសាត់ (Fade)',
      subOutlineLabel: 'ពណ៌គែម',

      // SRT Panel
      srtTitle: 'តារាង SRT',
      srtPasteTitle: 'បញ្ចូល / បម្លែងអក្សរ SRT ពី Clipboard',
      srtPasteBtn: 'បម្លែងអក្សរ',
      srtSaveTitle: 'រក្សាទុកជាឯកសារ .SRT',
      srtSaveBtn: 'រក្សាទុក .SRT',
      srtTranslateTitle: 'Copy វីដេអូ + Prompt បកប្រែ (៨ តួអង្គ)',
      srtRecapTitle: 'Copy វីដេអូ + Prompt បែបពន្យល់',
      autoSrtTitle: 'ដកស្រង់អក្សរពីវីដេអូដោយស្វ័យប្រវត្តិ (Gemini AI)',
      autoTranslateTitle: 'បកប្រែតារាង SRT ដោយស្វ័យប្រវត្តិក្នុងកម្មវិធី',
      aiSettingsTitle: 'កំណត់ Gemini API Key',
      srtDubAllTitle: 'បំលែងសំឡេងតារាង SRT ទាំងអស់',
      srtDubAllBtn: 'បំលែងសំឡេង',
      colTime: 'ម៉ោង (TIME)',
      colGender: 'ភេទ (GENDER)',
      colKhmer: 'ខ្មែរ (KHMER)',
      colStatus: 'ស្ថានភាព',
      srtEmptyHtml: 'ចុច <b>បម្លែងអក្សរ</b> ដើម្បីទាញ SRT ពី Clipboard ឬកែសម្រួលឃ្លា',

      // Player
      playerEmptyTitle: 'មើលវីដេអូ 9:16',
      playerEmptySub: 'ចុចលើវីដេអូណាមួយ ឬអូសទម្លាក់ចូល',
      srcOriginal: 'ដើម',
      openFolderTitle: 'បើកទីតាំង File',
      openFolderBtn: 'បើកទីតាំង File',

      // Drop & Modals
      dropText: 'ទម្លាក់វីដេអូនៅទីនេះ ដើម្បីបញ្ចូលក្នុងបញ្ជី',
      splitModalTitle: '✂️ កាត់វីដេអូជាកង់ៗ',
      splitSelectVideo: 'ជ្រើសរើសវីដេអូដែលត្រូវកាត់៖',
      splitDurationLabel: 'រយៈពេលក្នុងមួយកង់ (នាទី)៖',
      min2: '2 នាទី',
      min3: '3 នាទី',
      min5: '5 នាទី',
      min10: '10 នាទី',
      minPlaceholder: 'នាទី',
      cancelBtn: 'បោះបង់',
      startSplitBtn: 'ចាប់ផ្ដើមកាត់',
      srtModalTitle: '📄 បញ្ចូល / បម្លែងអក្សរ SRT',
      srtModalLabel: 'បិទភ្ជាប់អក្សរ SRT នៅទីនេះ (ឬទាញពី Clipboard)៖',
      applySrtBtn: 'បញ្ចូលទៅតារាង SRT',
      aiModalTitle: '⚙️ កំណត់ AI Auto (Groq ឥតគិតថ្លៃ / Gemini Key)',
      aiModalLabel: 'បញ្ចូល Groq API Key (gsk_... ឥតគិតថ្លៃ) ឬ Gemini API Key (AIza...)៖',
      aiModalHint: 'ចំណាំ៖ 🌐 Auto Trans អាចប្រើដោយឥតគិតថ្លៃបានទោះមិនមាន API Key ក៏ដោយ។',
      saveAiBtn: 'រក្សាទុក',
      settingsModalTitle: '⚙️ ការកំណត់កម្មវិធី (Joko Pro Settings)',
      setTabAi: '🔑 AI & Translation',
      setTabVoice: '🔊 Voice & TTS',
      setTabTheme: '🎨 Theme & Style',
      setVoicesListLabel: 'សំឡេងតួអង្គទាំងអស់ (Voices)',
      addVoiceBtn: '+ បន្ថែមតួអង្គ',
      newVoiceNamePh: 'ឈ្មោះតួអង្គថ្មី...',
      setAppFontLabel: 'ពុម្ពអក្សរកម្មវិធី (App Font)',
      setVoiceRateLabel: 'ល្បឿនសំឡេង (Rate)',
      setVoicePitchLabel: 'សំឡេងទាប/ខ្ពស់ (Pitch)',
      setClickSfxLabel: '🔊 សំឡេងចុចប៊ូតុង (Click Sound)',
      setThemeColorsLabel: 'THEME COLOR STYLE (5 STYLES)',
      setRadiusLabel: 'កម្រិតកោងជ្រុង (Corner Radius)',
      aiSavedToast: 'បានរក្សាទុកការកំណត់រួចរាល់!',
      selectVideoFirst: 'សូមបញ្ចូល និងជ្រើសរើសវីដេអូជាមុនសិន!',
      needGeminiKeyToast: 'សូមបញ្ចូល Gemini API Key ជាមុនសិនសម្រាប់ Auto SRT!',
      autoSrtOkToast: 'ដកស្រង់ SRT បាន {n} ឃ្លាដោយស្វ័យប្រវត្តិ!',
      autoSrtFailToast: 'ដកស្រង់ SRT មិនបានសម្រេច',
      needSrtFirstToast: 'សូមបញ្ចូលឃ្លា SRT ក្នុងតារាងជាមុនសិន!',
      autoTransOkToast: 'បកប្រែតារាង SRT រួចរាល់ដោយស្វ័យប្រវត្តិ!',
      autoTransFailToast: 'បកប្រែមិនបានសម្រេច',

      // Dynamic strings
      cueCount: '({n} ឃ្លា)',
      statusPending: 'រង់ចាំ',
      statusDone: '✓ Done',
      statusError: 'Error',
      role_male: '♂ ប្រុស',
      role_female: '♀ ស្រី',
      role_boy: '👦 ក្មេងប្រុស',
      role_girl: '👧 ក្មេងស្រី',
      role_old_man: '👴 ប្រុសចាស់',
      role_old_woman: '👵 ស្រីចាស់',
      role_sub_male: '🧑 តួរងប្រុស',
      role_sub_female: '👩 តួរងស្រី',
      cueRegenTitle: 'បំលែងសំឡេងឃ្លានេះឡើងវិញ',
      cuePlayTitle: 'ស្តាប់សំឡេងឃ្លានេះ',
    },
    en: {
      // Titlebar & Queue
      addVideos: 'Add Videos',
      splitTitle: 'Split video into parts',
      splitBtn: 'Split',
      mergeTitle: 'Merge videos in order',
      mergeBtn: 'Merge',
      clearTitle: 'Clear list',
      clearBtn: 'Clear',
      keepBgmLabel: '🎵 Keep BGM (Remove Vocals)',
      bgmVolTitle: 'Background music volume',
      aiReady: 'Ready',
      queueEmptyTitle: 'No videos added yet',
      queueEmptySub: 'Click <b>+ Add Videos</b> or drag & drop videos here',

      // Video Editor
      editorTitle: '🎛️ Video & Subtitle Editor',
      editorResetTitle: 'Reset to default',
      editorResetBtn: '↺ Reset',
      tabColor: '☀️ Color & Crop',
      tabBlur: '💧 Blur / Mask',
      tabLogo: '🖼️ Logo',
      tabAds: '📢 Ads',
      tabSubtitle: '𝐓 Subtitle',
      colorPresetsLabel: 'Color Presets',
      presetOriginal: '↺ Reset',
      brightnessLabel: '☀️ Brightness',
      contrastLabel: '◐ Contrast',
      saturationLabel: '🎨 Saturation',
      sharpenLabel: '✨ Sharpen',
      denoiseLabel: '🔇 Denoise',
      scaleLabel: '🔍 Scale',
      cropEdgeLabel: '✂️ Crop Edges',
      blurEnableLabel: '💧 Enable Blur / Mask (Hide Text)',
      addBlurBoxBtn: '+ Add Box',
      posXLabel: 'Position X (%)',
      posYLabel: 'Position Y (%)',
      widthLabel: 'Width (%)',
      heightLabel: 'Height (%)',
      blurStrengthLabel: 'Blur Strength',
      blurDragHint: '💡 You can drag to move & drag corner to resize each box on Video Preview!',
      logoEnableLabel: '🖼️ Enable Logo / Channel Name',
      logoModeText: 'Channel Name (Text)',
      logoModeImage: 'Logo Image (.png)',
      logoTextPlaceholder: 'e.g. @MyChannelKH',
      selectLogoBtn: '📁 Choose Logo',
      noLogoSelected: 'No logo image selected',
      logoPosLabel: 'Logo Position',
      posTopLeft: 'Top-Left',
      posTopCenter: 'Top-Center',
      posTopRight: 'Top-Right',
      posBottomLeft: 'Bottom-Left',
      posBottomCenter: 'Bottom-Center',
      posBottomRight: 'Bottom-Right',
      logoSizeLabel: 'Logo Size (%)',
      logoOpacityLabel: 'Opacity (%)',
      adsEnableLabel: '📢 Enable Ads / Banner',
      selectAdsBtn: '📁 Choose Ads',
      noAdsSelected: 'No Ads selected (GIF / Image / Video)',
      adsPosLabel: 'Ads Position',
      adsScrollLeft: '⬅️ Scroll Left',
      adsScrollRight: '➡️ Scroll Right',
      adsSizeLabel: 'Ads Size (%)',
      adsOpacityLabel: 'Opacity (%)',
      adsSpeedLabel: '⚡ Scroll Speed',
      adsTextEnableLabel: '✍️ Enable Promo Text',
      adsTextPlaceholder: 'Enter promo text (Khmer / 中文 / English)...',
      adsTextBgColorLabel: 'BG Color',
      subEnableLabel: '𝐓 Show Subtitles on Video',
      subBoxLabel: '⬛ Background Box',
      subSizeLabel: 'Font Size (px)',
      subBottomLabel: 'Bottom Margin (%)',
      subColorLabel: 'Text Color',
      subPresetsLabel: 'Style Presets (8 Presets)',
      subFontLabel: 'Font Family',
      subAnimLabel: 'Subtitle Animation',
      subAnimNone: 'None',
      subAnimPop: 'Pop-in',
      subAnimFade: 'Fade',
      subOutlineLabel: 'Outline',

      // SRT Panel
      srtTitle: 'SRT Table',
      srtPasteTitle: 'Paste / Parse SRT from Clipboard',
      srtPasteBtn: 'Paste SRT',
      srtSaveTitle: 'Save as .SRT file',
      srtSaveBtn: 'Save .SRT',
      srtTranslateTitle: 'Copy Video + Translate Prompt (8 Roles)',
      srtRecapTitle: 'Copy Video + Recap Prompt',
      autoSrtTitle: 'Auto Transcribe Video to SRT (Gemini AI)',
      autoTranslateTitle: 'Auto Translate SRT Table In-App',
      aiSettingsTitle: 'Configure Gemini API Key',
      srtDubAllTitle: 'Dub all SRT cues',
      srtDubAllBtn: 'Dub All',
      colTime: 'TIME',
      colGender: 'GENDER',
      colKhmer: 'KHMER',
      colStatus: 'STATUS',
      srtEmptyHtml: 'Click <b>Paste SRT</b> to import from clipboard or edit cues',

      // Player
      playerEmptyTitle: '9:16 Video Preview',
      playerEmptySub: 'Click a video or drag & drop here',
      srcOriginal: 'Original',
      openFolderTitle: 'Open Output Folder',
      openFolderBtn: 'Open Folder',

      // Drop & Modals
      dropText: 'Drop videos here to add to the list',
      splitModalTitle: '✂️ Split Video into Parts',
      splitSelectVideo: 'Select video to split:',
      splitDurationLabel: 'Duration per part (minutes):',
      min2: '2 min',
      min3: '3 min',
      min5: '5 min',
      min10: '10 min',
      minPlaceholder: 'Min',
      cancelBtn: 'Cancel',
      startSplitBtn: 'Start Split',
      srtModalTitle: '📄 Paste / Edit SRT',
      srtModalLabel: 'Paste SRT text here (or load from Clipboard):',
      applySrtBtn: 'Apply to SRT Table',
      aiModalTitle: '⚙️ AI Auto Settings (Free Groq / Gemini Key)',
      aiModalLabel: 'Enter Groq API Key (gsk_... Free) or Gemini API Key (AIza...):',
      aiModalHint: 'Note: 🌐 Auto Trans works for free even without an API Key.',
      saveAiBtn: 'Save',
      settingsModalTitle: '⚙️ Joko Pro Settings',
      setTabAi: '🔑 AI & Translation',
      setTabVoice: '🔊 Voice & TTS',
      setTabTheme: '🎨 Theme & Style',
      setVoicesListLabel: 'Character Voices',
      addVoiceBtn: '+ Add Voice',
      newVoiceNamePh: 'New voice name...',
      setAppFontLabel: 'App Font',
      setVoiceRateLabel: 'Speech Rate Offset',
      setVoicePitchLabel: 'Speech Pitch Offset',
      setClickSfxLabel: '🔊 Button Click Sound',
      setThemeColorsLabel: 'THEME COLOR STYLE (5 STYLES)',
      setRadiusLabel: 'Corner Radius',
      aiSavedToast: 'Settings saved!',
      selectVideoFirst: 'Please add and select a video first!',
      needGeminiKeyToast: 'Please enter a Gemini API Key first for Auto SRT!',
      autoSrtOkToast: 'Auto transcribed {n} SRT cues!',
      autoSrtFailToast: 'Auto SRT failed',
      needSrtFirstToast: 'Please load SRT cues into the table first!',
      autoTransOkToast: 'Auto translated SRT table!',
      autoTransFailToast: 'Auto Translate failed',

      // Dynamic strings
      cueCount: '({n} cues)',
      statusPending: 'Pending',
      statusDone: '✓ Done',
      statusError: 'Error',
      role_male: '♂ Male',
      role_female: '♀ Female',
      role_boy: '👦 Boy',
      role_girl: '👧 Girl',
      role_old_man: '👴 Old Man',
      role_old_woman: '👵 Old Woman',
      role_sub_male: '🧑 Sub Male',
      role_sub_female: '👩 Sub Female',
      cueRegenTitle: 'Regenerate audio for this cue',
      cuePlayTitle: 'Play audio for this cue',
    },
  };

  let currentLang = localStorage.getItem(STORAGE_KEY) === 'en' ? 'en' : 'km';

  function t(key, vars) {
    const pack = DICT[currentLang] || DICT.km;
    let str = pack[key] !== undefined ? pack[key] : (DICT.km[key] || key);
    if (vars) {
      Object.keys(vars).forEach((k) => {
        str = str.replace(new RegExp(`\\{${k}\\}`, 'g'), String(vars[k]));
      });
    }
    return str;
  }

  function applyDomTranslations() {
    document.documentElement.lang = currentLang;
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const k = el.getAttribute('data-i18n');
      if (k) el.textContent = t(k);
    });
    document.querySelectorAll('[data-i18n-html]').forEach((el) => {
      const k = el.getAttribute('data-i18n-html');
      if (k) el.innerHTML = t(k);
    });
    document.querySelectorAll('[data-i18n-title]').forEach((el) => {
      const k = el.getAttribute('data-i18n-title');
      if (k) el.title = t(k);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      const k = el.getAttribute('data-i18n-placeholder');
      if (k) el.placeholder = t(k);
    });
    document.querySelectorAll('#langSwitch .lang-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.lang === currentLang);
    });
  }

  function setLang(lang) {
    currentLang = lang === 'en' ? 'en' : 'km';
    localStorage.setItem(STORAGE_KEY, currentLang);
    applyDomTranslations();
    window.dispatchEvent(new CustomEvent('joko:langchange', { detail: { lang: currentLang } }));
  }

  window.jokoI18n = {
    t,
    setLang,
    getLang: () => currentLang,
    applyDomTranslations,
  };

  document.addEventListener('DOMContentLoaded', () => {
    const sw = document.getElementById('langSwitch');
    if (sw) {
      sw.addEventListener('click', (e) => {
        const btn = e.target.closest('.lang-btn');
        if (!btn) return;
        setLang(btn.dataset.lang);
      });
    }
    applyDomTranslations();
  });
})();

