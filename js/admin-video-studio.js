/**
 * Admin Dashboard — Video Studio Controller
 * Manages standalone video rendering (On-Device WebCodecs GPU + Cloud GitHub Actions FFmpeg),
 * live canvas preview, audio FX & AI vocal/instrumental stem separation, backdrop uploads,
 * and catalog track picking inside admin.html.
 */
import { FirebaseService } from './firebase-service.js';
import { LyricsParser } from './lyrics-parser.js';
import { DEFAULT_COVER } from './catalog-schema.js';
import { createVideoScene, isFullBleedVideoTheme } from './video-canvas-renderer.js';
import {
  probeLocalGpuRenderCapabilities,
  renderVideoLocallyGpu,
  detectDeviceGpuLabel
} from './local-gpu-renderer.js';
import {
  AUDIO_FX_PRESETS,
  VideoAudioFxPreview,
  normalizeAudioFxOptions,
  normalizeClipIntroFx,
  resolveClipTiming
} from './utils/video-audio-fx.js';
import { normalizeStemMixOptions } from './utils/audio-stem-separator.js';
import { AppDialog } from './components/app-dialog.js';
import { escapeHtml } from './utils/sanitize.js';

const RENDER_PREFS_KEY = 'elm_admin_video_studio_prefs_v2';
const DEFAULT_VIDEO_COVER = DEFAULT_COVER;

export class AdminVideoStudioController {
  constructor({ onToast = null, onCustomDropdownSync = null, onJobUpdate = null } = {}) {
    this.onToast = typeof onToast === 'function' ? onToast : () => {};
    this.onCustomDropdownSync = typeof onCustomDropdownSync === 'function' ? onCustomDropdownSync : () => {};
    this.onJobUpdate = typeof onJobUpdate === 'function' ? onJobUpdate : () => {};

    this.tracks = [];
    this.track = null;
    this.clipPickMode = 'start';
    this.renderPollTimer = null;
    this.renderPollingInFlight = false;
    this.videoBgCustom = null;
    this.videoBgPreset = 'auto';
    this.videoPreviewAnimId = null;
    this.videoPreviewPlaying = false;
    this.videoPreviewAudioOn = false;
    this.videoPreviewSourceTime = 0;
    this.videoPreviewLastTick = 0;
    this.videoPreviewLoadedTrackId = '';
    this.videoPreviewCoverImg = null;
    this.videoPreviewBgImg = null;
    this.videoPreviewBgVideo = null;
    this.videoPreviewBgKey = '';
    this.videoPreviewElmLogo = null;
    this.videoPreviewFrameAccumMs = 0;
    this.videoAudioLeadSec = null;
    this._durationProbeToken = 0;
    this._lyricLinesCache = [];
    this.audioFxPreset = 'original';
    this.audioFxOptions = normalizeAudioFxOptions(AUDIO_FX_PRESETS.original);
    this.stemMix = normalizeStemMixOptions({ stemMode: 'full', engine: 'dsp' });
    this.cachedStemsByTrack = new Map();
    this.stemLoadingPromise = null;
    this.stemLoadingKey = '';
    this.audioPreview = new VideoAudioFxPreview();

    this.localRenderRunning = false;
    this.localRenderAbort = null;
    this.localRenderOutputs = [];
    this.localGpuCapability = null;

    this._bound = false;
    this._cacheElements();
  }

  _cacheElements() {
    this.trackSearch = document.getElementById('videoStudioTrackSearch');
    this.trackSelect = document.getElementById('videoStudioTrackSelect');
    this.cover = document.getElementById('videoStudioCover');
    this.title = document.getElementById('videoStudioTitle');
    this.artist = document.getElementById('videoStudioArtist');
    this.durationBadge = document.getElementById('videoStudioDurationBadge');
    this.format = document.getElementById('videoStudioFormat');
    this.rangeMode = document.getElementById('videoStudioRangeMode');
    this.fps = document.getElementById('videoStudioFps');
    this.theme = document.getElementById('videoStudioTheme');
    this.screenGrid = document.getElementById('videoStudioScreenGrid');
    this.bgCard = document.getElementById('videoStudioBgCard');
    this.bgContextHint = document.getElementById('videoStudioBgContextHint');
    this.bgChips = document.getElementById('videoStudioBgChips');
    this.btnPickBg = document.getElementById('btnVideoStudioPickBg');
    this.bgFileInput = document.getElementById('videoStudioBgFileInput');
    this.bgFileChip = document.getElementById('videoStudioBgFileChip');
    this.bgFileName = document.getElementById('videoStudioBgFileName');
    this.btnClearBg = document.getElementById('btnVideoStudioClearBg');

    this.audioFxChips = document.getElementById('videoStudioAudioFxChips');
    this.audioFxSummary = document.getElementById('videoStudioAudioFxSummary');
    this.audioSpeed = document.getElementById('videoStudioAudioSpeed');
    this.audioSpeedLabel = document.getElementById('videoStudioAudioSpeedLabel');
    this.audioReverb = document.getElementById('videoStudioAudioReverb');
    this.audioWarmth = document.getElementById('videoStudioAudioWarmth');
    this.audioPitchShift = document.getElementById('videoStudioAudioPitchShift');
    this.audio8d = document.getElementById('videoStudioAudio8d');
    this.normalizeAudio = document.getElementById('videoStudioNormalizeAudio');
    this.smoothFades = document.getElementById('videoStudioSmoothFades');

    this.stemPanel = document.getElementById('videoStudioStemPanel');
    this.stemBadge = document.getElementById('videoStudioStemBadge');
    this.stemModeChips = document.getElementById('videoStudioStemModeChips');
    this.stemProgressWrap = document.getElementById('videoStudioStemProgressWrap');
    this.stemProgressBar = document.getElementById('videoStudioStemProgressBar');
    this.stemProgressPct = document.getElementById('videoStudioStemProgressPct');
    this.stemStatus = document.getElementById('videoStudioStemStatus');
    this.stemErrorWrap = document.getElementById('videoStudioStemErrorWrap');
    this.stemErrorText = document.getElementById('videoStudioStemErrorText');
    this.btnStemRetry = document.getElementById('btnVideoStudioStemRetry');

    this.startField = document.getElementById('videoStudioStartField');
    this.endField = document.getElementById('videoStudioEndField');
    this.startInput = document.getElementById('videoStudioStartInput');
    this.endInput = document.getElementById('videoStudioEndInput');
    this.btnSetStartNow = document.getElementById('btnVideoStudioSetStartNow');
    this.btnSetEndNow = document.getElementById('btnVideoStudioSetEndNow');
    this.onlyClipField = document.getElementById('videoStudioOnlyClipField');
    this.onlyClipLyrics = document.getElementById('videoStudioOnlyClipLyrics');
    this.clipIntroField = document.getElementById('videoStudioClipIntroField');
    this.clipIntroFx = document.getElementById('videoStudioClipIntroFx');
    this.lyricPickerBox = document.getElementById('videoStudioLyricPickerBox');
    this.lyricPickerList = document.getElementById('videoStudioLyricPickerList');
    this.clipSpanBadge = document.getElementById('videoStudioClipSpanBadge');
    this.btnClipPickStart = document.getElementById('btnClipPickStart');
    this.btnClipPickEnd = document.getElementById('btnClipPickEnd');
    this.btnPresetTikTokShort = document.getElementById('btnPresetTikTokShort');
    this.btnPresetYouTubeFull = document.getElementById('btnPresetYouTubeFull');

    this.previewSection = document.getElementById('videoStudioPreviewSection');
    this.previewStage = document.getElementById('videoStudioPreviewStage');
    this._previewSceneCache = null;
    this._previewSceneKey = '';
    this.previewCanvas = document.getElementById('videoStudioPreviewCanvas');
    this.previewSizeLabel = document.getElementById('videoStudioPreviewSizeLabel');
    this.btnPlayPreview = document.getElementById('btnVideoStudioPlayPreview');
    this.btnAuditionAudio = document.getElementById('btnVideoStudioAuditionAudio');
    this.btnFullscreenPreview = document.getElementById('btnVideoStudioFullscreenPreview');
    this.previewScrubber = document.getElementById('videoStudioPreviewScrubber');
    this.previewTimeLabel = document.getElementById('videoStudioPreviewTimeLabel');
    this.audioLeadBar = document.getElementById('videoStudioAudioLeadBar');
    this.audioLeadBadge = document.getElementById('videoStudioAudioLeadBadge');
    this.btnAudioLeadReset = document.getElementById('btnVideoStudioAudioLeadReset');
    this.btnAudioBack1 = document.getElementById('btnVideoStudioAudioBack1');
    this.btnAudioBack5 = document.getElementById('btnVideoStudioAudioBack5');
    this.btnAudioFwd1 = document.getElementById('btnVideoStudioAudioFwd1');
    this.btnAudioFwd5 = document.getElementById('btnVideoStudioAudioFwd5');

    this.hookText = document.getElementById('videoStudioHookText');
    this.showWatermark = document.getElementById('videoStudioShowWatermark');
    this.endCard = document.getElementById('videoStudioEndCard');
    this.showAlbumPill = document.getElementById('videoStudioShowAlbumPill');
    this.albumPillRow = document.getElementById('videoStudioAlbumPillRow');
    this.fontStyle = document.getElementById('videoStudioFontStyle');
    this.lyricSize = document.getElementById('videoStudioLyricSize');
    this.showLyrics = document.getElementById('videoStudioShowLyrics');
    this.showLyricsRow = document.getElementById('videoStudioShowLyricsRow');
    this.preRollStar = document.getElementById('videoStudioPreRollStar');
    this.preRollStarRow = document.getElementById('videoStudioPreRollStarRow');
    this.twoToneLyrics = document.getElementById('videoStudioTwoToneLyrics');
    this.twoToneRow = document.getElementById('videoStudioTwoToneRow');
    this.lineSweep = document.getElementById('videoStudioLineSweep');
    this.highContrast = document.getElementById('videoStudioHighContrast');
    this.textPosField = document.getElementById('videoStudioTextPosField');
    this.textPosition = document.getElementById('videoStudioTextPosition');
    this.scrimField = document.getElementById('videoStudioScrimField');
    this.scrimLevel = document.getElementById('videoStudioScrimLevel');
    this.progressBarField = document.getElementById('videoStudioProgressBarField');
    this.progressBar = document.getElementById('videoStudioProgressBar');
    this.localResolution = document.getElementById('videoStudioLocalResolution');
    this.kenBurns = document.getElementById('videoStudioKenBurns');
    this.kenBurnsRow = document.getElementById('videoStudioKenBurnsRow');
    this.audioReactive = document.getElementById('videoStudioAudioReactive');
    this.spectrumRing = document.getElementById('videoStudioSpectrumRing');
    this.spectrumRingRow = document.getElementById('videoStudioSpectrumRingRow');
    this.classicBroadcast = document.getElementById('videoStudioClassicBroadcast');
    this.classicBeaconRow = document.getElementById('videoStudioClassicBeaconRow');
    this.particles = document.getElementById('videoStudioParticles');
    this.filmGrain = document.getElementById('videoStudioFilmGrain');
    this.btnResetPrefs = document.getElementById('btnVideoStudioResetPrefs');

    this.estimateText = document.getElementById('videoStudioEstimateText');
    this.gpuBadge = document.getElementById('videoStudioGpuBadge');
    this.statusMsg = document.getElementById('videoStudioStatusMsg');
    this.btnCopyCaption = document.getElementById('btnVideoStudioCopyCaption');
    this.btnRefreshCloudRenders = document.getElementById('btnRefreshCloudRenders');
    this.btnCancelLocalRender = document.getElementById('btnCancelLocalRender');
    this.btnStartCloudRender = document.getElementById('btnStartCloudRender');
    this.btnStartLocalRender = document.getElementById('btnStartLocalRender');

    this.ongoingSection = document.getElementById('videoStudioOngoingSection');
    this.ongoingList = document.getElementById('videoStudioOngoingList');
    this.localReadyList = document.getElementById('videoStudioLocalReadyList');
    this.readyList = document.getElementById('videoStudioReadyList');
    this.historySummary = document.getElementById('videoStudioHistorySummary');
    this.historyList = document.getElementById('videoStudioHistoryList');
  }

  init() {
    if (this._bound) return;
    this._bound = true;
    this.loadPreferences();
    this._bindEvents();
    this._updateOptionStates();
    this.updateEstimate();
  }

  setCatalogTracks(tracks = []) {
    this.tracks = Array.isArray(tracks)
      ? tracks.map((t) => ({
        ...t,
        audio: t.audioUrl || t.audio || '',
        audioUrl: t.audioUrl || t.audio || '',
        lyrics: t.lrc || t.lyrics || '',
        lrc: t.lrc || t.lyrics || ''
      }))
      : [];
    this.tracks.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    const currentId = this.track?.id || '';
    this._renderTrackOptions(this.trackSearch?.value || '', currentId);
    if (!this.track && this.tracks.length > 0) {
      const preferred = this.tracks.find((t) => (t.lyrics && t.lyrics.trim()) && t.audio) || this.tracks[0];
      if (preferred) this.selectTrackById(preferred.id);
    }
  }

  _renderTrackOptions(filterQuery = '', selectedId = '') {
    if (!this.trackSelect) return;
    const q = String(filterQuery || '').trim().toLowerCase();
    const list = q
      ? this.tracks.filter((t) =>
        `${t.title || ''} ${t.titleEn || ''} ${t.artist || ''} ${t.album || ''}`.toLowerCase().includes(q)
      )
      : this.tracks;

    if (!list.length) {
      this.trackSelect.innerHTML = '<option value="">No Mezmurs matched</option>';
      return;
    }

    const activeId = selectedId || this.track?.id || list[0].id;
    this.trackSelect.innerHTML = list.map((t) => {
      const hasLrc = t.lyrics && t.lyrics.trim() ? 'LRC' : 'No-LRC';
      const label = `${t.title || 'Untitled'} — ${t.artist || 'Unknown'} (${hasLrc})`;
      const sel = t.id === activeId ? ' selected' : '';
      return `<option value="${escapeHtml(t.id)}"${sel}>${escapeHtml(label)}</option>`;
    }).join('');
    this.onCustomDropdownSync();
  }

  selectTrackById(trackId, { autoSuggestClip = false } = {}) {
    const found = this.tracks.find((t) => t.id === trackId);
    if (!found) return;
    this.loadTrack(found, { autoSuggestClip });
  }

  loadTrack(track, { autoSuggestClip = false } = {}) {
    if (!track) return;
    const trackChanged = !this.track || this.track.id !== track.id;
    this.track = track;
    if (this.trackSelect && this.trackSelect.value !== track.id) {
      this.trackSelect.value = track.id;
      this.onCustomDropdownSync();
    }

    if (trackChanged) {
      this.stopPreviewLoop(false);
      this.audioPreview?.pause?.();
      this.videoPreviewAudioOn = false;
      if (this.btnAuditionAudio) {
        this.btnAuditionAudio.textContent = 'Sound: Off';
        this.btnAuditionAudio.classList.remove('active');
      }
      this.videoPreviewSourceTime = 0;
      this.videoAudioLeadSec = null;
      this.stemLoadingPromise = null;
      this.stemLoadingKey = '';
      this._updateStemProgressUI({ visible: false, error: '' });
      this.videoPreviewBgKey = '';
      this.videoPreviewBgImg = null;
      if (this.videoPreviewBgVideo) {
        try { this.videoPreviewBgVideo.pause(); } catch {}
        this.videoPreviewBgVideo = null;
      }
    }

    if (this.cover) this.cover.src = track.cover || DEFAULT_VIDEO_COVER;
    if (this.title) this.title.textContent = track.title || 'Selected Mezmur';
    if (this.artist) this.artist.textContent = `${track.artist || 'Unknown Zemari'}${track.album ? ` · ${track.album}` : ''}`;

    const durationSec = Math.max(0, this.estimateDurationFromTrack(track));
    if (this.durationBadge) {
      this.durationBadge.style.display = durationSec > 0 ? 'inline-block' : 'none';
      this.durationBadge.textContent = this.formatTime(durationSec);
    }

    if (trackChanged) {
      this.videoAudioLeadSec = null;
      this.clipPickMode = 'start';
      this.btnClipPickStart?.classList.add('active');
      this.btnClipPickEnd?.classList.remove('active');
    }

    this._renderLyricPicker();
    if (autoSuggestClip || (trackChanged && this.rangeMode?.value === 'clip')) {
      this._suggestHookClip();
    } else if (trackChanged) {
      if (this.startInput) this.startInput.value = '0:00';
      if (this.endInput && durationSec > 0) {
        this.endInput.value = this.formatTime(Math.min(45, Math.max(15, Math.floor(durationSec))));
      }
    }

    if (trackChanged && track.audio && !track._probedDurationSec) {
      this._probeTrackAudioDuration(track);
    }

    this._updateOptionStates();
    this._updateStemBadge();
    this.updateEstimate();
    this._refreshPreviewAssets().then(() => {
      if (this.videoPreviewAudioOn && track.audio) {
        this.audioPreview?.loadSource?.(track.audio).catch(() => {});
      }
      this.renderPreviewFrame();
    });
  }

  _probeTrackAudioDuration(track) {
    if (!track || !track.audio || typeof Audio === 'undefined') return;
    const token = ++this._durationProbeToken;
    const probe = new Audio();
    probe.preload = 'metadata';
    let settled = false;
    const finish = (realDur = 0) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      probe.removeEventListener('loadedmetadata', onMeta);
      probe.removeEventListener('error', onErr);
      try { probe.removeAttribute('src'); probe.load(); } catch {}
      if (token !== this._durationProbeToken || !this.track || this.track.id !== track.id) return;
      if (Number.isFinite(realDur) && realDur > 1) {
        track._probedDurationSec = realDur;
        this.track._probedDurationSec = realDur;
        this.track.duration = Math.round(realDur);
        if (this.durationBadge) {
          this.durationBadge.style.display = 'inline-block';
          this.durationBadge.textContent = this.formatTime(realDur);
        }
        this._syncClipToBounds();
        this.updateEstimate();
        this.renderPreviewFrame();
      }
    };
    const onMeta = () => finish(probe.duration);
    const onErr = () => finish(0);
    const timer = setTimeout(() => finish(0), 6000);
    probe.addEventListener('loadedmetadata', onMeta, { once: true });
    probe.addEventListener('error', onErr, { once: true });
    probe.src = track.audio;
  }

  onTabActivated() {
    this.renderPreviewFrame();
    this.loadCloudRenderJobs({ silent: true });
    this._probeGpuSupport();
  }

  _bindEvents() {
    this.trackSearch?.addEventListener('input', () => {
      this._renderTrackOptions(this.trackSearch.value, this.track?.id || '');
    });

    this.trackSelect?.addEventListener('change', () => {
      if (this.trackSelect.value) {
        this.selectTrackById(this.trackSelect.value);
      }
    });

    this.btnRefreshCloudRenders?.addEventListener('click', () => this.loadCloudRenderJobs({ silent: false }));
    this.btnStartCloudRender?.addEventListener('click', () => this.startCloudRenderJob());
    this.btnStartLocalRender?.addEventListener('click', () => this.startLocalGpuRender());
    this.btnCancelLocalRender?.addEventListener('click', () => this.cancelLocalGpuRender());
    this.btnCopyCaption?.addEventListener('click', () => this.copyShareCaption());
    this.btnResetPrefs?.addEventListener('click', () => this.resetPreferences());

    this.btnPresetTikTokShort?.addEventListener('click', () => this._applyPreset('tiktok-short'));
    this.btnPresetYouTubeFull?.addEventListener('click', () => this._applyPreset('youtube-full'));

    const updateClipAndPreview = () => {
      this._updateOptionStates();
      this.updateEstimate();
      this.savePreferences();
      this._refreshPreviewAssets().then(() => this.renderPreviewFrame());
    };

    [this.format, this.rangeMode, this.fps, this.theme, this.clipIntroFx,
      this.fontStyle, this.lyricSize, this.textPosition, this.scrimLevel,
      this.progressBar, this.localResolution, this.audioReverb, this.audioWarmth
    ].forEach((el) => el?.addEventListener('change', updateClipAndPreview));

    [this.onlyClipLyrics, this.showWatermark, this.endCard, this.showAlbumPill,
      this.showLyrics, this.preRollStar, this.twoToneLyrics, this.lineSweep,
      this.highContrast, this.kenBurns, this.audioReactive, this.spectrumRing,
      this.classicBroadcast, this.particles, this.filmGrain,
      this.audioPitchShift, this.audio8d, this.normalizeAudio, this.smoothFades
    ].forEach((el) => el?.addEventListener('change', () => {
      this._updateAudioFxState();
      this._updateOptionStates();
      this.updateEstimate();
      this.savePreferences();
      this.renderPreviewFrame();
    }));

    this.hookText?.addEventListener('input', () => {
      this.savePreferences();
      this.renderPreviewFrame();
    });

    const syncTimeInputs = () => {
      const bounds = this.getClipBounds();
      if (bounds.rangeValid && this.videoPreviewSourceTime < bounds.audioStartSec) {
        this.videoPreviewSourceTime = bounds.audioStartSec;
      } else if (bounds.rangeValid && this.videoPreviewSourceTime > bounds.endSec) {
        this.videoPreviewSourceTime = bounds.audioStartSec;
      }
      this._syncClipToBounds();
      this.updateEstimate();
      this.renderPreviewFrame();
    };
    [this.startInput, this.endInput].forEach((el) => {
      el?.addEventListener('input', syncTimeInputs);
      el?.addEventListener('change', syncTimeInputs);
    });

    this.screenGrid?.addEventListener('click', (e) => {
      const card = e.target.closest('.video-studio-screen-card');
      if (!card) return;
      const themeId = card.dataset.screenTheme;
      if (!themeId || !this.theme) return;
      this.theme.value = themeId;
      this._syncScreenGrid();
      updateClipAndPreview();
    });

    this.bgChips?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-bg-preset]');
      if (!chip) return;
      this.videoBgPreset = chip.dataset.bgPreset || 'auto';
      this._syncBgChips();
      this.savePreferences();
      this._refreshPreviewAssets().then(() => this.renderPreviewFrame());
    });

    this.btnPickBg?.addEventListener('click', () => this.bgFileInput?.click());
    this.bgFileInput?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      e.target.value = '';
      await this._handleBgFilePicked(file);
    });
    this.btnClearBg?.addEventListener('click', () => {
      if (this.videoBgCustom?.previewUrl && this.videoBgCustom.previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(this.videoBgCustom.previewUrl);
      }
      this.videoBgCustom = null;
      this.videoBgPreset = 'auto';
      this._syncBgChips();
      this._refreshPreviewAssets().then(() => this.renderPreviewFrame());
    });

    this.audioFxChips?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-audio-fx]');
      if (!chip) return;
      this._applyAudioFxPreset(chip.dataset.audioFx || 'original');
    });

    this.audioSpeed?.addEventListener('input', () => {
      if (this.audioSpeedLabel) {
        this.audioSpeedLabel.textContent = `${Number(this.audioSpeed.value || 1).toFixed(2)}x`;
      }
      this.audioFxPreset = 'custom';
      this._updateAudioFxState();
      this.updateEstimate();
      this.savePreferences();
    });

    this.stemModeChips?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-stem-mode]');
      if (!btn) return;
      this._applyStemMode(btn.dataset.stemMode || 'full');
    });

    this.btnStemRetry?.addEventListener('click', () => {
      this._ensureCloudStems({ force: true }).catch(() => {});
    });

    this.btnClipPickStart?.addEventListener('click', () => {
      this.clipPickMode = 'start';
      this.btnClipPickStart.classList.add('active');
      this.btnClipPickEnd?.classList.remove('active');
    });
    this.btnClipPickEnd?.addEventListener('click', () => {
      this.clipPickMode = 'end';
      this.btnClipPickEnd.classList.add('active');
      this.btnClipPickStart?.classList.remove('active');
    });

    this.btnSetStartNow?.addEventListener('click', () => {
      if (this.startInput) this.startInput.value = this.formatTimeExact(this.videoPreviewSourceTime);
      this._syncClipToBounds();
      this.updateEstimate();
      this.renderPreviewFrame();
    });
    this.btnSetEndNow?.addEventListener('click', () => {
      if (this.endInput) this.endInput.value = this.formatTimeExact(this.videoPreviewSourceTime);
      this._syncClipToBounds();
      this.updateEstimate();
      this.renderPreviewFrame();
    });

    this.btnAudioBack1?.addEventListener('click', () => this.nudgeAudioLead(-1));
    this.btnAudioBack5?.addEventListener('click', () => this.nudgeAudioLead(-5));
    this.btnAudioFwd1?.addEventListener('click', () => this.nudgeAudioLead(1));
    this.btnAudioFwd5?.addEventListener('click', () => this.nudgeAudioLead(5));
    this.btnAudioLeadReset?.addEventListener('click', () => {
      this.videoAudioLeadSec = null;
      this._syncClipToBounds();
      this.renderPreviewFrame();
    });

    this.btnPlayPreview?.addEventListener('click', () => this.togglePreviewPlayback());
    this.btnAuditionAudio?.addEventListener('click', () => this.togglePreviewAudio());
    this.btnFullscreenPreview?.addEventListener('click', () => this.togglePreviewFullscreen());

    this.previewScrubber?.addEventListener('input', () => {
      const bounds = this.getClipBounds();
      const ratio = Math.max(0, Math.min(1, Number(this.previewScrubber.value || 0) / 1000));
      const srcSpan = Math.max(0.5, bounds.endSec - bounds.audioStartSec);
      this.videoPreviewSourceTime = bounds.audioStartSec + ratio * srcSpan;
      if (this.videoPreviewAudioOn && this.videoPreviewPlaying) {
        this.audioPreview?.seekToSourceTime?.(this.videoPreviewSourceTime);
      }
      this.renderPreviewFrame();
    });

    this.readyList?.addEventListener('click', (e) => {
      const delBtn = e.target.closest('[data-delete-render-key]');
      if (delBtn) {
        this._deleteCloudRenderObject(delBtn.dataset.deleteRenderKey);
        return;
      }
      const dlBtn = e.target.closest('[data-download-artifact-url]');
      if (dlBtn) {
        this._downloadCloudArtifact(dlBtn.dataset.downloadArtifactUrl, dlBtn.dataset.downloadName || 'video.mp4');
      }
    });

    this.localReadyList?.addEventListener('click', (e) => {
      const dlBtn = e.target.closest('[data-local-dl-idx]');
      if (dlBtn) {
        const item = this.localRenderOutputs[Number(dlBtn.dataset.localDlIdx)];
        if (item?.url) {
          const a = document.createElement('a');
          a.href = item.url;
          a.download = item.fileName || 'mezmur-video.mp4';
          a.click();
        }
      }
    });
  }

  _applyPreset(preset) {
    if (preset === 'tiktok-short') {
      if (this.format) this.format.value = '9x16';
      if (this.rangeMode) this.rangeMode.value = 'clip';
      if (this.fps) this.fps.value = '60';
      if (this.theme) this.theme.value = 'theme-sacred-player';
      if (this.endCard) this.endCard.checked = true;
      if (this.showWatermark) this.showWatermark.checked = true;
      this._suggestHookClip();
      this.onToast('Applied TikTok / Shorts Clip preset');
    } else if (preset === 'youtube-full') {
      if (this.format) this.format.value = '16x9';
      if (this.rangeMode) this.rangeMode.value = 'full';
      if (this.fps) this.fps.value = '60';
      if (this.theme) this.theme.value = 'theme-apple-kinetic';
      if (this.endCard) this.endCard.checked = true;
      if (this.showWatermark) this.showWatermark.checked = true;
      this.onToast('Applied YouTube Full Release preset');
    }
    this._syncScreenGrid();
    this._updateOptionStates();
    this.updateEstimate();
    this.savePreferences();
    this._refreshPreviewAssets().then(() => this.renderPreviewFrame());
  }

  _applyAudioFxPreset(presetId) {
    const preset = AUDIO_FX_PRESETS[presetId] || AUDIO_FX_PRESETS.original;
    this.audioFxPreset = preset.id;
    this.audioFxOptions = normalizeAudioFxOptions(preset);
    if (this.audioSpeed) this.audioSpeed.value = String(this.audioFxOptions.speedRate);
    if (this.audioSpeedLabel) this.audioSpeedLabel.textContent = `${this.audioFxOptions.speedRate.toFixed(2)}x`;
    if (this.audioReverb) this.audioReverb.value = this.audioFxOptions.reverbLevel;
    if (this.audioWarmth) this.audioWarmth.value = this.audioFxOptions.warmthPreset;
    if (this.audioPitchShift) this.audioPitchShift.checked = !!this.audioFxOptions.shiftPitch;
    if (this.audio8d) this.audio8d.checked = !!this.audioFxOptions.spatial8d;
    this._updateAudioFxState();
    this.updateEstimate();
    this.savePreferences();
  }

  _updateAudioFxState() {
    this.audioFxOptions = normalizeAudioFxOptions({
      speedRate: Number(this.audioSpeed?.value || 1),
      shiftPitch: !!this.audioPitchShift?.checked,
      reverbLevel: this.audioReverb?.value || 'none',
      warmthPreset: this.audioWarmth?.value || 'flat',
      spatial8d: !!this.audio8d?.checked,
      normalize: this.normalizeAudio ? this.normalizeAudio.checked : true,
      fadeInOut: this.smoothFades ? this.smoothFades.checked : true
    });
    if (this.audioFxChips) {
      this.audioFxChips.querySelectorAll('[data-audio-fx]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.audioFx === this.audioFxPreset);
      });
    }
    if (this.audioFxSummary) {
      const presetLabel = AUDIO_FX_PRESETS[this.audioFxPreset]?.label || 'Custom Mix';
      const parts = [presetLabel, `${this.audioFxOptions.speedRate.toFixed(2)}x`];
      if (this.audioFxOptions.reverbLevel !== 'none') parts.push(this.audioFxOptions.reverbLevel);
      if (this.audioFxOptions.spatial8d) parts.push('8D');
      this.audioFxSummary.textContent = parts.join(' • ');
    }
    if (this.videoPreviewAudioOn) {
      this.audioPreview?.applyFx?.(this.audioFxOptions, this.stemMix);
    }
  }

  _applyStemMode(mode) {
    this.stemMix = normalizeStemMixOptions({ stemMode: mode, engine: 'ai' });
    if (this.stemModeChips) {
      this.stemModeChips.querySelectorAll('[data-stem-mode]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.stemMode === this.stemMix.stemMode);
      });
    }
    this._updateStemBadge();
    this.savePreferences();
    if (this.stemMix.stemMode !== 'full' && this.track?.audio) {
      this._ensureCloudStems({ force: false }).catch(() => {});
    } else if (this.videoPreviewAudioOn) {
      this.audioPreview?.applyFx?.(this.audioFxOptions, this.stemMix);
    }
  }

  _updateStemBadge() {
    if (!this.stemBadge) return;
    const labels = {
      full: 'Original Mix',
      vocals: 'Vocals Only (AI)',
      instrumental: 'Instrumental Only (AI)'
    };
    const key = this._getStemCacheKey();
    const cached = key ? this.cachedStemsByTrack.get(key) : null;
    if (this.stemMix.stemMode === 'full') {
      this.stemBadge.textContent = 'Original Mix';
    } else if (cached) {
      this.stemBadge.textContent = `${labels[this.stemMix.stemMode] || 'AI Stem'} • Cached`;
    } else {
      this.stemBadge.textContent = labels[this.stemMix.stemMode] || 'AI Stem';
    }
  }

  _getStemCacheKey() {
    if (!this.track?.id) return '';
    return `${this.track.id}:${this.track.audio || ''}`;
  }

  async _ensureCloudStems({ force = false } = {}) {
    if (!this.track?.audio) throw new Error('Selected Mezmur has no audio file.');
    const key = this._getStemCacheKey();
    if (!force && this.cachedStemsByTrack.has(key)) {
      return this.cachedStemsByTrack.get(key);
    }
    if (!force && this.stemLoadingPromise && this.stemLoadingKey === key) {
      return this.stemLoadingPromise;
    }

    const user = FirebaseService.getCurrentUser();
    if (!user) throw new Error('Sign in required to separate stems.');
    const idToken = await user.getIdToken();

    const jobId = `stem_${this.track.id}`;
    const makeStemSteps = (cacheSt, aiSt, saveSt) => ([
      { label: 'Check R2 Cache', status: cacheSt },
      { label: 'Modal AI Demucs', status: aiSt },
      { label: 'Save Stems to R2', status: saveSt }
    ]);
    const run = async () => {
      this._updateStemProgressUI({ visible: true, pct: 8, text: 'Connecting to AI vocal separator...', error: '' });
      this.onJobUpdate({
        id: jobId,
        category: 'AI Stems',
        title: `Stem Separation · ${this.track.title || this.track.id}`,
        status: 'running',
        progress: 8,
        detail: 'Checking R2 stem cache...',
        steps: makeStemSteps('running', 'pending', 'pending')
      });
      const res = await fetch(`${FirebaseService._getApiBasePrefix()}/api/stems/separate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${idToken}`
        },
        body: JSON.stringify({
          trackId: this.track.id,
          audioUrl: this.track.audio
        })
      });

      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `Stem separation failed (${res.status})`);
        this.cachedStemsByTrack.set(key, data);
        this._updateStemProgressUI({ visible: false, error: '' });
        this._updateStemBadge();
        this.onJobUpdate({
          id: jobId,
          category: 'AI Stems',
          title: `Stem Separation · ${this.track.title || this.track.id}`,
          status: 'completed',
          progress: 100,
          detail: 'Vocals & Instrumental stems cached in R2',
          steps: makeStemSteps('done', 'skipped', 'done')
        });
        return data;
      }

      if (!res.ok || !res.body) {
        const txt = await res.text().catch(() => '');
        throw new Error(txt || `Stem separation failed (${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let finalResult = null;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const events = buf.split('\n\n');
        buf = events.pop() || '';
        for (const evt of events) {
          const lines = evt.split('\n');
          const dataLine = lines.find((l) => l.startsWith('data:'));
          if (!dataLine) continue;
          try {
            const payload = JSON.parse(dataLine.slice(5).trim());
            if (typeof payload.progress === 'number') {
              const pct = Math.round(payload.progress);
              const msg = payload.message || 'Separating stems...';
              this._updateStemProgressUI({ visible: true, pct, text: msg, error: '' });
              this.onJobUpdate({
                id: jobId,
                category: 'AI Stems',
                title: `Stem Separation · ${this.track.title || this.track.id}`,
                status: 'running',
                progress: pct,
                detail: msg,
                steps: makeStemSteps('done', pct < 85 ? 'running' : 'done', pct >= 85 ? 'running' : 'pending')
              });
            }
            if (payload.status === 'ready' || (payload.vocalUrl && payload.instrumentalUrl)) {
              finalResult = payload;
            }
            if (payload.error) {
              throw new Error(payload.error);
            }
          } catch (err) {
            if (err && err.message && !err.message.includes('JSON')) throw err;
          }
        }
      }

      if (!finalResult) throw new Error('Stem separation stream ended without stems.');
      this.cachedStemsByTrack.set(key, finalResult);
      this._updateStemProgressUI({ visible: false, error: '' });
      this._updateStemBadge();
      this.onJobUpdate({
        id: jobId,
        category: 'AI Stems',
        title: `Stem Separation · ${this.track.title || this.track.id}`,
        status: 'completed',
        progress: 100,
        detail: 'Vocals & Instrumental stems ready',
        steps: makeStemSteps('done', 'done', 'done')
      });
      return finalResult;
    };

    this.stemLoadingKey = key;
    this.stemLoadingPromise = run()
      .catch((err) => {
        this._updateStemProgressUI({ visible: false, error: err.message || 'Stem separation failed.' });
        this.onJobUpdate({
          id: jobId,
          category: 'AI Stems',
          title: `Stem Separation · ${this.track?.title || 'Mezmur'}`,
          status: 'failed',
          progress: 0,
          detail: err.message || 'Stem separation failed.',
          steps: makeStemSteps('done', 'failed', 'pending')
        });
        throw err;
      })
      .finally(() => {
        this.stemLoadingPromise = null;
      });
    return this.stemLoadingPromise;
  }

  _updateStemProgressUI({ visible = false, pct = 0, text = '', error = '' } = {}) {
    if (this.stemProgressWrap) this.stemProgressWrap.style.display = visible ? 'flex' : 'none';
    if (this.stemProgressBar) this.stemProgressBar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    if (this.stemProgressPct) this.stemProgressPct.textContent = `${Math.max(0, Math.min(100, pct))}%`;
    if (this.stemStatus && text) this.stemStatus.textContent = text;
    if (this.stemErrorWrap) this.stemErrorWrap.style.display = error ? 'flex' : 'none';
    if (this.stemErrorText && error) this.stemErrorText.textContent = error;
  }

  _syncScreenGrid() {
    const val = this.theme?.value || 'theme-apple-kinetic';
    this.screenGrid?.querySelectorAll('.video-studio-screen-card').forEach((card) => {
      card.classList.toggle('active', card.dataset.screenTheme === val);
    });
  }

  _syncBgChips() {
    this.bgChips?.querySelectorAll('[data-bg-preset]').forEach((chip) => {
      chip.classList.toggle('active', !this.videoBgCustom && chip.dataset.bgPreset === this.videoBgPreset);
    });
    if (this.bgFileChip) {
      if (this.videoBgCustom?.name) {
        this.bgFileChip.style.display = 'flex';
        if (this.bgFileName) this.bgFileName.textContent = this.videoBgCustom.name;
      } else {
        this.bgFileChip.style.display = 'none';
      }
    }
  }

  _updateOptionStates() {
    const isClip = this.rangeMode?.value === 'clip';
    const isFullBleed = isFullBleedVideoTheme(this.theme?.value || 'theme-apple-kinetic');
    const isClassic = this.theme?.value === 'theme-ethio-classic';
    const isVertical = (this.format?.value || '9x16') !== '16x9';

    if (this.startField) this.startField.style.display = isClip ? 'flex' : 'none';
    if (this.endField) this.endField.style.display = isClip ? 'flex' : 'none';
    if (this.onlyClipField) this.onlyClipField.style.display = isClip ? 'flex' : 'none';
    if (this.clipIntroField) this.clipIntroField.style.display = isClip ? 'flex' : 'none';
    if (this.lyricPickerBox) this.lyricPickerBox.style.display = isClip ? 'flex' : 'none';
    if (this.audioLeadBar) this.audioLeadBar.style.display = isClip ? 'flex' : 'none';
    if (this.preRollStarRow) this.preRollStarRow.style.display = isClip ? 'flex' : 'none';
    if (this.bgCard) this.bgCard.style.opacity = isFullBleed ? '1' : '0.62';
    if (this.scrimField) this.scrimField.style.display = isFullBleed ? 'flex' : 'none';
    if (this.kenBurnsRow) this.kenBurnsRow.style.display = isFullBleed ? 'flex' : 'none';
    if (this.albumPillRow) this.albumPillRow.style.display = isVertical ? 'none' : 'flex';
    if (this.classicBeaconRow) this.classicBeaconRow.style.display = isClassic ? 'flex' : 'none';
    if (this.spectrumRingRow) this.spectrumRingRow.style.display = isFullBleed ? 'none' : 'flex';

    if (this.previewStage) {
      this.previewStage.classList.toggle('is-vertical', isVertical);
      this.previewStage.classList.toggle('is-landscape', !isVertical);
    }
    if (this.previewSizeLabel) {
      this.previewSizeLabel.textContent = isVertical ? '1080 × 1920 • 9:16' : '1920 × 1080 • 16:9';
    }
    this._syncScreenGrid();
    this._syncBgChips();
    this._syncClipToBounds();
    this.onCustomDropdownSync();
  }

  _syncClipToBounds() {
    const bounds = this.getClipBounds();
    if (this.clipSpanBadge) {
      if (!bounds.rangeValid) {
        this.clipSpanBadge.textContent = 'Invalid: End must be > Start';
        this.clipSpanBadge.style.color = '#fca5a5';
      } else {
        const leadSuffix = bounds.preRollSec >= 0.1 ? ` (incl. ${bounds.preRollSec.toFixed(1)}s lead)` : '';
        this.clipSpanBadge.textContent = `Clip: ${this.formatTime(bounds.outputDurationSec)}${leadSuffix}`;
        this.clipSpanBadge.style.color = 'var(--color-gold)';
      }
    }
    if (this.audioLeadBadge) {
      const lead = Number((bounds.lyricStartSec - bounds.audioStartSec).toFixed(2));
      this.audioLeadBadge.textContent = `Audio Start: -${lead.toFixed(1)}s before start lyric`;
    }
    this._syncLyricPickerHighlights(bounds);
  }

  _syncLyricPickerHighlights(bounds = null) {
    if (!this.lyricPickerList || !this._lyricLinesCache.length) return;
    const b = bounds || this.getClipBounds();
    const startT = b.lyricStartSec;
    const endT = b.endSec;
    const lines = this._lyricLinesCache;
    let startIdx = -1;
    let endIdx = -1;
    let minStartDiff = 0.75;
    lines.forEach((ln, i) => {
      const d = Math.abs(ln.time - startT);
      if (d < minStartDiff) {
        minStartDiff = d;
        startIdx = i;
      }
      if (ln.time <= endT + 0.15) endIdx = i;
    });
    if (endIdx < startIdx) endIdx = startIdx;

    this.lyricPickerList.querySelectorAll('.video-studio-lyric-pick-row').forEach((row) => {
      const idx = Number(row.dataset.lineIdx);
      const isStart = idx === startIdx;
      const isEnd = idx === endIdx && endIdx >= 0;
      const inRange = b.rangeValid && idx >= startIdx && idx <= endIdx && startIdx >= 0;
      row.classList.toggle('is-bound', isStart || isEnd);
      row.classList.toggle('is-in-range', inRange && !isStart && !isEnd);
      const tagEl = row.querySelector('.video-studio-lyric-pick-tag');
      const label = isStart && isEnd ? 'CLIP' : (isStart ? 'START' : (isEnd ? 'END' : ''));
      if (label) {
        if (tagEl) {
          tagEl.textContent = label;
        } else {
          const span = document.createElement('span');
          span.className = 'video-studio-lyric-pick-tag';
          span.textContent = label;
          row.appendChild(span);
        }
      } else if (tagEl) {
        tagEl.remove();
      }
    });
  }

  nudgeAudioLead(deltaSec) {
    const baseLead = typeof this.videoAudioLeadSec === 'number' ? this.videoAudioLeadSec : 1.0;
    this.videoAudioLeadSec = Math.max(0, Math.min(30, Number((baseLead + deltaSec).toFixed(2))));
    this._syncClipToBounds();
    this.updateEstimate();
    this.renderPreviewFrame();
  }

  _suggestHookClip() {
    if (!this.track) return;
    const lines = this.track.lyrics ? LyricsParser.parse(this.track.lyrics) : [];
    const durationSec = Math.max(30, this.estimateDurationFromTrack(this.track) || 180);
    if (lines.length >= 4) {
      const startIdx = Math.min(lines.length - 3, Math.max(0, Math.floor(lines.length * 0.2)));
      const startTime = Math.max(0, lines[startIdx].time);
      let endIdx = startIdx;
      while (endIdx + 1 < lines.length && (lines[endIdx + 1].time - startTime) < 35) {
        endIdx++;
      }
      const nextTime = lines[endIdx + 1]?.time;
      const rawEnd = nextTime ? Math.max(startTime + 20, nextTime - 0.1) : Math.max(startTime + 20, lines[endIdx].time + 5);
      const endTime = Math.min(durationSec, rawEnd);
      if (this.startInput) this.startInput.value = this.formatTimeExact(startTime);
      if (this.endInput) this.endInput.value = this.formatTimeExact(endTime);
    } else {
      if (this.startInput) this.startInput.value = '0:00';
      if (this.endInput) this.endInput.value = this.formatTime(Math.min(35, durationSec));
    }
    this._syncClipToBounds();
  }

  _renderLyricPicker() {
    if (!this.lyricPickerList) return;
    const raw = this.track?.lyrics || '';
    const lines = raw ? LyricsParser.parse(raw) : [];
    this._lyricLinesCache = lines;
    if (!lines.length) {
      this.lyricPickerList.innerHTML = '<div style="font-size:0.76rem; color:var(--color-text-dim); padding:0.4rem;">No timed LRC lyrics for this Mezmur. Use manual Start/End times.</div>';
      return;
    }

    this.lyricPickerList.innerHTML = lines.map((line, i) => `
      <button type="button" class="video-studio-lyric-pick-row" data-line-idx="${i}" data-line-time="${line.time}">
        <span class="video-studio-lyric-pick-ts">${this.formatTimeExact(line.time)}</span>
        <span class="video-studio-lyric-pick-text">${escapeHtml(line.text || '♪')}</span>
      </button>
    `).join('');

    this.lyricPickerList.onclick = (e) => {
      const btn = e.target.closest('.video-studio-lyric-pick-row');
      if (!btn) return;
      const idx = Number(btn.dataset.lineIdx || 0);
      const t = Number(btn.dataset.lineTime || 0);
      const durationSec = Math.max(15, this.estimateDurationFromTrack(this.track) || 180);

      if (this.clipPickMode === 'start') {
        if (this.startInput) this.startInput.value = this.formatTimeExact(t);
        const curEnd = this.parseTimeInput(this.endInput?.value, 0);
        if (!Number.isFinite(curEnd) || curEnd <= t + 0.5) {
          const fallbackEnd = Math.min(durationSec, t + 30);
          if (this.endInput) this.endInput.value = this.formatTimeExact(Math.max(t + 4, fallbackEnd));
        }
        this.videoPreviewSourceTime = t;
        // Auto-advance to End picker for quick 2-tap workflow
        this.clipPickMode = 'end';
        this.btnClipPickStart?.classList.remove('active');
        this.btnClipPickEnd?.classList.add('active');
      } else {
        const nextLine = lines[idx + 1];
        const smartEnd = nextLine && nextLine.time > t + 0.5
          ? Math.min(t + 12, nextLine.time - 0.08)
          : Math.min(durationSec, t + 4.5);
        const curStart = this.parseTimeInput(this.startInput?.value, 0);
        if (smartEnd <= curStart + 0.5) {
          if (this.startInput) this.startInput.value = this.formatTimeExact(t);
          const pushedEnd = Math.min(durationSec, Math.max(t + 4.5, curStart));
          if (this.endInput) this.endInput.value = this.formatTimeExact(pushedEnd);
          this.videoPreviewSourceTime = t;
        } else {
          if (this.endInput) this.endInput.value = this.formatTimeExact(smartEnd);
        }
      }
      this._syncClipToBounds();
      this.updateEstimate();
      this.renderPreviewFrame();
    };
    this._syncLyricPickerHighlights();
  }

  getClipBounds() {
    const hasProbed = Number.isFinite(this.track?._probedDurationSec) && this.track._probedDurationSec > 1;
    const durationSec = Math.max(15, this.estimateDurationFromTrack(this.track) || 180);
    const rangeMode = this.rangeMode?.value || 'full';
    if (rangeMode !== 'clip') {
      return {
        ...resolveClipTiming({
          startSec: 0,
          endSec: durationSec,
          rangeMode: 'full',
          clipIntroFx: 'off',
          audioLeadSec: 0,
          audioFx: this.audioFxOptions
        }),
        rangeValid: durationSec > 0
      };
    }
    const rawStart = Math.max(0, this.parseTimeInput(this.startInput?.value, 0));
    const rawEnd = this.parseTimeInput(this.endInput?.value, NaN);
    const valid = Number.isFinite(rawEnd) && rawEnd > rawStart;
    const clampedEnd = valid
      ? (hasProbed ? Math.min(this.track._probedDurationSec, rawEnd) : rawEnd)
      : rawStart + 1;
    const safeEnd = Math.max(rawStart + 0.5, clampedEnd);

    return {
      ...resolveClipTiming({
        startSec: rawStart,
        endSec: safeEnd,
        rangeMode: 'clip',
        clipIntroFx: normalizeClipIntroFx(this.clipIntroFx?.value),
        audioLeadSec: this.videoAudioLeadSec,
        audioFx: this.audioFxOptions
      }),
      rangeValid: valid
    };
  }

  async _handleBgFilePicked(file) {
    const previewUrl = URL.createObjectURL(file);
    const mediaType = file.type.startsWith('video/') ? 'video' : 'image';
    this.videoBgCustom = { file, name: file.name, type: mediaType, previewUrl, r2Url: '' };
    this._syncBgChips();
    await this._refreshPreviewAssets();
    this.renderPreviewFrame();

    try {
      this.setStatus(`Uploading backdrop "${file.name}" to R2...`);
      const uploadedUrl = await this._uploadRenderBgToR2(file);
      if (this.videoBgCustom && this.videoBgCustom.file === file) {
        this.videoBgCustom.r2Url = uploadedUrl;
      }
      this.setStatus('Backdrop uploaded to R2.');
    } catch (err) {
      this.setStatus(`Backdrop ready locally (Cloud upload notice: ${err.message})`);
    }
  }

  async _hashBackdropBlobFingerprint(file) {
    const sampleSize = 64 * 1024;
    const size = Number(file?.size || 0);
    const meta = new TextEncoder().encode(`${file?.name || 'backdrop'}:${size}:${file?.type || ''}`);
    const slices = [meta];
    if (size <= sampleSize * 2) {
      slices.push(new Uint8Array(await file.arrayBuffer()));
    } else {
      slices.push(new Uint8Array(await file.slice(0, sampleSize).arrayBuffer()));
      const mid = Math.floor(size / 2 - sampleSize / 2);
      slices.push(new Uint8Array(await file.slice(mid, mid + sampleSize).arrayBuffer()));
      slices.push(new Uint8Array(await file.slice(size - sampleSize, size).arrayBuffer()));
    }
    const total = slices.reduce((acc, s) => acc + s.byteLength, 0);
    const combined = new Uint8Array(total);
    let offset = 0;
    for (const s of slices) {
      combined.set(s, offset);
      offset += s.byteLength;
    }
    const digest = await crypto.subtle.digest('SHA-256', combined);
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
  }

  async _uploadRenderBgToR2(file) {
    const MAX_BG_VIDEO_BYTES = 500 * 1024 * 1024;
    if (file.size > MAX_BG_VIDEO_BYTES) {
      throw new Error('Backdrop video exceeds 500 MB limit.');
    }

    const user = FirebaseService.getCurrentUser();
    if (!user) throw new Error('Sign in required.');
    const token = await user.getIdToken();
    const apiBase = FirebaseService._getApiBasePrefix();
    const contentHash = await this._hashBackdropBlobFingerprint(file).catch(() => '');

    if (file.size <= 8 * 1024 * 1024) {
      const data = await this._xhrUploadBlob(`${apiBase}/api/upload`, file, {
        'Authorization': `Bearer ${token}`,
        'X-Upload-Kind': 'render-bg',
        'X-File-Name': file.name || 'backdrop.bin',
        'X-File-Size': String(file.size),
        'X-Content-Hash': contentHash,
        'Content-Type': file.type || 'application/octet-stream'
      }, (pct) => this.setStatus(`Uploading backdrop "${file.name}": ${pct}%`));
      return data.url;
    }

    const initRes = await fetch(`${apiBase}/api/upload`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        action: 'multipart-init',
        fileName: file.name || 'backdrop.mp4',
        fileSize: file.size,
        contentType: file.type || 'video/mp4',
        contentHash,
        scope: 'live'
      })
    });
    const initData = await initRes.json().catch(() => ({}));
    if (!initRes.ok) throw new Error(initData.error || 'Multipart init failed');
    if (initData.deduplicated && initData.url) return initData.url;

    const CHUNK_SIZE = Number(initData.chunkSize) || (8 * 1024 * 1024);
    const parts = [];
    let partNumber = 1;
    const totalParts = Math.ceil(file.size / CHUNK_SIZE);
    try {
      for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
        const chunk = file.slice(offset, Math.min(file.size, offset + CHUNK_SIZE));
        const chunkBytes = new Uint8Array(await chunk.arrayBuffer());
        const partData = await this._xhrUploadBlob(`${apiBase}/api/upload`, chunkBytes, {
          'Authorization': `Bearer ${token}`,
          'X-Upload-Kind': 'render-bg-part',
          'X-R2-Key': encodeURIComponent(initData.key),
          'X-Upload-Id': initData.uploadId,
          'X-Part-Number': String(partNumber),
          'X-File-Size': String(chunkBytes.byteLength),
          'Content-Type': 'application/octet-stream'
        }, (pct) => {
          const overall = Math.round(((partNumber - 1 + pct / 100) / totalParts) * 100);
          this.setStatus(`Uploading backdrop "${file.name}": ${overall}%`);
        });
        parts.push({ partNumber, etag: partData.etag });
        partNumber++;
      }

      const doneRes = await fetch(`${apiBase}/api/upload`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          action: 'multipart-complete',
          uploadId: initData.uploadId,
          key: initData.key,
          fileSize: file.size,
          contentType: file.type || 'video/mp4',
          parts
        })
      });
      const doneData = await doneRes.json().catch(() => ({}));
      if (!doneRes.ok) throw new Error(doneData.error || 'Multipart complete failed');
      return doneData.url;
    } catch (err) {
      fetch(`${apiBase}/api/upload`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          action: 'multipart-abort',
          uploadId: initData.uploadId,
          key: initData.key
        })
      }).catch(() => {});
      throw err;
    }
  }

  _xhrUploadBlob(url, body, headers = {}, onProgress = null, retries = 2) {
    const attempt = (left) => new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      Object.entries(headers).forEach(([k, v]) => xhr.setRequestHeader(k, v));
      if (xhr.upload && onProgress) {
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable) onProgress(Math.round((ev.loaded / ev.total) * 100));
        };
      }
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText || '{}'); } catch {}
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(data);
        } else if (left > 0 && xhr.status >= 500) {
          attempt(left - 1).then(resolve, reject);
        } else {
          reject(new Error(data.error || `Upload failed (${xhr.status})`));
        }
      };
      xhr.onerror = () => {
        if (left > 0) attempt(left - 1).then(resolve, reject);
        else reject(new Error('Network error during R2 upload'));
      };
      xhr.send(body);
    });
    return attempt(retries);
  }

  async _refreshPreviewAssets() {
    if (!this.track) return;
    if (!this.videoPreviewElmLogo) {
      this.videoPreviewElmLogo = await this._loadImageSafe('brand/elm-icon.png').catch(() => null);
    }
    if (this.videoPreviewLoadedTrackId !== this.track.id) {
      this.videoPreviewLoadedTrackId = this.track.id;
      this.videoPreviewCoverImg = await this._loadImageSafe(this.track.cover || DEFAULT_VIDEO_COVER).catch(() => null);
    }
    const bgSrc = this.videoBgCustom?.previewUrl || this.videoBgCustom?.r2Url || this.track.cover || DEFAULT_VIDEO_COVER;
    const bgKey = `${this.videoBgPreset}:${bgSrc}`;
    if (this.videoPreviewBgKey !== bgKey) {
      this.videoPreviewBgKey = bgKey;
      if (this.videoBgCustom?.type === 'video') {
        this.videoPreviewBgImg = null;
        // FIX: Properly load video metadata before rendering
        this.videoPreviewBgVideo = await this._loadVideoSafe(bgSrc).catch(() => null);
      } else {
        this.videoPreviewBgVideo = null;
        this.videoPreviewBgImg = this.videoBgPreset === 'auto' || this.videoBgCustom
          ? await this._loadImageSafe(bgSrc).catch(() => this.videoPreviewCoverImg)
          : null;
      }
    }
  }

  _loadVideoSafe(src) {
    return new Promise((resolve, reject) => {
      const vid = document.createElement('video');
      vid.crossOrigin = 'anonymous';
      vid.muted = true;
      vid.loop = true;
      vid.playsInline = true;
      
      // Wait for metadata to load so videoWidth/videoHeight are set
      vid.addEventListener('loadedmetadata', () => {
        // Auto-play muted video so it's ready for canvas rendering
        vid.play().catch(() => {
          // Silently ignore autoplay failures
        });
        resolve(vid);
      });
      
      vid.addEventListener('error', () => {
        reject(new Error('Video load failed'));
      });
      
      vid.src = src;
      
      // Timeout after 10 seconds
      setTimeout(() => reject(new Error('Video load timeout')), 10000);
    });
  }

  _loadImageSafe(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Image load failed'));
      img.src = src;
    });
  }

  _buildSceneConfig() {
    const bounds = this.getClipBounds();
    const formatVal = this.format?.value === '16x9' ? '16x9' : '9x16';
    const isVert = formatVal === '9x16';
    const audioFx = {
      ...this.audioFxOptions,
      preset: AUDIO_FX_PRESETS[this.audioFxPreset] ? this.audioFxPreset : 'original'
    };
    return {
      format: formatVal,
      width: isVert ? 1080 : 1920,
      height: isVert ? 1920 : 1080,
      fps: Number(this.fps?.value || 60),
      theme: this.theme?.value || 'theme-apple-kinetic',
      rangeMode: this.rangeMode?.value || 'full',
      rangeValid: bounds.rangeValid !== false && bounds.endSec > bounds.audioStartSec,
      startSec: bounds.audioStartSec,
      audioStartSec: bounds.audioStartSec,
      lyricStartSec: bounds.lyricStartSec,
      endSec: bounds.endSec,
      preRollSec: bounds.preRollSec || 0,
      outputDurationSec: bounds.outputDurationSec,
      playbackSpeed: audioFx.speedRate || 1,
      onlyClipLyrics: this.onlyClipLyrics ? this.onlyClipLyrics.checked : true,
      clipIntroFx: bounds.introMode,
      audioFx,
      stemMix: this.stemMix,
      renderOptions: {
        hookText: this.hookText?.value || '',
        showWatermark: this.showWatermark ? this.showWatermark.checked : true,
        endCard: this.endCard ? this.endCard.checked : true,
        showAlbumPill: this.showAlbumPill ? this.showAlbumPill.checked : true,
        fontStyle: this.fontStyle?.value || 'poster-black',
        lyricSize: this.lyricSize?.value || 'auto',
        showLyrics: this.showLyrics ? this.showLyrics.checked : true,
        preRollStar: this.preRollStar ? this.preRollStar.checked : true,
        twoToneLyrics: this.twoToneLyrics ? this.twoToneLyrics.checked : true,
        lineSweep: this.lineSweep ? this.lineSweep.checked : true,
        highContrastLyrics: this.highContrast ? this.highContrast.checked : true,
        textPosition: this.textPosition?.value || 'auto',
        scrimLevel: this.scrimLevel?.value || 'balanced',
        progressBarMode: this.progressBar?.value || 'auto',
        kenBurns: this.kenBurns ? this.kenBurns.checked : true,
        audioReactive: this.audioReactive ? this.audioReactive.checked : true,
        spectrumRing: this.spectrumRing ? this.spectrumRing.checked : true,
        classicBroadcast: this.classicBroadcast ? this.classicBroadcast.checked : true,
        particlesEnabled: this.particles ? this.particles.checked : true,
        filmGrain: this.filmGrain ? this.filmGrain.checked : true,
        normalizeAudio: this.normalizeAudio ? this.normalizeAudio.checked : true,
        smoothFades: this.smoothFades ? this.smoothFades.checked : true,
        bgPreset: this.videoBgCustom?.r2Url || this.videoBgCustom?.previewUrl ? 'custom' : (this.videoBgPreset || 'auto')
      }
    };
  }

  renderPreviewFrame() {
    if (!this.previewCanvas || !this.track) return;
    const cfg = this._buildSceneConfig();
    const bounds = this.getClipBounds();
    const t = Math.max(bounds.audioStartSec, Math.min(bounds.endSec, this.videoPreviewSourceTime || bounds.audioStartSec));
    const ratio = (t - bounds.audioStartSec) / Math.max(0.5, bounds.endSec - bounds.audioStartSec);
    if (this.previewScrubber) this.previewScrubber.value = String(Math.round(ratio * 1000));
    if (this.previewTimeLabel) this.previewTimeLabel.textContent = this.formatTime(t);

    try {
      const bgMedia = this.videoPreviewBgVideo || this.videoPreviewBgImg;
      const sceneKey = JSON.stringify({
        id: this.track.id,
        format: cfg.format,
        theme: cfg.theme,
        startSec: cfg.startSec,
        lyricStartSec: cfg.lyricStartSec,
        endSec: cfg.endSec,
        playbackSpeed: cfg.playbackSpeed,
        onlyClipLyrics: cfg.onlyClipLyrics,
        bgKey: this.videoPreviewBgKey,
        hasCover: Boolean(this.videoPreviewCoverImg),
        hasBg: Boolean(bgMedia),
        renderOptions: cfg.renderOptions
      });

      if (!this._previewSceneCache || this._previewSceneKey !== sceneKey) {
        this._previewSceneKey = sceneKey;
        this._previewSceneCache = createVideoScene({
          createCanvas: (w, h) => {
            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            return c;
          },
          targetCanvas: this.previewCanvas,
          track: this.track,
          coverImg: this.videoPreviewCoverImg,
          bgMedia,
          elmIconImg: this.videoPreviewElmLogo,
          format: cfg.format,
          theme: cfg.theme,
          startSec: cfg.startSec,
          lyricStartSec: cfg.lyricStartSec,
          endSec: cfg.endSec,
          outputDurationSec: cfg.outputDurationSec,
          playbackSpeed: cfg.playbackSpeed,
          onlyClipLyrics: cfg.onlyClipLyrics,
          renderOptions: cfg.renderOptions
        });
      }

      const elapsedOutSec = (t - bounds.audioStartSec) / Math.max(0.25, cfg.playbackSpeed);
      this._previewSceneCache.renderFrame(t, 16, this.videoPreviewPlaying, null, elapsedOutSec);
    } catch (err) {
      this._previewSceneCache = null;
      console.warn('[AdminVideoStudio] Preview render fallback:', err);
    }
  }

  togglePreviewPlayback() {
    if (this.videoPreviewPlaying) {
      this.stopPreviewLoop(true);
    } else {
      this.startPreviewLoop();
    }
  }

  startPreviewLoop() {
    if (!this.track) return;
    this.videoPreviewPlaying = true;
    if (this.btnPlayPreview) this.btnPlayPreview.textContent = 'Pause';
    this.videoPreviewLastTick = performance.now();
    if (this.videoPreviewBgVideo) {
      this.videoPreviewBgVideo.play().catch(() => {});
    }
    if (this.videoPreviewAudioOn && this.track.audio) {
      this.audioPreview?.playFromSourceTime?.(
        this.videoPreviewSourceTime || this.getClipBounds().audioStartSec,
        this.audioFxOptions,
        this.getClipBounds(),
        this.stemMix
      );
    }

    const tick = (now) => {
      if (!this.videoPreviewPlaying) return;
      const dtMs = Math.min(100, now - this.videoPreviewLastTick);
      this.videoPreviewLastTick = now;
      const bounds = this.getClipBounds();
      const speed = this.audioFxOptions.speedRate || 1;
      this.videoPreviewSourceTime += (dtMs / 1000) * speed;
      if (this.videoPreviewSourceTime > bounds.endSec) {
        this.videoPreviewSourceTime = bounds.audioStartSec;
        if (this.videoPreviewAudioOn) {
          this.audioPreview?.seekToSourceTime?.(bounds.audioStartSec);
        }
      }
      this.renderPreviewFrame();
      this.videoPreviewAnimId = requestAnimationFrame(tick);
    };
    this.videoPreviewAnimId = requestAnimationFrame(tick);
  }

  stopPreviewLoop(pauseAudio = true) {
    this.videoPreviewPlaying = false;
    if (this.btnPlayPreview) this.btnPlayPreview.textContent = 'Play Preview';
    if (this.videoPreviewAnimId) {
      cancelAnimationFrame(this.videoPreviewAnimId);
      this.videoPreviewAnimId = null;
    }
    if (this.videoPreviewBgVideo) {
      try { this.videoPreviewBgVideo.pause(); } catch {}
    }
    if (pauseAudio) this.audioPreview?.pause?.();
  }

  async togglePreviewAudio() {
    this.videoPreviewAudioOn = !this.videoPreviewAudioOn;
    if (this.btnAuditionAudio) {
      this.btnAuditionAudio.textContent = this.videoPreviewAudioOn ? 'Sound: On' : 'Sound: Off';
      this.btnAuditionAudio.classList.toggle('active', this.videoPreviewAudioOn);
    }
    if (!this.videoPreviewAudioOn) {
      this.audioPreview?.pause?.();
      return;
    }
    if (this.track?.audio) {
      await this.audioPreview?.loadSource?.(this.track.audio).catch(() => {});
      if (this.videoPreviewPlaying) {
        this.audioPreview?.playFromSourceTime?.(
          this.videoPreviewSourceTime || this.getClipBounds().audioStartSec,
          this.audioFxOptions,
          this.getClipBounds(),
          this.stemMix
        );
      }
    }
  }

  togglePreviewFullscreen() {
    const el = this.previewSection || this.previewStage;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else if (el.classList.contains('is-lightbox-fullscreen')) {
      el.classList.remove('is-lightbox-fullscreen');
    } else if (el.requestFullscreen) {
      el.requestFullscreen().catch(() => {
        el.classList.add('is-lightbox-fullscreen');
      });
    } else {
      el.classList.add('is-lightbox-fullscreen');
    }
  }

  async _probeGpuSupport() {
    if (!this.gpuBadge) return;
    try {
      const cap = await probeLocalGpuRenderCapabilities({ width: 1080, height: 1920, fps: 60 });
      this.localGpuCapability = cap;
      this.gpuBadge.style.display = 'inline-block';
      if (cap.supported) {
        const label = cap.gpuLabel || detectDeviceGpuLabel() || 'WebCodecs GPU';
        this.gpuBadge.textContent = `GPU Ready: ${label}`;
        this.gpuBadge.style.color = '#6ee7b7';
      } else {
        this.gpuBadge.textContent = 'GPU unavailable — Cloud Render active';
        this.gpuBadge.style.color = '#fca5a5';
      }
    } catch {
      this.gpuBadge.style.display = 'none';
    }
  }

  updateEstimate() {
    if (!this.estimateText) return;
    const bounds = this.getClipBounds();
    const dur = Math.max(1, bounds.outputDurationSec || 30);
    const fmt = this.format?.value === 'both' ? 2 : 1;
    const cloudLow = Math.round((20 + dur * 0.65) * fmt);
    const cloudHigh = Math.round((45 + dur * 1.1) * fmt);
    const gpuSec = Math.max(4, Math.round((dur * 0.25) * fmt));
    this.estimateText.textContent = `Device GPU ~${gpuSec}s · Cloud FFmpeg ~${cloudLow}–${cloudHigh}s (${this.formatTime(dur)})`;
  }

  async startLocalGpuRender() {
    if (!this.track) {
      this.onToast('Select a Mezmur first.');
      return;
    }
    if (this.localRenderRunning) return;

    const cfg = this._buildSceneConfig();
    if (!cfg.rangeValid) {
      this.onToast('End time must be greater than Start time.');
      this.setStatus('Invalid clip range: End time must be greater than Start time.');
      return;
    }
    const targets = this.format?.value === 'both' ? ['9x16', '16x9'] : [cfg.format];
    let cachedStems = null;
    if (this.stemMix.stemMode !== 'full') {
      try {
        cachedStems = await this._ensureCloudStems({ force: false });
      } catch (err) {
        await AppDialog.alert({ title: 'Stem Separation Error', message: err.message });
        return;
      }
    }

    this.localRenderRunning = true;
    this.localRenderAbort = new AbortController();
    if (this.btnStartLocalRender) this.btnStartLocalRender.disabled = true;
    if (this.btnCancelLocalRender) this.btnCancelLocalRender.style.display = 'inline-flex';
    this.stopPreviewLoop(true);

    const gpuJobId = `gpu_${this.track.id}_${Date.now()}`;
    const trackTitle = this.track.title || 'Mezmur';
    const hasStemStep = this.stemMix.stemMode !== 'full';
    const buildGpuSteps = (phase = 'probing') => ([
      { label: 'AI Stems', status: !hasStemStep ? 'skipped' : (phase === 'probing' ? 'done' : 'done') },
      { label: 'Audio FX', status: phase === 'audio' ? 'running' : (['encode', 'mux', 'done'].includes(phase) ? 'done' : 'pending') },
      { label: 'GPU Frames', status: phase === 'encode' || phase === 'rendering' ? 'running' : (['mux', 'done'].includes(phase) ? 'done' : 'pending') },
      { label: 'Mux MP4', status: phase === 'mux' ? 'running' : (phase === 'done' ? 'done' : 'pending') }
    ]);
    this.onJobUpdate({
      id: gpuJobId,
      category: 'Video (GPU)',
      title: `GPU Render · ${trackTitle}`,
      status: 'running',
      progress: 2,
      detail: 'Initializing WebCodecs GPU pipeline...',
      steps: buildGpuSteps('probing'),
      onCancel: () => this.cancelLocalGpuRender()
    });

    try {
      for (let i = 0; i < targets.length; i++) {
        const fmt = targets[i];
        const isVert = fmt === '9x16';
        const runCfg = {
          ...cfg,
          format: fmt,
          width: isVert ? 1080 : 1920,
          height: isVert ? 1920 : 1080
        };
        const result = await renderVideoLocallyGpu({
          track: this.track,
          coverUrl: this.track.cover || DEFAULT_VIDEO_COVER,
          elmIconUrl: 'brand/elm-icon.svg',
          bgMedia: this.videoPreviewBgVideo || this.videoPreviewBgImg,
          config: runCfg,
          cachedStems: null,
          resolution: this.localResolution?.value || '1080p',
          previewCanvas: this.previewCanvas,
          abortSignal: this.localRenderAbort.signal,
          onProgress: (p) => {
            const pct = typeof p?.pct === 'number'
              ? Math.round(p.pct)
              : (p?.totalFrames ? Math.round(((p.frame || 0) / p.totalFrames) * 100) : Math.round((p?.progress || 0) * 100));
            const overallPct = Math.round(((i + pct / 100) / targets.length) * 100);
            const msg = `Rendering ${fmt} (${i + 1}/${targets.length}): ${pct}%${p?.message ? ` — ${p.message}` : ''}`;
            this.setStatus(msg);
            this.onJobUpdate({
              id: gpuJobId,
              category: 'Video (GPU)',
              title: `GPU Render · ${trackTitle}`,
              status: 'running',
              progress: overallPct,
              detail: msg,
              steps: buildGpuSteps(p?.phase || 'encode'),
              onCancel: () => this.cancelLocalGpuRender()
            });
          }
        });
        this._previewSceneCache = null;
        const objUrl = URL.createObjectURL(result.blob);
        this.localRenderOutputs.unshift({
          url: objUrl,
          fileName: result.fileName || `${this.track.title || 'mezmur'}-${fmt}.mp4`,
          format: fmt,
          sizeBytes: result.sizeBytes || result.blob.size,
          elapsedSec: result.elapsedSec || 0
        });
        this._renderLocalOutputs();
      }
      this.setStatus('Device GPU render complete! Download below.');
      this.onToast('GPU MP4 ready to download!');
      const latestOut = this.localRenderOutputs[0];
      this.onJobUpdate({
        id: gpuJobId,
        category: 'Video (GPU)',
        title: `GPU Render · ${trackTitle}`,
        status: 'completed',
        progress: 100,
        detail: `${targets.join(' + ')} MP4 ready`,
        steps: buildGpuSteps('done'),
        actionLabel: 'Download MP4',
        actionUrl: latestOut?.url || '',
        actionDownload: latestOut?.fileName || 'mezmur.mp4'
      });
    } catch (err) {
      if (err?.name === 'AbortError') {
        this.setStatus('GPU render cancelled.');
        this.onJobUpdate({
          id: gpuJobId,
          category: 'Video (GPU)',
          title: `GPU Render · ${trackTitle}`,
          status: 'failed',
          progress: 0,
          detail: 'Cancelled by admin',
          steps: [{ label: 'Cancelled', status: 'failed' }]
        });
      } else {
        this.setStatus(`GPU render error: ${err.message}`);
        this.onJobUpdate({
          id: gpuJobId,
          category: 'Video (GPU)',
          title: `GPU Render · ${trackTitle}`,
          status: 'failed',
          progress: 0,
          detail: err.message,
          steps: [{ label: 'GPU Render Failed', status: 'failed', note: err.message }]
        });
      }
    } finally {
      this.localRenderRunning = false;
      this.localRenderAbort = null;
      if (this.btnStartLocalRender) this.btnStartLocalRender.disabled = false;
      if (this.btnCancelLocalRender) this.btnCancelLocalRender.style.display = 'none';
    }
  }

  cancelLocalGpuRender() {
    this.localRenderAbort?.abort();
  }

  _renderLocalOutputs() {
    if (!this.localReadyList) return;
    if (!this.localRenderOutputs.length) {
      this.localReadyList.style.display = 'none';
      this.localReadyList.innerHTML = '';
      return;
    }
    this.localReadyList.style.display = 'flex';
    this.localReadyList.innerHTML = this.localRenderOutputs.map((out, idx) => `
      <div class="render-job-row">
        <div class="render-job-meta">
          <div class="render-job-title">${escapeHtml(out.fileName)}</div>
          <div class="render-job-sub">Local GPU • ${escapeHtml(out.format)} • ${(out.sizeBytes / (1024 * 1024)).toFixed(2)} MB • ${Number(out.elapsedSec || 0).toFixed(1)}s</div>
        </div>
        <div class="render-job-actions">
          <span class="render-status-pill completed">GPU Ready</span>
          <button type="button" class="btn-primary" data-local-dl-idx="${idx}" style="font-size:0.76rem; padding:0.32rem 0.72rem;">Download MP4</button>
        </div>
      </div>
    `).join('');
  }

  async startCloudRenderJob() {
    if (!this.track) {
      this.onToast('Select a Mezmur first.');
      return;
    }
    const user = FirebaseService.getCurrentUser();
    if (!user) return;
    const token = await user.getIdToken();
    const cfg = this._buildSceneConfig();
    if (!cfg.rangeValid) {
      this.onToast('End time must be greater than Start time.');
      this.setStatus('Invalid clip range: End time must be greater than Start time.');
      return;
    }
    if (this.videoBgCustom?.file && !this.videoBgCustom.r2Url) {
      this.setStatus('Uploading backdrop before cloud render...');
      this.videoBgCustom.r2Url = await this._uploadRenderBgToR2(this.videoBgCustom.file);
    }

    if (this.btnStartCloudRender) this.btnStartCloudRender.disabled = true;
    this.setStatus('Dispatching GitHub Actions Cloud Render...');

    try {
      const res = await fetch(`${FirebaseService._getApiBasePrefix()}/api/render`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          trackId: this.track.id || '',
          title: this.track.title || 'Untitled Mezmur',
          artist: this.track.artist || '',
          artistEn: this.track.artistEn || '',
          album: this.track.album || '',
          year: this.track.year || '',
          audioUrl: this.track.audio || this.track.audioUrl || '',
          coverUrl: this.track.cover || DEFAULT_VIDEO_COVER,
          lrc: this.track.lyrics || '',
          duration: Number(this.track.duration) || this.estimateDurationFromTrack(this.track) || 180,
          format: this.format?.value || '9x16',
          fps: cfg.fps,
          theme: cfg.theme,
          startSec: cfg.startSec,
          lyricStartSec: cfg.rangeMode === 'clip' ? cfg.lyricStartSec : null,
          endSec: cfg.endSec,
          clipIntroFx: cfg.clipIntroFx,
          onlyClipLyrics: cfg.onlyClipLyrics,
          audioFx: cfg.audioFx,
          stemMix: cfg.stemMix,
          bgMedia: {
            bgMediaUrl: this.videoBgCustom?.r2Url || '',
            bgMediaType: this.videoBgCustom?.type || 'none'
          },
          renderOptions: cfg.renderOptions
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Dispatch failed (${res.status})`);
      this.setStatus('Cloud render queued on GitHub Actions! Polling for completion...');
      this.onToast('Cloud render started.');
      await this.loadCloudRenderJobs({ silent: true });
      this._startPollTimer();
    } catch (err) {
      this.setStatus(`Cloud dispatch failed: ${err.message}`);
    } finally {
      if (this.btnStartCloudRender) this.btnStartCloudRender.disabled = false;
    }
  }

  async loadCloudRenderJobs({ silent = false } = {}) {
    const user = FirebaseService.getCurrentUser();
    if (!user || this.renderPollingInFlight) return;
    this.renderPollingInFlight = true;
    try {
      const token = await user.getIdToken();
      const res = await fetch(`${FirebaseService._getApiBasePrefix()}/api/render?action=status`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (!silent) this.setStatus(data.error || `Failed to load renders (${res.status})`);
        return;
      }

      const runs = Array.isArray(data.runs) ? data.runs : [];
      const r2Files = Array.isArray(data.r2Files) ? data.r2Files : (Array.isArray(data.r2Objects) ? data.r2Objects : []);
      const activeRuns = runs.filter((r) => r.status !== 'completed');
      runs.slice(0, 6).forEach((r) => {
        const pct = r.status === 'completed' ? 100 : Math.max(0, Math.min(99, Math.round(Number(r.liveProgress?.pct ?? 10))));
        const isDone = r.status === 'completed';
        const isOk = r.conclusion === 'success';
        this.onJobUpdate({
          id: `cloud_run_${r.id}`,
          category: 'Cloud Video',
          title: `Cloud Render · ${r.trackTitle || r.display_title || r.name || 'Mezmur'}`,
          status: isDone ? (isOk ? 'completed' : 'failed') : 'running',
          progress: pct,
          detail: r.liveProgress?.stage || r.currentStep || r.conclusion || r.status || 'queued',
          steps: [
            { label: 'Dispatch GitHub', status: 'done' },
            { label: 'FFmpeg Render', status: isDone ? (isOk ? 'done' : 'failed') : 'running', note: !isDone && pct > 0 ? `${pct}%` : '' },
            { label: 'Upload R2', status: isDone ? (isOk ? 'done' : 'pending') : 'pending' }
          ],
          actionLabel: r.htmlUrl ? 'GitHub Logs' : '',
          actionUrl: r.htmlUrl || ''
        });
      });

      if (this.ongoingSection && this.ongoingList) {
        this.ongoingSection.style.display = activeRuns.length ? 'flex' : 'none';
        this.ongoingList.innerHTML = activeRuns.map((r) => {
          const pct = Math.max(0, Math.min(100, Math.round(Number(r.liveProgress?.pct ?? 0))));
          const stageLabel = r.liveProgress?.stage || r.currentStep || r.status || 'queued';
          const title = r.trackTitle || r.display_title || r.name || 'Cloud Render';
          const created = r.createdAt || r.created_at;
          const timeText = created ? new Date(created).toLocaleTimeString() : 'just now';
          const ghUrl = r.htmlUrl || r.html_url || '';
          return `
            <div class="render-job-row" data-live-pct="${pct}">
              <div class="render-job-meta">
                <div class="render-job-title">${escapeHtml(title)}${r.format ? ` (${escapeHtml(r.format)})` : ''}</div>
                <div class="render-job-sub">Started ${escapeHtml(timeText)} • ${escapeHtml(stageLabel)}${pct > 0 ? ` (${pct}%)` : ''}</div>
              </div>
              <div class="render-job-actions">
                <span class="render-status-pill ${r.status === 'in_progress' ? 'running' : 'queued'}">${escapeHtml(r.status)}</span>
                ${ghUrl ? `<a href="${escapeHtml(ghUrl)}" target="_blank" rel="noopener" class="btn-pill" style="font-size:0.74rem; padding:0.28rem 0.65rem;">Logs</a>` : ''}
              </div>
            </div>
          `;
        }).join('');
      }

      if (this.readyList) {
        if (!r2Files.length) {
          this.readyList.innerHTML = '<div style="font-size:0.8rem; color:var(--color-text-dim); padding:0.35rem 0;">No cloud MP4 exports found in R2 renders/ yet.</div>';
        } else {
          this.readyList.innerHTML = r2Files.map((obj) => `
            <div class="render-job-row">
              <div class="render-job-meta">
                <div class="render-job-title">${escapeHtml(obj.name || obj.fileName || obj.key)}</div>
                <div class="render-job-sub">${(Number(obj.size || 0) / (1024 * 1024)).toFixed(2)} MB • ${obj.uploaded ? new Date(obj.uploaded).toLocaleString() : ''}</div>
              </div>
              <div class="render-job-actions">
                <span class="render-status-pill completed">MP4</span>
                ${obj.url ? `<a href="${escapeHtml(obj.url)}" download class="btn-primary" style="font-size:0.74rem; padding:0.28rem 0.7rem; text-decoration:none;">Download</a>` : ''}
                <button type="button" class="btn-pill btn-danger-pill" data-delete-render-key="${escapeHtml(obj.key)}" style="font-size:0.74rem; padding:0.28rem 0.62rem;">Delete</button>
              </div>
            </div>
          `).join('');
        }
      }

      if (this.historySummary && this.historyList) {
        const archives = runs.filter((r) => r.status === 'completed');
        this.historySummary.textContent = `Workflow Runs & ZIP Archives (${archives.length})`;
        this.historyList.innerHTML = archives.slice(0, 12).map((r) => {
          const title = r.trackTitle || r.display_title || r.name || 'Render Run';
          const created = r.createdAt || r.created_at;
          const timeText = created ? new Date(created).toLocaleString() : '';
          const firstArt = Array.isArray(r.artifacts) && r.artifacts.length > 0 ? r.artifacts[0] : (r.artifact || null);
          return `
            <div class="render-job-row">
              <div class="render-job-meta">
                <div class="render-job-title">${escapeHtml(title)}${r.format ? ` (${escapeHtml(r.format)})` : ''}</div>
                <div class="render-job-sub">${escapeHtml(timeText)} • ${escapeHtml(r.conclusion || r.status)}</div>
              </div>
              <div class="render-job-actions">
                <span class="render-status-pill ${r.conclusion === 'success' ? 'completed' : 'failed'}">${escapeHtml(r.conclusion || 'done')}</span>
                ${firstArt?.id ? `<button type="button" class="btn-pill" data-download-artifact-url="${escapeHtml(String(firstArt.id))}" data-download-name="render-${escapeHtml(String(r.id))}.zip" style="font-size:0.74rem; padding:0.28rem 0.65rem;">ZIP</button>` : ''}
              </div>
            </div>
          `;
        }).join('');
      }

      if (activeRuns.length > 0) {
        this._startPollTimer();
      } else if (this.renderPollTimer) {
        clearInterval(this.renderPollTimer);
        this.renderPollTimer = null;
      }
    } finally {
      this.renderPollingInFlight = false;
    }
  }

  _startPollTimer() {
    if (this.renderPollTimer) return;
    this.renderPollTimer = setInterval(() => {
      this.loadCloudRenderJobs({ silent: true });
    }, 10000);
  }

  async _deleteCloudRenderObject(key) {
    if (!key) return;
    const confirmed = await AppDialog.confirm({
      title: 'Delete Rendered Video?',
      message: `Remove "${key}" from Cloudflare R2 permanently?`,
      confirmText: 'Delete',
      danger: true
    });
    if (!confirmed) return;
    const user = FirebaseService.getCurrentUser();
    if (!user) return;
    const token = await user.getIdToken();
    const res = await fetch(`${FirebaseService._getApiBasePrefix()}/api/render?key=${encodeURIComponent(key)}`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) {
      this.onToast('Failed to delete R2 render');
      return;
    }
    this.onToast('Deleted R2 render');
    this.loadCloudRenderJobs({ silent: true });
  }

  async _downloadCloudArtifact(artifactId, fileName) {
    const user = FirebaseService.getCurrentUser();
    if (!user || !artifactId) return;
    const token = await user.getIdToken();
    const res = await fetch(`${FirebaseService._getApiBasePrefix()}/api/render?action=download&artifactId=${encodeURIComponent(artifactId)}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) {
      this.onToast('Artifact expired or unavailable.');
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  copyShareCaption() {
    if (!this.track) return;
    const caption = [
      `${this.track.title || 'Mezmur'} — ${this.track.artist || 'Ethio Lyrics Media'}`,
      this.track.titleEn && this.track.titleEn !== this.track.title ? `(${this.track.titleEn})` : '',
      '',
      'Listen with synced Amharic & Ge\'ez lyrics on Ethio Lyrics Media:',
      'https://ethio-lyrics-player.pages.dev',
      '#Mezmur #EthiopianOrthodox #EthioLyricsMedia'
    ].filter(Boolean).join('\n');
    navigator.clipboard?.writeText(caption).then(() => {
      this.onToast('Caption copied to clipboard!');
    }).catch(() => {
      AppDialog.prompt({ title: 'Copy Caption', message: 'Copy caption text:', defaultValue: caption, readOnly: true });
    });
  }

  setStatus(text) {
    if (this.statusMsg) this.statusMsg.textContent = text;
  }

  savePreferences() {
    try {
      const prefs = {
        format: this.format?.value,
        rangeMode: this.rangeMode?.value,
        fps: this.fps?.value,
        theme: this.theme?.value,
        clipIntroFx: this.clipIntroFx?.value,
        fontStyle: this.fontStyle?.value,
        lyricSize: this.lyricSize?.value,
        textPosition: this.textPosition?.value,
        scrimLevel: this.scrimLevel?.value,
        progressBar: this.progressBar?.value,
        localResolution: this.localResolution?.value,
        onlyClipLyrics: !!this.onlyClipLyrics?.checked,
        showWatermark: !!this.showWatermark?.checked,
        endCard: !!this.endCard?.checked,
        showAlbumPill: !!this.showAlbumPill?.checked,
        showLyrics: !!this.showLyrics?.checked,
        preRollStar: !!this.preRollStar?.checked,
        twoToneLyrics: !!this.twoToneLyrics?.checked,
        lineSweep: !!this.lineSweep?.checked,
        highContrast: !!this.highContrast?.checked,
        kenBurns: !!this.kenBurns?.checked,
        audioReactive: !!this.audioReactive?.checked,
        spectrumRing: !!this.spectrumRing?.checked,
        classicBroadcast: !!this.classicBroadcast?.checked,
        particles: !!this.particles?.checked,
        filmGrain: !!this.filmGrain?.checked,
        audioFxPreset: this.audioFxPreset,
        stemMode: this.stemMix.stemMode
      };
      localStorage.setItem(RENDER_PREFS_KEY, JSON.stringify(prefs));
    } catch {}
  }

  loadPreferences() {
    try {
      const raw = localStorage.getItem(RENDER_PREFS_KEY);
      if (!raw) return;
      const p = JSON.parse(raw);
      if (p.format && this.format) this.format.value = p.format;
      if (p.rangeMode && this.rangeMode) this.rangeMode.value = p.rangeMode;
      if (p.fps && this.fps) this.fps.value = p.fps;
      if (p.theme && this.theme) this.theme.value = p.theme;
      if (p.clipIntroFx && this.clipIntroFx) this.clipIntroFx.value = p.clipIntroFx;
      if (p.fontStyle && this.fontStyle) this.fontStyle.value = p.fontStyle;
      if (p.lyricSize && this.lyricSize) this.lyricSize.value = p.lyricSize;
      if (p.textPosition && this.textPosition) this.textPosition.value = p.textPosition;
      if (p.scrimLevel && this.scrimLevel) this.scrimLevel.value = p.scrimLevel;
      if (p.progressBar && this.progressBar) this.progressBar.value = p.progressBar;
      if (p.localResolution && this.localResolution) this.localResolution.value = p.localResolution;
      if (typeof p.onlyClipLyrics === 'boolean' && this.onlyClipLyrics) this.onlyClipLyrics.checked = p.onlyClipLyrics;
      if (typeof p.showWatermark === 'boolean' && this.showWatermark) this.showWatermark.checked = p.showWatermark;
      if (typeof p.endCard === 'boolean' && this.endCard) this.endCard.checked = p.endCard;
      if (typeof p.showAlbumPill === 'boolean' && this.showAlbumPill) this.showAlbumPill.checked = p.showAlbumPill;
      if (typeof p.showLyrics === 'boolean' && this.showLyrics) this.showLyrics.checked = p.showLyrics;
      if (typeof p.preRollStar === 'boolean' && this.preRollStar) this.preRollStar.checked = p.preRollStar;
      if (typeof p.twoToneLyrics === 'boolean' && this.twoToneLyrics) this.twoToneLyrics.checked = p.twoToneLyrics;
      if (typeof p.lineSweep === 'boolean' && this.lineSweep) this.lineSweep.checked = p.lineSweep;
      if (typeof p.highContrast === 'boolean' && this.highContrast) this.highContrast.checked = p.highContrast;
      if (typeof p.kenBurns === 'boolean' && this.kenBurns) this.kenBurns.checked = p.kenBurns;
      if (typeof p.audioReactive === 'boolean' && this.audioReactive) this.audioReactive.checked = p.audioReactive;
      if (typeof p.spectrumRing === 'boolean' && this.spectrumRing) this.spectrumRing.checked = p.spectrumRing;
      if (typeof p.classicBroadcast === 'boolean' && this.classicBroadcast) this.classicBroadcast.checked = p.classicBroadcast;
      if (typeof p.particles === 'boolean' && this.particles) this.particles.checked = p.particles;
      if (typeof p.filmGrain === 'boolean' && this.filmGrain) this.filmGrain.checked = p.filmGrain;
      if (p.audioFxPreset) this._applyAudioFxPreset(p.audioFxPreset);
      if (p.stemMode) this._applyStemMode(p.stemMode);
    } catch {}
  }

  resetPreferences() {
    localStorage.removeItem(RENDER_PREFS_KEY);
    if (this.format) this.format.value = '9x16';
    if (this.rangeMode) this.rangeMode.value = 'full';
    if (this.fps) this.fps.value = '60';
    if (this.theme) this.theme.value = 'theme-apple-kinetic';
    if (this.clipIntroFx) this.clipIntroFx.value = 'breath-swell';
    if (this.fontStyle) this.fontStyle.value = 'poster-black';
    if (this.lyricSize) this.lyricSize.value = 'auto';
    if (this.textPosition) this.textPosition.value = 'auto';
    if (this.scrimLevel) this.scrimLevel.value = 'balanced';
    if (this.progressBar) this.progressBar.value = 'auto';
    if (this.localResolution) this.localResolution.value = '1080p';
    [this.onlyClipLyrics, this.showWatermark, this.endCard, this.showAlbumPill,
      this.showLyrics, this.preRollStar, this.twoToneLyrics, this.lineSweep,
      this.highContrast, this.kenBurns, this.audioReactive, this.spectrumRing,
      this.classicBroadcast, this.particles, this.filmGrain,
      this.normalizeAudio, this.smoothFades
    ].forEach((cb) => { if (cb) cb.checked = true; });
    this._applyAudioFxPreset('original');
    this._applyStemMode('full');
    this._updateOptionStates();
    this.updateEstimate();
    this.renderPreviewFrame();
    this.onToast('Video Studio preferences reset.');
  }

  estimateDurationFromTrack(track) {
    if (!track) return 0;
    if (Number.isFinite(track._probedDurationSec) && track._probedDurationSec > 1) {
      return track._probedDurationSec;
    }
    const rawDur = Number(track.duration) || 0;
    const lrcDur = track.lyrics ? (LyricsParser.estimateDurationFromLrc(track.lyrics) || 0) : 0;
    // Ignore stale default 180s placeholder when timed LRC extends further
    if (rawDur > 0 && rawDur !== 180) return Math.max(rawDur, lrcDur);
    if (lrcDur > 0) return lrcDur;
    return rawDur;
  }

  parseTimeInput(val, fallback = 0) {
    const clean = String(val || '').trim();
    if (!clean) return fallback;
    if (/^\d+(\.\d+)?$/.test(clean)) return Math.max(0, Number(clean));
    const parts = clean.split(':').map((n) => Number(n));
    if (parts.some((n) => !Number.isFinite(n))) return fallback;
    if (parts.length === 2) return Math.max(0, parts[0] * 60 + parts[1]);
    if (parts.length === 3) return Math.max(0, parts[0] * 3600 + parts[1] * 60 + parts[2]);
    return fallback;
  }

  formatTimeExact(sec = 0) {
    const safe = Math.max(0, Number(sec) || 0);
    const whole = Math.floor(safe);
    const tenth = Math.round((safe - whole) * 10);
    if (tenth === 0) return this.formatTime(whole);
    if (tenth >= 10) return this.formatTime(whole + 1);
    const mins = Math.floor(whole / 60);
    const rem = whole % 60;
    return `${mins}:${rem.toString().padStart(2, '0')}.${tenth}`;
  }

  formatTime(sec = 0) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    return `${mins}:${rem.toString().padStart(2, '0')}`;
  }
}
