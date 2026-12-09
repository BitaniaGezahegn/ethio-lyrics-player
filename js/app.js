import { LyricsParser } from './lyrics-parser.js';
import { AudioPlayer } from './player.js';
import {
  ThemeManager,
  THEMES,
  LYRICS_FONT_STYLES,
  normalizeStageThemeId
} from './theme-manager.js';
import { LrcEditor } from './lrc-editor.js';
import { Storage } from './storage.js';
import { PaletteExtractor } from './palette.js';
import { AmbientParticles } from './particles.js';
import { FirebaseService, ADMIN_EMAIL, R2_PUBLIC_BASE } from './firebase-service.js';
import { LocalSyncService } from './local-sync-service.js';
import { GuestSyncEngine, HostBroadcaster, SYNC_CONFIG } from './party-sync.js';
import { RecommendationEngine } from './recommendation-engine.js';
import { CatalogSchema, DEFAULT_COVER, makeArtistId, makeAlbumId, isSingleAlbumName, isCustomCover, normalizeTags, normalizeExternalUrl } from './catalog-schema.js';
import { escapeHtml, sanitizeUrl } from './utils/sanitize.js';
import { AppDialog } from './components/app-dialog.js';
import { CustomDropdown } from './components/custom-dropdown.js';
import { TrackActionMenu } from './components/track-menu.js';
import { LyricShareCard } from './components/lyric-share-card.js';
import { AuthPromptController, SpotlightTourController } from './components/onboarding-modal.js';
import { searchCatalog } from './utils/search.js';
import { compressAudioForUpload, compressCoverImage, formatBytesCompact } from './utils/media-compressor.js';
import { parseRoute, buildPath, getRouteTitle } from './router.js';
import { createVideoScene, isFullBleedVideoTheme } from './video-canvas-renderer.js';
import { probeLocalGpuRenderCapabilities, renderVideoLocallyGpu } from './local-gpu-renderer.js';
import {
  AUDIO_FX_PRESETS,
  VideoAudioFxPreview,
  estimateOutputDurationSec,
  normalizeAudioFxOptions,
  normalizeClipIntroFx,
  resolveClipTiming
} from './utils/video-audio-fx.js';
import {
  normalizeStemMixOptions
} from './utils/audio-stem-separator.js';
import './components/elm-logo.js';

let _qrCodeModulePromise = null;
let _cameraScannerModulePromise = null;
function loadQRCodeGenerator() {
  if (!_qrCodeModulePromise) _qrCodeModulePromise = import('./qr-code.js');
  return _qrCodeModulePromise.then(m => m.QRCodeGenerator);
}
function loadCameraScanner() {
  if (!_cameraScannerModulePromise) _cameraScannerModulePromise = import('./camera-scanner.js');
  return _cameraScannerModulePromise.then(m => m.CameraScanner);
}

class LyricsApp {
  constructor() {
    this.appEl = document.getElementById('app');
    this.themeManager = new ThemeManager(this.appEl);
    this.player = new AudioPlayer();

    this.tracks = []; // Local IndexedDB tracks
    this.publicTracks = []; // Firestore / Cloudflare R2 Global Catalog
    this.currentTrack = null;
    this.parsedLyrics = [];
    this.activeLyricIndex = -1;
    this.isScrubbing = false;

    // View & Navigation State
    this.currentView = 'home'; // 'home' | 'stage'
    this.activeFilter = 'all'; // 'all' | 'suggested' | 'classic' | 'pop' | 'lrc' | 'offline'
    this.searchQuery = '';

    // Auth & Role State
    this.currentUser = null;
    this.isAdmin = false;
    this.currentLibraryTab = 'global'; // 'global' | 'artists' | 'albums' | 'playlists' | 'offline'
    this._isCatalogLoading = false;
    this._libraryViewModes = this._loadLibraryViewModes();
    this._isApplyingRoute = false;
    this._pendingDeepLinkRoute = null;
    this._isTrackFormOpen = false;
    this._splashDismissed = false;
    this._initialAuthResolved = false;
    this._onboardingEvaluated = false;
    this._preDetailsReturnUrl = '/mezmurs';
    this._editReviewCoverFile = null;
    this._editReviewCoverPreviewUrl = '';

    // Cloud Sync State
    this.favorites = Storage.getFavorites();
    this.recentlyPlayed = Storage.getRecentlyPlayed();
    this.userSyncUnsubscribe = null;
    this.isSyncing = false;
    this._cloudSyncTimer = null;
    this._lastLocalPrefChangeMs = 0;
    this._lastRemoteTheme = null;
    this._lastRemotePrefsSnapshot = null;

    // Playlists & Playback Control State
    this.playlists = Storage.getPlaylists();
    this.activePlaylist = null;
    this.queue = [];
    this.queueIndex = -1;
    this.shuffleMode = Storage.getShuffleState();
    this.repeatMode = Storage.getRepeatState(); // 'off' | 'all' | 'one'
    this.sleepTimerTargetMs = null;
    this.sleepTimerInterval = null;
    this.currentPendingPlaylistTrack = null;

    // Listen Together (Party Room & Synced Playback v2) State
    this.syncMode = 'cloud'; // 'cloud' | 'local'
    this.localSubmode = 'p2p'; // 'p2p' | 'server'
    this.pendingP2pCode = null;
    this.pendingP2pScanRole = null;
    this.localLanUrl = null;
    try {
      const urlParams = new URLSearchParams(window.location.search);
      const isNativeWebView = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
      const host = window.location.hostname || '';
      const isLanHost = host.startsWith('192.168.') || host.startsWith('10.') || host.startsWith('172.') || (host === 'localhost' && window.location.port === '3000');
      if (urlParams.get('mode') === 'local' || (!isNativeWebView && isLanHost)) {
        this.syncMode = 'local';
      }
    } catch (e) { }
    this.activeRoom = null;
    this.isRoomHost = false;
    this.roomUnsubscribe = null;
    this.roomParticipantsUnsubscribe = null;
    this.roomReactionsUnsubscribe = null;
    this.myParticipant = Storage.getParticipant(null);
    this._isApplyingRemoteSync = false;
    this._seenReactionIds = new Set();
    this.guestSync = null;
    this.hostBroadcaster = null;
    this.presenceHeartbeatTimer = null;
    this.presenceParticipants = [];
    this.audioDelaySec = Storage.getAudioDelayMs() / 1000;
    this.debugSparklineHistory = [];
    this.debugTimer = null;

    // Track Form / Upload State
    this.editingTrackId = null;
    this.selectedCoverDataUrl = null;
    this.selectedCoverFile = null;
    this.selectedAudioFile = null;
    this.uploadedR2AudioUrl = null;
    this.uploadedR2CoverUrl = null;
    this.isUploadingToR2 = false;
    this._r2UploadPromise = null;
    this._volumeTrayHideTimer = null;
    this._isDraggingVolume = false;
    this._homeDirty = true;
    this._lastHomeSignature = '';
    this._scrubberTrackWidth = 0;
    this._lyricsViewportHeight = 420;
    this._lyricPositions = [];
    this._lastTimelinePct = -1;
    this._lastBufferPct = -1;
    this.perfModeSetting = 'auto';
    this.isPerfLite = false;
    this._perfAutoInfo = { isLite: false, reason: '' };
    this.isRenderMode = false;
    this.renderParams = {};
    try {
      const rp = new URLSearchParams(window.location.search);
      if (rp.get('renderMode') === '1') {
        this.isRenderMode = true;
        this.renderParams = {
          trackId: rp.get('trackId') || '',
          theme: rp.get('theme') || 'theme-apple-kinetic',
          format: rp.get('format') || '9x16',
          fps: Math.max(15, Math.min(60, Number(rp.get('fps')) || 30))
        };
      }
    } catch (e) { }

    this.initDOMElements();

    LocalSyncService.onError = (msg) => this.showToast(msg, 3400);

    // LRC Editor - instantiated early so it is immediately accessible to settings & buttons
    this.lrcEditor = new LrcEditor(this.player, async (lrcString) => {
      if (this._lrcEditorReviewTarget) {
        this._lrcEditorReviewTarget = false;
        if (this.inputEditReviewLrc) this.inputEditReviewLrc.value = lrcString;
        if (this.editSongReviewModal) this.editSongReviewModal.classList.add('active');
        this.showToast('Synced lyrics applied to review draft ✨');
        return;
      }
      if (!this.currentTrack) return;
      this.currentTrack.lrc = lrcString;
      if (this.currentTrack.audioBlob || await Storage.hasTrack(this.currentTrack.id)) {
        await Storage.saveTrack(this.currentTrack);
      }
      this.parsedLyrics = LyricsParser.parse(lrcString);
      this.renderLyrics();
      this.player.seek(0);
      this.syncLyrics(0);
      this.player.play();
    }, (msg) => this.showToast(msg, 3200));

    this.initThemeSystem();
    this.initLyricsViewPreferences();
    this.initPerformanceMode();
    CustomDropdown.enhanceAll();
    if (!this.isRenderMode) {
      this.initOnboarding();
      FirebaseService.initAnalytics();
      this.initAuth();
    }
    this.initEvents();
    if (!this.isRenderMode) {
      this.initPullToRefresh();
      this._initRouterState();
    }
    this.initServiceWorker();
    if (!this.isRenderMode) {
      this.initLibrary();
    }
    this.initDebugOverlay();
    if (this.isRenderMode) {
      this.initRenderMode();
    }
  }

  initServiceWorker() {
    this.appVersion = 'v1.1.0';
    this.cacheVersion = 'v101';
    if (this.isRenderMode) {
      this.dismissSplashScreen();
      return;
    }
    // Safety fallback so splash never blocks offline or slow networks
    setTimeout(() => this.dismissSplashScreen(), 3500);
    const isNativeWebView = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
    if ('serviceWorker' in navigator && !isNativeWebView) {
      const hadController = Boolean(navigator.serviceWorker.controller);
      let swReloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (hadController && !swReloading) {
          swReloading = true;
          window.location.reload();
        }
      });
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').then((reg) => {
          this.swRegistration = reg;
          reg.update().catch(() => {});
          reg.addEventListener('updatefound', () => {
            const newWorker = reg.installing;
            if (newWorker) {
              newWorker.addEventListener('statechange', () => {
                if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                  this.showToast('🚀 New app version installed! Updating...', 2500);
                }
              });
            }
          });
        }).catch((err) => {
          console.warn('Service worker registration failed:', err);
        });
      });
    }
  }

  _loadLibraryViewModes() {
    const defaults = { global: 'list', artists: 'grid', albums: 'grid', offline: 'list' };
    try {
      const raw = localStorage.getItem('elm_library_view_modes');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return { ...defaults, ...parsed };
        }
      }
    } catch (e) {}
    return defaults;
  }

  _saveLibraryViewModes() {
    try {
      localStorage.setItem('elm_library_view_modes', JSON.stringify(this._libraryViewModes));
    } catch (e) {}
  }

  _getLibraryViewMode(tab = this.currentLibraryTab) {
    const mode = this._libraryViewModes?.[tab];
    if (mode === 'grid' || mode === 'list') return mode;
    return (tab === 'artists' || tab === 'albums') ? 'grid' : 'list';
  }

  _computeCatalogSignature(tracks = [], artists = [], albums = []) {
    const tSig = (tracks || []).map((t) => `${t?.id || ''}:${t?.cover || ''}:${t?.artist || ''}:${t?.album || ''}:${t?.lrc ? t.lrc.length : 0}`).join('|');
    const aSig = (artists || []).map((a) => `${a?.id || ''}:${a?.cover || ''}:${a?.name || ''}`).join('|');
    const alSig = (albums || []).map((al) => `${al?.id || ''}:${al?.cover || ''}:${al?.title || ''}`).join('|');
    return `${tSig}#${aSig}#${alSig}`;
  }

  async _fetchPublicCatalogBundle() {
    try {
      const [tracksRes, artistsRes, albumsRes] = await Promise.allSettled([
        FirebaseService.getPublicTracks(),
        FirebaseService.getArtists(),
        FirebaseService.getAlbums()
      ]);
      return {
        ok: tracksRes.status === 'fulfilled',
        publicTracks: tracksRes.status === 'fulfilled' ? (tracksRes.value || []) : [],
        artists: artistsRes.status === 'fulfilled' ? (artistsRes.value || []) : [],
        albums: albumsRes.status === 'fulfilled' ? (albumsRes.value || []) : []
      };
    } catch (e) {
      console.warn('Could not fetch public catalog from Firestore (offline):', e);
      return { ok: false, publicTracks: [], artists: [], albums: [] };
    }
  }

  async _restoreInitialSpotlightAndQueue() {
    const allAvailable = this._getUniqueTrackPool();
    const lastId = Storage.getLastTrackId();
    const savedQueueIds = Storage.getLastQueueIds();
    const savedPosSec = Storage.getLastPositionSec();
    let initialTrack = null;

    if (allAvailable.length > 0) {
      initialTrack = (lastId && allAvailable.find((t) => t.id === lastId)) || allAvailable[0];
    }

    if (initialTrack) {
      const restoredQueue = savedQueueIds.length > 0
        ? savedQueueIds.map((id) => allAvailable.find((t) => t.id === id)).filter(Boolean)
        : [];
      const queuePool = restoredQueue.some((t) => t.id === initialTrack.id) ? restoredQueue : allAvailable;
      const startIdx = Math.max(0, queuePool.findIndex((t) => t.id === initialTrack.id));
      const userAlreadyStarted = this.player.isPlaying || (this.currentTrack && lastId && this.currentTrack.id === lastId);
      if (!userAlreadyStarted) {
        this.setQueue(queuePool, startIdx);
        await this.loadTrack(initialTrack, false);
        if (lastId && initialTrack.id === lastId && savedPosSec > 1) {
          const maxDur = this.getTrackDuration(initialTrack);
          const resumeSec = maxDur > 0 ? Math.min(savedPosSec, Math.max(0, maxDur - 2)) : savedPosSec;
          if (resumeSec > 1) {
            this.player.seek(resumeSec);
            this.updateTimeline(resumeSec, maxDur);
            this.syncLyrics(resumeSec, true);
          }
        }
      } else if (this.queue.length <= this.tracks.length) {
        const idx = queuePool.findIndex((t) => t.id === this.currentTrack.id);
        this.setQueue(queuePool, idx >= 0 ? idx : 0);
      }
    } else {
      this.renderEmptyLibraryState();
    }
  }

  async initLibrary() {
    this._isCatalogLoading = true;
    this.initPlaybackModeUI();

    // Start local DB read, cached catalog read, and Firestore network fetch in parallel immediately
    const localTracksPromise = Storage.getAllTracks();
    const cachedCatalogPromise = Storage.getCachedCatalog();
    const remoteCatalogPromise = this._fetchPublicCatalogBundle();

    const [localTracks, cachedCatalog] = await Promise.all([localTracksPromise, cachedCatalogPromise]);
    this.tracks = localTracks || [];

    const legacyIds = ['abinet_athijibegn', 'ethio_tizita'];
    let needsClean = false;
    for (const id of legacyIds) {
      if (this.tracks.some((t) => t.id === id)) {
        await Storage.deleteTrack(id);
        needsClean = true;
      }
    }
    if (needsClean) {
      this.tracks = await Storage.getAllTracks();
    }

    const hasCachedCloud = Boolean(cachedCatalog && Array.isArray(cachedCatalog.publicTracks) && cachedCatalog.publicTracks.length > 0);
    if (hasCachedCloud) {
      this.publicTracks = cachedCatalog.publicTracks;
      this.firestoreArtists = cachedCatalog.artists || [];
      this.firestoreAlbums = cachedCatalog.albums || [];
      this._isCatalogLoading = false;
      this.rebuildCatalogIndex();
      const handledDeepTrack = await this._resolvePendingDeepLink({ isFinal: false });
      if (!handledDeepTrack) {
        await this._restoreInitialSpotlightAndQueue();
      }
      this.renderHomePage();
      if (this.currentView === 'library' && !this._isSubDetailOpen()) this.renderLibraryView();
    } else if (this.tracks.length > 0) {
      this.rebuildCatalogIndex();
      const lastIdEarly = Storage.getLastTrackId();
      const earlyTrack = (lastIdEarly && this.tracks.find((t) => t.id === lastIdEarly)) || this.tracks[0];
      if (earlyTrack) {
        this.setQueue(this.tracks, this.tracks.indexOf(earlyTrack));
        await this.loadTrack(earlyTrack, false);
      }
      this.renderHomePage();
    } else {
      this.renderHomeSkeletons();
    }
    this.dismissSplashScreen();

    // Reconcile fresh cloud catalog when Firestore responds
    const cachedSig = hasCachedCloud
      ? this._computeCatalogSignature(this.publicTracks, this.firestoreArtists, this.firestoreAlbums)
      : '';

    const remote = await remoteCatalogPromise;
    this._isCatalogLoading = false;

    if (remote.ok) {
      const remoteSig = this._computeCatalogSignature(remote.publicTracks, remote.artists, remote.albums);
      const changed = !hasCachedCloud || remoteSig !== cachedSig;

      this.publicTracks = remote.publicTracks;
      this.firestoreArtists = remote.artists;
      this.firestoreAlbums = remote.albums;
      Storage.setCachedCatalog({
        publicTracks: this.publicTracks,
        artists: this.firestoreArtists,
        albums: this.firestoreAlbums
      });

      if (changed) {
        await this.reconcileLocalWithPublicCatalog();
        this.rebuildCatalogIndex();
        const handledDeepTrack = await this._resolvePendingDeepLink({ isFinal: true });
        if (!handledDeepTrack) {
          await this._restoreInitialSpotlightAndQueue();
        }
        this.renderHomePage();
        if (this.currentView === 'library' && !this._isSubDetailOpen()) {
          this.renderLibraryView();
        }
      } else {
        await this._resolvePendingDeepLink({ isFinal: true });
      }
    } else if (!hasCachedCloud) {
      this.publicTracks = [];
      this.firestoreArtists = [];
      this.firestoreAlbums = [];
      this.rebuildCatalogIndex();
      await this._resolvePendingDeepLink({ isFinal: true });
      if (this.tracks.length === 0) {
        this.renderEmptyLibraryState();
      }
      this.renderHomePage();
      if (this.currentView === 'library' && !this._isSubDetailOpen()) {
        this.renderLibraryView();
      }
    } else {
      await this._resolvePendingDeepLink({ isFinal: true });
    }

    // 5. Handle legacy hash room links (#room=ETHIO-XXXX) if pathname didn't already trigger room join
    try {
      if (window.location.hash && window.location.hash.includes('room=') && !this.activeRoom) {
        const roomCode = window.location.hash.split('room=')[1];
        if (roomCode) {
          this._openRoomFromRoute(roomCode, this.syncMode);
        }
      }
    } catch (e) {
      console.warn('URL room check error:', e);
    }
  }

  dismissSplashScreen() {
    if (!this.appSplashScreen || this.appSplashScreen.classList.contains('is-hidden')) return;
    this.appSplashScreen.classList.add('is-hidden');
    this._splashDismissed = true;
    setTimeout(() => {
      if (this.appSplashScreen) this.appSplashScreen.style.display = 'none';
      this.maybeShowOnboarding();
    }, 380);
  }

  initOnboarding() {
    this.authPrompt = new AuthPromptController({
      onSignInGoogle: async () => {
        const user = await FirebaseService.loginWithGoogle();
        if (user) {
          this.handleUserAuthenticated(user, FirebaseService.isAdmin(user));
          this.showToast(this.authPrompt.getCopy().welcomeToastSignedIn, 3200);
          setTimeout(() => this.maybeStartTourIfNew(), 260);
        }
        return user;
      },
      onContinueGuest: (msg) => {
        if (msg) this.showToast(msg, 2600);
        setTimeout(() => this.maybeStartTourIfNew(), 240);
      },
      onLanguageChange: (lang) => {
        if (this.spotlightTour) this.spotlightTour.setLanguage(lang, false);
      }
    });

    this.spotlightTour = new SpotlightTourController({
      onComplete: () => {
        const isEn = this.spotlightTour?.lang === 'en';
        this.showToast(isEn ? 'You are all set — enjoy ELM!' : 'ዝግጁ ነዎት — መልካም ማዳመጥ!', 2600);
      }
    });
  }

  _isRoomRouteActive() {
    try {
      const route = parseRoute(window.location.pathname, window.location.search);
      return route.name === 'room' || Boolean(window.location.hash && window.location.hash.includes('room='));
    } catch {
      return false;
    }
  }

  maybeStartTourIfNew() {
    if (!this.spotlightTour) return;
    if (this.authPrompt && this.authPrompt.isOpen()) return;
    const isRoomRoute = this._isRoomRouteActive();
    if (this.spotlightTour.shouldAutoShow({
      isRenderMode: this.isRenderMode,
      hasActiveRoom: Boolean(this.activeRoom),
      isRoomRoute
    })) {
      this.spotlightTour.start({ index: 0 });
    }
  }

  maybeShowOnboarding() {
    if (this._onboardingEvaluated || !this._splashDismissed || !this._initialAuthResolved || !this.authPrompt) {
      return;
    }
    this._onboardingEvaluated = true;

    const isRoomRoute = this._isRoomRouteActive();

    if (this.currentUser) {
      this.authPrompt.markCompleted('auth');
      this.maybeStartTourIfNew();
      return;
    }

    if (this.authPrompt.shouldAutoShow({
      isRenderMode: this.isRenderMode,
      hasActiveRoom: Boolean(this.activeRoom),
      isRoomRoute,
      currentUser: this.currentUser
    })) {
      this.authPrompt.open();
    } else {
      this.maybeStartTourIfNew();
    }
  }

  _hasCustomArtwork(cover) {
    return Boolean(cover && cover !== DEFAULT_COVER && !String(cover).endsWith('/elm-default-cover.svg'));
  }

  resolveTrackCover(track) {
    const resolved = CatalogSchema.resolveTrackCover(track, this.catalogIndex);
    return sanitizeUrl(resolved, DEFAULT_COVER);
  }

  _makeInitialAvatarSvg(label = 'U') {
    const ch = escapeHtml(String(label || 'U').trim().charAt(0).toUpperCase() || 'U');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#e5b95a"/><stop offset="100%" stop-color="#b45309"/></linearGradient></defs><rect width="64" height="64" rx="32" fill="url(#g)"/><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="#fff" font-family="sans-serif" font-size="28" font-weight="700">${ch}</text></svg>`;
    return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  }

  _setArtworkFallback(containerEl, imgEl, cover) {
    if (!containerEl) return;
    const hasCustom = this._hasCustomArtwork(cover);
    containerEl.classList.toggle('has-default-artwork', !hasCustom);
    if (hasCustom && imgEl) {
      imgEl.src = sanitizeUrl(cover);
    }
  }

  initDOMElements() {
    // Primary Tab Views & Navigation
    this.tabViewHome = document.getElementById('tabViewHome');
    this.tabViewLibrary = document.getElementById('tabViewLibrary');
    this.tabViewLyrics = document.getElementById('tabViewLyrics');
    this.tabViewSettings = document.getElementById('tabViewSettings');
    this.tabViewNotFound = document.getElementById('tabViewNotFound');
    this.notFoundTitle = document.getElementById('notFoundTitle');
    this.notFoundMessage = document.getElementById('notFoundMessage');
    this.notFoundPathBadge = document.getElementById('notFoundPathBadge');
    this.btnNotFoundHome = document.getElementById('btnNotFoundHome');
    this.btnNotFoundZemarian = document.getElementById('btnNotFoundZemarian');
    this.btnNotFoundMezmurs = document.getElementById('btnNotFoundMezmurs');
    this.btnNotFoundBack = document.getElementById('btnNotFoundBack');
    this.brandBadge = document.querySelector('.brand-badge');
    this.homeExploreView = this.tabViewHome;
    this.lyricsStageView = this.tabViewLyrics;

    this.desktopPendingDot = document.getElementById('desktopPendingDot');
    this.mobilePendingDot = document.getElementById('mobilePendingDot');
    this.dockTrackInfo = document.getElementById('dockTrackInfo');

    // Settings View Elements
    this.btnSettingsGoogleSignIn = document.getElementById('btnSettingsGoogleSignIn');
    this.btnSettingsSignOut = document.getElementById('btnSettingsSignOut');
    this.btnOpenWelcomeGuide = document.getElementById('btnOpenWelcomeGuide');
    this.settingsAuthSignedOut = document.getElementById('settingsAuthSignedOut');
    this.settingsAuthSignedIn = document.getElementById('settingsAuthSignedIn');
    this.settingsUserAvatar = document.getElementById('settingsUserAvatar');
    this.settingsUserName = document.getElementById('settingsUserName');
    this.settingsUserEmail = document.getElementById('settingsUserEmail');
    this.settingsAdminRow = document.getElementById('settingsAdminRow');
    this.btnOpenVideoStudioFromSettings = document.getElementById('btnOpenVideoStudioFromSettings');
    this.btnOpenAdminStudioFromSettings = document.getElementById('btnOpenAdminStudioFromSettings');
    this.btnTopBarVideoStudio = document.getElementById('btnTopBarVideoStudio');
    this.settingsAdminPendingBadge = document.getElementById('settingsAdminPendingBadge');
    this.btnOpenLrcEditorFromSettings = document.getElementById('btnOpenLrcEditorFromSettings');
    this.btnManualSyncNow = document.getElementById('btnManualSyncNow');
    this.syncStatusBadge = document.getElementById('syncStatusBadge');
    this.lastSyncedTimeLabel = document.getElementById('lastSyncedTimeLabel');
    this.syncNowIcon = document.getElementById('syncNowIcon');

    // Listen Together Elements
    this.btnOpenListenTogether = document.getElementById('btnOpenListenTogether');
    this.listenTogetherBtnText = document.getElementById('listenTogetherBtnText');
    this.liveRoomActiveIndicator = document.getElementById('liveRoomActiveIndicator');
    this.listenTogetherModal = document.getElementById('listenTogetherModal');
    this.roomLobbyView = document.getElementById('roomLobbyView');
    this.roomActiveView = document.getElementById('roomActiveView');
    this.btnCreateRoom = document.getElementById('btnCreateRoom');
    this.inputJoinRoomCode = document.getElementById('inputJoinRoomCode');
    this.btnJoinRoom = document.getElementById('btnJoinRoom');
    this.joinRoomError = document.getElementById('joinRoomError');
    this.currentParticipantNameLabel = document.getElementById('currentParticipantNameLabel');
    this.btnEditParticipantName = document.getElementById('btnEditParticipantName');
    this.activeRoomCodeTitle = document.getElementById('activeRoomCodeTitle');
    this.activeRoomRoleText = document.getElementById('activeRoomRoleText');
    this.btnShareInviteLinkModal = document.getElementById('btnShareInviteLinkModal');
    this.shareInviteLinkModalLabel = document.getElementById('shareInviteLinkModalLabel');
    this.activeRoomTrackArt = document.getElementById('activeRoomTrackArt');
    this.activeRoomTrackTitle = document.getElementById('activeRoomTrackTitle');
    this.activeRoomTrackArtist = document.getElementById('activeRoomTrackArtist');
    this.activeRoomTrackStateBadge = document.getElementById('activeRoomTrackStateBadge');
    this.activeRoomCountBadge = document.getElementById('activeRoomCountBadge');
    this.activeRoomParticipantsList = document.getElementById('activeRoomParticipantsList');
    this.btnLeaveRoomModal = document.getElementById('btnLeaveRoomModal');
    this.activeListenRoomBar = document.getElementById('activeListenRoomBar');
    this.roomBarCodeLabel = document.getElementById('roomBarCodeLabel');
    this.roomBarRolePill = document.getElementById('roomBarRolePill');
    this.roomBarListenersLabel = document.getElementById('roomBarListenersLabel');
    this.btnShareRoomLink = document.getElementById('btnShareRoomLink');
    this.shareLinkBtnText = document.getElementById('shareLinkBtnText');
    this.btnManageActiveRoom = document.getElementById('btnManageActiveRoom');
    this.btnLeaveRoom = document.getElementById('btnLeaveRoom');
    this.btnToggleReactions = document.getElementById('btnToggleReactions');
    this.reactionsDropdown = document.getElementById('reactionsDropdown');
    this.reactionFloatingStage = document.getElementById('reactionFloatingStage');

    // Listen Together v2 Sync & Delay Controls
    this.roomBarSyncChip = document.getElementById('roomBarSyncChip');
    this.roomBarSyncChipText = document.getElementById('roomBarSyncChipText');
    this.btnModalResync = document.getElementById('btnModalResync');
    this.sliderAudioDelay = document.getElementById('sliderAudioDelay');
    this.audioDelayValueLabel = document.getElementById('audioDelayValueLabel');
    this.partySyncDebugOverlay = document.getElementById('partySyncDebugOverlay');
    this.btnDebugClose = document.getElementById('btnDebugClose');
    this.dbgClockOffset = document.getElementById('dbgClockOffset');
    this.dbgBestRtt = document.getElementById('dbgBestRtt');
    this.dbgStatus = document.getElementById('dbgStatus');
    this.dbgDrift = document.getElementById('dbgDrift');
    this.dbgMedian = document.getElementById('dbgMedian');
    this.dbgRate = document.getElementById('dbgRate');
    this.dbgEpochAction = document.getElementById('dbgEpochAction');
    this.dbgSeekStats = document.getElementById('dbgSeekStats');
    this.dbgSparkline = document.getElementById('dbgSparkline');

    // Local Sync Mode Selector & Local Hub elements
    this.btnSyncModeCloud = document.getElementById('btnSyncModeCloud');
    this.btnSyncModeLocal = document.getElementById('btnSyncModeLocal');
    this.localHubInfoBanner = document.getElementById('localHubInfoBanner');
    this.localHubStatusBadge = document.getElementById('localHubStatusBadge');
    this.localHubStatusText = document.getElementById('localHubStatusText');
    this.localTransportBadge = document.getElementById('localTransportBadge');
    this.localHubAddressText = document.getElementById('localHubAddressText');
    this.localRoomPairingCard = document.getElementById('localRoomPairingCard');
    this.localQrContainer = document.getElementById('localQrContainer');
    this.localQrUrlLabel = document.getElementById('localQrUrlLabel');
    this.btnToggleQrCode = document.getElementById('btnToggleQrCode');

    // Mobile P2P Elements
    this.btnSubmodeP2p = document.getElementById('btnSubmodeP2p');
    this.btnSubmodeServer = document.getElementById('btnSubmodeServer');
    this.p2pLobbyView = document.getElementById('p2pLobbyView');
    this.btnStartP2pHost = document.getElementById('btnStartP2pHost');
    this.btnScanJoinP2p = document.getElementById('btnScanJoinP2p');
    this.p2pPeersManagerCard = document.getElementById('p2pPeersManagerCard');
    this.p2pPeersCountTitle = document.getElementById('p2pPeersCountTitle');
    this.btnAddP2pFriend = document.getElementById('btnAddP2pFriend');
    this.p2pPeersList = document.getElementById('p2pPeersList');
    this.p2pCameraModal = document.getElementById('p2pCameraModal');
    this.p2pScannerVideo = document.getElementById('p2pScannerVideo');
    this.btnCloseP2pCamera = document.getElementById('btnCloseP2pCamera');
    this.p2pManualCodeInput = document.getElementById('p2pManualCodeInput');
    this.btnSubmitP2pManualCode = document.getElementById('btnSubmitP2pManualCode');
    this.p2pPairingModal = document.getElementById('p2pPairingModal');
    this.p2pPairingModalTitle = document.getElementById('p2pPairingModalTitle');
    this.btnCloseP2pPairingModal = document.getElementById('btnCloseP2pPairingModal');
    this.p2pPairingQrContainer = document.getElementById('p2pPairingQrContainer');
    this.p2pPairingStepText = document.getElementById('p2pPairingStepText');
    this.btnP2pCopyCode = document.getElementById('btnP2pCopyCode');
    this.btnP2pScanFriendAnswer = document.getElementById('btnP2pScanFriendAnswer');
    this.btnToggleHostPasteBox = document.getElementById('btnToggleHostPasteBox');
    this.p2pHostPasteAnswerBox = document.getElementById('p2pHostPasteAnswerBox');
    this.p2pHostAnswerInput = document.getElementById('p2pHostAnswerInput');
    this.btnP2pSubmitHostAnswer = document.getElementById('btnP2pSubmitHostAnswer');

    // Decluttered Home Elements
    this.appSplashScreen = document.getElementById('appSplashScreen');
    this.heroCard = null;
    this.heroArtworkBox = null;
    this.heroArtworkImg = null;
    this.btnHeroPlayBadge = null;
    this.heroTitle = null;
    this.heroArtist = null;
    this.heroPlayLabel = null;
    this.btnHeroPlay = null;
    this.btnHeroOpenLyrics = null;
    this.btnHeroDetails = null;
    this.btnHeroFavorite = null;

    // Home Discovery Grids & Shelves
    this.greetingDnaStats = document.getElementById('greetingDnaStats');
    this.dnaStatTotal = document.getElementById('dnaStatTotal');
    this.dnaStatLrc = document.getElementById('dnaStatLrc');
    this.dnaStatFavs = document.getElementById('dnaStatFavs');
    this.heroDurationBadge = null;
    this.heroLrcBadge = null;

    this.selectHomeFilter = null;
    this.inputHomeSearch = null;
    this.btnClearHomeSearch = null;
    this.sectionJumpBackIn = document.getElementById('sectionJumpBackIn');
    this.gridJumpBackIn = document.getElementById('gridJumpBackIn');
    this.sectionRecommendations = document.getElementById('sectionRecommendations');
    this.gridSuggestions = document.getElementById('gridSuggestions');
    this.btnShuffleRecommended = document.getElementById('btnShuffleRecommended');
    this.sectionBecauseYouListened = document.getElementById('sectionBecauseYouListened');
    this.becauseTitleText = document.getElementById('becauseTitleText');
    this.becauseSubtitleText = document.getElementById('becauseSubtitleText');
    this.gridBecauseYouListened = document.getElementById('gridBecauseYouListened');
    this.btnPlayBecauseShelf = document.getElementById('btnPlayBecauseShelf');
    this.sectionLyricsShowcase = null;
    this.gridLyricsShowcase = null;
    this.btnPlayLyricsShowcase = null;
    this.btnViewMoreLyricsShowcase = null;
    this.sectionIconicArtists = document.getElementById('sectionIconicArtists');
    this.rowIconicArtists = document.getElementById('rowIconicArtists');
    this.btnViewAllZemariyan = document.getElementById('btnViewAllZemariyan');
    this.sectionGlobalCatalog = document.getElementById('sectionGlobalCatalog');
    this.gridGlobalCatalog = document.getElementById('gridGlobalCatalog');
    this.btnViewMoreGlobalCatalog = document.getElementById('btnViewMoreGlobalCatalog');
    this.selectCatalogSort = null;
    this.catalogCounterSubtitle = document.getElementById('catalogCounterSubtitle');
    this.catalogSortOption = 'newest';
    this.btnOpenGlobalSearch = document.getElementById('btnOpenGlobalSearch');
    this.globalSearchModal = document.getElementById('globalSearchModal');
    this.inputCommandSearch = document.getElementById('inputCommandSearch');
    this.btnClearCommandSearch = document.getElementById('btnClearCommandSearch');
    this.commandSearchResults = document.getElementById('commandSearchResults');
    this.sectionHomeSearchResults = document.getElementById('sectionHomeSearchResults');
    this.homeSearchTitleText = document.getElementById('homeSearchTitleText');
    this.homeSearchSubtitleText = document.getElementById('homeSearchSubtitleText');
    this.homeSearchEntityRow = document.getElementById('homeSearchEntityRow');
    this.gridHomeSearchResults = document.getElementById('gridHomeSearchResults');

    // Lyrics Stage & Header Elements
    this.artistAmharic = document.getElementById('artistAmharic');
    this.artistEnglish = document.getElementById('artistEnglish');
    this.songTitleAmharic = document.getElementById('songTitleAmharic');
    this.albumTitle = document.getElementById('albumTitle');
    this.albumYear = document.getElementById('albumYear');
    this.discArtwork = document.getElementById('discArtwork');
    this.vinylDisc = document.getElementById('vinylDisc');
    this.kineticSleeveArt = document.getElementById('kineticSleeveArt');
    this.stageMobileCoverImg = document.getElementById('stageMobileCoverImg');
    this.btnLyricsResumeSync = document.getElementById('btnLyricsResumeSync');
    this.syncBtnArrow = document.getElementById('syncBtnArrow');
    this.lyricsInstrumentalCue = document.getElementById('lyricsInstrumentalCue');
    this.lyricsCueLabel = document.getElementById('lyricsCueLabel');
    this.miniPlayerProgressFill = document.getElementById('miniPlayerProgressFill');

    // Mini Player Info & Dock
    this.playerBarDock = document.getElementById('playerBarDock');
    this.playerMiniArtWrap = document.getElementById('playerMiniArtWrap');
    this.playerMiniArt = document.getElementById('playerMiniArt');
    this.playerMiniTitle = document.getElementById('playerMiniTitle');
    this.playerMiniArtist = document.getElementById('playerMiniArtist');
    this.btnDockFavorite = document.getElementById('btnDockFavorite');
    this.btnDockCollapse = document.getElementById('btnDockCollapse');
    this.btnDockMiniPlay = document.getElementById('btnDockMiniPlay');
    this.btnDockMiniNext = document.getElementById('btnDockMiniNext');
    this.dockMiniPlayIcon = document.getElementById('dockMiniPlayIcon');
    this.dockMiniPauseIcon = document.getElementById('dockMiniPauseIcon');

    // Lyrics Viewport
    this.lyricsViewport = document.getElementById('lyricsViewport');
    this.lyricsScrollWrap = document.getElementById('lyricsScrollWrap');
    this.selectLyricsViewMode = document.getElementById('selectLyricsViewMode');
    this.selectLyricsFontSize = document.getElementById('selectLyricsFontSize');
    this.togglePlayOnLyricClick = document.getElementById('togglePlayOnLyricClick');
    this.toggleAutoCollapsePlayer = document.getElementById('toggleAutoCollapsePlayer');
    this.noLyricsFileInput = document.getElementById('noLyricsFileInput');
    this.selectLyricsFontStyle = document.getElementById('selectLyricsFontStyle');
    this.toggleLyricsUnderline = document.getElementById('toggleLyricsUnderline');
    this.settingsAudioFxBadge = document.getElementById('settingsAudioFxBadge');
    this.settingsAudioFxChips = document.getElementById('settingsAudioFxChips');
    this.settingsAudioSpeed = document.getElementById('settingsAudioSpeed');
    this.settingsAudioSpeedVal = document.getElementById('settingsAudioSpeedVal');
    this.selectSettingsReverb = document.getElementById('selectSettingsReverb');
    this.toggleSettingsPitchShift = document.getElementById('toggleSettingsPitchShift');
    this.toggleSettings8d = document.getElementById('toggleSettings8d');
    this.btnSettingsResetAudioFx = document.getElementById('btnSettingsResetAudioFx');

    // Performance Mode Settings Controls
    this.perfModeGroup = document.getElementById('perfModeGroup');
    this.perfModeResolvedBadge = document.getElementById('perfModeResolvedBadge');
    this.perfModeStatusNote = document.getElementById('perfModeStatusNote');

    // Ambient Particles Canvas
    this.ambientParticlesCanvas = document.getElementById('ambientParticlesCanvas');
    if (this.ambientParticlesCanvas) {
      this.ambientParticles = new AmbientParticles(this.ambientParticlesCanvas);
    }

    // Audio Playback Controls
    this.btnPlayPause = document.getElementById('btnPlayPause');
    this.playIcon = document.getElementById('playIcon');
    this.pauseIcon = document.getElementById('pauseIcon');
    this.btnRewind = document.getElementById('btnRewind');
    this.btnForward = document.getElementById('btnForward');
    this.btnMute = document.getElementById('btnMute');
    this.btnTrayMute = document.getElementById('btnTrayMute');
    this.trayMuteIconHigh = document.getElementById('trayMuteIconHigh');
    this.trayMuteIconMuted = document.getElementById('trayMuteIconMuted');
    this.volumeContainer = document.getElementById('volumeContainer');
    this.volumePopupTray = document.getElementById('volumePopupTray');
    this.volumeSlider = document.getElementById('volumeSlider');
    this.volumePercentBadge = document.getElementById('volumePercentBadge');
    this.volumeIconHigh = document.getElementById('volumeIconHigh');
    this.volumeIconMuted = document.getElementById('volumeIconMuted');
    this.scrubberTrack = document.getElementById('scrubberTrack');
    this.scrubberBuffered = document.getElementById('scrubberBuffered');
    this.scrubberFill = document.getElementById('scrubberFill');
    this.scrubberThumb = document.getElementById('scrubberThumb');
    this.currentTimeLabel = document.getElementById('currentTimeLabel');
    this.durationLabel = document.getElementById('durationLabel');
    this.btnToggleFullscreen = document.getElementById('btnToggleFullscreen');

    // Cache layout dimensions via ResizeObserver so playback ticks never trigger forced reflow
    if (typeof ResizeObserver !== 'undefined') {
      if (this.scrubberTrack) {
        this._scrubberResizeObserver = new ResizeObserver((entries) => {
          for (const entry of entries) {
            this._scrubberTrackWidth = entry.contentRect.width || this.scrubberTrack.offsetWidth || 0;
          }
          this._syncScrubberThumbPosition();
        });
        this._scrubberResizeObserver.observe(this.scrubberTrack);
      }
      if (this.lyricsViewport) {
        this._lyricsResizeObserver = new ResizeObserver((entries) => {
          for (const entry of entries) {
            if (entry.contentRect.height > 0) {
              this._lyricsViewportHeight = entry.contentRect.height;
            }
          }
          this._measureLyricPositions();
        });
        this._lyricsResizeObserver.observe(this.lyricsViewport);
      }
    }

    // Modern Playback Controls: Shuffle, Prev, Next, Repeat, Sleep, Queue, Add-to-Playlist
    this.btnShuffle = document.getElementById('btnShuffle');
    this.btnPrevTrack = document.getElementById('btnPrevTrack');
    this.btnNextTrack = document.getElementById('btnNextTrack');
    this.btnRepeat = document.getElementById('btnRepeat');
    this.btnDockAddToPlaylist = document.getElementById('btnDockAddToPlaylist');
    this.btnSleepTimer = document.getElementById('btnSleepTimer');
    this.sleepTimerBadge = document.getElementById('sleepTimerBadge');
    this.btnQueue = document.getElementById('btnQueue');
    this.queueCountBadge = document.getElementById('queueCountBadge');

    // Playlists & Queue Elements
    this.tabPlaylists = document.getElementById('tabPlaylists');
    this.catalogSearchWrap = null;
    this.playlistsContainer = document.getElementById('playlistsContainer');
    this.playlistsGrid = document.getElementById('playlistsGrid');
    this.btnOpenCreatePlaylistModal = document.getElementById('btnOpenCreatePlaylistModal');
    this.cardSmartLikedSongs = document.getElementById('cardSmartLikedSongs');
    this.cardSmartRecentSongs = document.getElementById('cardSmartRecentSongs');
    this.smartLikedSongsCount = document.getElementById('smartLikedSongsCount');
    this.smartRecentSongsCount = document.getElementById('smartRecentSongsCount');
    this.singlePlaylistView = document.getElementById('singlePlaylistView');
    this.btnBackToPlaylistsList = document.getElementById('btnBackToPlaylistsList');
    this.playlistBannerTitle = document.getElementById('playlistBannerTitle');
    this.playlistBannerDesc = document.getElementById('playlistBannerDesc');
    this.playlistBannerMeta = document.getElementById('playlistBannerMeta');
    this.playlistBannerArt = document.getElementById('playlistBannerArt');
    this.btnPlaylistPlayAll = document.getElementById('btnPlaylistPlayAll');
    this.btnPlaylistShuffle = document.getElementById('btnPlaylistShuffle');
    this.btnPlaylistAddTracks = document.getElementById('btnPlaylistAddTracks');
    this.btnPlaylistEdit = document.getElementById('btnPlaylistEdit');
    this.btnPlaylistDelete = document.getElementById('btnPlaylistDelete');
    this.playlistTracksList = document.getElementById('playlistTracksList');

    // Modals
    this.createPlaylistModal = document.getElementById('createPlaylistModal');
    this.createPlaylistModalTitle = document.getElementById('createPlaylistModalTitle');
    this.formCreatePlaylist = document.getElementById('formCreatePlaylist');
    this.inputPlaylistTitle = document.getElementById('inputPlaylistTitle');
    this.inputPlaylistDesc = document.getElementById('inputPlaylistDesc');
    this.btnSubmitCreatePlaylist = document.getElementById('btnSubmitCreatePlaylist');
    this.playlistCoverPreviewBox = document.getElementById('playlistCoverPreviewBox');
    this.playlistCoverPreviewImg = document.getElementById('playlistCoverPreviewImg');
    this.btnUploadPlaylistCover = document.getElementById('btnUploadPlaylistCover');
    this.btnResetPlaylistCover = document.getElementById('btnResetPlaylistCover');
    this.inputPlaylistCoverFile = document.getElementById('inputPlaylistCoverFile');
    this.playlistPresetGallery = document.getElementById('playlistPresetGallery');
    this.addToPlaylistModal = document.getElementById('addToPlaylistModal');
    this.btnQuickCreatePlaylist = document.getElementById('btnQuickCreatePlaylist');
    this.addToPlaylistChoicesList = document.getElementById('addToPlaylistChoicesList');
    this.addToPlaylistCover = document.getElementById('addToPlaylistCover');
    this.addToPlaylistTitle = document.getElementById('addToPlaylistTitle');
    this.addToPlaylistArtist = document.getElementById('addToPlaylistArtist');
    this.queueDrawerModal = document.getElementById('queueDrawerModal');
    this.btnClearQueue = document.getElementById('btnClearQueue');
    this.btnSaveQueueAsPlaylist = document.getElementById('btnSaveQueueAsPlaylist');
    this.btnAlbumDownloadAll = document.getElementById('btnAlbumDownloadAll');
    this.btnPlaylistDownloadAll = document.getElementById('btnPlaylistDownloadAll');
    this.selectEqPreset = document.getElementById('selectEqPreset');
    this.storageDownloadedCount = document.getElementById('storageDownloadedCount');
    this.storageCustomCount = document.getElementById('storageCustomCount');
    this.storageQuotaLabel = document.getElementById('storageQuotaLabel');
    this.btnOpenOfflineTabFromSettings = document.getElementById('btnOpenOfflineTabFromSettings');
    this.btnClearOfflineDownloads = document.getElementById('btnClearOfflineDownloads');
    this.btnOpenShortcutsHelp = document.getElementById('btnOpenShortcutsHelp');
    this.shortcutsHelpModal = document.getElementById('shortcutsHelpModal');
    this.queueNowPlayingArt = document.getElementById('queueNowPlayingArt');
    this.queueNowPlayingTitle = document.getElementById('queueNowPlayingTitle');
    this.queueNowPlayingArtist = document.getElementById('queueNowPlayingArtist');
    this.queueUpcomingList = document.getElementById('queueUpcomingList');
    this.queueUpcomingCount = document.getElementById('queueUpcomingCount');
    this.queueAriaStatus = document.getElementById('queueAriaStatus');
    this.queueDrawerBody = this.queueDrawerModal?.querySelector('.queue-drawer-body') || null;
    this.sleepTimerModal = document.getElementById('sleepTimerModal');
    this.btnTurnOffSleepTimer = document.getElementById('btnTurnOffSleepTimer');
    this.btnDetailAddToPlaylist = document.getElementById('btnDetailAddToPlaylist');
    this.addTracksToPlaylistPickerModal = document.getElementById('addTracksToPlaylistPickerModal');
    this.inputPlaylistSongSearch = document.getElementById('inputPlaylistSongSearch');
    this.playlistSongPickerList = document.getElementById('playlistSongPickerList');

    // Top Bar Auth & Admin Elements
    this.btnGoogleSignIn = document.getElementById('btnGoogleSignIn');
    this.userProfilePill = document.getElementById('userProfilePill');
    this.userAvatarImg = document.getElementById('userAvatarImg');

    // Theme & Track Form Refs
    this.themeOptionsList = document.getElementById('themeOptionsList');

    // Track Modal Tabs & Lists
    this.trackListView = document.getElementById('trackListView');
    this.trackFormView = document.getElementById('trackFormView');
    this.btnShowUploadForm = document.getElementById('btnShowUploadForm');
    this.btnBackToLibrary = document.getElementById('btnBackToLibrary');
    this.btnCancelTrackForm = document.getElementById('btnCancelTrackForm');
    this.trackFormModeTitle = document.getElementById('trackFormModeTitle');
    this.trackFormError = document.getElementById('trackFormError');
    this.audioRequiredBadge = document.getElementById('audioRequiredBadge');

    this.tabGlobalCatalog = document.getElementById('tabGlobalCatalog');
    this.tabArtists = document.getElementById('tabArtists');
    this.tabAlbums = document.getElementById('tabAlbums');
    this.tabOfflineLibrary = document.getElementById('tabOfflineLibrary');
    this.libraryViewToolbar = document.getElementById('libraryViewToolbar');
    this.librarySectionCount = document.getElementById('librarySectionCount');
    this.btnLibraryViewList = document.getElementById('btnLibraryViewList');
    this.btnLibraryViewGrid = document.getElementById('btnLibraryViewGrid');
    this.globalCatalogList = document.getElementById('globalCatalogList');
    this.artistsContainer = document.getElementById('artistsContainer');
    this.artistsGrid = document.getElementById('artistsGrid');
    this.singleArtistView = document.getElementById('singleArtistView');
    this.btnBackToArtistsList = document.getElementById('btnBackToArtistsList');
    this.artistBannerArt = document.getElementById('artistBannerArt');
    this.artistBannerTitle = document.getElementById('artistBannerTitle');
    this.artistBannerSubtitle = document.getElementById('artistBannerSubtitle');
    this.artistBannerMeta = document.getElementById('artistBannerMeta');
    this.btnArtistPlayAll = document.getElementById('btnArtistPlayAll');
    this.btnArtistShuffle = document.getElementById('btnArtistShuffle');
    this.btnEditArtist = document.getElementById('btnEditArtist');
    this.btnDeleteArtist = document.getElementById('btnDeleteArtist');
    this.artistAlbumsSection = document.getElementById('artistAlbumsSection');
    this.artistAlbumsGrid = document.getElementById('artistAlbumsGrid');
    this.artistTracksList = document.getElementById('artistTracksList');
    this.albumsContainer = document.getElementById('albumsContainer');
    this.albumsGrid = document.getElementById('albumsGrid');
    this.singleAlbumView = document.getElementById('singleAlbumView');
    this.btnBackToAlbumsList = document.getElementById('btnBackToAlbumsList');
    this.albumBannerArt = document.getElementById('albumBannerArt');
    this.albumBannerType = document.getElementById('albumBannerType');
    this.albumBannerTitle = document.getElementById('albumBannerTitle');
    this.albumBannerArtist = document.getElementById('albumBannerArtist');
    this.albumBannerMeta = document.getElementById('albumBannerMeta');
    this.btnAlbumPlayAll = document.getElementById('btnAlbumPlayAll');
    this.btnAlbumShuffle = document.getElementById('btnAlbumShuffle');
    this.btnEditAlbum = document.getElementById('btnEditAlbum');
    this.btnDeleteAlbum = document.getElementById('btnDeleteAlbum');
    this.albumTracksList = document.getElementById('albumTracksList');
    this.localTracksList = document.getElementById('localTracksList');
    this.inputCatalogSearch = null;

    // Unified Edit Zemari / Collection Modal
    this.editEntityModal = document.getElementById('editEntityModal');
    this.formEditEntity = document.getElementById('formEditEntity');
    this.editEntityModalTitle = document.getElementById('editEntityModalTitle');
    this.editEntityModalSub = document.getElementById('editEntityModalSub');
    this.editEntityCoverLabel = document.getElementById('editEntityCoverLabel');
    this.editEntityCoverBox = document.getElementById('editEntityCoverBox');
    this.editEntityCoverImg = document.getElementById('editEntityCoverImg');
    this.btnUploadEntityCover = document.getElementById('btnUploadEntityCover');
    this.btnResetEntityCover = document.getElementById('btnResetEntityCover');
    this.inputEntityCoverFile = document.getElementById('inputEntityCoverFile');
    this.inputEntityCoverUrl = document.getElementById('inputEntityCoverUrl');
    this.editEntityNameLabel = document.getElementById('editEntityNameLabel');
    this.inputEntityName = document.getElementById('inputEntityName');
    this.editEntityArtistFields = document.getElementById('editEntityArtistFields');
    this.inputEntityNameEn = document.getElementById('inputEntityNameEn');
    this.inputEntityBio = document.getElementById('inputEntityBio');
    this.editEntityAlbumFields = document.getElementById('editEntityAlbumFields');
    this.selectEntityParentArtist = document.getElementById('selectEntityParentArtist');
    this.editEntityNewArtistWrap = document.getElementById('editEntityNewArtistWrap');
    this.inputEntityNewArtist = document.getElementById('inputEntityNewArtist');
    this.inputEntityNewArtistEn = document.getElementById('inputEntityNewArtistEn');
    this.inputEntityYear = document.getElementById('inputEntityYear');
    this.editEntityError = document.getElementById('editEntityError');
    this.btnSaveEntityEdit = document.getElementById('btnSaveEntityEdit');
    this.btnDeleteEntity = document.getElementById('btnDeleteEntity');
    this.btnDeleteEntityLabel = document.getElementById('btnDeleteEntityLabel');

    // Cover Artwork Form Elements
    this.coverPreviewBox = document.getElementById('coverPreviewBox');
    this.coverPreviewImg = document.getElementById('coverPreviewImg');
    this.coverFileInput = document.getElementById('coverFileInput');
    this.btnUploadCoverFile = document.getElementById('btnUploadCoverFile');
    this.btnRemoveCover = document.getElementById('btnRemoveCover');

    // Custom Upload Form Elements
    this.audioDropzone = document.getElementById('audioDropzone');
    this.audioFileInput = document.getElementById('audioFileInput');
    this.audioDropzoneLabel = document.getElementById('audioDropzoneLabel');
    this.btnUploadLrc = document.getElementById('btnUploadLrc');
    this.lrcFileInput = document.getElementById('lrcFileInput');
    this.selectCustomArtist = document.getElementById('selectCustomArtist');
    this.newArtistFieldsWrap = document.getElementById('newArtistFieldsWrap');
    this.inputCustomArtist = document.getElementById('inputCustomArtist');
    this.inputCustomArtistEn = document.getElementById('inputCustomArtistEn');
    this.inputCustomTitle = document.getElementById('inputCustomTitle');
    this.selectCustomAlbum = document.getElementById('selectCustomAlbum');
    this.newAlbumFieldsWrap = document.getElementById('newAlbumFieldsWrap');
    this.inputCustomAlbum = document.getElementById('inputCustomAlbum');
    this.selectCustomGenre = document.getElementById('selectCustomGenre');
    this.inputCustomYear = document.getElementById('inputCustomYear');
    this.inputCustomTrackNumber = document.getElementById('inputCustomTrackNumber');
    this.selectCustomSeason = document.getElementById('selectCustomSeason');
    this.inputCustomFeast = document.getElementById('inputCustomFeast');
    this.selectCustomZema = document.getElementById('selectCustomZema');
    this.selectCustomVocal = document.getElementById('selectCustomVocal');
    this.selectCustomLanguage = document.getElementById('selectCustomLanguage');
    this.selectCustomMood = document.getElementById('selectCustomMood');
    this.selectCustomEra = document.getElementById('selectCustomEra');
    this.inputCustomComposer = document.getElementById('inputCustomComposer');
    this.inputCustomScripture = document.getElementById('inputCustomScripture');
    this.inputCustomDebir = document.getElementById('inputCustomDebir');
    this.inputCustomExternalUrl = document.getElementById('inputCustomExternalUrl');
    this.inputCustomTags = document.getElementById('inputCustomTags');
    this.inputCustomLrc = document.getElementById('inputCustomLrc');
    this.btnApplyCustomTrack = document.getElementById('btnApplyCustomTrack');

    // Public Submission Elements (Automatic Cloudflare R2 Upload)
    this.checkSubmitToPublic = document.getElementById('checkSubmitToPublic');
    this.publicSubmitCheckLabel = document.getElementById('publicSubmitCheckLabel');
    this.publicCloudStatusPanel = document.getElementById('publicCloudStatusPanel');
    this.r2UploadStatusText = document.getElementById('r2UploadStatusText');
    this.r2UploadProgressBar = document.getElementById('r2UploadProgressBar');
    this.r2UploadProgressFill = document.getElementById('r2UploadProgressFill');
    this.formPublicPendingBadge = document.getElementById('formPublicPendingBadge');

    // Admin Modal Elements
    this.adminModal = document.getElementById('adminModal');
    this.adminTabSubmissions = document.getElementById('adminTabSubmissions');
    this.adminTabVideoStudio = document.getElementById('adminTabVideoStudio');
    this.adminSubmissionsSection = document.getElementById('adminSubmissionsSection');
    this.adminVideoStudioSection = document.getElementById('adminVideoStudioSection');
    this.adminSubmissionsList = document.getElementById('adminSubmissionsList');
    this.adminSubmissionsBadge = document.getElementById('adminSubmissionsBadge');
    this.r2StorageUsageText = document.getElementById('r2StorageUsageText');
    this.r2StorageProgressBar = document.getElementById('r2StorageProgressBar');
    this.r2StorageProgressFill = document.getElementById('r2StorageProgressFill');
    this.btnRefreshR2Stats = document.getElementById('btnRefreshR2Stats');
    this.btnOpenR2Cleaner = document.getElementById('btnOpenR2Cleaner');
    this.btnCleanR2Orphans = document.getElementById('btnCleanR2Orphans');
    this.r2CleanerDrawer = document.getElementById('r2CleanerDrawer');
    this.r2CleanerFilters = document.getElementById('r2CleanerFilters');
    this.r2CleanerSearch = document.getElementById('r2CleanerSearch');
    this.r2CleanerSort = document.getElementById('r2CleanerSort');
    this.btnR2SelectSafeJunk = document.getElementById('btnR2SelectSafeJunk');
    this.btnR2SelectOld7d = document.getElementById('btnR2SelectOld7d');
    this.btnR2SelectVisible = document.getElementById('btnR2SelectVisible');
    this.btnR2ClearSelection = document.getElementById('btnR2ClearSelection');
    this.r2CleanerList = document.getElementById('r2CleanerList');
    this.r2CleanerSelectionSummary = document.getElementById('r2CleanerSelectionSummary');
    this.btnCloseR2Cleaner = document.getElementById('btnCloseR2Cleaner');
    this.btnR2DeleteSelected = document.getElementById('btnR2DeleteSelected');

    // Cloud Video Studio Elements
    this.videoStudioCover = document.getElementById('videoStudioCover');
    this.videoStudioTitle = document.getElementById('videoStudioTitle');
    this.videoStudioArtist = document.getElementById('videoStudioArtist');
    this.videoStudioDurationBadge = document.getElementById('videoStudioDurationBadge');
    this.videoStudioFormat = document.getElementById('videoStudioFormat');
    this.videoStudioTheme = document.getElementById('videoStudioTheme');
    this.videoStudioScreenGrid = document.getElementById('videoStudioScreenGrid');
    this.videoStudioBgCard = document.getElementById('videoStudioBgCard');
    this.videoStudioBgContextHint = document.getElementById('videoStudioBgContextHint');
    this.videoStudioBgChips = document.getElementById('videoStudioBgChips');
    this.btnVideoStudioPickBg = document.getElementById('btnVideoStudioPickBg');
    this.videoStudioBgFileInput = document.getElementById('videoStudioBgFileInput');
    this.videoStudioBgFileChip = document.getElementById('videoStudioBgFileChip');
    this.videoStudioBgFileName = document.getElementById('videoStudioBgFileName');
    this.btnVideoStudioClearBg = document.getElementById('btnVideoStudioClearBg');
    this.videoStudioRangeMode = document.getElementById('videoStudioRangeMode');
    this.videoStudioFps = document.getElementById('videoStudioFps');
    this.videoStudioStartField = document.getElementById('videoStudioStartField');
    this.videoStudioEndField = document.getElementById('videoStudioEndField');
    this.videoStudioStartInput = document.getElementById('videoStudioStartInput');
    this.videoStudioEndInput = document.getElementById('videoStudioEndInput');
    this.btnVideoStudioSetStartNow = document.getElementById('btnVideoStudioSetStartNow');
    this.btnVideoStudioSetEndNow = document.getElementById('btnVideoStudioSetEndNow');
    this.videoStudioOnlyClipField = document.getElementById('videoStudioOnlyClipField');
    this.videoStudioOnlyClipLyrics = document.getElementById('videoStudioOnlyClipLyrics');
    this.videoStudioClipIntroField = document.getElementById('videoStudioClipIntroField');
    this.videoStudioClipIntroFx = document.getElementById('videoStudioClipIntroFx');
    this.videoStudioLyricPickerBox = document.getElementById('videoStudioLyricPickerBox');
    this.btnClipPickStart = document.getElementById('btnClipPickStart');
    this.btnClipPickEnd = document.getElementById('btnClipPickEnd');
    this.videoStudioClipSpanBadge = document.getElementById('videoStudioClipSpanBadge');
    this.videoStudioLyricPickerList = document.getElementById('videoStudioLyricPickerList');
    this.videoStudioLyricSize = document.getElementById('videoStudioLyricSize');
    this.videoStudioFontStyle = document.getElementById('videoStudioFontStyle');
    this.videoStudioProgressBar = document.getElementById('videoStudioProgressBar');
    this.videoStudioTextPosition = document.getElementById('videoStudioTextPosition');
    this.videoStudioScrimLevel = document.getElementById('videoStudioScrimLevel');
    this.videoStudioTextPosField = document.getElementById('videoStudioTextPosField');
    this.videoStudioLocalResolution = document.getElementById('videoStudioLocalResolution');
    this.videoStudioScrimField = document.getElementById('videoStudioScrimField');
    this.videoStudioProgressBarField = document.getElementById('videoStudioProgressBarField');
    this.videoStudioTwoToneRow = document.getElementById('videoStudioTwoToneRow');
    this.videoStudioKenBurnsRow = document.getElementById('videoStudioKenBurnsRow');
    this.videoStudioSpectrumRingRow = document.getElementById('videoStudioSpectrumRingRow');
    this.videoStudioClassicBeaconRow = document.getElementById('videoStudioClassicBeaconRow');
    this.videoStudioAlbumPillRow = document.getElementById('videoStudioAlbumPillRow');
    this.btnVideoStudioResetPrefs = document.getElementById('btnVideoStudioResetPrefs');
    this.videoStudioAudioFxChips = document.getElementById('videoStudioAudioFxChips');
    this.videoStudioAudioFxSummary = document.getElementById('videoStudioAudioFxSummary');
    this.videoStudioAudioSpeed = document.getElementById('videoStudioAudioSpeed');
    this.videoStudioAudioSpeedLabel = document.getElementById('videoStudioAudioSpeedLabel');
    this.videoStudioAudioReverb = document.getElementById('videoStudioAudioReverb');
    this.videoStudioAudioWarmth = document.getElementById('videoStudioAudioWarmth');
    this.videoStudioAudioPitchShift = document.getElementById('videoStudioAudioPitchShift');
    this.videoStudioAudio8d = document.getElementById('videoStudioAudio8d');
    this.videoStudioStemModeChips = document.getElementById('videoStudioStemModeChips');
    this.videoStudioStemBadge = document.getElementById('videoStudioStemBadge');
    this.videoStudioStemProgressWrap = document.getElementById('videoStudioStemProgressWrap');
    this.videoStudioStemProgressBar = document.getElementById('videoStudioStemProgressBar');
    this.videoStudioStemProgressPct = document.getElementById('videoStudioStemProgressPct');
    this.videoStudioStemStatus = document.getElementById('videoStudioStemStatus');
    this.videoStudioStemErrorWrap = document.getElementById('videoStudioStemErrorWrap');
    this.videoStudioStemErrorText = document.getElementById('videoStudioStemErrorText');
    this.btnVideoStudioStemRetry = document.getElementById('btnVideoStudioStemRetry');
    this._videoStudioStemCache = new Map();
    this._videoStudioStemMode = 'full';
    this.videoStudioShowLyrics = document.getElementById('videoStudioShowLyrics');
    this.videoStudioPreRollStar = document.getElementById('videoStudioPreRollStar');
    this.videoStudioTwoToneLyrics = document.getElementById('videoStudioTwoToneLyrics');
    this.videoStudioKenBurns = document.getElementById('videoStudioKenBurns');
    this.videoStudioNormalizeAudio = document.getElementById('videoStudioNormalizeAudio');
    this.videoStudioSmoothFades = document.getElementById('videoStudioSmoothFades');
    this.videoStudioFilmGrain = document.getElementById('videoStudioFilmGrain');
    this.videoStudioHighContrast = document.getElementById('videoStudioHighContrast');
    this.videoStudioParticles = document.getElementById('videoStudioParticles');
    this.videoStudioClassicBroadcast = document.getElementById('videoStudioClassicBroadcast');
    this.videoStudioShowWatermark = document.getElementById('videoStudioShowWatermark');
    this.videoStudioShowAlbumPill = document.getElementById('videoStudioShowAlbumPill');
    this.videoStudioAudioReactive = document.getElementById('videoStudioAudioReactive');
    this.videoStudioSpectrumRing = document.getElementById('videoStudioSpectrumRing');
    this.videoStudioLineSweep = document.getElementById('videoStudioLineSweep');
    this.videoStudioEndCard = document.getElementById('videoStudioEndCard');
    this.videoStudioHookText = document.getElementById('videoStudioHookText');
    this.btnPresetTikTokShort = document.getElementById('btnPresetTikTokShort');
    this.btnPresetYouTubeFull = document.getElementById('btnPresetYouTubeFull');
    this.btnVideoStudioCopyCaption = document.getElementById('btnVideoStudioCopyCaption');
    this.videoStudioPreviewSection = document.getElementById('videoStudioPreviewSection');
    this.videoStudioPreviewSizeLabel = document.getElementById('videoStudioPreviewSizeLabel');
    this.videoStudioPreviewStage = document.getElementById('videoStudioPreviewStage');
    this.videoStudioPreviewCanvas = document.getElementById('videoStudioPreviewCanvas');
    this.btnVideoStudioAudioBack1 = document.getElementById('btnVideoStudioAudioBack1');
    this.btnVideoStudioAudioBack5 = document.getElementById('btnVideoStudioAudioBack5');
    this.btnVideoStudioAudioFwd1 = document.getElementById('btnVideoStudioAudioFwd1');
    this.btnVideoStudioAudioFwd5 = document.getElementById('btnVideoStudioAudioFwd5');
    this.videoStudioAudioLeadBar = document.getElementById('videoStudioAudioLeadBar');
    this.videoStudioAudioLeadBadge = document.getElementById('videoStudioAudioLeadBadge');
    this.btnVideoStudioAudioLeadReset = document.getElementById('btnVideoStudioAudioLeadReset');
    this.btnVideoStudioPlayPreview = document.getElementById('btnVideoStudioPlayPreview');
    this.btnVideoStudioAuditionAudio = document.getElementById('btnVideoStudioAuditionAudio');
    this.btnVideoStudioFullscreenPreview = document.getElementById('btnVideoStudioFullscreenPreview');
    this.videoStudioPreviewScrubber = document.getElementById('videoStudioPreviewScrubber');
    this.videoStudioPreviewTimeLabel = document.getElementById('videoStudioPreviewTimeLabel');
    this.videoStudioEstimateBanner = document.getElementById('videoStudioEstimateBanner');
    this.videoStudioEstimateText = document.getElementById('videoStudioEstimateText');
    this.videoStudioGpuBadge = document.getElementById('videoStudioGpuBadge');
    this.videoStudioStatusMsg = document.getElementById('videoStudioStatusMsg');
    this.btnRefreshCloudRenders = document.getElementById('btnRefreshCloudRenders');
    this.btnStartCloudRender = document.getElementById('btnStartCloudRender');
    this.btnStartLocalRender = document.getElementById('btnStartLocalRender');
    this.btnCancelLocalRender = document.getElementById('btnCancelLocalRender');
    this.videoStudioOngoingSection = document.getElementById('videoStudioOngoingSection');
    this.videoStudioOngoingList = document.getElementById('videoStudioOngoingList');
    this.videoStudioReadySection = document.getElementById('videoStudioReadySection');
    this.videoStudioLocalReadyList = document.getElementById('videoStudioLocalReadyList');
    this.videoStudioReadyList = document.getElementById('videoStudioReadyList');
    this.videoStudioHistoryDetails = document.getElementById('videoStudioHistoryDetails');
    this.videoStudioHistorySummary = document.getElementById('videoStudioHistorySummary');
    this.videoStudioHistoryList = document.getElementById('videoStudioHistoryList');

    // Mezmur Details Modal Elements
    this.songDetailsModal = document.getElementById('songDetailsModal');
    this.detailModalCover = document.getElementById('detailModalCover');
    this.detailModalTitle = document.getElementById('detailModalTitle');
    this.detailModalArtist = document.getElementById('detailModalArtist');
    this.detailModalArtistEn = document.getElementById('detailModalArtistEn');
    this.detailModalAlbum = document.getElementById('detailModalAlbum');
    this.detailModalGenreChip = document.getElementById('detailModalGenreChip');
    this.detailModalSeasonChip = document.getElementById('detailModalSeasonChip');
    this.detailModalZemaChip = document.getElementById('detailModalZemaChip');
    this.detailModalLangChip = document.getElementById('detailModalLangChip');
    this.detailModalVocalChip = document.getElementById('detailModalVocalChip');
    this.detailModalLrcChip = document.getElementById('detailModalLrcChip');
    this.detailModalOfflineChip = document.getElementById('detailModalOfflineChip');
    this.detailModalMetaGrid = document.getElementById('detailModalMetaGrid');
    this.detailModalLyricsSnippet = document.getElementById('detailModalLyricsSnippet');
    this.btnDetailModalPlay = document.getElementById('btnDetailModalPlay');
    this.artworkLightboxModal = document.getElementById('artworkLightboxModal');
    this.artworkLightboxImg = document.getElementById('artworkLightboxImg');
    this.artworkLightboxCaption = document.getElementById('artworkLightboxCaption');
    this.btnCloseArtworkLightbox = document.getElementById('btnCloseArtworkLightbox');
    this.btnDetailPlayNow = document.getElementById('btnDetailPlayNow');
    this.detailPlayNowIcon = document.getElementById('detailPlayNowIcon');
    this.detailPlayNowLabel = document.getElementById('detailPlayNowLabel');
    this.btnDetailAddToQueue = document.getElementById('btnDetailAddToQueue');
    this.btnDetailViewLyrics = document.getElementById('btnDetailViewLyrics');
    this.btnDetailToggleFavorite = document.getElementById('btnDetailToggleFavorite');
    this.detailFavLabel = document.getElementById('detailFavLabel');
    this.btnDetailSaveOffline = document.getElementById('btnDetailSaveOffline');
    this.detailSaveLabel = document.getElementById('detailSaveLabel');
    this.btnDetailExternalLink = document.getElementById('btnDetailExternalLink');
    this.detailExternalLinkLabel = document.getElementById('detailExternalLinkLabel');
    this.btnDetailOpenLyricsEditor = document.getElementById('btnDetailOpenLyricsEditor');
    this.btnDetailEditSong = document.getElementById('btnDetailEditSong');

    // Community Metadata & Lyrics Review Modal
    this.editSongReviewModal = document.getElementById('editSongReviewModal');
    this.formEditSongReview = document.getElementById('formEditSongReview');
    this.inputEditReviewTitle = document.getElementById('inputEditReviewTitle');
    this.inputEditReviewTitleEn = document.getElementById('inputEditReviewTitleEn');
    this.selectEditReviewArtist = document.getElementById('selectEditReviewArtist');
    this.editReviewNewArtistWrap = document.getElementById('editReviewNewArtistWrap');
    this.inputEditReviewArtist = document.getElementById('inputEditReviewArtist');
    this.inputEditReviewArtistEn = document.getElementById('inputEditReviewArtistEn');
    this.selectEditReviewAlbum = document.getElementById('selectEditReviewAlbum');
    this.editReviewNewAlbumWrap = document.getElementById('editReviewNewAlbumWrap');
    this.inputEditReviewAlbum = document.getElementById('inputEditReviewAlbum');
    this.selectEditReviewGenre = document.getElementById('selectEditReviewGenre');
    this.inputEditReviewYear = document.getElementById('inputEditReviewYear');
    this.inputEditReviewTrackNumber = document.getElementById('inputEditReviewTrackNumber');
    this.selectEditReviewSeason = document.getElementById('selectEditReviewSeason');
    this.inputEditReviewFeast = document.getElementById('inputEditReviewFeast');
    this.selectEditReviewZema = document.getElementById('selectEditReviewZema');
    this.selectEditReviewVocal = document.getElementById('selectEditReviewVocal');
    this.selectEditReviewLanguage = document.getElementById('selectEditReviewLanguage');
    this.selectEditReviewMood = document.getElementById('selectEditReviewMood');
    this.selectEditReviewEra = document.getElementById('selectEditReviewEra');
    this.inputEditReviewComposer = document.getElementById('inputEditReviewComposer');
    this.inputEditReviewScripture = document.getElementById('inputEditReviewScripture');
    this.inputEditReviewDebir = document.getElementById('inputEditReviewDebir');
    this.inputEditReviewExternalUrl = document.getElementById('inputEditReviewExternalUrl');
    this.inputEditReviewTags = document.getElementById('inputEditReviewTags');
    this.editReviewCoverBox = document.getElementById('editReviewCoverBox');
    this.editReviewCoverImg = document.getElementById('editReviewCoverImg');
    this.btnUploadEditReviewCover = document.getElementById('btnUploadEditReviewCover');
    this.btnResetEditReviewCover = document.getElementById('btnResetEditReviewCover');
    this.inputEditReviewCoverFile = document.getElementById('inputEditReviewCoverFile');
    this.inputEditReviewCover = document.getElementById('inputEditReviewCover');
    this.inputEditReviewLrc = document.getElementById('inputEditReviewLrc');
    this.inputEditReviewLrcFile = document.getElementById('inputEditReviewLrcFile');
    this.btnEditReviewOpenSyncStudio = document.getElementById('btnEditReviewOpenSyncStudio');
    this.inputEditReviewNote = document.getElementById('inputEditReviewNote');
    this.btnCancelEditReview = document.getElementById('btnCancelEditReview');
    this.btnSubmitEditReview = document.getElementById('btnSubmitEditReview');
    this.editReviewErrorMsg = document.getElementById('editReviewErrorMsg');
    this.editReviewCurrentArt = document.getElementById('editReviewCurrentArt');
    this.editReviewCurrentTitle = document.getElementById('editReviewCurrentTitle');
    this.editReviewCurrentArtist = document.getElementById('editReviewCurrentArtist');

    // Attribution Watermark Overlay (Active in Fullscreen Record Mode)
    this.tiktokWatermark = document.getElementById('tiktokWatermark');
  }

  handleUserAuthenticated(user, isAdmin) {
    this.currentUser = user;
    this.isAdmin = isAdmin;

    if (user) {
      if (this._lastAnalyticsUid !== user.uid) {
        this._lastAnalyticsUid = user.uid;
        FirebaseService.trackEvent('login', {
          method: 'google',
          is_admin: isAdmin
        });
      }
      if (this.btnGoogleSignIn) this.btnGoogleSignIn.style.display = 'none';
      if (this.userProfilePill) {
        this.userProfilePill.style.display = 'inline-flex';
        this.userProfilePill.title = user.displayName ? `${user.displayName} — Account Profile` : 'Account Profile';
        if (this.userAvatarImg) {
          const fallbackAvatar = this._makeInitialAvatarSvg(user.displayName || user.email || 'U');
          this.userAvatarImg.alt = user.displayName || 'Account Profile';
          this.userAvatarImg.onerror = () => {
            this.userAvatarImg.onerror = null;
            this.userAvatarImg.src = fallbackAvatar;
          };
          this.userAvatarImg.src = user.photoURL || fallbackAvatar;
          this.userAvatarImg.style.display = 'block';
        }
      }
      if (this.settingsAuthSignedOut) this.settingsAuthSignedOut.style.display = 'none';
      if (this.settingsAuthSignedIn) this.settingsAuthSignedIn.style.display = 'flex';
      if (this.settingsUserName) this.settingsUserName.textContent = user.displayName || user.email || 'ELM Member';
      if (this.settingsUserEmail) this.settingsUserEmail.textContent = user.email || '';
      if (this.settingsUserAvatar) {
        if (user.photoURL) {
          this.settingsUserAvatar.src = user.photoURL;
          this.settingsUserAvatar.style.display = 'block';
        } else {
          this.settingsUserAvatar.style.display = 'none';
        }
      }
      if (this.settingsAdminRow) {
        this.settingsAdminRow.style.display = isAdmin ? 'flex' : 'none';
      }
      if (this.btnTopBarVideoStudio) {
        this.btnTopBarVideoStudio.style.display = isAdmin ? 'inline-flex' : 'none';
      }
      this.initCloudSync(user.uid);
      this.myParticipant = Storage.getParticipant(user);
      if (this.currentParticipantNameLabel) {
        this.currentParticipantNameLabel.textContent = this.myParticipant.name;
      }
    } else {
      if (this.btnGoogleSignIn) this.btnGoogleSignIn.style.display = 'inline-flex';
      if (this.userProfilePill) this.userProfilePill.style.display = 'none';
      if (this.settingsAuthSignedOut) this.settingsAuthSignedOut.style.display = 'flex';
      if (this.settingsAuthSignedIn) this.settingsAuthSignedIn.style.display = 'none';
      if (this.settingsAdminRow) this.settingsAdminRow.style.display = 'none';
      if (this.btnTopBarVideoStudio) this.btnTopBarVideoStudio.style.display = 'none';
      if (this.userSyncUnsubscribe) {
        this.userSyncUnsubscribe();
        this.userSyncUnsubscribe = null;
      }
      this._lastRemoteTheme = null;
      this._lastRemotePrefsSnapshot = null;
    }

    // Show Admin Badge if Admin
    if (this.btnDeleteArtist) this.btnDeleteArtist.style.display = isAdmin ? 'inline-flex' : 'none';
    if (this.btnDeleteAlbum) this.btnDeleteAlbum.style.display = isAdmin ? 'inline-flex' : 'none';
    if (this.btnDeleteEntity) this.btnDeleteEntity.style.display = isAdmin ? 'inline-flex' : 'none';
    if (isAdmin) {
      if (this.publicSubmitCheckLabel) {
        this.publicSubmitCheckLabel.textContent = 'Directly publish to Global Catalog (Admin)';
      }
      this.checkPendingSubmissionsCount();
    } else {
      if (this.publicSubmitCheckLabel) {
        this.publicSubmitCheckLabel.textContent = 'Submit for Public Catalog (Admin Review)';
      }
    }
    this.updatePublicSubmitButtonState();

    this.renderHomePage();
    if (this.currentView === 'library') {
      this.renderLibraryView();
    }
  }

  initAuth() {
    try {
      // Check redirect result on mobile devices
      if (FirebaseService.checkRedirectResult) {
        FirebaseService.checkRedirectResult().then(user => {
          if (user) {
            this.handleUserAuthenticated(user, FirebaseService.isAdmin(user));
          }
        }).catch(err => console.warn('Redirect check error:', err));
      }

      FirebaseService.onAuthChanged(async (user, isAdmin) => {
        this._initialAuthResolved = true;
        this.handleUserAuthenticated(user, isAdmin);
        if (user && this.authPrompt) {
          const wasAuthModalOpen = this.authPrompt.isOpen();
          this.authPrompt.markCompleted('auth');
          if (wasAuthModalOpen) {
            this.authPrompt.close();
            setTimeout(() => this.maybeStartTourIfNew(), 260);
          }
        }
        this.maybeShowOnboarding();
      });
    } catch (e) {
      console.warn('initAuth initialization error:', e);
      this._initialAuthResolved = true;
      this.maybeShowOnboarding();
    }
  }

  async checkPendingSubmissionsCount() {
    if (!this.isAdmin) return;
    try {
      const submissions = await FirebaseService.getSubmissions();
      const count = submissions.length;
      if (this.adminSubmissionsBadge) {
        this.adminSubmissionsBadge.textContent = count;
        this.adminSubmissionsBadge.style.display = count > 0 ? 'inline-block' : 'none';
      }
      if (this.settingsAdminPendingBadge) {
        this.settingsAdminPendingBadge.textContent = count;
        this.settingsAdminPendingBadge.style.display = count > 0 ? 'inline-block' : 'none';
      }
      if (this.desktopPendingDot) {
        this.desktopPendingDot.style.display = count > 0 ? 'inline-block' : 'none';
      }
      if (this.mobilePendingDot) {
        this.mobilePendingDot.style.display = count > 0 ? 'inline-block' : 'none';
      }
    } catch (e) {
      console.warn('Pending count check error:', e);
    }
  }

  // --------------------------------------------------------------------------
  // Client-Side Routing (History API + Deep Links + 404 View)
  // --------------------------------------------------------------------------
  _getCurrentBrowserRoute() {
    if (typeof window === 'undefined') return parseRoute('/');
    return parseRoute(window.location.pathname || '/', window.location.search || '');
  }

  _isSubDetailOpen() {
    if (this.singleArtistView && this.singleArtistView.style.display !== 'none') return true;
    if (this.singleAlbumView && this.singleAlbumView.style.display !== 'none') return true;
    if (this.singlePlaylistView && this.singlePlaylistView.style.display !== 'none') return true;
    if (this._isTrackFormOpen) return true;
    return false;
  }

  _getRouteForLibraryTab(tab = this.currentLibraryTab) {
    switch (tab) {
      case 'artists':
        return { name: 'zemarian', tab: 'library', libraryTab: 'artists' };
      case 'albums':
        return { name: 'collections', tab: 'library', libraryTab: 'albums' };
      case 'playlists':
        return { name: 'playlists', tab: 'library', libraryTab: 'playlists' };
      case 'offline':
        return { name: 'offline', tab: 'library', libraryTab: 'offline' };
      case 'global':
      default:
        return { name: 'mezmurs', tab: 'library', libraryTab: 'global' };
    }
  }

  _syncUrl(route, { push = true, replace = false, titleLabel = '' } = {}) {
    if (typeof window === 'undefined' || this.isRenderMode) return;
    const title = getRouteTitle(route, titleLabel);
    document.title = title;
    if (this._isApplyingRoute) return;
    this._pendingDeepLinkRoute = null;

    const targetPath = buildPath(route);
    const currentFull = `${window.location.pathname || '/'}${window.location.search || ''}`;
    if (currentFull === targetPath) return;

    try {
      if (replace) {
        window.history.replaceState({ elmRoute: targetPath }, title, targetPath);
      } else if (push) {
        window.history.pushState({ elmRoute: targetPath }, title, targetPath);
      }
    } catch (e) {
      console.warn('History update skipped:', e);
    }
  }

  _initRouterState() {
    if (typeof window === 'undefined' || this.isRenderMode) return;
    const initialRoute = this._getCurrentBrowserRoute();
    if (initialRoute.name !== 'not-found') {
      const canonicalFull = buildPath(initialRoute);
      const currentFull = `${window.location.pathname || '/'}${window.location.search || ''}`;
      if (currentFull !== canonicalFull && !window.location.search.includes('syncdebug=')) {
        try {
          window.history.replaceState({ elmRoute: canonicalFull }, getRouteTitle(initialRoute), canonicalFull);
        } catch {}
      }
    }
    this.applyRoute(initialRoute, { isInitial: true });
    window.addEventListener('popstate', () => {
      const route = this._getCurrentBrowserRoute();
      this.applyRoute(route, { isInitial: false });
    });
  }

  _openRoomFromRoute(roomCode, mode = '') {
    const cleanCode = String(roomCode || '').trim().toUpperCase();
    if (!cleanCode) return;
    if (mode === 'local') {
      this.syncMode = 'local';
    } else if (mode === 'cloud') {
      this.syncMode = 'cloud';
    }
    const suffix = cleanCode.replace(/^ETHIO-?/i, '').replace(/[^A-Z0-9]/g, '').slice(0, 4);
    if (this.inputJoinRoomCode) this.inputJoinRoomCode.value = suffix;
    this.openListenTogetherModal();
    setTimeout(() => {
      this.handleJoinRoom(cleanCode);
    }, 800);
  }

  showNotFoundView({ path = '', title = 'Page Not Found', message = '' } = {}) {
    this.closeSongDetailsModal({ skipUrlSync: true });
    if (this.notFoundTitle) this.notFoundTitle.textContent = title || 'Page Not Found';
    if (this.notFoundMessage) {
      this.notFoundMessage.textContent = message || "We couldn't find the page or Mezmur you were looking for.";
    }
    if (this.notFoundPathBadge) {
      const displayPath = String(path || '').trim();
      if (displayPath) {
        this.notFoundPathBadge.textContent = displayPath;
        this.notFoundPathBadge.style.display = 'inline-block';
      } else {
        this.notFoundPathBadge.textContent = '';
        this.notFoundPathBadge.style.display = 'none';
      }
    }
    this.switchTab('not-found', { skipUrlSync: true });
    document.title = getRouteTitle({ name: 'not-found' });
  }

  applyRoute(route, { isInitial = false } = {}) {
    if (!route || this.isRenderMode) return;
    this._isApplyingRoute = true;
    try {
      if (route.name !== 'mezmur-detail') {
        this.closeSongDetailsModal({ skipUrlSync: true });
      }
      if (route.name !== 'upload') {
        this._isTrackFormOpen = false;
      }

      if (route.name === 'not-found') {
        this._pendingDeepLinkRoute = null;
        this.showNotFoundView({ path: route.missingPath || route.canonicalPath });
        return;
      }

      if (route.name === 'home') {
        this._pendingDeepLinkRoute = null;
        this.switchTab('home', { skipUrlSync: true });
        document.title = getRouteTitle(route);
        return;
      }

      if (route.name === 'settings') {
        this._pendingDeepLinkRoute = null;
        this.switchTab('settings', { skipUrlSync: true });
        document.title = getRouteTitle(route);
        return;
      }

      if (route.name === 'room') {
        this.switchTab('home', { skipUrlSync: true });
        document.title = getRouteTitle(route);
        if (isInitial) {
          this._pendingDeepLinkRoute = route;
        } else {
          this._openRoomFromRoute(route.roomCode, route.mode);
        }
        return;
      }

      if (route.name === 'lyrics') {
        this.switchTab('lyrics', { skipUrlSync: true });
        if (route.entityId) {
          this._pendingDeepLinkRoute = route;
          this._resolvePendingDeepLink({ isFinal: !isInitial && !this._isCatalogLoading });
        } else {
          this._pendingDeepLinkRoute = null;
          document.title = getRouteTitle(route, this.currentTrack?.title || '');
        }
        return;
      }

      if (route.name === 'upload') {
        this._pendingDeepLinkRoute = null;
        this.currentLibraryTab = 'global';
        this.switchTab('library', { skipUrlSync: true });
        this.showTrackForm(null, { skipUrlSync: true });
        document.title = getRouteTitle(route);
        return;
      }

      // Library routes (/mezmurs, /zemarian, /collections, /playlists, /offline & details)
      const targetLibTab = route.libraryTab || 'global';
      this.currentLibraryTab = targetLibTab;
      this.switchTab('library', { skipUrlSync: true });
      this.switchLibraryTab(targetLibTab, { skipUrlSync: true });

      const hasEntity = Boolean(route.entityId);
      if (!hasEntity) {
        this._pendingDeepLinkRoute = null;
        document.title = getRouteTitle(route);
        return;
      }

      this._pendingDeepLinkRoute = route;
      this._resolvePendingDeepLink({ isFinal: !isInitial && !this._isCatalogLoading });
    } finally {
      this._isApplyingRoute = false;
    }
  }

  async _resolvePendingDeepLink({ isFinal = false } = {}) {
    const route = this._pendingDeepLinkRoute;
    if (!route) return false;

    if (route.name === 'room') {
      this._pendingDeepLinkRoute = null;
      this._openRoomFromRoute(route.roomCode, route.mode);
      return false;
    }

    if (route.name === 'playlist-smart') {
      this._pendingDeepLinkRoute = null;
      this.openSmartPlaylist(route.entityId === 'recent' ? 'recent' : 'liked', { skipUrlSync: true });
      document.title = getRouteTitle(route);
      return false;
    }

    if (route.name === 'playlist-detail') {
      const opened = this.openPlaylistDetail(route.entityId, { skipUrlSync: true });
      if (opened) {
        this._pendingDeepLinkRoute = null;
        document.title = getRouteTitle(route, this.activePlaylist?.title || '');
        return false;
      }
      if (isFinal) {
        this._pendingDeepLinkRoute = null;
        this.showNotFoundView({
          path: route.canonicalPath,
          title: 'Playlist Not Found',
          message: 'This playlist may have been deleted or lives on another device.'
        });
      }
      return false;
    }

    if (route.name === 'zemari-detail') {
      const opened = this.openArtistDetail(route.entityId, { skipUrlSync: true });
      if (opened) {
        this._pendingDeepLinkRoute = null;
        document.title = getRouteTitle(route, this._activeArtistEntity?.name || '');
        return false;
      }
      if (isFinal) {
        this._pendingDeepLinkRoute = null;
        this.showNotFoundView({
          path: route.canonicalPath,
          title: 'Zemari Not Found',
          message: 'We could not find that Zemari or Choir in the catalog.'
        });
      }
      return false;
    }

    if (route.name === 'collection-detail') {
      const opened = this.openAlbumDetail(route.entityId, { skipUrlSync: true });
      if (opened) {
        this._pendingDeepLinkRoute = null;
        document.title = getRouteTitle(route, this._activeAlbumEntity?.title || '');
        return false;
      }
      if (isFinal) {
        this._pendingDeepLinkRoute = null;
        this.showNotFoundView({
          path: route.canonicalPath,
          title: 'Collection Not Found',
          message: 'We could not find that Collection or Album in the catalog.'
        });
      }
      return false;
    }

    if (route.name === 'mezmur-detail' || (route.name === 'lyrics' && route.entityId)) {
      const pool = this._getUniqueTrackPool();
      const target = pool.find((t) => t && t.id === route.entityId) || null;
      if (target) {
        this._pendingDeepLinkRoute = null;
        if (route.name === 'lyrics') {
          this.setQueue(pool, Math.max(0, pool.findIndex((t) => t.id === target.id)));
          await this.loadTrack(target, false);
          this.switchTab('lyrics', { skipUrlSync: true });
          document.title = getRouteTitle(route, target.title || '');
          return true;
        }
        this.openSongDetails(target, { skipUrlSync: true });
        document.title = getRouteTitle(route, target.title || '');
        return false;
      }
      if (isFinal) {
        this._pendingDeepLinkRoute = null;
        this.showNotFoundView({
          path: route.canonicalPath,
          title: 'Mezmur Not Found',
          message: 'This Mezmur could not be found in the cloud archive or your offline library.'
        });
      }
      return false;
    }

    return false;
  }

  switchTab(tabId, { skipUrlSync = false, replaceHistory = false } = {}) {
    if (tabId === 'stage') tabId = 'lyrics';
    this.currentView = tabId;
    if (this.appEl) {
      this.appEl.setAttribute('data-active-tab', tabId);
      this.appEl.classList.toggle('tab-lyrics-active', tabId === 'lyrics');
    }
    if (this.btnToggleFullscreen) {
      this.btnToggleFullscreen.style.display = tabId === 'lyrics' ? 'inline-flex' : 'none';
    }

    // Toggle active class on navigation tabs (desktop and mobile) & slide glass indicator
    document.querySelectorAll('.desktop-nav-tabs .nav-tab-btn, .mobile-bottom-nav .bottom-nav-item').forEach(btn => {
      if (btn.getAttribute('data-tab') === tabId) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });
    this._updateNavGlassIndicators(false);

    // Toggle Tab Views
    const tabMap = {
      home: this.tabViewHome || document.getElementById('tabViewHome'),
      library: this.tabViewLibrary || document.getElementById('tabViewLibrary'),
      lyrics: this.tabViewLyrics || document.getElementById('tabViewLyrics'),
      settings: this.tabViewSettings || document.getElementById('tabViewSettings'),
      'not-found': this.tabViewNotFound || document.getElementById('tabViewNotFound')
    };

    Object.entries(tabMap).forEach(([id, el]) => {
      if (!el) return;
      if (id === tabId) {
        el.style.display = 'flex';
        el.classList.add('active');
      } else {
        el.style.display = 'none';
        el.classList.remove('active');
      }
    });

    if (tabId === 'home') {
      if (this._homeDirty) {
        this.renderHomePage();
      } else {
        this.updateHeroState();
        this.syncDynamicPlayButtons();
      }
    } else if (tabId === 'library') {
      this.renderLibraryView();
    }

    if (tabId === 'lyrics') {
      this._syncPlayerDockMode();
      requestAnimationFrame(() => {
        if (this.lyricsViewport) {
          const h = this.lyricsViewport.offsetHeight;
          if (h > 0) this._lyricsViewportHeight = h;
        }
        this._measureLyricPositions();
        this.syncLyrics(this.player.currentTime, true);
      });
    } else {
      this._syncPlayerDockMode();
      if (tabId === 'settings') {
        this.renderSettingsView();
      }
    }

    if (this.ambientParticles) {
      this.ambientParticles.setActiveContext({
        isLyricsTab: tabId === 'lyrics',
        isPlaying: !!(this.player && this.player.isPlaying)
      });
    }

    if (this.tiktokWatermark) {
      const isFs = !!(document.fullscreenElement || document.webkitFullscreenElement || (this.appEl && this.appEl.classList.contains('is-fullscreen')));
      this.tiktokWatermark.style.display = (isFs && tabId === 'lyrics') ? 'block' : 'none';
    }

    if (!skipUrlSync) {
      if (tabId === 'home') {
        this._syncUrl({ name: 'home' }, { replace: replaceHistory });
      } else if (tabId === 'library') {
        this._syncUrl(this._getRouteForLibraryTab(this.currentLibraryTab), { replace: replaceHistory });
      } else if (tabId === 'lyrics') {
        this._syncUrl(
          { name: 'lyrics', entityId: this.currentTrack?.id || null },
          { replace: replaceHistory, titleLabel: this.currentTrack?.title || '' }
        );
      } else if (tabId === 'settings') {
        this._syncUrl({ name: 'settings' }, { replace: replaceHistory });
      }
    }
  }

  _updateNavGlassIndicators(instant = false) {
    const syncContainer = (navSel, btnSel) => {
      const nav = document.querySelector(navSel);
      if (!nav) return;
      const indicator = nav.querySelector('.nav-glass-indicator');
      const activeBtn = nav.querySelector(btnSel);
      if (!indicator) return;
      if (!activeBtn) {
        indicator.style.opacity = '0';
        return;
      }
      const w = activeBtn.offsetWidth;
      const x = activeBtn.offsetLeft;
      if (w <= 0) return;
      if (instant) indicator.classList.add('is-instant');
      indicator.style.width = `${w}px`;
      indicator.style.transform = `translate3d(${x}px, 0, 0)`;
      indicator.style.opacity = '1';
      if (instant) {
        indicator.offsetWidth;
        indicator.classList.remove('is-instant');
      }
    };
    requestAnimationFrame(() => {
      syncContainer('.desktop-nav-tabs', '.nav-tab-btn.active');
      syncContainer('.mobile-bottom-nav', '.bottom-nav-item.active');
    });
  }

  switchView(viewName) {
    this.switchTab(viewName);
  }

  renderLibraryView() {
    this.showTrackList();
    this.rebuildCatalogIndex();
    const query = this.inputCatalogSearch ? this.inputCatalogSearch.value.trim().toLowerCase() : '';
    if (this.currentLibraryTab === 'artists') {
      this.renderArtistsDirectory(query);
    } else if (this.currentLibraryTab === 'albums') {
      this.renderAlbumsDirectory(query);
    } else if (this.currentLibraryTab === 'playlists') {
      this.renderPlaylists();
    } else if (this.currentLibraryTab === 'offline') {
      this.renderOfflineLibrary(query);
    } else {
      this.renderPublicCatalog(query);
    }
  }

  renderSettingsView() {
    if (this.currentUser) {
      if (this.settingsAuthSignedOut) this.settingsAuthSignedOut.style.display = 'none';
      if (this.settingsAuthSignedIn) this.settingsAuthSignedIn.style.display = 'flex';
      if (this.settingsUserName) this.settingsUserName.textContent = this.currentUser.displayName || 'Google User';
      if (this.settingsUserEmail) this.settingsUserEmail.textContent = this.currentUser.email || '';
      if (this.settingsUserAvatar) {
        if (this.currentUser.photoURL) {
          this.settingsUserAvatar.src = this.currentUser.photoURL;
          this.settingsUserAvatar.style.display = 'block';
        } else {
          this.settingsUserAvatar.style.display = 'none';
        }
      }
      if (this.settingsAdminRow) {
        this.settingsAdminRow.style.display = this.isAdmin ? 'flex' : 'none';
      }
    } else {
      if (this.settingsAuthSignedOut) this.settingsAuthSignedOut.style.display = 'flex';
      if (this.settingsAuthSignedIn) this.settingsAuthSignedIn.style.display = 'none';
      if (this.settingsAdminRow) this.settingsAdminRow.style.display = 'none';
      if (this.btnTopBarVideoStudio) this.btnTopBarVideoStudio.style.display = 'none';
    }

    this.initThemeSystem();

    const appVersionBadge = document.getElementById('appVersionBadge');
    if (appVersionBadge) appVersionBadge.textContent = this.appVersion;
    const swCacheStatusLabel = document.getElementById('swCacheStatusLabel');
    if (swCacheStatusLabel) swCacheStatusLabel.textContent = `Cache ${this.cacheVersion} (Active)`;
    if (this.selectEqPreset && this.player?.equalizer) {
      this.selectEqPreset.value = this.player.equalizer.preset || 'flat';
      CustomDropdown.sync(this.selectEqPreset);
    }
    this._syncSettingsAudioFxUI();
    this._refreshOfflineStorageManager();
  }

  async _refreshOfflineStorageManager() {
    const localList = Array.isArray(this.tracks) ? this.tracks : [];
    const downloadedCount = localList.filter((t) => t && t.isDownloaded).length;
    const customCount = localList.filter((t) => t && !t.isDownloaded).length;
    if (this.storageDownloadedCount) {
      this.storageDownloadedCount.textContent = `${downloadedCount} download${downloadedCount === 1 ? '' : 's'}`;
    }
    if (this.storageCustomCount) {
      this.storageCustomCount.textContent = `${customCount} upload${customCount === 1 ? '' : 's'}`;
    }
    if (this.storageQuotaLabel) {
      if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.estimate) {
        try {
          const est = await navigator.storage.estimate();
          const usedMb = ((est.usage || 0) / (1024 * 1024)).toFixed(1);
          const quotaMb = est.quota ? Math.round(est.quota / (1024 * 1024)) : 0;
          this.storageQuotaLabel.textContent = quotaMb > 0
            ? `Using ${usedMb} MB of ${quotaMb >= 1024 ? `${(quotaMb / 1024).toFixed(1)} GB` : `${quotaMb} MB`} browser storage`
            : `Using ${usedMb} MB local offline storage`;
        } catch {
          this.storageQuotaLabel.textContent = `${localList.length} total offline tracks stored on device`;
        }
      } else {
        this.storageQuotaLabel.textContent = `${localList.length} total offline tracks stored on device`;
      }
    }
  }

  openAdminModal(defaultTab = 'submissions') {
    if (this.adminModal) {
      this.adminModal.classList.add('active');
      this.switchAdminTab(defaultTab);
      this.loadAdminSubmissions();
      this.refreshR2StorageAudit(false);
    }
  }

  initEvents() {
    // Initialize sliding nav glass indicators on load & resize
    this._updateNavGlassIndicators(true);
    window.addEventListener('resize', () => {
      this._updateNavGlassIndicators(true);
      if (this._lyricResizeTimer) clearTimeout(this._lyricResizeTimer);
      this._lyricResizeTimer = setTimeout(() => {
        if (this.currentView === 'lyrics' || this.currentView === 'stage') {
          this._measureLyricPositions();
          this.syncLyrics(this.player ? this.player.currentTime : 0, true, false);
        }
      }, 120);
    }, { passive: true });

    // Tab Navigation (Desktop & Mobile-First)
    document.querySelectorAll('[data-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        const tabId = btn.getAttribute('data-tab');
        if (tabId) this.switchTab(tabId);
      });
    });

    // Brand Logo -> Home
    if (this.brandBadge) {
      this.brandBadge.style.cursor = 'pointer';
      this.brandBadge.addEventListener('click', () => {
        this.switchTab('home');
      });
    }

    // 404 Not Found Page Actions
    if (this.btnNotFoundHome) {
      this.btnNotFoundHome.addEventListener('click', () => this.switchTab('home'));
    }
    if (this.btnNotFoundZemarian) {
      this.btnNotFoundZemarian.addEventListener('click', () => this.navigateToLibrarySection('artists'));
    }
    if (this.btnNotFoundMezmurs) {
      this.btnNotFoundMezmurs.addEventListener('click', () => this.navigateToLibrarySection('global'));
    }
    if (this.btnNotFoundBack) {
      this.btnNotFoundBack.addEventListener('click', () => {
        if (window.history.length > 1) {
          window.history.back();
        } else {
          this.switchTab('home');
        }
      });
    }

    // Clicking mini-player artwork opens Song Details (or Lyrics on mobile mini-bar)
    if (this.playerMiniArtWrap) {
      this.playerMiniArtWrap.addEventListener('click', (e) => {
        const isMiniBar = this.playerBarDock && this.playerBarDock.classList.contains('is-collapsed');
        if (isMiniBar) {
          return; // Let tap bubble to dockTrackInfo -> opens Lyrics in 1 tap
        }
        if (this.currentTrack) {
          e.stopPropagation();
          this.openSongDetails(this.currentTrack);
        }
      });
    }

    // Clicking dock track info ALWAYS opens Lyrics Stage in 1 tap/click
    if (this.dockTrackInfo) {
      this.dockTrackInfo.addEventListener('click', () => {
        this.switchTab('lyrics');
      });
    }

    // Toggle player dock between Mini-Bar and Full Controller in 1 tap/click on any tab (Mobile & PC)
    if (this.btnDockCollapse) {
      this.btnDockCollapse.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.playerBarDock) {
          const isCollapsed = this.playerBarDock.classList.toggle('is-collapsed');
          if (this.appEl) this.appEl.classList.toggle('dock-is-mini', isCollapsed);
          this.btnDockCollapse.title = isCollapsed ? 'Expand Player Controls' : 'Minimize Player';
          if (this.currentView === 'lyrics') {
            requestAnimationFrame(() => {
              this._measureLyricPositions();
              if (!this._manualScrollActive) this.syncLyrics(this.player.currentTime, true, false);
            });
          }
        }
      });
    }

    if (this.btnDockMiniPlay) {
      this.btnDockMiniPlay.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.isGuestLocked('playback')) return;
        this.player.togglePlay();
      });
    }
    if (this.btnDockMiniNext) {
      this.btnDockMiniNext.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.isGuestLocked('tracks')) return;
        this.playNextTrack();
      });
    }
    if (this.btnDockFavorite) {
      this.btnDockFavorite.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.currentTrack) this.toggleTrackFavorite(this.currentTrack.id);
      });
    }
    if (this.btnManualSyncNow) {
      this.btnManualSyncNow.addEventListener('click', async () => {
        await this.triggerManualSync();
      });
    }
    if (this.userProfilePill) {
      this.userProfilePill.addEventListener('click', () => this.switchTab('settings'));
    }

    // Settings View Triggers
    if (this.btnSettingsGoogleSignIn) {
      this.btnSettingsGoogleSignIn.addEventListener('click', async () => {
        try {
          const user = await FirebaseService.loginWithGoogle();
          if (user) {
            this.handleUserAuthenticated(user, FirebaseService.isAdmin(user));
          }
        } catch (err) {
          AppDialog.alert({
            title: 'Google Sign-In',
            message: err.message || 'Please check your internet connection and try again.'
          });
        }
      });
    }
    if (this.btnSettingsSignOut) {
      this.btnSettingsSignOut.addEventListener('click', async () => {
        await FirebaseService.logout();
        this.handleUserAuthenticated(null, false);
      });
    }
    if (this.btnOpenAdminStudioFromSettings) {
      this.btnOpenAdminStudioFromSettings.addEventListener('click', () => {
        this.openAdminModal('submissions');
      });
    }
    if (this.btnOpenVideoStudioFromSettings) {
      this.btnOpenVideoStudioFromSettings.addEventListener('click', () => {
        this.openVideoStudioModal();
      });
    }
    if (this.btnTopBarVideoStudio) {
      this.btnTopBarVideoStudio.addEventListener('click', () => {
        this.openVideoStudioModal();
      });
    }
    if (this.adminTabSubmissions) {
      this.adminTabSubmissions.addEventListener('click', () => this.switchAdminTab('submissions'));
    }
    if (this.adminTabVideoStudio) {
      this.adminTabVideoStudio.addEventListener('click', () => this.switchAdminTab('video'));
    }
    if (this.btnRefreshR2Stats) {
      this.btnRefreshR2Stats.addEventListener('click', () => this.refreshR2StorageAudit(true));
    }
    if (this.btnOpenR2Cleaner) {
      this.btnOpenR2Cleaner.addEventListener('click', () => this.toggleR2CleanerDrawer());
    }
    if (this.btnCloseR2Cleaner) {
      this.btnCloseR2Cleaner.addEventListener('click', () => this.toggleR2CleanerDrawer(false));
    }
    if (this.btnCleanR2Orphans) {
      this.btnCleanR2Orphans.addEventListener('click', () => this.cleanOrphanedR2Files());
    }
    if (this.r2CleanerSearch) {
      this.r2CleanerSearch.addEventListener('input', () => {
        this._r2CleanerQuery = this.r2CleanerSearch.value || '';
        this.renderR2CleanerList();
      });
    }
    if (this.r2CleanerSort) {
      this.r2CleanerSort.addEventListener('change', () => {
        this._r2CleanerSort = this.r2CleanerSort.value || 'size-desc';
        this.renderR2CleanerList();
      });
    }
    if (this.r2CleanerFilters) {
      this.r2CleanerFilters.addEventListener('click', (e) => {
        const chip = e.target.closest('.r2-filter-chip');
        if (!chip) return;
        this._r2CleanerFilter = chip.dataset.filter || 'all';
        this.renderR2CleanerList();
      });
    }
    if (this.r2CleanerList) {
      this.r2CleanerList.addEventListener('change', (e) => {
        const cb = e.target.closest('input[type="checkbox"][data-r2-key]');
        if (!cb) return;
        if (!this._r2SelectedKeys) this._r2SelectedKeys = new Set();
        const key = cb.dataset.r2Key;
        if (cb.checked) this._r2SelectedKeys.add(key);
        else this._r2SelectedKeys.delete(key);
        const row = cb.closest('.r2-cleaner-row');
        if (row) row.classList.toggle('is-selected', cb.checked);
        this._updateR2CleanerSelectionSummary();
      });
    }
    if (this.btnR2SelectSafeJunk) {
      this.btnR2SelectSafeJunk.addEventListener('click', () => {
        const items = Array.isArray(this._r2CleanableItems) ? this._r2CleanableItems : [];
        this._r2SelectedKeys = new Set(items.filter((i) => i.safeJunk).map((i) => i.key));
        this.renderR2CleanerList();
      });
    }
    if (this.btnR2SelectOld7d) {
      this.btnR2SelectOld7d.addEventListener('click', () => {
        if (!this._r2SelectedKeys) this._r2SelectedKeys = new Set();
        const cutoffMs = Date.now() - 7 * 24 * 3600 * 1000;
        const visible = this._getFilteredR2CleanerItems();
        visible.forEach((item) => {
          if (item.uploadedMs > 0 && item.uploadedMs < cutoffMs) {
            this._r2SelectedKeys.add(item.key);
          }
        });
        this.renderR2CleanerList();
      });
    }
    if (this.btnR2SelectVisible) {
      this.btnR2SelectVisible.addEventListener('click', () => {
        if (!this._r2SelectedKeys) this._r2SelectedKeys = new Set();
        this._getFilteredR2CleanerItems().forEach((item) => this._r2SelectedKeys.add(item.key));
        this.renderR2CleanerList();
      });
    }
    if (this.btnR2ClearSelection) {
      this.btnR2ClearSelection.addEventListener('click', () => {
        this._r2SelectedKeys = new Set();
        this.renderR2CleanerList();
      });
    }
    if (this.btnR2DeleteSelected) {
      this.btnR2DeleteSelected.addEventListener('click', () => this.cleanSelectedR2Files());
    }
    if (this.videoStudioRangeMode) {
      this.videoStudioRangeMode.addEventListener('change', () => {
        this._syncVideoStudioRangeVisibility();
        this._syncVideoStudioContextStates();
        this._updateVideoStudioEstimate();
        this._rebuildVideoStudioPreview();
      });
    }
    [
      this.videoStudioFormat,
      this.videoStudioTheme,
      this.videoStudioFps,
      this.videoStudioOnlyClipLyrics,
      this.videoStudioLyricSize,
      this.videoStudioFontStyle,
      this.videoStudioProgressBar,
      this.videoStudioTextPosition,
      this.videoStudioScrimLevel,
      this.videoStudioAudioReverb,
      this.videoStudioAudioWarmth,
      this.videoStudioAudioPitchShift,
      this.videoStudioAudio8d,
      this.videoStudioShowLyrics,
      this.videoStudioPreRollStar,
      this.videoStudioTwoToneLyrics,
      this.videoStudioKenBurns,
      this.videoStudioNormalizeAudio,
      this.videoStudioSmoothFades,
      this.videoStudioFilmGrain,
      this.videoStudioHighContrast,
      this.videoStudioParticles,
      this.videoStudioClassicBroadcast,
      this.videoStudioShowWatermark,
      this.videoStudioShowAlbumPill,
      this.videoStudioAudioReactive,
      this.videoStudioSpectrumRing,
      this.videoStudioLineSweep,
      this.videoStudioEndCard,
      this.videoStudioClipIntroFx,
      this.videoStudioLocalResolution
    ].forEach((el) => {
      if (el) {
        el.addEventListener('change', () => {
          if (el === this.videoStudioTheme) {
            this._syncVideoStudioScreenCards();
          }
          if (el === this.videoStudioClipIntroFx) {
            if (el.value === 'off' && (this._videoStudioAudioLeadSec === null || Math.abs(this._videoStudioAudioLeadSec - 1) < 0.05)) {
              this._videoStudioAudioLeadSec = null;
            }
            this._renderVideoStudioLyricPicker();
          }
          this._syncVideoStudioContextStates();
          this._saveVideoStudioPrefs();
          this._updateVideoStudioEstimate();
          this._rebuildVideoStudioPreview();
        });
      }
    });
    if (this.videoStudioScreenGrid) {
      this.videoStudioScreenGrid.addEventListener('click', (e) => {
        const card = e.target.closest('[data-screen-theme]');
        if (!card) return;
        const themeId = card.dataset.screenTheme;
        if (this.videoStudioTheme && themeId) {
          this.videoStudioTheme.value = themeId;
          CustomDropdown.syncAll();
          this._syncVideoStudioScreenCards();
          this._syncVideoStudioContextStates();
          this._saveVideoStudioPrefs();
          this._updateVideoStudioEstimate();
          this._rebuildVideoStudioPreview();
        }
      });
    }
    if (this.videoStudioBgChips) {
      this.videoStudioBgChips.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-bg-preset]');
        if (!chip) return;
        this._setVideoStudioBgPreset(chip.dataset.bgPreset || 'auto');
      });
    }
    if (this.btnVideoStudioPickBg && this.videoStudioBgFileInput) {
      this.btnVideoStudioPickBg.addEventListener('click', () => {
        this.videoStudioBgFileInput.click();
      });
    }
    if (this.videoStudioBgFileInput) {
      this.videoStudioBgFileInput.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (file) {
          this._handleVideoStudioBgFileSelect(file);
        }
      });
    }
    if (this.btnVideoStudioClearBg) {
      this.btnVideoStudioClearBg.addEventListener('click', () => {
        this._clearVideoStudioCustomBg();
      });
    }
    if (this.videoStudioAudioFxChips) {
      this.videoStudioAudioFxChips.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-audio-fx]');
        if (!chip) return;
        this._applyVideoStudioAudioFxPreset(chip.dataset.audioFx || 'original');
      });
    }
    if (this.videoStudioStemModeChips) {
      this.videoStudioStemModeChips.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-stem-mode]');
        if (!chip) return;
        this._applyVideoStudioStemMode(chip.dataset.stemMode || 'full');
      });
    }
    if (this.btnVideoStudioStemRetry) {
      this.btnVideoStudioStemRetry.addEventListener('click', () => {
        const retryMode = this._lastFailedStemMode || 'vocals';
        this._applyVideoStudioStemMode(retryMode);
      });
    }
    if (this.videoStudioAudioSpeed) {
      this.videoStudioAudioSpeed.addEventListener('input', () => {
        if (this.videoStudioAudioSpeedLabel) {
          this.videoStudioAudioSpeedLabel.textContent = `${Number(this.videoStudioAudioSpeed.value || 1).toFixed(2)}x`;
        }
        this._syncAudioFxSummaryAndLive();
      });
      this.videoStudioAudioSpeed.addEventListener('change', () => {
        this._saveVideoStudioPrefs();
        this._updateVideoStudioEstimate();
        this._rebuildVideoStudioPreview();
      });
    }
    if (this.btnVideoStudioAuditionAudio) {
      this.btnVideoStudioAuditionAudio.addEventListener('click', () => {
        this.toggleVideoStudioAuditionAudio();
      });
    }
    if (this.videoStudioHookText) {
      this.videoStudioHookText.addEventListener('input', () => {
        this._saveVideoStudioPrefs();
        this._rebuildVideoStudioPreview();
      });
    }
    if (this.btnPresetTikTokShort) {
      this.btnPresetTikTokShort.addEventListener('click', () => this.applyVideoStudioPreset('tiktok'));
    }
    if (this.btnPresetYouTubeFull) {
      this.btnPresetYouTubeFull.addEventListener('click', () => this.applyVideoStudioPreset('youtube'));
    }
    if (this.btnVideoStudioCopyCaption) {
      this.btnVideoStudioCopyCaption.addEventListener('click', () => this.copyVideoStudioCaption());
    }
    if (this.btnVideoStudioResetPrefs) {
      this.btnVideoStudioResetPrefs.addEventListener('click', () => this.resetVideoStudioDefaults());
    }
    [this.videoStudioStartInput, this.videoStudioEndInput].forEach((el) => {
      if (el) {
        el.addEventListener('input', () => {
          this._renderVideoStudioLyricPicker();
          this._updateVideoStudioEstimate();
          this._rebuildVideoStudioPreview();
        });
      }
    });
    if (this.btnClipPickStart) {
      this.btnClipPickStart.addEventListener('click', () => this._setClipPickMode('start'));
    }
    if (this.btnClipPickEnd) {
      this.btnClipPickEnd.addEventListener('click', () => this._setClipPickMode('end'));
    }
    if (this.videoStudioLyricPickerList) {
      this.videoStudioLyricPickerList.addEventListener('click', (e) => {
        const row = e.target.closest('[data-lyric-idx]');
        if (!row) return;
        this._handleClipLyricLinePick(Number(row.dataset.lyricIdx));
      });
    }
    if (this.btnVideoStudioSetStartNow) {
      this.btnVideoStudioSetStartNow.addEventListener('click', () => {
        if (this.videoStudioStartInput && this.player) {
          this.videoStudioStartInput.value = this._formatTimelineExactSec(this.player.currentTime || 0);
          this._renderVideoStudioLyricPicker();
          this._updateVideoStudioEstimate();
          this._rebuildVideoStudioPreview();
        }
      });
    }
    if (this.btnVideoStudioSetEndNow) {
      this.btnVideoStudioSetEndNow.addEventListener('click', () => {
        if (this.videoStudioEndInput && this.player) {
          this.videoStudioEndInput.value = this._formatTimelineExactSec(this.player.currentTime || 0);
          this._renderVideoStudioLyricPicker();
          this._updateVideoStudioEstimate();
          this._rebuildVideoStudioPreview();
        }
      });
    }
    if (this.btnVideoStudioPlayPreview) {
      this.btnVideoStudioPlayPreview.addEventListener('click', () => this.toggleVideoStudioPreviewPlayback());
    }
    if (this.btnVideoStudioFullscreenPreview) {
      this.btnVideoStudioFullscreenPreview.addEventListener('click', () => this.toggleVideoStudioFullscreenPreview());
    }
    if (this.btnVideoStudioAudioBack1) {
      this.btnVideoStudioAudioBack1.addEventListener('click', () => this._nudgeVideoStudioAudioLead(1));
    }
    if (this.btnVideoStudioAudioBack5) {
      this.btnVideoStudioAudioBack5.addEventListener('click', () => this._nudgeVideoStudioAudioLead(5));
    }
    if (this.btnVideoStudioAudioFwd1) {
      this.btnVideoStudioAudioFwd1.addEventListener('click', () => this._nudgeVideoStudioAudioLead(-1));
    }
    if (this.btnVideoStudioAudioFwd5) {
      this.btnVideoStudioAudioFwd5.addEventListener('click', () => this._nudgeVideoStudioAudioLead(-5));
    }
    if (this.btnVideoStudioAudioLeadReset) {
      this.btnVideoStudioAudioLeadReset.addEventListener('click', () => {
        this._videoStudioAudioLeadSec = null;
        this._saveVideoStudioPrefs();
        this._renderVideoStudioLyricPicker();
        this._syncAudioLeadControls();
        this._updateVideoStudioEstimate();
        if (this.videoStudioPreviewScrubber) this.videoStudioPreviewScrubber.value = '0';
        this._rebuildVideoStudioPreview();
      });
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('fullscreenchange', () => this._syncVideoStudioFullscreenBtn());
    }
    if (this.videoStudioPreviewScrubber) {
      this.videoStudioPreviewScrubber.addEventListener('input', () => {
        this._stopVideoStudioPreview();
        this._renderPreviewAtSlider();
      });
    }
    if (this.btnStartCloudRender) {
      this.btnStartCloudRender.addEventListener('click', () => this.triggerCloudRender());
    }
    if (this.btnStartLocalRender) {
      this.btnStartLocalRender.addEventListener('click', () => this.triggerLocalGpuRender());
    }
    if (this.btnCancelLocalRender) {
      this.btnCancelLocalRender.addEventListener('click', () => this.cancelLocalGpuRender());
    }
    if (this.btnRefreshCloudRenders) {
      this.btnRefreshCloudRenders.addEventListener('click', () => this.refreshVideoStudioJobs());
    }
    if (this.btnOpenLrcEditorFromSettings) {
      this.btnOpenLrcEditorFromSettings.addEventListener('click', () => {
        if (this.lrcEditor) {
          this.lrcEditor.open(this.currentTrack ? (this.currentTrack.lrc || '') : '');
        }
      });
    }

    // Check for App Update Trigger
    const btnCheckUpdate = document.getElementById('btnCheckForAppUpdate');
    if (btnCheckUpdate) {
      btnCheckUpdate.addEventListener('click', async () => {
        btnCheckUpdate.disabled = true;
        btnCheckUpdate.textContent = 'Checking...';
        try {
          if ('serviceWorker' in navigator) {
            const reg = await navigator.serviceWorker.getRegistration();
            if (reg) {
              await reg.update();
              if (reg.installing || reg.waiting) {
                this.showToast('🚀 New version downloaded! Reloading...');
                setTimeout(() => window.location.reload(), 1200);
                return;
              }
            }
          }
          this.showToast(`✨ You are on the latest version (${this.appVersion || 'v1.0.4'})!`);
        } catch (err) {
          console.warn('Update check failed:', err);
          this.showToast('Unable to check for updates right now.');
        } finally {
          btnCheckUpdate.disabled = false;
          btnCheckUpdate.textContent = 'Check for Updates';
        }
      });
    }

    // Settings Themes Accordion Toggle
    const btnToggleThemes = document.getElementById('btnToggleThemesAccordion');
    const themesCollapseBody = document.getElementById('themesCollapseBody');
    const themesChevron = document.getElementById('themesChevronIcon');
    if (btnToggleThemes && themesCollapseBody) {
      btnToggleThemes.addEventListener('click', () => {
        const isCollapsed = themesCollapseBody.style.display === 'none' || !themesCollapseBody.style.display;
        if (isCollapsed) {
          themesCollapseBody.style.display = 'block';
          if (themesChevron) themesChevron.style.transform = 'rotate(180deg)';
        } else {
          themesCollapseBody.style.display = 'none';
          if (themesChevron) themesChevron.style.transform = 'rotate(0deg)';
        }
      });
    }

    // Performance Mode Switcher (Auto / High Quality / Lite)
    if (this.perfModeGroup) {
      this.perfModeGroup.addEventListener('click', (e) => {
        const btn = e.target.closest('.perf-mode-btn[data-perf-mode]');
        if (!btn) return;
        const mode = btn.getAttribute('data-perf-mode') || 'auto';
        this.setPerformanceMode(mode);
      });
    }

    // Shelf Actions: Shuffle Recommended Mezmurs
    if (this.btnShuffleRecommended) {
      this.btnShuffleRecommended.addEventListener('click', async () => {
        const allTracks = [...this.publicTracks, ...this.tracks];
        const mix = RecommendationEngine.getPersonalizedRecommendations(allTracks, {
          favorites: this.favorites,
          recentlyPlayed: this.recentlyPlayed,
          currentTrack: this.currentTrack,
          activeVibe: this.activeFilter,
          limit: 12
        });
        if (mix.length > 0) {
          const shuffled = [...mix].sort(() => Math.random() - 0.5);
          this.setQueue(shuffled, 0);
          await this.loadTrack(shuffled[0], true);
          this.showToast('Shuffling Chosen Mezmurs ✨');
        }
      });
    }

    // Shelf Actions: Play Related Mezmurs Shelf
    if (this.btnPlayBecauseShelf) {
      this.btnPlayBecauseShelf.addEventListener('click', async () => {
        const allTracks = [...this.publicTracks, ...this.tracks];
        const shelf = RecommendationEngine.getBecauseYouListenedShelf(allTracks, {
          recentlyPlayed: this.recentlyPlayed,
          favorites: this.favorites,
          currentTrack: this.currentTrack
        });
        if (shelf && shelf.tracks.length > 0) {
          this.setQueue(shelf.tracks, 0);
          await this.loadTrack(shelf.tracks[0], true);
          this.showToast(`Playing Mezmurs inspired by ${shelf.seedArtist}`);
        }
      });
    }

    if (this.btnViewMoreGlobalCatalog) {
      this.btnViewMoreGlobalCatalog.addEventListener('click', () => {
        this.navigateToLibrarySection('global');
      });
    }

    if (this.btnViewAllZemariyan) {
      this.btnViewAllZemariyan.addEventListener('click', () => {
        this.navigateToLibrarySection('artists');
      });
    }

    // Command Search Modal Triggers
    if (this.btnOpenGlobalSearch) {
      this.btnOpenGlobalSearch.addEventListener('click', () => this.openGlobalSearchModal());
    }
    if (this.inputCommandSearch) {
      let cmdSearchTimer = null;
      this.inputCommandSearch.addEventListener('input', (e) => {
        const val = e.target.value;
        if (this.btnClearCommandSearch) {
          this.btnClearCommandSearch.style.display = val.trim() ? 'inline-flex' : 'none';
        }
        if (cmdSearchTimer) clearTimeout(cmdSearchTimer);
        cmdSearchTimer = setTimeout(() => {
          this.renderCommandSearch(val);
        }, 110);
      });
    }
    if (this.btnClearCommandSearch) {
      this.btnClearCommandSearch.addEventListener('click', () => {
        if (this.inputCommandSearch) {
          this.inputCommandSearch.value = '';
          this.inputCommandSearch.focus();
        }
        this.btnClearCommandSearch.style.display = 'none';
        this.renderCommandSearch('');
      });
    }

    // Lyrics Stage Manual Browse & Instrumental Cue Controls
    if (this.btnLyricsResumeSync) {
      this.btnLyricsResumeSync.addEventListener('click', () => {
        this._resumeLyricsAutoSync();
      });
    }
    if (this.lyricsInstrumentalCue) {
      this.lyricsInstrumentalCue.addEventListener('click', () => {
        if (!this.parsedLyrics || this.parsedLyrics.length === 0) return;
        const targetIdx = this.activeLyricIndex < 0 ? 0 : Math.min(this.parsedLyrics.length - 1, this.activeLyricIndex + 1);
        const line = this.parsedLyrics[targetIdx];
        if (line && Number.isFinite(line.time)) {
          this.player.seek(line.time);
          this._resumeLyricsAutoSync();
        }
      });
    }
    this._bindLyricsManualBrowse();

    // Catalog Sort Select
    if (this.selectCatalogSort) {
      this.selectCatalogSort.addEventListener('change', (e) => {
        this.catalogSortOption = e.target.value;
        this.renderHomePage();
      });
    }

    // Play / Pause
    if (this.btnPlayPause) {
      this.btnPlayPause.addEventListener('click', () => {
        if (this.isGuestLocked('playback')) return;
        if (!this.currentTrack) {
          if (this.publicTracks.length > 0) {
            this.loadTrack(this.publicTracks[0], true);
          } else {
            this.switchTab('library');
          }
          return;
        }
        this.player.togglePlay();
        this.updateHeroState();
      });
    }

    // Rewind / Forward 5s
    if (this.btnRewind) {
      this.btnRewind.addEventListener('click', () => {
        if (this.isGuestLocked('seeking')) return;
        if (this.currentTrack) {
          const target = Math.max(0, this.player.currentTime - 5);
          this.player.seek(target);
        }
      });
    }
    if (this.btnForward) {
      this.btnForward.addEventListener('click', () => {
        if (this.isGuestLocked('seeking')) return;
        if (this.currentTrack) {
          const target = this.player.currentTime + 5;
          this.player.seek(target);
        }
      });
    }

    // Shuffle & Repeat
    if (this.btnShuffle) {
      this.btnShuffle.addEventListener('click', () => this.toggleShuffle());
    }
    if (this.btnRepeat) {
      this.btnRepeat.addEventListener('click', () => this.toggleRepeat());
    }

    // Previous & Next Track
    if (this.btnPrevTrack) {
      this.btnPrevTrack.addEventListener('click', () => {
        if (this.isGuestLocked('tracks')) return;
        this.playPrevTrack();
      });
    }
    if (this.btnNextTrack) {
      this.btnNextTrack.addEventListener('click', () => {
        if (this.isGuestLocked('tracks')) return;
        this.playNextTrack();
      });
    }

    // Add to Playlist on Dock
    if (this.btnDockAddToPlaylist) {
      this.btnDockAddToPlaylist.addEventListener('click', () => {
        this.openAddToPlaylistModal(this.currentTrack);
      });
    }

    // Sleep Timer Button
    if (this.btnSleepTimer) {
      this.btnSleepTimer.addEventListener('click', () => this.openSleepTimerModal());
    }

    // Up Next Queue Button
    if (this.btnQueue) {
      this.btnQueue.addEventListener('click', () => this.openQueueDrawer());
    }
    if (this.btnClearQueue) {
      this.btnClearQueue.addEventListener('click', () => this.clearQueue());
    }
    if (this.btnSaveQueueAsPlaylist) {
      this.btnSaveQueueAsPlaylist.addEventListener('click', () => this.saveQueueAsPlaylist());
    }
    if (this.btnAlbumDownloadAll) {
      this.btnAlbumDownloadAll.addEventListener('click', () => {
        this._downloadTracksBatch(
          this._activeDetailTracks || [],
          this.btnAlbumDownloadAll,
          this.albumBannerTitle ? this.albumBannerTitle.textContent : 'Album'
        );
      });
    }
    if (this.btnPlaylistDownloadAll) {
      this.btnPlaylistDownloadAll.addEventListener('click', () => {
        this._downloadTracksBatch(
          this._activePlaylistTracks || [],
          this.btnPlaylistDownloadAll,
          this.activePlaylist ? this.activePlaylist.title : 'Playlist'
        );
      });
    }
    if (this.selectEqPreset) {
      this.selectEqPreset.value = this.player?.equalizer?.preset || 'flat';
      this.selectEqPreset.addEventListener('change', (e) => {
        const applied = this.player.setEqPreset(e.target.value);
        this._lastLocalPrefChangeMs = Date.now();
        if (this.currentUser) this.pushCloudSyncDebounced();
        const isCors = this.player.isCorsSafeStream();
        if (!isCors && applied !== 'flat') {
          this.showToast('EQ preset saved — applies to offline downloads & CORS-enabled streams', 2800);
        } else {
          this.showToast(`EQ Preset: ${e.target.options[e.target.selectedIndex]?.text || applied}`, 1600);
        }
      });
    }
    this.initSettingsAudioFx();
    if (this.btnOpenOfflineTabFromSettings) {
      this.btnOpenOfflineTabFromSettings.addEventListener('click', () => {
        this.switchTab('library');
        this.switchLibraryTab('offline');
      });
    }
    if (this.btnClearOfflineDownloads) {
      this.btnClearOfflineDownloads.addEventListener('click', async () => {
        const dlCount = (this.tracks || []).filter((t) => t && t.isDownloaded).length;
        if (dlCount === 0) {
          this.showToast('No downloaded cache tracks to clear');
          return;
        }
        const ok = await AppDialog.confirm({
          title: 'Clear Downloaded Cache',
          message: `Remove ${dlCount} downloaded song${dlCount === 1 ? '' : 's'} from offline cache? Your custom uploaded songs will be kept.`,
          confirmText: 'Clear Downloads',
          danger: true
        });
        if (!ok) return;
        const removed = await Storage.clearDownloadedCache();
        this.tracks = await Storage.getAllTracks();
        this._homeDirty = true;
        this._refreshOfflineStorageManager();
        if (this.currentView === 'library') this.renderLibraryView();
        this.showToast(`Cleared ${removed} downloaded track${removed === 1 ? '' : 's'}`);
      });
    }
    if (this.btnOpenShortcutsHelp && this.shortcutsHelpModal) {
      this.btnOpenShortcutsHelp.addEventListener('click', () => {
        this.shortcutsHelpModal.classList.add('active');
      });
    }
    if (this.btnOpenWelcomeGuide) {
      this.btnOpenWelcomeGuide.addEventListener('click', () => {
        if (this.spotlightTour) {
          this.switchTab('home');
          requestAnimationFrame(() => this.spotlightTour.start({ index: 0 }));
        }
      });
    }

    // Sleep timer option clicks
    document.querySelectorAll('.btn-timer-option[data-timer]').forEach(btn => {
      btn.addEventListener('click', () => {
        const val = btn.getAttribute('data-timer');
        if (val === 'end_of_track') {
          this.setSleepTimer('end_of_track');
        } else {
          this.setSleepTimer(parseInt(val, 10));
        }
        if (this.sleepTimerModal) this.sleepTimerModal.classList.remove('active');
      });
    });
    if (this.btnTurnOffSleepTimer) {
      this.btnTurnOffSleepTimer.addEventListener('click', () => {
        this.clearSleepTimer();
        if (this.sleepTimerModal) this.sleepTimerModal.classList.remove('active');
      });
    }

    // Song Details Add to Playlist Button
    if (this.btnDetailAddToPlaylist) {
      this.btnDetailAddToPlaylist.addEventListener('click', () => {
        this.openAddToPlaylistModal(this._detailModalActiveTrack || this.currentTrack);
      });
    }

    // Playlist Creation Form
    if (this.btnOpenCreatePlaylistModal) {
      this.btnOpenCreatePlaylistModal.addEventListener('click', () => this.openCreatePlaylistModal());
    }
    if (this.btnQuickCreatePlaylist) {
      this.btnQuickCreatePlaylist.addEventListener('click', () => {
        if (this.addToPlaylistModal) this.addToPlaylistModal.classList.remove('active');
        this.openCreatePlaylistModal();
      });
    }
    if (this.formCreatePlaylist) {
      this.formCreatePlaylist.addEventListener('submit', (e) => this.handleCreatePlaylist(e));
    }

    // Smart Playlists
    if (this.cardSmartLikedSongs) {
      this.cardSmartLikedSongs.addEventListener('click', () => this.openSmartPlaylist('liked'));
    }
    if (this.cardSmartRecentSongs) {
      this.cardSmartRecentSongs.addEventListener('click', () => this.openSmartPlaylist('recent'));
    }

    // Single Playlist View Actions
    if (this.btnBackToPlaylistsList) {
      this.btnBackToPlaylistsList.addEventListener('click', () => {
        if (this.singlePlaylistView) this.singlePlaylistView.style.display = 'none';
        if (this.playlistsContainer) this.playlistsContainer.style.display = 'flex';
        this.activePlaylist = null;
        this._syncUrl({ name: 'playlists', tab: 'library', libraryTab: 'playlists' });
      });
    }
    if (this.btnPlaylistPlayAll) {
      this.btnPlaylistPlayAll.addEventListener('click', () => this.playCurrentPlaylist(false));
    }
    if (this.btnPlaylistShuffle) {
      this.btnPlaylistShuffle.addEventListener('click', () => this.playCurrentPlaylist(true));
    }
    if (this.btnPlaylistAddTracks) {
      this.btnPlaylistAddTracks.addEventListener('click', () => this.openAddTracksToPlaylistPicker());
    }
    if (this.btnPlaylistDelete) {
      this.btnPlaylistDelete.addEventListener('click', () => this.deleteCurrentPlaylist());
    }

    // Search filter in Playlist Track Picker
    if (this.inputPlaylistSongSearch) {
      this.inputPlaylistSongSearch.addEventListener('input', (e) => {
        this.renderAddTracksPickerList(e.target.value.trim().toLowerCase());
      });
    }

    // Audio Player State Listeners
    this.player.onPlaying = () => {
      if (this.activeRoom && this.isRoomHost && !this._isApplyingRemoteSync) {
        this.hostBroadcaster?.notify('play');
      }
      if (this.guestSync) {
        this.guestSync.notifyPlaying();
      }
    };

    this.player.onSeeked = () => {
      if (this.activeRoom && this.isRoomHost && !this._isApplyingRemoteSync) {
        this.hostBroadcaster?.notify('seek');
      }
    };

    this.player.onWaiting = () => {
      if (this.guestSync) {
        this.guestSync.notifyWaiting();
      }
    };

    this.player.onError = (errMsg) => {
      if (this.guestSync) {
        this.guestSync.notifyWaiting();
      }
      this.showToast(`Playback issue: ${errMsg}`, 3200);
    };

    this.player.onStateChange = (state) => {
      const isPlaying = state === 'playing';
      if (this.appEl) {
        this.appEl.classList.toggle('is-playing', isPlaying);
      }
      if (this.ambientParticles) {
        this.ambientParticles.setActiveContext({
          isLyricsTab: this.currentView === 'lyrics',
          isPlaying
        });
      }
      if (isPlaying) {
        if (this.currentTrack && this.currentTrack.id && this._lastRecordedPlayId !== this.currentTrack.id) {
          this._lastRecordedPlayId = this.currentTrack.id;
          Storage.addRecentlyPlayed(this.currentTrack.id);
          this.recentlyPlayed = Storage.getRecentlyPlayed();
          this._homeDirty = true;
          if (this.currentUser) {
            this.pushCloudSyncDebounced();
          }
          if (!this.isRenderMode) {
            const isPublic = !!(this.publicTracks && this.publicTracks.some(p => p.id === this.currentTrack.id));
            FirebaseService.trackEvent('play_mezmur', {
              track_id: this.currentTrack.id,
              title: this.currentTrack.title || 'Untitled',
              artist: this.currentTrack.artist || 'Unknown',
              hymn_category: this.currentTrack.hymnCategory || this.currentTrack.genre || '',
              source: isPublic ? 'public' : 'local',
              in_listen_room: Boolean(this.activeRoom)
            });
          }
        }
        if (this.playIcon) this.playIcon.style.display = 'none';
        if (this.pauseIcon) this.pauseIcon.style.display = 'block';
        if (this.dockMiniPlayIcon) this.dockMiniPlayIcon.style.display = 'none';
        if (this.dockMiniPauseIcon) this.dockMiniPauseIcon.style.display = 'block';
        if (this.vinylDisc) {
          this.vinylDisc.classList.remove('paused');
          this.vinylDisc.classList.add('spinning');
        }
      } else {
        if (this.playIcon) this.playIcon.style.display = 'block';
        if (this.pauseIcon) this.pauseIcon.style.display = 'none';
        if (this.dockMiniPlayIcon) this.dockMiniPlayIcon.style.display = 'block';
        if (this.dockMiniPauseIcon) this.dockMiniPauseIcon.style.display = 'none';
        if (this.vinylDisc) this.vinylDisc.classList.add('paused');
      }
      this.updateHeroState();
      this.syncDynamicPlayButtons();

      if (state === 'paused' && this.activeRoom && this.isRoomHost && !this._isApplyingRemoteSync) {
        this.hostBroadcaster?.notify('pause');
      }
      if (!isPlaying && this.currentTrack) {
        Storage.setLastPositionSec(this.player.currentTime);
      }
    };

    this.player.onBufferingChange = (isBuffering) => {
      if (this.btnPlayPause) this.btnPlayPause.classList.toggle('is-buffering', isBuffering);
      if (this.btnDockMiniPlay) this.btnDockMiniPlay.classList.toggle('is-buffering', isBuffering);
      if (this.appEl) this.appEl.classList.toggle('is-buffering', isBuffering);
    };

    this.player.onTimeUpdate = (currentTime, duration) => {
      if (!this.isScrubbing) {
        this.updateTimeline(currentTime, duration);
      }
      if (this.currentView === 'stage' || this.currentView === 'lyrics') {
        this.syncLyrics(currentTime);
      }
      if (this.currentTrack && this.player.isPlaying) {
        this.player.updateMediaSessionPosition(currentTime, duration, this.player.getEffectivePlaybackRate());
        const nowMs = performance.now();
        if (!this._lastSavedPosMs || (nowMs - this._lastSavedPosMs) > 2500) {
          this._lastSavedPosMs = nowMs;
          Storage.setLastPositionSec(currentTime);
        }
        if (this.appEl && !this.appEl.classList.contains('perf-lite') && this.currentView === 'lyrics') {
          const energy = this.player.getEqEnergy();
          if (energy > 0) {
            this.appEl.style.setProperty('--audio-energy', energy.toFixed(3));
          }
        }
      }
    };

    this.player.onDurationChange = (duration) => {
      if (this.currentTrack && duration > 0) {
        this.currentTrack.duration = Math.round(duration);
        Storage.updateTrackDuration(this.currentTrack.id, this.currentTrack.duration);
      }
      if (!this.isScrubbing) {
        this.updateTimeline(this.player.currentTime, duration);
      }
    };

    this.player.onBufferUpdate = (bufferedPercent) => {
      if (this.scrubberBuffered) {
        const clamped = Math.min(100, Math.max(0, bufferedPercent));
        const rounded = Math.round(clamped * 2) / 2;
        if (rounded !== this._lastBufferPct) {
          this._lastBufferPct = rounded;
          this.scrubberBuffered.style.transform = `scaleX(${(clamped / 100).toFixed(4)})`;
        }
      }
    };

    // Smart Queue: When a song ends, respect repeat mode & play next
    this.player.onEnded = async () => {
      if (this.appEl) this.appEl.classList.remove('is-playing');
      if (this.playIcon) this.playIcon.style.display = 'block';
      if (this.pauseIcon) this.pauseIcon.style.display = 'none';
      if (this.dockMiniPlayIcon) this.dockMiniPlayIcon.style.display = 'block';
      if (this.dockMiniPauseIcon) this.dockMiniPauseIcon.style.display = 'none';
      if (this.vinylDisc) this.vinylDisc.classList.remove('spinning');
      this.syncLyrics(0);

      // In party mode, guests must wait for the host's anchor and not auto-advance
      if (this.activeRoom && !this.isRoomHost) {
        return;
      }

      // Check Sleep Timer "End of Track"
      if (this.sleepTimerTargetMs === 'end_of_track') {
        this.clearSleepTimer();
        this.showToast('Sleep timer finished. Playback paused 🌙');
        return;
      }

      await this.playNextTrack();
    };

    // Volume & Mute (Desktop Hover/Mute + Mobile Touch Tray Toggle + Z-index Layering)
    let lastVolume = 0.8;
    const isTouchVolumeUi = () => window.innerWidth <= 820 || (window.matchMedia && window.matchMedia('(hover: none), (pointer: coarse)').matches);

    const updateVolumeUI = (val) => {
      const clamped = Math.max(0, Math.min(1, val));
      const pct = Math.round(clamped * 100);
      if (this.volumeSlider) {
        this.volumeSlider.value = clamped;
        this.volumeSlider.style.setProperty('--vol-fill', `${pct}%`);
      }
      if (this.volumePercentBadge) this.volumePercentBadge.textContent = `${pct}%`;
      const isMuted = clamped <= 0.01;
      if (this.volumeIconHigh && this.volumeIconMuted) {
        this.volumeIconHigh.style.display = isMuted ? 'none' : 'block';
        this.volumeIconMuted.style.display = isMuted ? 'block' : 'none';
      }
      if (this.trayMuteIconHigh && this.trayMuteIconMuted) {
        this.trayMuteIconHigh.style.display = isMuted ? 'none' : 'block';
        this.trayMuteIconMuted.style.display = isMuted ? 'block' : 'none';
      }
    };
    updateVolumeUI(this.player ? this.player.volume : 0.8);

    const toggleMuteVolume = () => {
      if (this.player.volume > 0.01) {
        lastVolume = this.player.volume || 0.8;
        this.player.setVolume(0);
        updateVolumeUI(0);
      } else {
        const restored = lastVolume > 0.05 ? lastVolume : 0.8;
        this.player.setVolume(restored);
        updateVolumeUI(restored);
      }
    };

    const openVolumeTray = () => {
      if (this._volumeTrayHideTimer) {
        clearTimeout(this._volumeTrayHideTimer);
        this._volumeTrayHideTimer = null;
      }
      if (this.volumeContainer) this.volumeContainer.classList.add('tray-active');
      if (this.playerBarDock) this.playerBarDock.classList.add('volume-open');
    };

    const closeVolumeTrayNow = () => {
      if (this._volumeTrayHideTimer) {
        clearTimeout(this._volumeTrayHideTimer);
        this._volumeTrayHideTimer = null;
      }
      this._isDraggingVolume = false;
      if (this.volumeContainer) this.volumeContainer.classList.remove('tray-active');
      if (this.playerBarDock) this.playerBarDock.classList.remove('volume-open');
    };

    const scheduleCloseVolumeTray = (delayMs = 950) => {
      if (this._volumeTrayHideTimer) clearTimeout(this._volumeTrayHideTimer);
      if (this._isDraggingVolume) return;
      this._volumeTrayHideTimer = setTimeout(() => {
        if (!this._isDraggingVolume) {
          closeVolumeTrayNow();
        }
      }, delayMs);
    };

    if (this.volumeContainer) {
      this.volumeContainer.addEventListener('mouseenter', () => {
        if (!isTouchVolumeUi()) openVolumeTray();
      });
      this.volumeContainer.addEventListener('focusin', (e) => {
        // Only auto-open on keyboard Tab focus, never on pointer tap (which fires focusin right before click)
        if (e.target && typeof e.target.matches === 'function' && e.target.matches(':focus-visible')) {
          openVolumeTray();
        }
      });
      this.volumeContainer.addEventListener('mouseleave', () => {
        if (!isTouchVolumeUi()) scheduleCloseVolumeTray(950);
      });
    }
    if (this.volumePopupTray) {
      this.volumePopupTray.addEventListener('mouseenter', () => {
        if (!isTouchVolumeUi()) openVolumeTray();
      });
      this.volumePopupTray.addEventListener('mouseleave', () => {
        if (!isTouchVolumeUi()) scheduleCloseVolumeTray(950);
      });
      this.volumePopupTray.addEventListener('click', (e) => e.stopPropagation());
    }

    if (this.volumeSlider) {
      const startDrag = (e) => {
        e.stopPropagation();
        this._isDraggingVolume = true;
        openVolumeTray();
      };
      this.volumeSlider.addEventListener('pointerdown', startDrag);
      this.volumeSlider.addEventListener('mousedown', startDrag);
      this.volumeSlider.addEventListener('touchstart', startDrag, { passive: true });
      this.volumeSlider.addEventListener('input', (e) => {
        openVolumeTray();
        const val = parseFloat(e.target.value);
        this.player.setVolume(val);
        if (val > 0.02) lastVolume = val;
        updateVolumeUI(val);
      });
    }

    const endVolumeDrag = () => {
      if (!this._isDraggingVolume) return;
      this._isDraggingVolume = false;
      if (!isTouchVolumeUi()) {
        scheduleCloseVolumeTray(1200);
      }
    };
    window.addEventListener('pointerup', endVolumeDrag);
    window.addEventListener('pointercancel', endVolumeDrag);
    window.addEventListener('mouseup', endVolumeDrag);
    window.addEventListener('touchend', endVolumeDrag);

    if (this.btnTrayMute) {
      this.btnTrayMute.addEventListener('click', (e) => {
        e.stopPropagation();
        openVolumeTray();
        toggleMuteVolume();
      });
    }

    if (this.btnMute) {
      this.btnMute.addEventListener('click', (e) => {
        e.stopPropagation();
        // On mobile/touch devices, tapping speaker toggles slider tray (never unexpectedly mutes!)
        if (isTouchVolumeUi()) {
          const isOpen = this.volumeContainer && this.volumeContainer.classList.contains('tray-active');
          if (isOpen) {
            closeVolumeTrayNow();
          } else {
            openVolumeTray();
          }
          return;
        }
        // Desktop: toggle mute & show tray feedback briefly
        openVolumeTray();
        toggleMuteVolume();
        scheduleCloseVolumeTray(1500);
      });
    }

    // Dismiss floating volume tray when tapping/clicking anywhere outside
    document.addEventListener('click', (e) => {
      if (this.volumeContainer && this.volumeContainer.classList.contains('tray-active')) {
        if (!this.volumeContainer.contains(e.target)) {
          closeVolumeTrayNow();
        }
      }
    });

    // Timeline Scrubber (Smooth Click + Mouse/Touch Pointer Dragging)
    if (this.scrubberTrack) {
      let pendingSeekTime = null;
      const getSeekTimeFromClientX = (clientX) => {
        if (!this.currentTrack || !this.player.duration) return null;
        const rect = this.scrubberTrack.getBoundingClientRect();
        if (!rect.width) return null;
        const pos = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        return pos * this.player.duration;
      };

      const previewScrubAt = (clientX) => {
        const t = getSeekTimeFromClientX(clientX);
        if (t === null) return;
        pendingSeekTime = t;
        this.updateTimeline(t, this.player.duration);
        if (this.currentView === 'stage' || this.currentView === 'lyrics') {
          this.syncLyrics(t);
        }
      };

      const commitScrub = () => {
        if (!this.isScrubbing) return;
        this.isScrubbing = false;
        this.scrubberTrack.classList.remove('is-scrubbing');
        if (pendingSeekTime !== null && !this.isGuestLocked('seeking')) {
          this.player.seek(pendingSeekTime);
        }
        pendingSeekTime = null;
      };

      this.scrubberTrack.addEventListener('pointerdown', (e) => {
        if (e.button && e.button !== 0) return;
        if (this.isGuestLocked('seeking')) return;
        if (!this.currentTrack || !this.player.duration) return;
        e.preventDefault();
        this.isScrubbing = true;
        this.scrubberTrack.classList.add('is-scrubbing');
        try {
          if (this.scrubberTrack.setPointerCapture) {
            this.scrubberTrack.setPointerCapture(e.pointerId);
          }
        } catch (err) { }
        previewScrubAt(e.clientX);
      });

      window.addEventListener('pointermove', (e) => {
        if (!this.isScrubbing) return;
        previewScrubAt(e.clientX);
      });

      window.addEventListener('pointerup', commitScrub);
      window.addEventListener('pointercancel', commitScrub);
    }

    // Fullscreen / Clean Record Mode Toggle & Punchhole Protection
    if (this.btnToggleFullscreen) {
      this.btnToggleFullscreen.addEventListener('click', () => {
        const isFs = !!(document.fullscreenElement || document.webkitFullscreenElement || (this.appEl && this.appEl.classList.contains('is-fullscreen')));
        if (!isFs) {
          if (document.documentElement.requestFullscreen) {
            document.documentElement.requestFullscreen().catch(() => {
              this.setFullscreenMode(true);
            });
          } else if (document.documentElement.webkitRequestFullscreen) {
            document.documentElement.webkitRequestFullscreen();
          } else {
            this.setFullscreenMode(true);
          }
        } else {
          if (document.exitFullscreen && (document.fullscreenElement || document.webkitFullscreenElement)) {
            document.exitFullscreen().catch(() => { });
          } else if (document.webkitExitFullscreen && (document.fullscreenElement || document.webkitFullscreenElement)) {
            document.webkitExitFullscreen();
          }
          this.setFullscreenMode(false);
        }
      });
    }

    const updateFullscreenState = () => {
      const isFs = !!(document.fullscreenElement || document.webkitFullscreenElement);
      this.setFullscreenMode(isFs);
    };
    document.addEventListener('fullscreenchange', updateFullscreenState);
    document.addEventListener('webkitfullscreenchange', updateFullscreenState);

    // Keyboard Shortcuts
    window.addEventListener('keydown', (e) => {
      const active = document.activeElement;
      const isEditing = active && (
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName) ||
        active.isContentEditable
      );

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        this.openGlobalSearchModal();
        return;
      }

      if (e.key === 'Escape' && this.globalSearchModal && this.globalSearchModal.classList.contains('active')) {
        e.preventDefault();
        this.globalSearchModal.classList.remove('active');
        return;
      }
      if (e.key === 'Escape' && this.shortcutsHelpModal && this.shortcutsHelpModal.classList.contains('active')) {
        e.preventDefault();
        this.shortcutsHelpModal.classList.remove('active');
        return;
      }
      if (e.key === 'Escape' && this.songDetailsModal && this.songDetailsModal.classList.contains('active')) {
        e.preventDefault();
        this.closeSongDetailsModal();
        return;
      }

      if (isEditing) return;

      // Never intercept browser native shortcuts or commands with modifiers (Ctrl+R, Ctrl+Shift+R, Ctrl+S, Ctrl+P, Alt+..., etc.)
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === '?') {
        e.preventDefault();
        if (this.shortcutsHelpModal) this.shortcutsHelpModal.classList.toggle('active');
      } else if (e.key === '/') {
        e.preventDefault();
        this.openGlobalSearchModal();
      } else if (e.code === 'KeyQ') {
        e.preventDefault();
        this.openQueueDrawer();
      } else if (e.code === 'KeyM') {
        e.preventDefault();
        if (this.btnTrayMute) this.btnTrayMute.click();
        else if (this.btnMute) this.btnMute.click();
      } else if (e.code === 'KeyS') {
        e.preventDefault();
        if (this.btnShuffle) this.btnShuffle.click();
      } else if (e.code === 'KeyR') {
        e.preventDefault();
        if (this.btnRepeat) this.btnRepeat.click();
      } else if (e.code === 'Space') {
        e.preventDefault();
        if (this.isGuestLocked('playback')) return;
        this.player.togglePlay();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        if (this.isGuestLocked('seeking')) return;
        if (this.currentTrack) this.player.seek(this.player.currentTime - 5);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        if (this.isGuestLocked('seeking')) return;
        if (this.currentTrack) this.player.seek(this.player.currentTime + 5);
      } else if (e.code === 'KeyF' || e.code === 'KeyC') {
        if (this.btnToggleFullscreen) this.btnToggleFullscreen.click();
      }
    });

    // Auth Buttons (Top Bar)
    if (this.btnGoogleSignIn) {
      this.btnGoogleSignIn.addEventListener('click', async () => {
        try {
          const user = await FirebaseService.loginWithGoogle();
          if (user) {
            this.handleUserAuthenticated(user, FirebaseService.isAdmin(user));
          }
        } catch (err) {
          this.showToast('Sign In: ' + (err.message || 'Check internet connection'), 3200);
        }
      });
    }

    // Generic Modal Close Buttons (supports .modal-close-btn and Cancel buttons with data-close)
    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.addEventListener('click', () => {
        const modalId = btn.getAttribute('data-close');
        if (modalId === 'songDetailsModal') {
          this.closeSongDetailsModal();
          return;
        }
        const modal = document.getElementById(modalId);
        if (modal) modal.classList.remove('active');
      });
    });

    // Modal Backdrop Close
    [
      this.adminModal,
      this.listenTogetherModal,
      this.songDetailsModal,
      this.editSongReviewModal,
      this.editEntityModal,
      this.createPlaylistModal,
      this.addToPlaylistModal,
      this.queueDrawerModal,
      this.sleepTimerModal,
      this.addTracksToPlaylistPickerModal,
      this.globalSearchModal,
      this.shortcutsHelpModal,
      this.p2pCameraModal,
      this.p2pPairingModal
    ].forEach(modal => {
      if (modal) {
        modal.addEventListener('click', (e) => {
          if (e.target === modal) {
            if (modal === this.p2pCameraModal) {
              this.closeP2pCameraScanner();
            } else if (modal === this.songDetailsModal) {
              this.closeSongDetailsModal();
            } else {
              modal.classList.remove('active');
            }
          }
        });
      }
    });

    // Song Details Modal Action Bindings — clicking cover opens full-size artwork lightbox
    if (this.btnDetailModalPlay) {
      this.btnDetailModalPlay.addEventListener('click', () => {
        const src = (this.detailModalCover && this.detailModalCover.src) || 'brand/elm-default-cover.svg';
        const caption = this._detailTrack
          ? `${this._detailTrack.title || 'Untitled'}${this._detailTrack.artist ? ' — ' + this._detailTrack.artist : ''}`
          : '';
        this.openArtworkLightbox(src, caption);
      });
    }
    if (this.btnCloseArtworkLightbox) {
      this.btnCloseArtworkLightbox.addEventListener('click', () => {
        if (this.artworkLightboxModal) this.artworkLightboxModal.classList.remove('active');
      });
    }
    if (this.artworkLightboxModal) {
      this.artworkLightboxModal.addEventListener('click', (e) => {
        if (e.target === this.artworkLightboxModal) {
          this.artworkLightboxModal.classList.remove('active');
        }
      });
    }
    if (this.btnDetailPlayNow) {
      this.btnDetailPlayNow.addEventListener('click', async () => {
        if (this._detailTrack) {
          if (this.currentTrack && this.currentTrack.id === this._detailTrack.id) {
            this.player.togglePlay();
            this._setDetailPlayButtonState(this.player.isPlaying);
          } else {
            await this.loadTrack(this._detailTrack, true);
          }
          if (this.songDetailsModal) this.closeSongDetailsModal();
          this.syncDynamicPlayButtons();
        }
      });
    }
    if (this.btnDetailAddToQueue) {
      this.btnDetailAddToQueue.addEventListener('click', () => {
        if (this._detailTrack) {
          this.addToQueue(this._detailTrack, false);
        }
      });
    }
    if (this.btnDetailViewLyrics) {
      this.btnDetailViewLyrics.addEventListener('click', async () => {
        if (this._detailTrack) {
          if (!this.currentTrack || this.currentTrack.id !== this._detailTrack.id) {
            await this.loadTrack(this._detailTrack, true);
          }
          if (this.songDetailsModal) this.closeSongDetailsModal({ skipUrlSync: true });
          this.switchTab('lyrics');
        }
      });
    }
    if (this.btnDetailToggleFavorite) {
      this.btnDetailToggleFavorite.addEventListener('click', () => {
        if (this._detailTrack) {
          const isFav = this.toggleTrackFavorite(this._detailTrack.id);
          this.btnDetailToggleFavorite.classList.toggle('is-favorite', isFav);
          if (this.detailFavLabel) this.detailFavLabel.textContent = isFav ? 'Favorited' : 'Favorite';
        }
      });
    }
    if (this.btnDetailSaveOffline) {
      this.btnDetailSaveOffline.addEventListener('click', async () => {
        if (this._detailTrack) {
          try {
            if (this.detailSaveLabel) this.detailSaveLabel.textContent = 'Saving...';
            await Storage.downloadTrackForOffline(this._detailTrack);
            this.tracks = await Storage.getAllTracks();
            if (this.detailSaveLabel) this.detailSaveLabel.textContent = 'Saved';
            this.btnDetailSaveOffline.classList.add('downloaded');
            if (this.detailModalOfflineChip) {
              this.detailModalOfflineChip.textContent = 'Saved Offline';
              this.detailModalOfflineChip.className = 'detail-badge detail-badge-lrc';
            }
            this.renderHomePage();
          } catch (e) {
            if (this.detailSaveLabel) this.detailSaveLabel.textContent = 'Failed';
            setTimeout(() => { if (this.detailSaveLabel) this.detailSaveLabel.textContent = 'Download'; }, 2000);
          }
        }
      });
    }
    if (this.btnDetailOpenLyricsEditor) {
      this.btnDetailOpenLyricsEditor.addEventListener('click', async () => {
        if (this._detailTrack) {
          if (!this.currentTrack || this.currentTrack.id !== this._detailTrack.id) {
            await this.loadTrack(this._detailTrack, false);
          }
          if (this.songDetailsModal) this.closeSongDetailsModal({ skipUrlSync: true });
          if (this.lrcEditor) this.lrcEditor.open();
        }
      });
    }
    if (this.btnDetailEditSong) {
      this.btnDetailEditSong.addEventListener('click', () => {
        const targetTrack = this._detailTrack || this._detailModalActiveTrack || this.currentTrack;
        if (!targetTrack) return;
        const isPublic = this.publicTracks.some(p => p.id === targetTrack.id);
        const isOfflineSaved = Boolean(targetTrack.audioBlob) || this.tracks.some(l => l.id === targetTrack.id);
        if (isOfflineSaved && !isPublic) {
          this.closeSongDetailsModal();
          this.switchTab('library');
          this.switchLibraryTab('offline');
          this.showTrackForm(targetTrack);
        } else {
          this.openEditSongReviewModal(targetTrack);
        }
      });
    }

    // Community Metadata & Lyrics Review Modal Bindings
    if (this.btnCancelEditReview) {
      this.btnCancelEditReview.addEventListener('click', () => {
        this._clearEditReviewCoverSelection();
        if (this.editSongReviewModal) this.editSongReviewModal.classList.remove('active');
      });
    }

    if (this.editReviewCoverBox && this.inputEditReviewCoverFile) {
      this.editReviewCoverBox.addEventListener('click', () => this.inputEditReviewCoverFile.click());
    }
    if (this.btnUploadEditReviewCover && this.inputEditReviewCoverFile) {
      this.btnUploadEditReviewCover.addEventListener('click', () => this.inputEditReviewCoverFile.click());
    }
    if (this.inputEditReviewCoverFile) {
      this.inputEditReviewCoverFile.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        if (!file.type.startsWith('image/') && !/\.(png|jpe?g|webp|gif)$/i.test(file.name || '')) {
          this.showToast('Please select a valid image file (JPG, PNG, or WebP).');
          return;
        }
        this._clearEditReviewCoverSelection();
        this._editReviewCoverFile = file;
        this._editReviewCoverPreviewUrl = URL.createObjectURL(file);
        if (this.editReviewCoverImg) {
          this.editReviewCoverImg.src = this._editReviewCoverPreviewUrl;
        }
        this.showToast(`Selected "${file.name}" — ready to upload on save`);
      });
    }
    if (this.btnResetEditReviewCover) {
      this.btnResetEditReviewCover.addEventListener('click', () => {
        this._clearEditReviewCoverSelection();
        if (this.inputEditReviewCover) this.inputEditReviewCover.value = '';
        if (this.editReviewCoverImg) this.editReviewCoverImg.src = 'brand/elm-default-cover.svg';
      });
    }
    if (this.inputEditReviewCover) {
      this.inputEditReviewCover.addEventListener('input', () => {
        const rawUrl = this.inputEditReviewCover.value.trim();
        if (rawUrl) {
          this._clearEditReviewCoverSelection();
          if (this.editReviewCoverImg) {
            this.editReviewCoverImg.src = sanitizeUrl(rawUrl, 'brand/elm-default-cover.svg');
          }
        } else if (!this._editReviewCoverFile && this.editReviewCoverImg) {
          this.editReviewCoverImg.src = 'brand/elm-default-cover.svg';
        }
      });
    }

    if (this.inputEditReviewLrcFile) {
      this.inputEditReviewLrcFile.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (evt) => {
          if (this.inputEditReviewLrc) {
            this.inputEditReviewLrc.value = evt.target.result;
          }
        };
        reader.readAsText(file);
      });
    }

    if (this.btnEditReviewOpenSyncStudio) {
      this.btnEditReviewOpenSyncStudio.addEventListener('click', async () => {
        if (this._editingReviewTrack) {
          if (!this.currentTrack || this.currentTrack.id !== this._editingReviewTrack.id) {
            await this.loadTrack(this._editingReviewTrack, false);
          }
          if (this.editSongReviewModal) this.editSongReviewModal.classList.remove('active');
          this._lrcEditorReviewTarget = true;
          const draftLrc = this.inputEditReviewLrc ? this.inputEditReviewLrc.value : (this._editingReviewTrack.lrc || '');
          if (this.lrcEditor) this.lrcEditor.open(draftLrc);
        }
      });
    }

    if (this.btnSubmitEditReview) {
      this.btnSubmitEditReview.addEventListener('click', () => this.handleSubmitEditSongReview());
    }
    if (this.formEditSongReview) {
      this.formEditSongReview.addEventListener('submit', (e) => this.handleSubmitEditSongReview(e));
    }

    // Listen Together Event Bindings
    if (this.btnOpenListenTogether) {
      this.btnOpenListenTogether.addEventListener('click', () => this.openListenTogetherModal());
    }
    if (this.btnManageActiveRoom) {
      this.btnManageActiveRoom.addEventListener('click', () => this.openListenTogetherModal());
    }
    if (this.btnCreateRoom) {
      this.btnCreateRoom.addEventListener('click', () => this.handleCreateRoom());
    }
    if (this.btnJoinRoom) {
      this.btnJoinRoom.addEventListener('click', () => this.handleJoinRoom());
    }
    if (this.inputJoinRoomCode) {
      this.inputJoinRoomCode.addEventListener('input', (e) => {
        let val = (e.target.value || '').toUpperCase();
        if (val.includes('ETHIO-')) {
          val = val.replace(/ETHIO-?/gi, '');
        }
        val = val.replace(/[^A-Z0-9]/g, '').slice(0, 4);
        e.target.value = val;
        if (this.joinRoomError) this.joinRoomError.style.display = 'none';
      });

      this.inputJoinRoomCode.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.handleJoinRoom();
        }
      });
    }
    if (this.btnEditParticipantName) {
      this.btnEditParticipantName.addEventListener('click', async () => {
        const cur = this.myParticipant ? this.myParticipant.name : 'Fellowship Listener';
        const entered = await AppDialog.prompt({
          title: 'Display Name',
          message: 'Choose how your name appears to friends in Listen Together rooms:',
          defaultValue: cur,
          placeholder: 'e.g. Abebe',
          confirmText: 'Update Name'
        });
        if (entered && entered.trim()) {
          Storage.setParticipantName(entered.trim());
          this.myParticipant.name = entered.trim();
          if (this.currentParticipantNameLabel) {
            this.currentParticipantNameLabel.textContent = entered.trim();
          }
          this.showToast(`Name updated to "${entered.trim()}"`);
        }
      });
    }
    if (this.btnShareInviteLinkModal) {
      this.btnShareInviteLinkModal.addEventListener('click', () => {
        this.shareRoomInvite(this.btnShareInviteLinkModal, this.shareInviteLinkModalLabel);
      });
    }

    if (this.btnShareRoomLink) {
      this.btnShareRoomLink.addEventListener('click', () => {
        this.shareRoomInvite(this.btnShareRoomLink, this.shareLinkBtnText);
      });
    }
    if (this.btnLeaveRoomModal) {
      this.btnLeaveRoomModal.addEventListener('click', () => this.handleLeaveRoom(true));
    }
    if (this.btnLeaveRoom) {
      this.btnLeaveRoom.addEventListener('click', () => this.handleLeaveRoom(true));
    }

    // Sync Mode Switcher (Cloud vs Local)
    if (this.btnSyncModeCloud) {
      this.btnSyncModeCloud.addEventListener('click', () => {
        this.setSyncMode('cloud');
      });
    }
    if (this.btnSyncModeLocal) {
      this.btnSyncModeLocal.addEventListener('click', () => {
        this.setSyncMode('local');
      });
    }
    if (this.btnToggleQrCode) {
      this.btnToggleQrCode.addEventListener('click', () => {
        if (!this.localQrContainer) return;
        const isHidden = this.localQrContainer.style.display === 'none';
        this.localQrContainer.style.display = isHidden ? 'flex' : 'none';
        this.btnToggleQrCode.textContent = isHidden ? 'Hide QR' : 'Show QR';
      });
    }

    // P2P Mobile Submode Switcher & Actions
    if (this.btnSubmodeP2p) {
      this.btnSubmodeP2p.addEventListener('click', () => {
        this.setLocalSubmode('p2p');
      });
    }
    if (this.btnSubmodeServer) {
      this.btnSubmodeServer.addEventListener('click', () => {
        this.setLocalSubmode('server');
      });
    }
    if (this.btnStartP2pHost) {
      this.btnStartP2pHost.addEventListener('click', () => {
        this.handleStartP2pHost();
      });
    }
    if (this.btnScanJoinP2p) {
      this.btnScanJoinP2p.addEventListener('click', () => {
        this.handleScanJoinP2p();
      });
    }
    if (this.btnAddP2pFriend) {
      this.btnAddP2pFriend.addEventListener('click', () => {
        this.handleGenerateP2pInvite();
      });
    }
    if (this.btnP2pScanFriendAnswer) {
      this.btnP2pScanFriendAnswer.addEventListener('click', () => {
        this.handleScanFriendAnswer();
      });
    }
    if (this.btnCloseP2pCamera) {
      this.btnCloseP2pCamera.addEventListener('click', () => {
        this.closeP2pCameraScanner();
      });
    }
    if (this.btnCloseP2pPairingModal) {
      this.btnCloseP2pPairingModal.addEventListener('click', () => {
        if (this.p2pPairingModal) this.p2pPairingModal.classList.remove('active');
        if (this.listenTogetherModal && this._wasInListenTogetherModal) {
          this.listenTogetherModal.classList.add('active');
          this._wasInListenTogetherModal = false;
        }
      });
    }
    if (this.btnP2pCopyCode) {
      this.btnP2pCopyCode.addEventListener('click', () => {
        if (this.pendingP2pCode) {
          navigator.clipboard.writeText(this.pendingP2pCode).then(() => {
            this.btnP2pCopyCode.textContent = 'Copied!';
            setTimeout(() => { if (this.btnP2pCopyCode) this.btnP2pCopyCode.textContent = 'Copy Code'; }, 1500);
          });
        }
      });
    }
    if (this.btnSubmitP2pManualCode) {
      this.btnSubmitP2pManualCode.addEventListener('click', () => {
        const code = this.p2pManualCodeInput ? this.p2pManualCodeInput.value.trim() : '';
        if (!code) return;
        this.closeP2pCameraScanner();
        if (this.onP2pScanSuccess) this.onP2pScanSuccess(code);
      });
    }

    if (this.btnToggleHostPasteBox) {
      this.btnToggleHostPasteBox.addEventListener('click', () => {
        if (this.p2pHostPasteAnswerBox) {
          const isHidden = this.p2pHostPasteAnswerBox.style.display === 'none';
          this.p2pHostPasteAnswerBox.style.display = isHidden ? 'flex' : 'none';
          this.btnToggleHostPasteBox.textContent = isHidden ? 'Hide manual code input ▴' : 'Enter answer code manually ▾';
        }
      });
    }

    if (this.btnP2pSubmitHostAnswer) {
      this.btnP2pSubmitHostAnswer.addEventListener('click', () => {
        const code = this.p2pHostAnswerInput ? this.p2pHostAnswerInput.value.trim() : '';
        if (!code) return;
        this.submitHostAnswerCode(code);
      });
    }

    // Listen Together Audio Latency & Resync Controls
    if (this.sliderAudioDelay) {
      const currentDelay = Storage.getAudioDelayMs();
      this.sliderAudioDelay.value = currentDelay;
      if (this.audioDelayValueLabel) {
        this.audioDelayValueLabel.textContent = currentDelay > 0 ? `${currentDelay}ms (Compensated)` : '0ms (Direct)';
      }
      this.sliderAudioDelay.addEventListener('input', (e) => {
        const val = parseInt(e.target.value, 10) || 0;
        if (this.audioDelayValueLabel) {
          this.audioDelayValueLabel.textContent = val > 0 ? `${val}ms (Compensated)` : '0ms (Direct)';
        }
        Storage.setAudioDelayMs(val);
        this.audioDelaySec = val / 1000;
      });
    }

    if (this.btnModalResync) {
      this.btnModalResync.addEventListener('click', () => {
        this.resyncGuestAudio();
      });
    }

    if (this.roomBarSyncChip) {
      this.roomBarSyncChip.addEventListener('click', () => {
        this.resyncGuestAudio();
      });
    }

    if (this.btnDebugClose) {
      this.btnDebugClose.addEventListener('click', () => {
        if (this.partySyncDebugOverlay) {
          this.partySyncDebugOverlay.style.display = 'none';
        }
      });
    }

    // Expandable Reaction Tray Toggle & Outside Click Handler
    if (this.btnToggleReactions) {
      this.btnToggleReactions.addEventListener('click', (e) => {
        e.stopPropagation();
        const isHidden = !this.reactionsDropdown || this.reactionsDropdown.style.display === 'none';
        if (this.reactionsDropdown) {
          this.reactionsDropdown.style.display = isHidden ? 'flex' : 'none';
        }
        this.btnToggleReactions.classList.toggle('active', isHidden);
      });
    }

    // Reaction buttons inside expandable tray
    document.querySelectorAll('.btn-reaction').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const type = btn.getAttribute('data-reaction') || 'fire';
        this.handleSendReaction(type);
        // Allow rapid multi-tap, then auto-close after 600ms
        clearTimeout(this._reactionCloseTimer);
        this._reactionCloseTimer = setTimeout(() => {
          if (this.reactionsDropdown) this.reactionsDropdown.style.display = 'none';
          if (this.btnToggleReactions) this.btnToggleReactions.classList.remove('active');
        }, 600);
      });
    });

    // Close reactions dropdown on clicking outside
    document.addEventListener('click', (e) => {
      if (this.reactionsDropdown && !e.target.closest('.room-reactions-wrapper')) {
        this.reactionsDropdown.style.display = 'none';
        if (this.btnToggleReactions) this.btnToggleReactions.classList.remove('active');
      }
    });

    window.addEventListener('beforeunload', () => {
      if (this.currentTrack && this.player) {
        Storage.setLastPositionSec(this.player.currentTime);
      }
      if (this.activeRoom && this.myParticipant) {
        this.getSyncService().leaveListenRoom(this.activeRoom.roomCode, this.myParticipant.id);
      }
    });

    // Library Tab Switchers in Library View
    if (this.tabGlobalCatalog) {
      this.tabGlobalCatalog.addEventListener('click', () => this.switchLibraryTab('global'));
    }
    if (this.tabArtists) {
      this.tabArtists.addEventListener('click', () => this.switchLibraryTab('artists'));
    }
    if (this.tabAlbums) {
      this.tabAlbums.addEventListener('click', () => this.switchLibraryTab('albums'));
    }
    if (this.tabPlaylists) {
      this.tabPlaylists.addEventListener('click', () => this.switchLibraryTab('playlists'));
    }
    if (this.tabOfflineLibrary) {
      this.tabOfflineLibrary.addEventListener('click', () => this.switchLibraryTab('offline'));
    }

    const setLibraryViewMode = (mode) => {
      if (!this.currentLibraryTab || this.currentLibraryTab === 'playlists') return;
      this._libraryViewModes[this.currentLibraryTab] = mode;
      this._saveLibraryViewModes();
      this.renderLibraryView();
    };
    if (this.btnLibraryViewList) {
      this.btnLibraryViewList.addEventListener('click', () => setLibraryViewMode('list'));
    }
    if (this.btnLibraryViewGrid) {
      this.btnLibraryViewGrid.addEventListener('click', () => setLibraryViewMode('grid'));
    }

    if (this.btnBackToArtistsList) {
      this.btnBackToArtistsList.addEventListener('click', () => this.switchLibraryTab('artists'));
    }
    if (this.btnBackToAlbumsList) {
      this.btnBackToAlbumsList.addEventListener('click', () => this.switchLibraryTab('albums'));
    }
    if (this.btnArtistPlayAll) {
      this.btnArtistPlayAll.addEventListener('click', () => {
        if (this._activeDetailTracks && this._activeDetailTracks.length > 0) {
          this.playTrackList(this._activeDetailTracks, false);
        }
      });
    }
    if (this.btnArtistShuffle) {
      this.btnArtistShuffle.addEventListener('click', () => {
        if (this._activeDetailTracks && this._activeDetailTracks.length > 0) {
          this.playTrackList(this._activeDetailTracks, true);
        }
      });
    }
    if (this.btnAlbumPlayAll) {
      this.btnAlbumPlayAll.addEventListener('click', () => {
        if (this._activeDetailTracks && this._activeDetailTracks.length > 0) {
          this.playTrackList(this._activeDetailTracks, false);
        }
      });
    }
    if (this.btnAlbumShuffle) {
      this.btnAlbumShuffle.addEventListener('click', () => {
        if (this._activeDetailTracks && this._activeDetailTracks.length > 0) {
          this.playTrackList(this._activeDetailTracks, true);
        }
      });
    }
    if (this.btnEditArtist) {
      this.btnEditArtist.addEventListener('click', () => {
        if (this._activeArtistEntity) {
          this.openEditEntityModal('artist', this._activeArtistEntity);
        }
      });
    }
    if (this.btnDeleteArtist) {
      this.btnDeleteArtist.addEventListener('click', () => {
        if (this._activeArtistEntity) {
          this.handleDeleteEntity('artist', this._activeArtistEntity);
        }
      });
    }
    if (this.btnEditAlbum) {
      this.btnEditAlbum.addEventListener('click', () => {
        if (this._activeAlbumEntity) {
          this.openEditEntityModal('album', this._activeAlbumEntity);
        }
      });
    }
    if (this.btnDeleteAlbum) {
      this.btnDeleteAlbum.addEventListener('click', () => {
        if (this._activeAlbumEntity) {
          this.handleDeleteEntity('album', this._activeAlbumEntity);
        }
      });
    }
    if (this.btnDeleteEntity) {
      this.btnDeleteEntity.addEventListener('click', () => {
        if (this._editingEntityKind && this._editingEntityTarget) {
          this.handleDeleteEntity(this._editingEntityKind, this._editingEntityTarget, { fromModal: true });
        }
      });
    }
    if (this.editEntityCoverBox && this.inputEntityCoverFile) {
      this.editEntityCoverBox.addEventListener('click', () => this.inputEntityCoverFile.click());
    }
    if (this.btnUploadEntityCover && this.inputEntityCoverFile) {
      this.btnUploadEntityCover.addEventListener('click', () => this.inputEntityCoverFile.click());
    }
    if (this.inputEntityCoverFile) {
      this.inputEntityCoverFile.addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        this._editEntityCoverFile = file;
        const reader = new FileReader();
        reader.onload = (evt) => {
          const dataUrl = evt.target?.result || '';
          this._editEntityCoverUrl = dataUrl;
          if (this.editEntityCoverImg) this.editEntityCoverImg.src = dataUrl || 'brand/elm-default-cover.svg';
          if (this.inputEntityCoverUrl) this.inputEntityCoverUrl.value = '';
        };
        reader.readAsDataURL(file);
      });
    }
    if (this.btnResetEntityCover) {
      this.btnResetEntityCover.addEventListener('click', () => {
        this._editEntityCoverFile = null;
        this._editEntityCoverUrl = 'brand/elm-default-cover.svg';
        if (this.editEntityCoverImg) this.editEntityCoverImg.src = 'brand/elm-default-cover.svg';
        if (this.inputEntityCoverFile) this.inputEntityCoverFile.value = '';
        if (this.inputEntityCoverUrl) this.inputEntityCoverUrl.value = '';
      });
    }
    if (this.inputEntityCoverUrl) {
      this.inputEntityCoverUrl.addEventListener('input', () => {
        const val = this.inputEntityCoverUrl.value.trim();
        this._editEntityCoverFile = null;
        if (val) {
          this._editEntityCoverUrl = val;
          if (this.editEntityCoverImg) this.editEntityCoverImg.src = val;
        }
      });
    }
    if (this.selectEntityParentArtist) {
      this.selectEntityParentArtist.addEventListener('change', () => {
        const isNew = this.selectEntityParentArtist.value === '__new__';
        if (this.editEntityNewArtistWrap) {
          this.editEntityNewArtistWrap.style.display = isNew ? 'grid' : 'none';
        }
      });
    }
    if (this.formEditEntity) {
      this.formEditEntity.addEventListener('submit', (e) => this.handleSaveEntityEdit(e));
    }
    if (this.albumBannerArtist) {
      this.albumBannerArtist.addEventListener('click', () => {
        if (this._activeAlbumArtistId) {
          this.switchLibraryTab('artists');
          this.openArtistDetail(this._activeAlbumArtistId);
        }
      });
    }

    if (this.inputCatalogSearch) {
      let catalogSearchTimer = null;
      this.inputCatalogSearch.addEventListener('input', (e) => {
        const query = e.target.value.trim().toLowerCase();
        if (catalogSearchTimer) clearTimeout(catalogSearchTimer);
        catalogSearchTimer = setTimeout(() => {
          if (this.currentLibraryTab === 'global') {
            this.renderPublicCatalog(query);
          } else if (this.currentLibraryTab === 'artists') {
            this.renderArtistsDirectory(query);
          } else if (this.currentLibraryTab === 'albums') {
            this.renderAlbumsDirectory(query);
          } else if (this.currentLibraryTab === 'offline') {
            this.renderOfflineLibrary(query);
          }
        }, 150);
      });
    }

    // Upload Form Artist & Album Picker Events
    if (this.selectCustomArtist) {
      this.selectCustomArtist.addEventListener('change', () => this.onArtistPickerChange());
    }
    if (this.selectCustomAlbum) {
      this.selectCustomAlbum.addEventListener('change', () => this.onAlbumPickerChange());
    }

    // Upload Form View Switchers
    if (this.btnShowUploadForm) {
      this.btnShowUploadForm.addEventListener('click', () => this.showTrackForm());
    }
    if (this.btnBackToLibrary) {
      this.btnBackToLibrary.addEventListener('click', () => this.showTrackList());
    }
    if (this.btnCancelTrackForm) {
      this.btnCancelTrackForm.addEventListener('click', () => this.showTrackList());
    }

    if (this.checkSubmitToPublic) {
      this.checkSubmitToPublic.addEventListener('change', () => {
        this.updatePublicSubmitButtonState();
      });
    }

    // Cover Artwork Picker
    if (this.coverPreviewBox && this.coverFileInput) {
      this.coverPreviewBox.addEventListener('click', () => this.coverFileInput.click());
    }
    if (this.btnUploadCoverFile && this.coverFileInput) {
      this.btnUploadCoverFile.addEventListener('click', () => this.coverFileInput.click());
    }
    if (this.coverFileInput) {
      this.coverFileInput.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (file) {
          this.selectedCoverFile = file;
          this.uploadedR2CoverUrl = null;
          const reader = new FileReader();
          reader.onload = (evt) => {
            this.selectedCoverDataUrl = evt.target.result;
            if (this.coverPreviewImg) this.coverPreviewImg.src = evt.target.result;
          };
          reader.readAsDataURL(file);
        }
      });
    }

    if (this.btnRemoveCover) {
      this.btnRemoveCover.addEventListener('click', () => {
        this.selectedCoverDataUrl = '';
        this.selectedCoverFile = null;
        this.uploadedR2CoverUrl = null;
        if (this.coverPreviewImg) this.coverPreviewImg.src = 'brand/elm-default-cover.svg';
        if (this.coverFileInput) this.coverFileInput.value = '';
      });
    }

    const handlePickedAudioFile = (file) => {
      if (!file) return;
      this.selectedAudioFile = file;
      this.uploadedR2AudioUrl = null;
      this._uploadedAudioDurationSec = null;
      this._r2UploadPromise = null;
      if (this.audioDropzoneLabel) {
        this.audioDropzoneLabel.textContent = `Selected: ${file.name} (${formatBytesCompact(file.size)})`;
      }
      if (this.inputCustomTitle && !this.inputCustomTitle.value) {
        const nameWithoutExt = file.name.replace(/\.[^/.]+$/, '');
        this.inputCustomTitle.value = nameWithoutExt;
      }
      this.updatePublicSubmitButtonState();
    };

    // Audio Dropzone & File Pick
    if (this.audioDropzone && this.audioFileInput) {
      this.audioDropzone.addEventListener('click', () => this.audioFileInput.click());
      ['dragenter', 'dragover'].forEach(name => {
        this.audioDropzone.addEventListener(name, (e) => {
          e.preventDefault();
          this.audioDropzone.style.borderColor = 'rgba(255,255,255,0.7)';
          this.audioDropzone.style.background = 'rgba(255,255,255,0.08)';
        });
      });
      ['dragleave', 'drop'].forEach(name => {
        this.audioDropzone.addEventListener(name, (e) => {
          e.preventDefault();
          this.audioDropzone.style.borderColor = '';
          this.audioDropzone.style.background = '';
        });
      });

      this.audioDropzone.addEventListener('drop', (e) => {
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
          const file = e.dataTransfer.files[0];
          if (file.type.startsWith('audio/') || file.name.match(/\.(mp3|wav|ogg|m4a|aac|flac)$/i)) {
            handlePickedAudioFile(file);
          }
        }
      });
    }

    if (this.audioFileInput) {
      this.audioFileInput.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (file) {
          handlePickedAudioFile(file);
        }
      });
    }

    // LRC File Pick
    if (this.btnUploadLrc && this.lrcFileInput) {
      this.btnUploadLrc.addEventListener('click', () => this.lrcFileInput.click());
    }
    if (this.lrcFileInput) {
      this.lrcFileInput.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (file) {
          const reader = new FileReader();
          reader.onload = (evt) => {
            if (this.inputCustomLrc) this.inputCustomLrc.value = evt.target.result;
          };
          reader.readAsText(file);
        }
      });
    }

    // Viewport LRC Upload
    if (this.noLyricsFileInput) {
      this.noLyricsFileInput.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (file && this.currentTrack) {
          const text = await file.text();
          this.currentTrack.lrc = text;
          await Storage.saveTrack(this.currentTrack);
          this.parsedLyrics = LyricsParser.parse(text);
          this.renderLyrics();
          this.syncLyrics(this.player.currentTime);
        }
      });
    }

    // Apply Track Form Button
    if (this.btnApplyCustomTrack) {
      this.btnApplyCustomTrack.addEventListener('click', () => this.applyCustomTrack());
    }

    // Admin Modal Tabs
    if (this.adminTabSubmissions) {
      this.adminTabSubmissions.addEventListener('click', () => {
        this.adminTabSubmissions.classList.add('active');
        if (this.adminSubmissionsSection) this.adminSubmissionsSection.style.display = 'block';
        this.loadAdminSubmissions();
      });
    }

    // Song Details clickable Artist & Album navigation
    if (this.detailModalArtist) {
      this.detailModalArtist.addEventListener('click', () => {
        if (!this._detailTrack) return;
        const artistId = this._detailTrack.artistId || makeArtistId(this._detailTrack.artist, this._detailTrack.artistEn);
        if (this.songDetailsModal) this.songDetailsModal.classList.remove('active');
        this.switchTab('library');
        this.switchLibraryTab('artists');
        this.openArtistDetail(artistId);
      });
    }
    if (this.detailModalAlbum) {
      this.detailModalAlbum.addEventListener('click', () => {
        if (!this._detailTrack) return;
        const artistId = this._detailTrack.artistId || makeArtistId(this._detailTrack.artist, this._detailTrack.artistEn);
        const albumId = this._detailTrack.albumId || makeAlbumId(artistId, this._detailTrack.album || 'Single');
        if (this.songDetailsModal) this.songDetailsModal.classList.remove('active');
        this.switchTab('library');
        this.switchLibraryTab('albums');
        this.openAlbumDetail(albumId);
      });
    }

    // Suggest Changes Artist & Album picker events
    if (this.selectEditReviewArtist) {
      this.selectEditReviewArtist.addEventListener('change', () => this.onEditReviewArtistChange());
    }
    if (this.selectEditReviewAlbum) {
      this.selectEditReviewAlbum.addEventListener('change', () => this.onEditReviewAlbumChange());
    }

    // Playlist Edit & Cover Upload events
    if (this.btnPlaylistEdit) {
      this.btnPlaylistEdit.addEventListener('click', () => {
        if (this.activePlaylist && !this.activePlaylist.isSmart) {
          this.openCreatePlaylistModal(this.activePlaylist);
        }
      });
    }
    if (this.btnUploadPlaylistCover && this.inputPlaylistCoverFile) {
      this.btnUploadPlaylistCover.addEventListener('click', () => this.inputPlaylistCoverFile.click());
    }
    if (this.playlistCoverPreviewBox && this.inputPlaylistCoverFile) {
      this.playlistCoverPreviewBox.addEventListener('click', () => this.inputPlaylistCoverFile.click());
    }
    if (this.inputPlaylistCoverFile) {
      this.inputPlaylistCoverFile.addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          this._selectedPlaylistCover = reader.result;
          if (this.playlistCoverPreviewImg) this.playlistCoverPreviewImg.src = reader.result;
          this._highlightSelectedPlaylistPreset('');
        };
        reader.readAsDataURL(file);
      });
    }
    if (this.btnResetPlaylistCover) {
      this.btnResetPlaylistCover.addEventListener('click', () => {
        this._selectedPlaylistCover = '';
        if (this.playlistCoverPreviewImg) this.playlistCoverPreviewImg.src = 'brand/elm-default-cover.svg';
        if (this.inputPlaylistCoverFile) this.inputPlaylistCoverFile.value = '';
        this._highlightSelectedPlaylistPreset('');
      });
    }

  }

  // --------------------------------------------------------------------------
  // Music Suggestion Engine & Home Page Rendering
  // --------------------------------------------------------------------------
  updateHeroState() {
    if (!this.heroCard) return;
    const isPlaying = this.player.isPlaying;
    const spotlightTrack = this.currentTrack || (this.publicTracks.length > 0 ? this.publicTracks[0] : (this.tracks.length > 0 ? this.tracks[0] : null));
    if (this.heroPlayLabel) {
      this.heroPlayLabel.textContent = isPlaying ? 'Pause Track' : 'Play Track';
    }
    if (this.btnHeroPlayBadge) {
      this.btnHeroPlayBadge.innerHTML = isPlaying
        ? '<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>'
        : '<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"/></svg>';
    }
    if (spotlightTrack) {
      this._setArtworkFallback(this.heroArtworkBox, this.heroArtworkImg, spotlightTrack.cover);
      if (this.heroTitle) this.heroTitle.textContent = spotlightTrack.title;
      if (this.heroArtist) this.heroArtist.textContent = spotlightTrack.artist;
      if (this.heroLrcBadge) {
        this.heroLrcBadge.textContent = spotlightTrack.lrc ? 'Synced LRC' : 'Audio';
      }
      if (this.heroDurationBadge) {
        const dur = this.getTrackDuration(spotlightTrack);
        this.heroDurationBadge.textContent = dur > 0 ? LyricsParser.formatTime(dur) : '3:45';
      }
    } else {
      this._setArtworkFallback(this.heroArtworkBox, this.heroArtworkImg, '');
    }
  }

  renderHomeSkeletons() {
    if (this.greetingDnaStats) {
      this.greetingDnaStats.classList.add('is-skeleton');
    }

    const buildJumpCards = (count) => Array.from({ length: count }, () => `
      <div class="jump-card elm-skeleton-card" aria-hidden="true">
        <div class="jump-card-art elm-skeleton-block"></div>
        <div class="jump-card-info jump-card-meta" style="gap:0.35rem;">
          <div class="elm-skeleton-line" style="width:74%; height:13px;"></div>
          <div class="elm-skeleton-line" style="width:48%; height:10px;"></div>
        </div>
        <div class="jump-card-play-skeleton elm-skeleton-block"></div>
      </div>
    `).join('');

    const buildCards = (count) => Array.from({ length: count }, () => `
      <div class="music-card elm-skeleton-card" aria-hidden="true">
        <div class="card-art-wrap elm-skeleton-block"></div>
        <div class="card-meta" style="gap:0.45rem;">
          <div class="elm-skeleton-line" style="width:76%; height:14px;"></div>
          <div class="elm-skeleton-line" style="width:52%; height:11px;"></div>
          <div class="elm-skeleton-line" style="width:40%; height:10px;"></div>
        </div>
      </div>
    `).join('');

    const buildArtistCircles = (count) => Array.from({ length: count }, () => `
      <div class="artist-circle-card elm-skeleton-card" aria-hidden="true">
        <div class="artist-circle-avatar elm-skeleton-block"></div>
        <div class="elm-skeleton-line" style="width:74%; height:13px; margin:0 auto;"></div>
        <div class="elm-skeleton-line" style="width:50%; height:10px; margin:0 auto;"></div>
      </div>
    `).join('');

    if (this.sectionJumpBackIn && this.gridJumpBackIn) {
      this.sectionJumpBackIn.style.display = 'flex';
      this.gridJumpBackIn.innerHTML = buildJumpCards(4);
    }
    if (this.sectionRecommendations && this.gridSuggestions) {
      this.sectionRecommendations.style.display = 'flex';
      this.gridSuggestions.innerHTML = buildCards(4);
    }
    if (this.sectionGlobalCatalog && this.gridGlobalCatalog) {
      this.sectionGlobalCatalog.style.display = 'flex';
      this.gridGlobalCatalog.innerHTML = buildCards(4);
    }
    if (this.catalogCounterSubtitle) {
      this.catalogCounterSubtitle.textContent = 'Loading Mezmurs...';
    }
    if (this.sectionIconicArtists && this.rowIconicArtists) {
      this.sectionIconicArtists.style.display = 'flex';
      this.rowIconicArtists.innerHTML = buildArtistCircles(6);
    }
  }

  _getUniqueTrackPool() {
    const allTracks = [...this.publicTracks, ...this.tracks];
    const uniquePool = [];
    const seenIds = new Set();
    for (const t of allTracks) {
      if (t && t.id && !seenIds.has(t.id)) {
        seenIds.add(t.id);
        uniquePool.push(t);
      }
    }
    return uniquePool;
  }

  openGlobalSearchModal() {
    if (!this.globalSearchModal) return;
    this.globalSearchModal.classList.add('active');
    const seed = this.searchQuery || (this.inputCommandSearch ? this.inputCommandSearch.value : '');
    if (this.inputCommandSearch) {
      this.inputCommandSearch.value = seed;
      if (this.btnClearCommandSearch) {
        this.btnClearCommandSearch.style.display = seed.trim() ? 'inline-flex' : 'none';
      }
      requestAnimationFrame(() => {
        this.inputCommandSearch.focus();
        this.inputCommandSearch.select();
      });
    }
    this.renderCommandSearch(seed);
  }

  renderCommandSearch(rawQuery) {
    if (!this.commandSearchResults) return;
    const query = String(rawQuery || '').trim();
    if (!query) {
      this.commandSearchResults.innerHTML = `
        <div class="command-search-empty">
          Type to search titles (Amharic or English), artists, albums, or synced lyric lines. Press <kbd>Esc</kbd> to close.
        </div>
      `;
      return;
    }

    const pool = this._getUniqueTrackPool();
    const { results, artists, albums } = searchCatalog(pool, query, { limit: 28 });

    if (results.length === 0 && artists.length === 0 && albums.length === 0) {
      this.commandSearchResults.innerHTML = `
        <div class="command-search-empty">
          No songs, artists, or lyrics matched "${escapeHtml(query)}".
        </div>
      `;
      return;
    }

    const parts = [];
    if (artists.length > 0 || albums.length > 0) {
      parts.push('<div class="command-search-entities">');
      artists.forEach((a) => {
        const sub = a.subtitle ? ` (${a.subtitle})` : '';
        parts.push(`<button type="button" class="command-entity-chip" data-entity-type="artist" data-entity-name="${escapeHtml(a.name)}">Artist: ${escapeHtml(a.name)}${escapeHtml(sub)}</button>`);
      });
      albums.forEach((al) => {
        parts.push(`<button type="button" class="command-entity-chip" data-entity-type="album" data-entity-name="${escapeHtml(al.name)}">Album: ${escapeHtml(al.name)}</button>`);
      });
      parts.push('</div>');
    }

    const trackList = results.map((r) => r.track);
    parts.push('<div class="command-search-list">');
    results.forEach((entry, idx) => {
      const t = entry.track;
      const cover = this.resolveTrackCover(t);
      const enTitle = t.titleEn && t.titleEn !== t.title ? ` (${t.titleEn})` : '';
      const enArtist = t.artistEn && t.artistEn !== t.artist ? ` (${t.artistEn})` : '';
      const lyricHitHtml = entry.matchedLyric
        ? `<span class="command-lyric-hit" data-jump-sec="${entry.matchedLyric.time}">♪ ${escapeHtml(LyricsParser.formatTime(entry.matchedLyric.time))} "${escapeHtml(entry.matchedLyric.text)}"</span>`
        : '';

      parts.push(`
        <div class="command-search-row" data-result-idx="${idx}">
          <img class="command-search-thumb" src="${escapeHtml(cover)}" alt="" onerror="this.src='brand/elm-default-cover.svg'">
          <div class="command-search-info">
            <div class="command-search-title">${escapeHtml(t.title || 'Untitled')}${escapeHtml(enTitle)}</div>
            <div class="command-search-sub">${escapeHtml(t.artist || 'Unknown Artist')}${escapeHtml(enArtist)}${t.album ? ` • ${escapeHtml(t.album)}` : ''}</div>
            ${lyricHitHtml}
          </div>
          <span class="command-search-badge">${escapeHtml(entry.matchType.toUpperCase())}</span>
        </div>
      `);
    });
    parts.push('</div>');

    this.commandSearchResults.innerHTML = parts.join('');

    this.commandSearchResults.querySelectorAll('.command-entity-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const type = chip.dataset.entityType;
        const name = chip.dataset.entityName || '';
        if (this.globalSearchModal) this.globalSearchModal.classList.remove('active');
        if (type === 'artist') {
          this.navigateToLibrarySection('artists', { artistId: name });
        } else {
          this.navigateToLibrarySection('albums');
          this.renderAlbumsDirectory(name.toLowerCase());
        }
      });
    });

    this.commandSearchResults.querySelectorAll('.command-search-row').forEach((row) => {
      row.addEventListener('click', async (e) => {
        const idx = parseInt(row.dataset.resultIdx, 10);
        const entry = results[idx];
        if (!entry) return;
        FirebaseService.trackEvent('search', {
          search_term: query,
          result_count: results.length,
          match_type: entry.matchType || 'track'
        });
        const jumpEl = e.target.closest('.command-lyric-hit');
        const jumpTime = jumpEl ? parseFloat(jumpEl.dataset.jumpSec) : null;
        if (this.globalSearchModal) this.globalSearchModal.classList.remove('active');
        this.setQueue(trackList, idx);
        await this.loadTrack(entry.track, true);
        if (Number.isFinite(jumpTime) && jumpTime >= 0) {
          this.player.seek(jumpTime);
          this.syncLyrics(jumpTime, true);
          this.switchTab('lyrics');
        }
      });
    });
  }

  renderHomeSearchSection(uniquePool) {
    if (!this.sectionHomeSearchResults || !this.gridHomeSearchResults) return;
    const query = (this.searchQuery || '').trim();
    if (!query) {
      this.sectionHomeSearchResults.style.display = 'none';
      if (this.homeSearchEntityRow) this.homeSearchEntityRow.style.display = 'none';
      return;
    }

    const { results, artists, albums } = searchCatalog(uniquePool, query, { limit: 40 });
    this.sectionHomeSearchResults.style.display = 'flex';
    if (this.homeSearchTitleText) {
      this.homeSearchTitleText.textContent = `Search Results for "${query}"`;
    }
    if (this.homeSearchSubtitleText) {
      this.homeSearchSubtitleText.textContent = `${results.length} matching song${results.length === 1 ? '' : 's'} across titles, artists, albums & lyrics`;
    }

    if (this.homeSearchEntityRow) {
      const entityBtns = [];
      artists.forEach((a) => {
        entityBtns.push(`<button type="button" class="command-entity-chip" data-entity-type="artist" data-entity-name="${escapeHtml(a.name)}">Artist: ${escapeHtml(a.name)} (${a.count})</button>`);
      });
      albums.forEach((al) => {
        entityBtns.push(`<button type="button" class="command-entity-chip" data-entity-type="album" data-entity-name="${escapeHtml(al.name)}">Album: ${escapeHtml(al.name)} (${al.count})</button>`);
      });
      if (entityBtns.length > 0) {
        this.homeSearchEntityRow.style.display = 'flex';
        this.homeSearchEntityRow.innerHTML = entityBtns.join('');
        this.homeSearchEntityRow.querySelectorAll('.command-entity-chip').forEach((chip) => {
          chip.addEventListener('click', () => {
            const type = chip.dataset.entityType;
            const name = chip.dataset.entityName || '';
            if (type === 'artist') {
              this.navigateToLibrarySection('artists', { artistId: name });
            } else {
              this.navigateToLibrarySection('albums');
              this.renderAlbumsDirectory(name.toLowerCase());
            }
          });
        });
      } else {
        this.homeSearchEntityRow.style.display = 'none';
      }
    }

    const snippetById = new Map();
    results.forEach((r) => {
      if (r.matchedLyric && r.track && r.track.id) {
        snippetById.set(r.track.id, r.matchedLyric);
      }
    });
    this._homeSearchLyricMatches = snippetById;
    this.renderMusicGrid(
      this.gridHomeSearchResults,
      results.map((r) => r.track),
      `No songs or lyrics matched "${query}".`
    );
    this._homeSearchLyricMatches = null;
  }

  renderHomePage() {
    if (!this.homeExploreView) return;
    this._homeDirty = false;
    if (this.greetingDnaStats) {
      this.greetingDnaStats.classList.remove('is-skeleton');
    }

    const index = this.catalogIndex || this.rebuildCatalogIndex();
    const uniquePool = this._getUniqueTrackPool();

    const dnaStats = RecommendationEngine.getListeningStats(uniquePool, {
      favoriteIds: this.favorites || [],
      recentIds: this.recentlyPlayed || []
    });
    if (this.dnaStatTotal) this.dnaStatTotal.textContent = dnaStats.totalTracks;
    if (this.dnaStatLrc) this.dnaStatLrc.textContent = dnaStats.syncedLyricsCount;
    if (this.dnaStatFavs) this.dnaStatFavs.textContent = dnaStats.favoriteCount;

    // 1b. Instant Search Results Section
    this.renderHomeSearchSection(uniquePool);

    // 2. Update Featured Spotlight
    this.updateHeroState();

    // 3. Jump Back In Shelf
    const jumpTracks = RecommendationEngine.getJumpBackIn(uniquePool, this.recentlyPlayed || [], this.favorites || []);
    this.renderJumpBackInGrid(jumpTracks);

    // 4. Iconic Artists Discovery Row (sourced from catalogIndex so IDs & Zemari photos stay exact)
    const iconicArtists = (index && Array.isArray(index.artists) && index.artists.length > 0)
      ? [...index.artists].sort((a, b) => (b.trackCount || 0) - (a.trackCount || 0)).slice(0, 12)
      : RecommendationEngine.getIconicArtists(uniquePool);
    this.renderIconicArtistsRow(iconicArtists);

    // 5. Personalized Chosen For You Shelf
    const recs = RecommendationEngine.getPersonalizedRecommendations(uniquePool, {
      currentTrack: this.currentTrack,
      recentlyPlayed: this.recentlyPlayed || [],
      favorites: this.favorites || [],
      limit: 8
    });
    this.renderMusicGrid(this.gridSuggestions, recs, 'Play a Mezmur or mark favorites to personalize your picks.');

    // 6. Context-Aware "Because You Listened To" Shelf
    const becauseShelf = RecommendationEngine.getBecauseYouListenedShelf(uniquePool, {
      recentlyPlayed: this.recentlyPlayed || [],
      favorites: this.favorites || [],
      currentTrack: this.currentTrack
    });
    if (this.sectionBecauseYouListened) {
      if (becauseShelf && becauseShelf.tracks && becauseShelf.tracks.length > 0 && becauseShelf.seedArtist) {
        this.sectionBecauseYouListened.style.display = 'flex';
        if (this.becauseTitleText) this.becauseTitleText.textContent = becauseShelf.title || `Because You Listened To ${becauseShelf.seedArtist}`;
        if (this.becauseSubtitleText) this.becauseSubtitleText.textContent = becauseShelf.subtitle || `Related Mezmurs inspired by ${becauseShelf.seedArtist}`;
        this.renderMusicGrid(this.gridBecauseYouListened, becauseShelf.tracks, 'No related Mezmurs found.');
      } else {
        this.sectionBecauseYouListened.style.display = 'none';
      }
    }

    // Dynamic Filter Chips reset cleanly
    this.renderHomeFilterChips(uniquePool);

    // 7. Recently Added Shelf (curated preview on Home; full archive lives in Library -> Mezmurs)
    let catalogTracks = this.activeFilter === 'offline' ? [...this.tracks] : [...this.publicTracks];

    if (this.searchQuery) {
      catalogTracks = searchCatalog(catalogTracks, this.searchQuery).results.map((r) => r.track);
    }

    // Filter by Active Filter Chip
    if (this.activeFilter === 'favorites') {
      const favIds = this.favorites || [];
      catalogTracks = catalogTracks.filter(t => favIds.includes(t.id));
    } else if (this.activeFilter === 'recent') {
      const recentIds = this.recentlyPlayed || [];
      const ordered = [];
      recentIds.forEach(id => {
        const match = catalogTracks.find(t => t.id === id);
        if (match && !ordered.includes(match)) ordered.push(match);
      });
      catalogTracks = ordered;
    } else if (this.activeFilter === 'suggested') {
      catalogTracks = RecommendationEngine.getPersonalizedRecommendations(catalogTracks, {
        currentTrack: this.currentTrack,
        recentlyPlayed: this.recentlyPlayed || [],
        favorites: this.favorites || [],
        limit: catalogTracks.length || 20
      });
    } else if (this.activeFilter === 'classic') {
      catalogTracks = catalogTracks.filter(t => this._matchesClassicTrack(t));
    } else if (this.activeFilter === 'pop') {
      catalogTracks = catalogTracks.filter(t => this._matchesPopTrack(t));
    } else if (this.activeFilter === 'lrc') {
      catalogTracks = catalogTracks.filter(t => t.lrc && t.lrc.trim().length > 10);
    }

    // Sorting (Chronological Newest First by default)
    const sortMode = this.catalogSortOption || 'newest';
    if (sortMode === 'oldest') {
      catalogTracks.sort((a, b) => this._getTrackTimestamp(a) - this._getTrackTimestamp(b));
    } else if (sortMode === 'title') {
      catalogTracks.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    } else if (sortMode === 'artist') {
      catalogTracks.sort((a, b) => (a.artist || '').localeCompare(b.artist || ''));
    } else if (sortMode === 'year') {
      catalogTracks.sort((a, b) => (parseInt(b.year, 10) || 0) - (parseInt(a.year, 10) || 0));
    } else if (sortMode === 'lrc') {
      catalogTracks.sort((a, b) => ((b.lrc ? b.lrc.length : 0) - (a.lrc ? a.lrc.length : 0)));
    } else {
      // 'newest' chronological order: latest uploaded/created first
      catalogTracks.sort((a, b) => this._getTrackTimestamp(b) - this._getTrackTimestamp(a));
    }

    const homePreviewTracks = (this.activeFilter === 'all' && !this.searchQuery)
      ? catalogTracks.slice(0, 8)
      : catalogTracks;

    if (this.catalogCounterSubtitle) {
      if (this.activeFilter === 'all' && !this.searchQuery && catalogTracks.length > homePreviewTracks.length) {
        this.catalogCounterSubtitle.textContent = `Showing ${homePreviewTracks.length} of ${catalogTracks.length} Mezmurs • Tap Browse All for the full archive`;
      } else {
        this.catalogCounterSubtitle.textContent = `${homePreviewTracks.length} ${homePreviewTracks.length === 1 ? 'Mezmur' : 'Mezmurs'} in the cloud archive`;
      }
    }

    this.renderMusicGrid(this.gridGlobalCatalog, homePreviewTracks, 'No Mezmurs found yet.');
  }

  _getTrackTimestamp(track) {
    if (!track) return 0;
    if (track.createdAt) {
      if (typeof track.createdAt.toMillis === 'function') return track.createdAt.toMillis();
      if (typeof track.createdAt.seconds === 'number') return track.createdAt.seconds * 1000;
      if (typeof track.createdAt === 'number') return track.createdAt;
    }
    if (track.updatedAt) {
      if (typeof track.updatedAt.toMillis === 'function') return track.updatedAt.toMillis();
      if (typeof track.updatedAt.seconds === 'number') return track.updatedAt.seconds * 1000;
      if (typeof track.updatedAt === 'number') return track.updatedAt;
    }
    const idMatch = String(track.id || '').match(/(\d{10,})/);
    if (idMatch) return parseInt(idMatch[1], 10);
    const yr = parseInt(track.year, 10);
    return isFinite(yr) && yr > 0 ? Date.UTC(yr, 0, 1) : 0;
  }

  _matchesClassicTrack(track) {
    if (!track) return false;
    const text = `${track.album || ''} ${track.genre || ''} ${track.title || ''}`.toLowerCase();
    const yr = parseInt(track.year, 10);
    return text.includes('classic') || text.includes('tizita') || (isFinite(yr) && yr > 0 && yr < 2010);
  }

  _matchesPopTrack(track) {
    if (!track) return false;
    const text = `${track.album || ''} ${track.genre || ''} ${track.title || ''}`.toLowerCase();
    return /\bpop\b|afropop|ethiopop|modern pop/.test(text);
  }

  renderHomeFilterChips() {
    this.activeFilter = 'all';
  }

  renderJumpBackInGrid(jumpTracks) {
    if (!this.sectionJumpBackIn || !this.gridJumpBackIn) return;
    if (!jumpTracks || jumpTracks.length === 0) {
      this.sectionJumpBackIn.style.display = 'none';
      return;
    }
    this.sectionJumpBackIn.style.display = 'flex';
    this.gridJumpBackIn.innerHTML = '';

    const frag = document.createDocumentFragment();
    jumpTracks.forEach(track => {
      const isCurrent = this.currentTrack && this.currentTrack.id === track.id;
      const isPlaying = isCurrent && this.player.isPlaying;
      const safeId = escapeHtml(track.id || '');
      const safeTitle = escapeHtml(track.title || 'Untitled');
      const safeArtist = escapeHtml(track.artist || 'Unknown Artist');
      const safeCover = this.resolveTrackCover(track);
      const card = document.createElement('div');
      card.className = `jump-card ${isCurrent ? 'playing' : ''}`;
      card.dataset.trackId = track.id || '';
      card.innerHTML = `
        <img src="${safeCover}" alt="${safeTitle}" class="jump-card-art jump-art-img" loading="lazy" decoding="async" crossorigin="anonymous" onerror="this.src='brand/elm-default-cover.svg'">
        <div class="jump-card-info jump-card-meta">
          <div class="jump-card-title" title="${safeTitle}">${safeTitle}</div>
          <div class="jump-card-artist" title="${safeArtist}">${safeArtist}</div>
        </div>
        <button class="jump-card-play-btn" data-play-track-id="${safeId}" title="${isPlaying ? 'Pause' : 'Play'}" type="button">
          ${isPlaying
          ? '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>'
          : '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"/></svg>'}
        </button>
      `;

      card.addEventListener('click', async (e) => {
        if (e.target.closest('.jump-card-play-btn')) {
          e.stopPropagation();
        }
        const activeNow = this.currentTrack && this.currentTrack.id === track.id;
        if (activeNow) {
          this.player.togglePlay();
        } else {
          const pool = [...this.publicTracks, ...this.tracks];
          this.setQueue(pool, pool.findIndex(t => t.id === track.id));
          await this.loadTrack(track, true);
        }
        this.syncDynamicPlayButtons();
      });

      frag.appendChild(card);
    });
    this.gridJumpBackIn.appendChild(frag);
  }

  renderIconicArtistsRow(artists) {
    if (!this.sectionIconicArtists || !this.rowIconicArtists) return;
    if (!artists || artists.length === 0) {
      this.sectionIconicArtists.style.display = 'none';
      return;
    }
    this.sectionIconicArtists.style.display = 'flex';
    this.rowIconicArtists.innerHTML = '';

    const frag = document.createDocumentFragment();
    artists.forEach(artist => {
      const safeName = escapeHtml(artist.name || 'Mezmur Zemari');
      const safeCover = sanitizeUrl(artist.cover);
      const card = document.createElement('div');
      card.className = 'artist-circle-card';
      card.innerHTML = `
        <div class="artist-circle-avatar">
          <img src="${safeCover}" alt="${safeName}" class="artist-circle-art" loading="lazy" decoding="async" crossorigin="anonymous" onerror="this.src='brand/elm-default-cover.svg'">
        </div>
        <div class="artist-circle-name" title="${safeName}">${safeName}</div>
        <div class="artist-circle-tracks artist-circle-badge">${artist.trackCount} ${artist.trackCount === 1 ? 'Mezmur' : 'Mezmurs'}</div>
      `;

      card.addEventListener('click', () => {
        const artistId = artist.id || makeArtistId(artist.name, artist.nameEn || '');
        this.navigateToLibrarySection('artists', { artistId });
      });

      frag.appendChild(card);
    });
    this.rowIconicArtists.appendChild(frag);
  }

  getSmartSuggestions(tracksList) {
    return RecommendationEngine.getPersonalizedRecommendations(tracksList, {
      currentTrack: this.currentTrack,
      recentlyPlayed: this.recentlyPlayed || [],
      favorites: this.favorites || [],
      limit: 8
    });
  }

  async openTrackMenu(track, anchorEl = null, contextEvent = null) {
    if (!track) return;
    const isOfflineSaved = Boolean(track.audioBlob || this.tracks.some((t) => t.id === track.id));
    const isPublic = this.publicTracks.some((t) => t.id === track.id);
    const canSaveOffline = Boolean(track.audioUrl && !track.audioBlob);
    const canDelete = (isPublic && this.isAdmin) || isOfflineSaved;

    TrackActionMenu.open({
      track: { ...track, cover: this.resolveTrackCover(track) },
      anchorEl,
      clientX: contextEvent ? contextEvent.clientX : null,
      clientY: contextEvent ? contextEvent.clientY : null,
      isFavorite: Storage.isFavorite(track.id),
      isOfflineSaved,
      canSaveOffline: canSaveOffline || isOfflineSaved,
      canDelete,
      canEdit: true,
      onAction: async (actionId, targetTrack) => {
        if (actionId === 'play-next') {
          this.addToQueue(targetTrack, true);
        } else if (actionId === 'add-queue') {
          this.addToQueue(targetTrack, false);
        } else if (actionId === 'add-playlist') {
          this.openAddToPlaylistModal(targetTrack);
        } else if (actionId === 'toggle-favorite') {
          const added = this.toggleTrackFavorite(targetTrack.id);
          this.showToast(added ? `Added "${targetTrack.title}" to Favorites` : `Removed "${targetTrack.title}" from Favorites`);
        } else if (actionId === 'toggle-offline') {
          if (isOfflineSaved) {
            await this.deleteTrack(targetTrack.id);
          } else {
            this.showToast(`Saving "${targetTrack.title}" for offline playback...`);
            try {
              await Storage.downloadTrackForOffline(targetTrack);
              this.tracks = await Storage.getAllTracks();
              this._homeDirty = true;
              this.showToast(`Saved "${targetTrack.title}" offline.`);
              if (this.currentView === 'library') this.renderLibraryView();
            } catch (err) {
              this.showToast('Offline download failed: ' + (err.message || 'Check connection'));
            }
          }
        } else if (actionId === 'open-lyrics') {
          if (!this.currentTrack || this.currentTrack.id !== targetTrack.id) {
            await this.loadTrack(targetTrack, true);
          }
          this.switchTab('lyrics');
        } else if (actionId === 'song-details') {
          this.openSongDetails(targetTrack);
        } else if (actionId === 'edit-song') {
          if (isOfflineSaved && !isPublic) {
            this.showTrackForm(targetTrack);
          } else {
            this.openEditSongReviewModal(targetTrack);
          }
        } else if (actionId === 'delete-track') {
          if (isPublic && this.isAdmin && !isOfflineSaved) {
            const confirmed = await AppDialog.confirm({
              title: 'Delete From Global Catalog',
              message: `Remove "${targetTrack.title}" from Global Cloud Catalog?`,
              confirmText: 'Delete Permanently',
              danger: true
            });
            if (confirmed) {
              await FirebaseService.deletePublicTrack(targetTrack);
              await this.loadPublicCatalog();
              this.renderHomePage();
              if (this.currentView === 'library') this.renderLibraryView();
              this.showToast(`Deleted "${targetTrack.title}"`);
            }
          } else {
            await this.deleteTrack(targetTrack.id);
          }
        }
      }
    });
  }

  renderMusicGrid(container, tracks, emptyMessage) {
    if (!container) return;
    container.innerHTML = '';

    if (!tracks || tracks.length === 0) {
      container.innerHTML = `
        <div style="grid-column: 1 / -1; padding: 2.5rem 1.5rem; text-align: center; color: var(--color-text-dim); font-size: 0.88rem; background: rgba(255,255,255,0.02); border-radius: 16px; border: 1px dashed rgba(255,255,255,0.08);">
          ${escapeHtml(emptyMessage)}
        </div>
      `;
      return;
    }

    const snippetMap = this._homeSearchLyricMatches instanceof Map ? this._homeSearchLyricMatches : null;
    const frag = document.createDocumentFragment();
    tracks.forEach((track, trackIdx) => {
      const isCurrent = this.currentTrack && this.currentTrack.id === track.id;
      const isPlaying = isCurrent && this.player.isPlaying;
      const dur = this.getTrackDuration(track);
      const durFormatted = dur > 0 ? LyricsParser.formatTime(dur) : '';
      const safeId = escapeHtml(track.id || '');
      const safeTitle = escapeHtml(track.title || 'Untitled');
      const safeArtist = escapeHtml(track.artist || 'Unknown Artist');
      const safeCover = this.resolveTrackCover(track);
      const safeYear = escapeHtml(track.year || '');
      const lyricMatch = snippetMap ? snippetMap.get(track.id) : null;

      const metaBits = [];
      if (track.lrc) metaBits.push('LRC');
      if (durFormatted) metaBits.push(durFormatted);
      else if (safeYear) metaBits.push(safeYear);

      const card = document.createElement('div');
      card.className = `music-card ${isCurrent ? 'playing' : ''}`;
      card.dataset.trackId = track.id || '';
      card.innerHTML = `
        <div class="card-art-wrap">
          <img src="${safeCover}" alt="${safeTitle}" class="card-art-img" loading="lazy" decoding="async" crossorigin="anonymous" onerror="this.src='brand/elm-default-cover.svg'">
          ${track.lrc ? '<span class="card-lrc-corner" title="Synced Lyrics Available">LRC</span>' : ''}
          <div class="card-play-overlay">
            <div class="card-play-icon" data-play-track-id="${safeId}">${isPlaying ? '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>' : '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"/></svg>'}</div>
          </div>
        </div>
        <div class="card-meta">
          <div class="card-meta-header">
            <div class="card-meta-text">
              <div class="card-title" title="${safeTitle}">${safeTitle}</div>
              <div class="card-artist" title="${safeArtist}">${safeArtist}</div>
            </div>
            <button class="card-btn-more" title="More actions" aria-label="More actions for ${safeTitle}" type="button">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>
            </button>
          </div>
          ${lyricMatch
          ? `<div class="card-lyric-match" title="Matched lyric line">♪ "${escapeHtml(lyricMatch.text)}"</div>`
          : `<div class="card-subtle-meta">${escapeHtml(metaBits.join(' • ') || 'Audio')}</div>`}
        </div>
      `;

      const moreBtn = card.querySelector('.card-btn-more');
      if (moreBtn) {
        moreBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.openTrackMenu(track, moreBtn);
        });
      }

      card.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.openTrackMenu(track, null, e);
      });

      card.addEventListener('click', async (e) => {
        if (e.target.closest('.card-btn-more')) return;
        const activeNow = this.currentTrack && this.currentTrack.id === track.id;
        if (activeNow) {
          this.player.togglePlay();
        } else {
          this.setQueue(tracks, trackIdx);
          await this.loadTrack(track, true);
          if (lyricMatch && Number.isFinite(lyricMatch.time)) {
            this.player.seek(lyricMatch.time);
            this.syncLyrics(lyricMatch.time, true);
          }
        }
        this.syncDynamicPlayButtons();
      });

      frag.appendChild(card);
    });
    container.appendChild(frag);
  }

  // --------------------------------------------------------------------------
  // Track Loading & Sync
  // --------------------------------------------------------------------------
  async loadTrack(track, autoPlay = true) {
    if (!this._isApplyingRemoteSync && this.isGuestLocked('track selection')) return;
    // Prefer locally cached offline audioBlob if user has already downloaded this track
    let resolvedTrack = track;
    if (track && !track.audioBlob && !track._audioFile && this.tracks && this.tracks.length > 0) {
      const offlineCopy = this.tracks.find(t => t.id === track.id && t.audioBlob);
      if (offlineCopy) {
        resolvedTrack = { ...track, audioBlob: offlineCopy.audioBlob };
      }
    }
    this.currentTrack = resolvedTrack;
    if (!this.isRenderMode) {
      Storage.setLastTrackId(resolvedTrack.id);
    }

    // Update Header Display on Lyrics Stage (Fix duplicate artist names)
    if (this.artistAmharic) this.artistAmharic.textContent = resolvedTrack.artist || 'Unknown Artist';
    if (this.artistEnglish) {
      // Only display transliteration if distinct from primary artist name
      const hasDistinctEn = resolvedTrack.artistEn && resolvedTrack.artistEn.trim().toLowerCase() !== (resolvedTrack.artist || '').trim().toLowerCase();
      if (hasDistinctEn) {
        this.artistEnglish.textContent = resolvedTrack.artistEn;
        this.artistEnglish.style.display = 'block';
      } else {
        this.artistEnglish.textContent = '';
        this.artistEnglish.style.display = 'none';
      }
    }
    if (this.songTitleAmharic) this.songTitleAmharic.textContent = resolvedTrack.title || 'Untitled Track';
    if (this.albumTitle) this.albumTitle.textContent = resolvedTrack.album || 'My Album';
    if (this.albumYear) this.albumYear.textContent = resolvedTrack.year || '2024';

    // Update Images & Mini Player Dock (4-tier cover cascade: track -> collection -> zemari -> ELM default)
    const coverUrl = this.resolveTrackCover(resolvedTrack);
    const discCoverUrl = this._hasCustomArtwork(resolvedTrack.discCenter)
      ? sanitizeUrl(resolvedTrack.discCenter, DEFAULT_COVER)
      : coverUrl;
    this._setArtworkFallback(this.vinylDisc, this.discArtwork, discCoverUrl);
    if (this.kineticSleeveArt) {
      this.kineticSleeveArt.src = this._hasCustomArtwork(coverUrl) ? coverUrl : DEFAULT_COVER;
    }
    if (this.stageMobileCoverImg) {
      this.stageMobileCoverImg.src = this._hasCustomArtwork(coverUrl) ? coverUrl : DEFAULT_COVER;
    }
    this._setArtworkFallback(this.playerMiniArtWrap, this.playerMiniArt, coverUrl);
    if (this.playerMiniTitle) this.playerMiniTitle.textContent = resolvedTrack.title;
    if (this.playerMiniArtist) this.playerMiniArtist.textContent = resolvedTrack.artist;

    // Load Audio in Engine (skipped in headless renderMode because FFmpeg muxes audio directly)
    this._lastBufferPct = -1;
    if (this.scrubberBuffered) this.scrubberBuffered.style.transform = 'scaleX(0)';
    if (!this.isRenderMode) {
      this.player.loadTrack(resolvedTrack);
      this.player.updateMediaSession({ ...resolvedTrack, cover: coverUrl }, {
        onPlay: () => { if (!this.isGuestLocked('playback')) this.player.play(); },
        onPause: () => { if (!this.isGuestLocked('playback')) this.player.pause(); },
        onPrevioustrack: () => { if (!this.isGuestLocked('tracks')) this.playPrevTrack(); },
        onNexttrack: () => { if (!this.isGuestLocked('tracks')) this.playNextTrack(); },
        onSeekTo: (seekTime) => {
          if (this.isGuestLocked('seeking')) return;
          this.player.seek(seekTime);
          Storage.setLastPositionSec(seekTime);
        },
        onSeekBackward: (offset) => {
          if (this.isGuestLocked('seeking')) return;
          this.player.seek(this.player.currentTime - (offset || 10));
        },
        onSeekForward: (offset) => {
          if (this.isGuestLocked('seeking')) return;
          this.player.seek(this.player.currentTime + (offset || 10));
        }
      });
      const estDur = this.getTrackDuration(resolvedTrack);
      this.player.updateMediaSessionPosition(0, estDur, this.player.getEffectivePlaybackRate(), true);
    }

    // Dynamic color extraction with race guard so fast skipping never applies stale colors
    const targetTrackId = resolvedTrack.id;
    PaletteExtractor.extractFromImage(coverUrl).then(palette => {
      if (this.currentTrack && this.currentTrack.id === targetTrackId) {
        this._currentPalette = palette;
        PaletteExtractor.applyToElement(this.appEl, palette);
      }
    });

    // Parse Lyrics
    this.parsedLyrics = LyricsParser.parse(resolvedTrack.lrc || '');
    this.renderLyrics();
    this.syncLyrics(0);
    const initialDur = this.getTrackDuration(track);
    this.updateTimeline(0, initialDur);

    if (autoPlay) {
      this.player.play();
    }

    this.updateFavoriteButtonsState();

    // Broadcast track change if Host
    if (this.activeRoom && this.isRoomHost && !this._isApplyingRemoteSync) {
      if (this.syncMode === 'local') {
        const blob = track.audioBlob || track._audioFile;
        if (blob) {
          if (LocalSyncService.isP2pActive) {
            LocalSyncService.broadcastP2pAudio(track.id, blob, (percent) => {
              this.showToast(`Streaming song to friends... ${percent}%`);
            });
          } else {
            LocalSyncService.uploadLocalAudio(track.id, blob);
          }
        }
      }
      this.hostBroadcaster?.notify('track', { bumpEpoch: true });
    }

    this.updateHeroState();
    this.syncDynamicPlayButtons();
    if (this.currentView === 'lyrics' && !this.isRenderMode && !this._isApplyingRoute && resolvedTrack?.id) {
      this._syncUrl(
        { name: 'lyrics', entityId: resolvedTrack.id },
        { replace: true, titleLabel: resolvedTrack.title || '' }
      );
    }
  }

  renderEmptyLibraryState() {
    this.currentTrack = null;
    this.parsedLyrics = [];

    PaletteExtractor.applyToElement(this.appEl, PaletteExtractor.getDefaultPalette());

    if (this.artistAmharic) this.artistAmharic.textContent = 'የመዝሙር ማጫወቻ';
    if (this.artistEnglish) {
      this.artistEnglish.textContent = 'ETHIO LYRICS MEDIA';
      this.artistEnglish.style.display = 'block';
    }
    if (this.songTitleAmharic) this.songTitleAmharic.textContent = 'መዝሙር ይምረጡ';
    if (this.albumTitle) this.albumTitle.textContent = 'Library';
    if (this.albumYear) this.albumYear.textContent = new Date().getFullYear().toString();

    this._setArtworkFallback(this.vinylDisc, this.discArtwork, '');
    if (this.kineticSleeveArt) this.kineticSleeveArt.src = 'brand/elm-default-cover.svg';
    if (this.stageMobileCoverImg) this.stageMobileCoverImg.src = 'brand/elm-default-cover.svg';
    this._setArtworkFallback(this.playerMiniArtWrap, this.playerMiniArt, '');
    if (this.playerMiniTitle) this.playerMiniTitle.textContent = 'No Mezmur Loaded';
    if (this.playerMiniArtist) this.playerMiniArtist.textContent = 'Select a Mezmur to begin';

    if (this.lyricsScrollWrap) {
      this.lyricsScrollWrap.innerHTML = `
        <div class="lyrics-no-content">
          <div class="no-lyrics-icon">
            <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>
          </div>
          <div class="no-lyrics-title">No Mezmurs in Library</div>
          <div class="no-lyrics-subtitle">Select a Mezmur from Home or upload an audio Mezmur to start listening with synchronized lyrics.</div>
          <div class="no-lyrics-actions">
            <button id="btnEmptyUploadTrack" class="btn-pill btn-primary-action">
              <span>Upload Mezmur &amp; Lyrics</span>
            </button>
          </div>
        </div>
      `;
      const btn = document.getElementById('btnEmptyUploadTrack');
      if (btn) {
        btn.addEventListener('click', () => {
          this.switchTab('library');
          this.showTrackForm();
        });
      }
      this.lyricsScrollWrap.style.transform = 'none';
    }
  }

  _bindLyricsManualBrowse() {
    if (this.isRenderMode || !this.lyricsViewport || !this.lyricsScrollWrap) return;

    const enterManualBrowse = () => {
      if (!this.parsedLyrics || this.parsedLyrics.length === 0) return;
      if (!this._manualScrollActive) {
        this._manualScrollActive = true;
        this.lyricsViewport.classList.add('is-manual-browse');
        this.lyricsScrollWrap.classList.add('is-manual-browse');
      }
      this._updateBrowseCenterHighlight();
    };

    const onUserScrollIntent = () => {
      this._programmaticScrollUntil = 0;
      enterManualBrowse();
    };

    this.lyricsViewport.addEventListener('wheel', onUserScrollIntent, { passive: true });
    this.lyricsViewport.addEventListener('touchstart', () => {
      this._programmaticScrollUntil = 0;
    }, { passive: true });
    this.lyricsViewport.addEventListener('touchmove', onUserScrollIntent, { passive: true });

    this._browseScrollRaf = null;
    this.lyricsViewport.addEventListener('scroll', () => {
      if (performance.now() < (this._programmaticScrollUntil || 0)) return;
      if (!this.parsedLyrics || this.parsedLyrics.length === 0) return;
      if (this._browseScrollRaf) cancelAnimationFrame(this._browseScrollRaf);
      this._browseScrollRaf = requestAnimationFrame(() => {
        this._browseScrollRaf = null;
        if (performance.now() < (this._programmaticScrollUntil || 0)) return;
        enterManualBrowse();
      });
    }, { passive: true });
  }

  _updateBrowseCenterHighlight() {
    if (!this.lyricsViewport || !this.lyricsScrollWrap) return;
    const lines = this.lyricsScrollWrap.children;
    if (!lines || lines.length === 0 || !this.parsedLyrics || this.parsedLyrics.length === 0) return;

    const viewportCenterY = this.lyricsViewport.scrollTop + (this.lyricsViewport.clientHeight / 2);
    let closestIdx = -1;
    let closestDist = Infinity;

    for (let i = 0; i < lines.length; i++) {
      const el = lines[i];
      const pos = this._lyricPositions && this._lyricPositions[i];
      const center = pos ? (pos.top + pos.height / 2) : (el.offsetTop + (el.offsetHeight || 48) / 2);
      const dist = Math.abs(center - viewportCenterY);
      if (dist < closestDist) {
        closestDist = dist;
        closestIdx = i;
      }
    }

    for (let i = 0; i < lines.length; i++) {
      const el = lines[i];
      const isCenter = i === closestIdx;
      const isNear = Math.abs(i - closestIdx) === 1;
      el.classList.toggle('is-browse-center', isCenter);
      el.classList.toggle('is-browse-near', !isCenter && isNear);
    }

    if (this.btnLyricsResumeSync) {
      const targetPlayIdx = this.activeLyricIndex >= 0 ? this.activeLyricIndex : 0;
      const isAwayFromPlaying = this._manualScrollActive && closestIdx >= 0 && Math.abs(closestIdx - targetPlayIdx) >= 1;
      this.btnLyricsResumeSync.style.display = isAwayFromPlaying ? 'inline-flex' : 'none';
      if (isAwayFromPlaying) {
        this.btnLyricsResumeSync.classList.toggle('point-up', targetPlayIdx < closestIdx);
      }
    }
  }

  _resumeLyricsAutoSync() {
    this._manualScrollActive = false;
    if (this._browseScrollRaf) {
      cancelAnimationFrame(this._browseScrollRaf);
      this._browseScrollRaf = null;
    }
    this._programmaticScrollUntil = performance.now() + 1500;
    if (this.lyricsViewport) this.lyricsViewport.classList.remove('is-manual-browse');
    if (this.lyricsScrollWrap) {
      this.lyricsScrollWrap.classList.remove('is-manual-browse');
      this.lyricsScrollWrap.querySelectorAll('.is-browse-center, .is-browse-near').forEach(el => {
        el.classList.remove('is-browse-center', 'is-browse-near');
      });
    }
    if (this.btnLyricsResumeSync) {
      this.btnLyricsResumeSync.style.display = 'none';
      this.btnLyricsResumeSync.classList.remove('point-up');
    }
    this._measureLyricPositions();
    this.syncLyrics(this.player ? this.player.currentTime : 0, true, true);
  }

  _updateInstrumentalCue(currentTime, newIndex) {
    if (!this.lyricsInstrumentalCue || !this.parsedLyrics || this.parsedLyrics.length === 0) {
      if (this.lyricsInstrumentalCue) this.lyricsInstrumentalCue.style.display = 'none';
      return;
    }
    let cueText = '';
    if (newIndex === -1 && this.parsedLyrics[0].time > 2.5) {
      const rem = Math.max(0, Math.ceil(this.parsedLyrics[0].time - currentTime));
      cueText = rem > 0 ? `Intro • Next in ${rem}s` : 'Intro';
    } else if (newIndex >= 0 && newIndex + 1 < this.parsedLyrics.length) {
      const cur = this.parsedLyrics[newIndex];
      const next = this.parsedLyrics[newIndex + 1];
      const gap = (next.time || 0) - (cur.time || 0);
      const elapsed = currentTime - (cur.time || 0);
      const rem = (next.time || 0) - currentTime;
      if (gap >= 8 && elapsed >= 2.5 && rem >= 1.5) {
        cueText = `Instrumental • Next in ${Math.ceil(rem)}s`;
      }
    }

    if (cueText) {
      if (this.lyricsCueLabel && this.lyricsCueLabel.textContent !== cueText) {
        this.lyricsCueLabel.textContent = cueText;
      }
      this.lyricsInstrumentalCue.style.display = 'inline-flex';
    } else {
      this.lyricsInstrumentalCue.style.display = 'none';
    }
  }

  renderLyrics() {
    if (!this.lyricsScrollWrap) return;
    this.lyricsScrollWrap.innerHTML = '';
    this.activeLyricIndex = -1;
    this._manualScrollActive = false;
    this._programmaticScrollUntil = 0;
    if (this.lyricsViewport) {
      this.lyricsViewport.classList.remove('is-manual-browse');
      this.lyricsViewport.scrollTop = 0;
    }
    this.lyricsScrollWrap.classList.remove('is-manual-browse');
    if (this.btnLyricsResumeSync) this.btnLyricsResumeSync.style.display = 'none';
    if (this.lyricsInstrumentalCue) this.lyricsInstrumentalCue.style.display = 'none';

    if (!this.parsedLyrics || this.parsedLyrics.length === 0) {
      this.lyricsScrollWrap.innerHTML = `
        <div class="lyrics-no-content">
          <div class="no-lyrics-icon">
            <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
          </div>
          <div class="no-lyrics-title">Lyrics Unavailable</div>
          <div class="no-lyrics-subtitle">No synchronized lyrics attached to "${escapeHtml(this.currentTrack ? this.currentTrack.title : 'this song')}". You can upload an .LRC file or use the editor to create synchronized lyrics!</div>
          <div class="no-lyrics-actions">
            <button id="btnNoLyricsUploadLrc" class="btn-pill btn-primary-action">
              <span>Upload .LRC File</span>
            </button>
            <button id="btnNoLyricsOpenEditor" class="btn-pill btn-secondary-action">
              <span>Add / Sync Lyrics</span>
            </button>
          </div>
        </div>
      `;

      const upBtn = document.getElementById('btnNoLyricsUploadLrc');
      if (upBtn) {
        upBtn.addEventListener('click', () => {
          if (this.noLyricsFileInput) this.noLyricsFileInput.click();
        });
      }
      const editBtn = document.getElementById('btnNoLyricsOpenEditor');
      if (editBtn) {
        editBtn.addEventListener('click', () => {
          this.lrcEditor.open(this.currentTrack ? (this.currentTrack.lrc || '') : '');
        });
      }

      this.lyricsScrollWrap.style.transform = 'none';
      return;
    }

    const frag = document.createDocumentFragment();
    this.parsedLyrics.forEach((line, index) => {
      const lineEl = document.createElement('div');
      lineEl.className = 'lyric-line distant';
      lineEl.dataset.time = line.time;
      lineEl.dataset.index = index;

      const cleanText = String(line.text || '').trim();
      lineEl.dataset.rawText = cleanText;

      const textWrap = document.createElement('span');
      textWrap.className = 'lyric-line-text';
      textWrap.textContent = cleanText;
      lineEl.appendChild(textWrap);

      lineEl.addEventListener('click', () => {
        this.player.seek(line.time);
        if (this._playOnLyricClick !== false && !this.player.isPlaying) {
          this.player.play();
        }
        if (this._manualScrollActive) {
          this._resumeLyricsAutoSync();
        } else {
          this.syncLyrics(line.time, true);
        }
      });

      frag.appendChild(lineEl);
    });
    this.lyricsScrollWrap.appendChild(frag);
    this._lyricPositions = [];
    this._measureLyricPositions();
  }

  _measureLyricPositions() {
    if (!this.lyricsScrollWrap || !this.parsedLyrics || this.parsedLyrics.length === 0) {
      this._lyricPositions = [];
      return;
    }
    const lines = this.lyricsScrollWrap.children;
    if (!lines || lines.length === 0) return;
    if (this.lyricsViewport && this.lyricsViewport.offsetHeight > 0) {
      this._lyricsViewportHeight = this.lyricsViewport.offsetHeight;
    }
    const padY = Math.max(120, Math.round((this._lyricsViewportHeight || 420) * 0.44));
    this.lyricsScrollWrap.style.paddingTop = `${padY}px`;
    this.lyricsScrollWrap.style.paddingBottom = `${padY}px`;

    const positions = new Array(lines.length);
    for (let i = 0; i < lines.length; i++) {
      const el = lines[i];
      positions[i] = {
        top: el.offsetTop,
        height: el.offsetHeight || 48
      };
    }
    this._lyricPositions = positions;
  }

  _updateActiveLyricSweep(currentTime, activeIdx) {
    if (!this.lyricsScrollWrap || !this.parsedLyrics || activeIdx < 0 || activeIdx >= this.parsedLyrics.length) return;
    if (this.appEl && this.appEl.classList.contains('lyrics-underline-off')) return;
    const lines = this.lyricsScrollWrap.children;
    const activeEl = lines && lines[activeIdx];
    if (!activeEl) return;

    const curTime = Number(this.parsedLyrics[activeIdx].time) || 0;
    const nextItem = this.parsedLyrics[activeIdx + 1];
    const fallbackEnd = this.getTrackDuration(this.currentTrack) || (curTime + 5);
    const nextTime = nextItem && isFinite(nextItem.time) && nextItem.time > curTime ? nextItem.time : fallbackEnd;
    const lineDur = Math.max(0.6, nextTime - curTime);
    const sweep = Math.max(0.02, Math.min(1, ((Number(currentTime) || 0) - curTime) / lineDur));
    activeEl.style.setProperty('--lyric-sweep', sweep.toFixed(3));
  }

  syncLyrics(currentTime, force = false, smoothScroll = true) {
    if (!this.parsedLyrics || this.parsedLyrics.length === 0 || !this.lyricsScrollWrap) {
      if (this.lyricsInstrumentalCue) this.lyricsInstrumentalCue.style.display = 'none';
      return;
    }

    const newIndex = LyricsParser.getActiveIndex(this.parsedLyrics, currentTime);
    this._updateInstrumentalCue(currentTime, newIndex);
    if (!force && newIndex === this.activeLyricIndex && this.activeLyricIndex !== -1) {
      this._updateActiveLyricSweep(currentTime, newIndex);
      return;
    }

    const oldIndex = this.activeLyricIndex;
    this.activeLyricIndex = newIndex;
    const lines = this.lyricsScrollWrap.children;
    if (!lines || lines.length === 0) return;

    if (oldIndex >= 0 && oldIndex !== newIndex && lines[oldIndex]) {
      lines[oldIndex].style.removeProperty('--lyric-sweep');
    }

    const indicesToTouch = new Set();
    if (oldIndex >= 0) {
      indicesToTouch.add(oldIndex - 1);
      indicesToTouch.add(oldIndex);
      indicesToTouch.add(oldIndex + 1);
    }
    if (newIndex >= 0) {
      indicesToTouch.add(newIndex - 1);
      indicesToTouch.add(newIndex);
      indicesToTouch.add(newIndex + 1);
    } else {
      indicesToTouch.add(0);
      indicesToTouch.add(1);
    }

    indicesToTouch.forEach(idx => {
      if (idx >= 0 && idx < lines.length) {
        const el = lines[idx];
        let targetClass = 'lyric-line distant';
        if (newIndex === -1) {
          if (idx === 0) targetClass = 'lyric-line next near';
        } else {
          const diff = idx - newIndex;
          if (diff === 0) targetClass = 'lyric-line active';
          else if (diff === -1) targetClass = 'lyric-line prev near';
          else if (diff === 1) targetClass = 'lyric-line next near';
        }
        const preserveBrowse = el.classList.contains('is-browse-center') ? ' is-browse-center' : (el.classList.contains('is-browse-near') ? ' is-browse-near' : '');
        const fullClass = targetClass + preserveBrowse;
        if (el.className !== fullClass) {
          el.className = fullClass;
        }
      }
    });
    this._updateActiveLyricSweep(currentTime, newIndex);

    if (this.isRenderMode || this._manualScrollActive) {
      if (this._manualScrollActive) this._updateBrowseCenterHighlight();
      return;
    }

    if (this._scrollRafId) cancelAnimationFrame(this._scrollRafId);
    this._scrollRafId = requestAnimationFrame(() => {
      if (!this.lyricsViewport || this._manualScrollActive) return;
      if (!this._lyricPositions || this._lyricPositions.length !== lines.length) {
        this._measureLyricPositions();
      }
      const wrapHeight = this._lyricsViewportHeight || this.lyricsViewport.clientHeight || 420;
      const targetIdx = newIndex >= 0 ? newIndex : 0;
      const pos = this._lyricPositions && this._lyricPositions[targetIdx];
      if (!pos || (pos.top === 0 && targetIdx > 0)) {
        this._measureLyricPositions();
      }
      const resolvedPos = (this._lyricPositions && this._lyricPositions[targetIdx]) || {
        top: lines[targetIdx] ? lines[targetIdx].offsetTop : 0,
        height: lines[targetIdx] ? (lines[targetIdx].offsetHeight || 48) : 48
      };
      const maxScrollTop = Math.max(0, (this.lyricsViewport.scrollHeight || 0) - wrapHeight);
      const targetTop = Math.max(0, Math.min(maxScrollTop, resolvedPos.top - (wrapHeight / 2) + (resolvedPos.height / 2)));
      this._programmaticScrollUntil = performance.now() + (smoothScroll ? 1200 : 180);
      this.lyricsViewport.scrollTo({
        top: targetTop,
        behavior: (smoothScroll && !this.isPerfLite) ? 'smooth' : 'auto'
      });
    });
  }

  getTrackDuration(track) {
    if (!track) return 0;
    if (this.currentTrack && this.currentTrack.id === track.id && this.player && this.player.duration && isFinite(this.player.duration) && this.player.duration > 0) {
      return this.player.duration;
    }
    if (track.duration && isFinite(track.duration) && track.duration > 0 && track.duration !== 180) {
      return track.duration;
    }
    if (typeof track._cachedDuration === 'number' && track._cachedDuration > 0) {
      return track._cachedDuration;
    }
    if (track.lrc) {
      const est = LyricsParser.estimateDurationFromLrc(track.lrc);
      if (est > 0) {
        track._cachedDuration = est;
        return est;
      }
    }
    if (track.duration && isFinite(track.duration) && track.duration > 0) {
      return track.duration;
    }
    return 0;
  }

  _syncScrubberThumbPosition(ratio = null) {
    if (!this.scrubberThumb) return;
    const r = ratio !== null ? ratio : Math.max(0, Math.min(1, (this._lastTimelinePct >= 0 ? this._lastTimelinePct : 0)));
    this.scrubberThumb.style.left = `${(r * 100).toFixed(3)}%`;
    this.scrubberThumb.style.transform = 'translate3d(0, -50%, 0)';
  }

  updateTimeline(currentTime, duration) {
    if (!this.currentTimeLabel || !this.durationLabel || !this.scrubberFill) return;
    const formattedCurrent = LyricsParser.formatTime(currentTime, '0:00');
    if (this.currentTimeLabel.textContent !== formattedCurrent) {
      this.currentTimeLabel.textContent = formattedCurrent;
    }
    const formattedDuration = (duration && duration > 0) ? LyricsParser.formatTime(duration, '--:--') : '--:--';
    if (this.durationLabel.textContent !== formattedDuration) {
      this.durationLabel.textContent = formattedDuration;
    }
    if (duration > 0) {
      const ratio = Math.min(1, Math.max(0, currentTime / duration));
      if (Math.abs(ratio - this._lastTimelinePct) >= 0.0005 || ratio === 0 || ratio === 1) {
        this._lastTimelinePct = ratio;
        const scaleVal = `scaleX(${ratio.toFixed(4)})`;
        this.scrubberFill.style.transform = scaleVal;
        if (this.miniPlayerProgressFill) this.miniPlayerProgressFill.style.transform = scaleVal;
        this._syncScrubberThumbPosition(ratio);
      }
    } else if (this._lastTimelinePct !== 0) {
      this._lastTimelinePct = 0;
      this._lastBufferPct = 0;
      this.scrubberFill.style.transform = 'scaleX(0)';
      if (this.miniPlayerProgressFill) this.miniPlayerProgressFill.style.transform = 'scaleX(0)';
      this._syncScrubberThumbPosition(0);
      if (this.scrubberBuffered) this.scrubberBuffered.style.transform = 'scaleX(0)';
    }
  }

  // --------------------------------------------------------------------------
  // Catalog & Submissions Management
  // --------------------------------------------------------------------------
  _normalizeComparableUrl(url) {
    if (!url) return '';
    try {
      return decodeURIComponent(String(url)).trim();
    } catch (e) {
      return String(url).trim();
    }
  }

  _migrateTrackIdReferences(oldId, newId) {
    if (!oldId || !newId || oldId === newId) return false;
    let changed = false;

    // Favorites
    const favs = Storage.getFavorites();
    if (favs.includes(oldId)) {
      const nextFavs = Array.from(new Set(favs.map(id => (id === oldId ? newId : id))));
      Storage.setFavorites(nextFavs);
      this.favorites = nextFavs;
      changed = true;
    }

    // Recently Played
    const recent = Storage.getRecentlyPlayed();
    if (recent.includes(oldId)) {
      const nextRecent = Array.from(new Set(recent.map(id => (id === oldId ? newId : id))));
      Storage.setRecentlyPlayed(nextRecent);
      this.recentlyPlayed = nextRecent;
      changed = true;
    }

    // Playlists
    const playlists = Storage.getPlaylists();
    let playlistChanged = false;
    for (const pl of playlists) {
      if (Array.isArray(pl.trackIds) && pl.trackIds.includes(oldId)) {
        pl.trackIds = Array.from(new Set(pl.trackIds.map(id => (id === oldId ? newId : id))));
        playlistChanged = true;
      }
    }
    if (playlistChanged) {
      Storage.setPlaylists(playlists);
      this.playlists = playlists;
      changed = true;
    }

    // Last played & Active Queue
    if (Storage.getLastTrackId() === oldId) {
      Storage.setLastTrackId(newId);
    }
    if (Array.isArray(this.queue)) {
      this.queue = this.queue.map(q => (q && q.id === oldId ? { ...q, id: newId } : q));
    }

    return changed;
  }

  async reconcileLocalWithPublicCatalog() {
    if (!Array.isArray(this.publicTracks) || this.publicTracks.length === 0) return;
    if (!Array.isArray(this.tracks) || this.tracks.length === 0) {
      this.tracks = await Storage.getAllTracks();
    }

    let removedAny = false;
    let refsChanged = false;

    for (const localTrack of [...this.tracks]) {
      if (!localTrack || !localTrack.id) continue;
      // Offline cache copies reuse the same pub_* ID; keep those intact
      if (this.publicTracks.some(p => p.id === localTrack.id)) continue;

      const localUrlNorm = this._normalizeComparableUrl(localTrack.publicAudioUrl);
      const localTitleNorm = (localTrack.title || '').trim().toLowerCase();
      const localArtistNorm = (localTrack.artist || '').trim().toLowerCase();

      const matchingPub = this.publicTracks.find((pub) => {
        if (!pub || !pub.id || pub.id === localTrack.id) return false;
        if (pub.localSourceTrackId && pub.localSourceTrackId === localTrack.id) return true;
        if (localUrlNorm && pub.audioUrl && this._normalizeComparableUrl(pub.audioUrl) === localUrlNorm) return true;
        if (localTrack.submissionStatus === 'pending' || localTrack.submissionStatus === 'published') {
          const pubTitleNorm = (pub.title || '').trim().toLowerCase();
          const pubArtistNorm = (pub.artist || '').trim().toLowerCase();
          if (localTitleNorm && localArtistNorm && pubTitleNorm === localTitleNorm && pubArtistNorm === localArtistNorm) {
            return true;
          }
        }
        return false;
      });

      if (matchingPub) {
        if (this._migrateTrackIdReferences(localTrack.id, matchingPub.id)) {
          refsChanged = true;
        }
        if (this.currentTrack && this.currentTrack.id === localTrack.id) {
          this.currentTrack = { ...matchingPub };
        }
        await Storage.deleteTrack(localTrack.id);
        removedAny = true;
      }
    }

    if (removedAny) {
      this.tracks = await Storage.getAllTracks();
    }
    if (refsChanged && this.currentUser) {
      this.pushCloudSyncDebounced();
    }
  }

  getAllTracksMerged() {
    const pub = Array.isArray(this.publicTracks) ? this.publicTracks : [];
    const loc = Array.isArray(this.tracks) ? this.tracks : [];
    const seen = new Set();
    const merged = [];
    for (const t of pub) {
      if (t && t.id && !seen.has(t.id)) {
        seen.add(t.id);
        merged.push(t);
      }
    }
    for (const t of loc) {
      if (t && t.id && !seen.has(t.id)) {
        seen.add(t.id);
        merged.push(t);
      }
    }
    return merged;
  }

  rebuildCatalogIndex() {
    const allTracks = this.getAllTracksMerged();
    this.catalogIndex = CatalogSchema.buildCatalogIndex(
      allTracks,
      this.firestoreArtists || [],
      this.firestoreAlbums || []
    );
    return this.catalogIndex;
  }

  async loadPublicCatalog() {
    const remote = await this._fetchPublicCatalogBundle();
    if (remote.ok) {
      this.publicTracks = remote.publicTracks;
      this.firestoreArtists = remote.artists;
      this.firestoreAlbums = remote.albums;
      Storage.setCachedCatalog({
        publicTracks: this.publicTracks,
        artists: this.firestoreArtists,
        albums: this.firestoreAlbums
      });
      await this.reconcileLocalWithPublicCatalog();
      this.rebuildCatalogIndex();
    } else {
      this.publicTracks = [];
      this.firestoreArtists = [];
      this.firestoreAlbums = [];
      this.rebuildCatalogIndex();
    }
  }

  navigateToLibrarySection(tab = 'global', { artistId = null, albumId = null, skipUrlSync = false } = {}) {
    const hasDetail = Boolean((tab === 'artists' && artistId) || (tab === 'albums' && albumId));
    this.currentLibraryTab = tab;
    this.switchTab('library', { skipUrlSync: skipUrlSync || hasDetail });
    this.switchLibraryTab(tab, { skipUrlSync: skipUrlSync || hasDetail });
    if (tab === 'artists' && artistId) {
      this.openArtistDetail(artistId, { skipUrlSync });
    } else if (tab === 'albums' && albumId) {
      this.openAlbumDetail(albumId, { skipUrlSync });
    }
    if (this.tabViewLibrary) {
      this.tabViewLibrary.scrollTop = 0;
    }
  }

  _syncLibraryViewToolbar(tab, countText = '', showToolbar = true) {
    if (!this.libraryViewToolbar) return;
    if (!showToolbar || tab === 'playlists') {
      this.libraryViewToolbar.style.display = 'none';
      return;
    }
    this.libraryViewToolbar.style.display = 'flex';
    if (this.librarySectionCount) {
      this.librarySectionCount.textContent = countText;
    }
    const mode = this._getLibraryViewMode(tab);
    if (this.btnLibraryViewList) this.btnLibraryViewList.classList.toggle('active', mode === 'list');
    if (this.btnLibraryViewGrid) this.btnLibraryViewGrid.classList.toggle('active', mode === 'grid');
  }

  _buildLibraryTrackSkeletons(mode = 'list', count = 6) {
    if (mode === 'grid') {
      return Array.from({ length: count }, () => `
        <div class="music-card elm-skeleton-card" aria-hidden="true">
          <div class="card-art-wrap elm-skeleton-block"></div>
          <div class="card-meta" style="gap:0.45rem;">
            <div class="elm-skeleton-line" style="width:76%; height:14px;"></div>
            <div class="elm-skeleton-line" style="width:52%; height:11px;"></div>
          </div>
        </div>
      `).join('');
    }
    return Array.from({ length: count }, () => `
      <div class="library-skeleton-row elm-skeleton-card" aria-hidden="true">
        <div class="library-skeleton-thumb elm-skeleton-block"></div>
        <div class="library-skeleton-meta">
          <div class="elm-skeleton-line" style="width:58%; height:14px;"></div>
          <div class="elm-skeleton-line" style="width:36%; height:11px;"></div>
        </div>
      </div>
    `).join('');
  }

  _buildLibraryEntitySkeletons(mode = 'grid', isArtist = false, count = 6) {
    if (mode === 'list') {
      return Array.from({ length: count }, () => `
        <div class="library-skeleton-row elm-skeleton-card" aria-hidden="true">
          <div class="library-skeleton-thumb ${isArtist ? 'is-artist' : ''} elm-skeleton-block"></div>
          <div class="library-skeleton-meta">
            <div class="elm-skeleton-line" style="width:52%; height:14px;"></div>
            <div class="elm-skeleton-line" style="width:34%; height:11px;"></div>
          </div>
        </div>
      `).join('');
    }
    return Array.from({ length: count }, () => `
      <div class="catalog-entity-card elm-skeleton-card" aria-hidden="true">
        <div class="entity-card-art-wrap ${isArtist ? 'is-artist' : ''} elm-skeleton-block"></div>
        <div class="elm-skeleton-line" style="width:74%; height:14px;"></div>
        <div class="elm-skeleton-line" style="width:52%; height:11px;"></div>
      </div>
    `).join('');
  }

  switchLibraryTab(tab, { skipUrlSync = false } = {}) {
    this.currentLibraryTab = tab;
    this._isTrackFormOpen = false;
    if (this.trackListView) this.trackListView.style.display = 'block';
    if (this.trackFormView) this.trackFormView.style.display = 'none';
    if (this.btnShowUploadForm) this.btnShowUploadForm.style.display = 'inline-flex';

    if (this.tabGlobalCatalog) this.tabGlobalCatalog.classList.toggle('active', tab === 'global');
    if (this.tabArtists) this.tabArtists.classList.toggle('active', tab === 'artists');
    if (this.tabAlbums) this.tabAlbums.classList.toggle('active', tab === 'albums');
    if (this.tabPlaylists) this.tabPlaylists.classList.toggle('active', tab === 'playlists');
    if (this.tabOfflineLibrary) this.tabOfflineLibrary.classList.toggle('active', tab === 'offline');

    if (this.globalCatalogList) this.globalCatalogList.style.display = tab === 'global' ? 'flex' : 'none';
    if (this.artistsContainer) this.artistsContainer.style.display = tab === 'artists' ? 'flex' : 'none';
    if (this.singleArtistView) this.singleArtistView.style.display = 'none';
    if (this.albumsContainer) this.albumsContainer.style.display = tab === 'albums' ? 'flex' : 'none';
    if (this.singleAlbumView) this.singleAlbumView.style.display = 'none';
    if (this.playlistsContainer) this.playlistsContainer.style.display = tab === 'playlists' ? 'flex' : 'none';
    if (this.singlePlaylistView) this.singlePlaylistView.style.display = 'none';
    if (this.localTracksList) this.localTracksList.style.display = tab === 'offline' ? 'flex' : 'none';
    if (this.catalogSearchWrap) this.catalogSearchWrap.style.display = tab === 'playlists' ? 'none' : 'block';

    const query = this.inputCatalogSearch ? this.inputCatalogSearch.value.trim().toLowerCase() : '';
    if (tab === 'global') {
      this.renderPublicCatalog(query);
    } else if (tab === 'artists') {
      this.renderArtistsDirectory(query);
    } else if (tab === 'albums') {
      this.renderAlbumsDirectory(query);
    } else if (tab === 'playlists') {
      this._syncLibraryViewToolbar('playlists', '', false);
      this.renderPlaylists();
    } else {
      this.renderOfflineLibrary(query);
    }
    if (!skipUrlSync) {
      this._syncUrl(this._getRouteForLibraryTab(tab));
    }
  }

  playTrackList(tracks, shuffle = false) {
    if (!tracks || tracks.length === 0) return;
    const list = shuffle ? [...tracks].sort(() => Math.random() - 0.5) : [...tracks];
    this.queue = list.slice(1);
    this.loadTrack(list[0], true);
    this.renderQueueView();
  }

  renderArtistsDirectory(filterText = '') {
    if (!this.artistsGrid) return;
    const mode = this._getLibraryViewMode('artists');
    this.artistsGrid.className = mode === 'list' ? 'library-entity-list' : 'catalog-entity-grid';

    if (this._isCatalogLoading && this.publicTracks.length === 0) {
      this._syncLibraryViewToolbar('artists', 'Loading Zemariyan...', true);
      this.artistsGrid.innerHTML = this._buildLibraryEntitySkeletons(mode, true, 6);
      return;
    }

    const index = this.catalogIndex || this.rebuildCatalogIndex();
    let artists = index.artists || [];
    if (filterText) {
      const q = filterText.toLowerCase();
      artists = artists.filter(a =>
        (a.name && a.name.toLowerCase().includes(q)) ||
        (a.nameEn && a.nameEn.toLowerCase().includes(q))
      );
    }

    this._syncLibraryViewToolbar('artists', `${artists.length} ${artists.length === 1 ? 'Zemari' : 'Zemariyan'}`, true);
    this.artistsGrid.innerHTML = '';
    if (artists.length === 0) {
      this.artistsGrid.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:2.5rem; color:var(--color-text-dim); font-size:0.88rem;">No Zemariyan found.</div>`;
      return;
    }

    const frag = document.createDocumentFragment();
    for (const artist of artists) {
      const safeName = escapeHtml(artist.name);
      const safeCover = sanitizeUrl(artist.cover);
      const albLabel = artist.albumCount === 1 ? '1 collection' : `${artist.albumCount} collections`;
      const songLabel = artist.trackCount === 1 ? '1 Mezmur' : `${artist.trackCount} Mezmurs`;
      const genreBadge = artist.genres && artist.genres.length > 0
        ? `<span class="entity-card-badge">${escapeHtml(artist.genres[0])}</span>`
        : '';

      if (mode === 'list') {
        const row = document.createElement('div');
        row.className = 'theme-card-option library-entity-row';
        row.innerHTML = `
          <div class="library-entity-row-main">
            <img src="${safeCover}" alt="${safeName}" class="library-entity-row-thumb is-artist" loading="lazy" decoding="async" crossorigin="anonymous" onerror="this.src='brand/elm-default-cover.svg'">
            <div class="library-entity-row-info">
              <div class="library-entity-row-title" title="${safeName}">${safeName}</div>
              <div class="library-entity-row-sub">${albLabel} • ${songLabel}${artist.genres?.[0] ? ` • ${escapeHtml(artist.genres[0])}` : ''}</div>
            </div>
          </div>
          <div class="library-entity-row-actions">
            <button class="btn-pill btn-track-icon btn-edit-entity-row" type="button" title="Edit Zemari" aria-label="Edit ${safeName}">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
              </svg>
            </button>
          </div>
        `;
        row.querySelector('.btn-edit-entity-row')?.addEventListener('click', (e) => {
          e.stopPropagation();
          this.openEditEntityModal('artist', artist);
        });
        const delRowBtn = this._createEntityDeleteButton('artist', artist, true);
        if (delRowBtn) row.querySelector('.library-entity-row-actions')?.appendChild(delRowBtn);
        row.addEventListener('click', () => this.openArtistDetail(artist.id));
        frag.appendChild(row);
      } else {
        const card = document.createElement('div');
        card.className = 'catalog-entity-card';
        card.innerHTML = `
          <button class="entity-card-edit-btn" type="button" title="Edit Zemari" aria-label="Edit ${safeName}">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
            </svg>
          </button>
          <div class="entity-card-art-wrap is-artist">
            <img src="${safeCover}" alt="${safeName}" class="entity-card-art" loading="lazy" decoding="async" crossorigin="anonymous" onerror="this.src='brand/elm-default-cover.svg'">
          </div>
          <div class="entity-card-title" title="${safeName}">${safeName}</div>
          <div class="entity-card-sub">${albLabel} • ${songLabel}</div>
          ${genreBadge}
        `;
        card.querySelector('.entity-card-edit-btn')?.addEventListener('click', (e) => {
          e.stopPropagation();
          this.openEditEntityModal('artist', artist);
        });
        const delCardBtn = this._createEntityDeleteButton('artist', artist, false);
        if (delCardBtn) card.prepend(delCardBtn);
        card.addEventListener('click', () => this.openArtistDetail(artist.id));
        frag.appendChild(card);
      }
    }
    this.artistsGrid.appendChild(frag);
  }

  openArtistDetail(artistId, { skipUrlSync = false } = {}) {
    const index = this.catalogIndex || this.rebuildCatalogIndex();
    let artist = index.getArtist(artistId);
    if (!artist && artistId) {
      const target = String(artistId).trim().toLowerCase();
      artist = (index.artists || []).find((a) =>
        a.id === artistId ||
        (a.name && (a.name.trim().toLowerCase() === target || makeArtistId(a.name) === artistId)) ||
        (a.nameEn && (a.nameEn.trim().toLowerCase() === target || makeArtistId(a.nameEn) === artistId))
      ) || null;
    }
    if (!artist || !this.singleArtistView) return false;

    this._activeArtistEntity = artist;
    if (this.btnDeleteArtist) {
      this.btnDeleteArtist.style.display = this.isAdmin ? 'inline-flex' : 'none';
    }
    this._syncLibraryViewToolbar('artists', '', false);
    if (this.artistsContainer) this.artistsContainer.style.display = 'none';
    if (this.catalogSearchWrap) this.catalogSearchWrap.style.display = 'none';
    this.singleArtistView.style.display = 'flex';
    if (this.tabViewLibrary) this.tabViewLibrary.scrollTop = 0;

    if (this.artistBannerArt) this.artistBannerArt.src = sanitizeUrl(artist.cover);
    if (this.artistBannerTitle) this.artistBannerTitle.textContent = artist.name;
    if (this.artistBannerSubtitle) {
      const subParts = [];
      if (artist.nameEn && artist.nameEn !== artist.name) subParts.push(artist.nameEn);
      if (artist.bio) subParts.push(artist.bio);
      if (subParts.length === 0) subParts.push(artist.genres?.join(' • ') || 'Mezmur Zemari / Choir');
      this.artistBannerSubtitle.textContent = subParts.join(' • ');
    }
    if (this.artistBannerMeta) {
      this.artistBannerMeta.textContent = `${artist.albumCount} collections • ${artist.trackCount} ${artist.trackCount === 1 ? 'Mezmur' : 'Mezmurs'}`;
    }

    this._activeDetailTracks = artist.tracks || [];

    if (this.artistAlbumsGrid && this.artistAlbumsSection) {
      const nonSingleAlbums = (artist.albums || []).filter(a => !a.isSingle);
      if (nonSingleAlbums.length === 0) {
        this.artistAlbumsSection.style.display = 'none';
      } else {
        this.artistAlbumsSection.style.display = 'flex';
        this.artistAlbumsGrid.innerHTML = '';
        for (const alb of nonSingleAlbums) {
          const card = document.createElement('div');
          card.className = 'catalog-entity-card';
          card.innerHTML = `
            <div class="entity-card-art-wrap">
              <img src="${sanitizeUrl(alb.cover)}" alt="${escapeHtml(alb.title)}" class="entity-card-art" loading="lazy" crossorigin="anonymous" onerror="this.src='brand/elm-default-cover.svg'">
            </div>
            <div class="entity-card-title">${escapeHtml(alb.title)}</div>
            <div class="entity-card-sub">${escapeHtml(alb.year || 'Collection')} • ${alb.trackCount} ${alb.trackCount === 1 ? 'Mezmur' : 'Mezmurs'}</div>
          `;
          card.addEventListener('click', () => {
            this.switchLibraryTab('albums');
            this.openAlbumDetail(alb.id);
          });
          this.artistAlbumsGrid.appendChild(card);
        }
      }
    }

    if (this.artistTracksList) {
      this._renderEntityTrackList(this.artistTracksList, artist.tracks || []);
    }
    if (!skipUrlSync) {
      this._syncUrl({ name: 'zemari-detail', entityId: artist.id }, { titleLabel: artist.name });
    }
    return true;
  }

  renderAlbumsDirectory(filterText = '') {
    if (!this.albumsGrid) return;
    const mode = this._getLibraryViewMode('albums');
    this.albumsGrid.className = mode === 'list' ? 'library-entity-list' : 'catalog-entity-grid';

    if (this._isCatalogLoading && this.publicTracks.length === 0) {
      this._syncLibraryViewToolbar('albums', 'Loading collections...', true);
      this.albumsGrid.innerHTML = this._buildLibraryEntitySkeletons(mode, false, 6);
      return;
    }

    const index = this.catalogIndex || this.rebuildCatalogIndex();
    let albums = index.albums || [];
    if (filterText) {
      const q = filterText.toLowerCase();
      albums = albums.filter(a =>
        (a.title && a.title.toLowerCase().includes(q)) ||
        (a.artistName && a.artistName.toLowerCase().includes(q)) ||
        (a.genre && a.genre.toLowerCase().includes(q))
      );
    }

    this._syncLibraryViewToolbar('albums', `${albums.length} ${albums.length === 1 ? 'Collection' : 'Collections'}`, true);
    this.albumsGrid.innerHTML = '';
    if (albums.length === 0) {
      this.albumsGrid.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:2.5rem; color:var(--color-text-dim); font-size:0.88rem;">No collections found.</div>`;
      return;
    }

    const frag = document.createDocumentFragment();
    for (const alb of albums) {
      const safeTitle = escapeHtml(alb.title);
      const safeArtist = escapeHtml(alb.artistName);
      const safeCover = sanitizeUrl(alb.cover);
      const yearStr = alb.year ? ` • ${escapeHtml(alb.year)}` : '';
      const countLabel = alb.trackCount === 1 ? '1 Mezmur' : `${alb.trackCount} Mezmurs`;

      if (mode === 'list') {
        const row = document.createElement('div');
        row.className = 'theme-card-option library-entity-row';
        row.innerHTML = `
          <div class="library-entity-row-main">
            <img src="${safeCover}" alt="${safeTitle}" class="library-entity-row-thumb" loading="lazy" decoding="async" crossorigin="anonymous" onerror="this.src='brand/elm-default-cover.svg'">
            <div class="library-entity-row-info">
              <div class="library-entity-row-title" title="${safeTitle}">${safeTitle}</div>
              <div class="library-entity-row-sub" title="${safeArtist}">${safeArtist}${yearStr} • ${alb.isSingle ? 'Singles' : countLabel}</div>
            </div>
          </div>
          <div class="library-entity-row-actions">
            <button class="btn-pill btn-track-icon btn-edit-entity-row" type="button" title="Edit Collection" aria-label="Edit ${safeTitle}">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
              </svg>
            </button>
          </div>
        `;
        row.querySelector('.btn-edit-entity-row')?.addEventListener('click', (e) => {
          e.stopPropagation();
          this.openEditEntityModal('album', alb);
        });
        const delRowBtn = this._createEntityDeleteButton('album', alb, true);
        if (delRowBtn) row.querySelector('.library-entity-row-actions')?.appendChild(delRowBtn);
        row.addEventListener('click', () => this.openAlbumDetail(alb.id));
        frag.appendChild(row);
      } else {
        const card = document.createElement('div');
        card.className = 'catalog-entity-card';
        card.innerHTML = `
          <button class="entity-card-edit-btn" type="button" title="Edit Collection" aria-label="Edit ${safeTitle}">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
            </svg>
          </button>
          <div class="entity-card-art-wrap">
            <img src="${safeCover}" alt="${safeTitle}" class="entity-card-art" loading="lazy" decoding="async" crossorigin="anonymous" onerror="this.src='brand/elm-default-cover.svg'">
          </div>
          <div class="entity-card-title" title="${safeTitle}">${safeTitle}</div>
          <div class="entity-card-sub" title="${safeArtist}">${safeArtist}${yearStr}</div>
          <span class="entity-card-badge">${alb.isSingle ? 'Singles' : countLabel}</span>
        `;
        card.querySelector('.entity-card-edit-btn')?.addEventListener('click', (e) => {
          e.stopPropagation();
          this.openEditEntityModal('album', alb);
        });
        const delCardBtn = this._createEntityDeleteButton('album', alb, false);
        if (delCardBtn) card.prepend(delCardBtn);
        card.addEventListener('click', () => this.openAlbumDetail(alb.id));
        frag.appendChild(card);
      }
    }
    this.albumsGrid.appendChild(frag);
  }

  openAlbumDetail(albumId, { skipUrlSync = false } = {}) {
    const index = this.catalogIndex || this.rebuildCatalogIndex();
    let album = index.getAlbum(albumId);
    if (!album && albumId) {
      const target = String(albumId).trim().toLowerCase();
      album = (index.albums || []).find((alb) =>
        alb.id === albumId ||
        (alb.title && alb.title.trim().toLowerCase() === target)
      ) || null;
    }
    if (!album || !this.singleAlbumView) return false;

    this._activeAlbumEntity = album;
    if (this.btnDeleteAlbum) {
      this.btnDeleteAlbum.style.display = this.isAdmin ? 'inline-flex' : 'none';
    }
    this._syncLibraryViewToolbar('albums', '', false);
    if (this.albumsContainer) this.albumsContainer.style.display = 'none';
    if (this.catalogSearchWrap) this.catalogSearchWrap.style.display = 'none';
    this.singleAlbumView.style.display = 'flex';
    if (this.tabViewLibrary) this.tabViewLibrary.scrollTop = 0;

    this._activeAlbumArtistId = album.artistId;
    this._activeDetailTracks = album.tracks || [];

    if (this.albumBannerArt) this.albumBannerArt.src = sanitizeUrl(album.cover);
    if (this.albumBannerType) this.albumBannerType.textContent = album.isSingle ? 'SINGLES COLLECTION' : 'COLLECTION';
    if (this.albumBannerTitle) this.albumBannerTitle.textContent = album.title;
    if (this.albumBannerArtist) this.albumBannerArtist.textContent = album.artistName;
    if (this.albumBannerMeta) {
      const parts = [];
      if (album.year) parts.push(album.year);
      if (album.genre) parts.push(album.genre);
      parts.push(`${album.trackCount} ${album.trackCount === 1 ? 'Mezmur' : 'Mezmurs'}`);
      this.albumBannerMeta.textContent = parts.join(' • ');
    }

    if (this.albumTracksList) {
      this._renderEntityTrackList(this.albumTracksList, album.tracks || [], true);
    }
    if (!skipUrlSync) {
      this._syncUrl({ name: 'collection-detail', entityId: album.id }, { titleLabel: album.title });
    }
    return true;
  }

  _createEntityDeleteButton(kind, entity, isList) {
    if (!this.isAdmin || !entity) return null;
    const btn = document.createElement('button');
    const label = kind === 'artist' ? 'Delete Zemari' : 'Delete Collection';
    const name = kind === 'artist' ? (entity.name || 'Zemari') : (entity.title || 'Collection');
    btn.className = isList
      ? 'btn-pill btn-track-icon btn-danger-pill btn-delete-entity-row'
      : 'entity-card-delete-btn';
    btn.type = 'button';
    btn.title = label;
    btn.setAttribute('aria-label', `${label}: ${name}`);
    btn.innerHTML = `
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
        <polyline points="3 6 5 6 21 6" />
        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      </svg>
    `;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.handleDeleteEntity(kind, entity);
    });
    return btn;
  }

  openEditEntityModal(kind, entity) {
    if (!this.editEntityModal || !entity) return;
    this._editingEntityKind = kind;
    this._editingEntityTarget = entity;
    if (this.btnDeleteEntity) {
      this.btnDeleteEntity.style.display = this.isAdmin ? 'inline-flex' : 'none';
    }
    if (this.btnDeleteEntityLabel) {
      this.btnDeleteEntityLabel.textContent = kind === 'artist' ? 'Delete Zemari' : 'Delete Collection';
    }
    this._editEntityCoverFile = null;
    this._editEntityCoverUrl = entity.cover || 'brand/elm-default-cover.svg';

    if (this.editEntityError) {
      this.editEntityError.style.display = 'none';
      this.editEntityError.textContent = '';
    }
    if (this.inputEntityCoverFile) this.inputEntityCoverFile.value = '';
    if (this.editEntityCoverImg) this.editEntityCoverImg.src = sanitizeUrl(this._editEntityCoverUrl);
    if (this.inputEntityCoverUrl) {
      const isHttp = /^https?:\/\//i.test(entity.cover || '');
      this.inputEntityCoverUrl.value = isHttp ? entity.cover : '';
    }

    const hasCloudTracks = (entity.tracks || []).some(t => this.publicTracks.some(p => p.id === t.id));
    const needsAdminReview = !this.isAdmin && hasCloudTracks;
    this._editEntityBtnLabel = needsAdminReview
      ? (this.currentUser ? 'Submit for Admin Review' : 'Save Locally')
      : 'Save Changes';
    if (this.btnSaveEntityEdit) {
      this.btnSaveEntityEdit.textContent = this._editEntityBtnLabel;
    }

    if (kind === 'artist') {
      if (this.editEntityModalTitle) this.editEntityModalTitle.textContent = 'Edit Zemari / Choir';
      if (this.editEntityModalSub) {
        this.editEntityModalSub.textContent = needsAdminReview
          ? (this.currentUser
            ? 'Suggested Zemari changes are sent to Admin Review before publishing globally'
            : 'Sign in with Google to submit edits to Admin Review (saves locally only while signed out)')
          : 'Updates Zemari profile & all linked Mezmurs';
      }
      if (this.editEntityCoverLabel) this.editEntityCoverLabel.innerHTML = 'Zemari Photo / Artwork <span class="optional-badge">(Optional)</span>';
      if (this.editEntityNameLabel) this.editEntityNameLabel.innerHTML = 'Zemari / Choir Name <span class="required-badge">* Required</span>';
      if (this.inputEntityName) {
        this.inputEntityName.value = entity.name || '';
        this.inputEntityName.placeholder = 'e.g. ዘማሪ ይልማ ኃይሉ';
      }
      if (this.editEntityArtistFields) this.editEntityArtistFields.style.display = 'flex';
      if (this.editEntityAlbumFields) this.editEntityAlbumFields.style.display = 'none';
      if (this.inputEntityNameEn) this.inputEntityNameEn.value = entity.nameEn || '';
      if (this.inputEntityBio) this.inputEntityBio.value = entity.bio || '';
    } else {
      if (this.editEntityModalTitle) this.editEntityModalTitle.textContent = 'Edit Collection';
      if (this.editEntityModalSub) {
        this.editEntityModalSub.textContent = needsAdminReview
          ? (this.currentUser
            ? 'Suggested collection changes are sent to Admin Review before publishing globally'
            : 'Sign in with Google to submit edits to Admin Review (saves locally only while signed out)')
          : 'Rename collection or update Zemari, year & artwork';
      }
      if (this.editEntityCoverLabel) this.editEntityCoverLabel.innerHTML = 'Collection Cover Artwork <span class="optional-badge">(Optional)</span>';
      if (this.editEntityNameLabel) this.editEntityNameLabel.innerHTML = 'Collection Title <span class="required-badge">* Required</span>';
      if (this.inputEntityName) {
        this.inputEntityName.value = entity.title || '';
        this.inputEntityName.placeholder = 'e.g. ምስጋና / Misgana Vol. 1';
      }
      if (this.editEntityArtistFields) this.editEntityArtistFields.style.display = 'none';
      if (this.editEntityAlbumFields) this.editEntityAlbumFields.style.display = 'flex';

      // Populate parent artist dropdown
      const index = this.catalogIndex || this.rebuildCatalogIndex();
      if (this.selectEntityParentArtist) {
        this.selectEntityParentArtist.innerHTML = '';
        let matched = false;
        for (const art of (index.artists || [])) {
          if (!art.id || art.id === 'art_unknown') continue;
          const opt = document.createElement('option');
          opt.value = art.id;
          opt.textContent = `${art.name}${art.nameEn && art.nameEn !== art.name ? ` (${art.nameEn})` : ''}`;
          if (entity.artistId && art.id === entity.artistId) {
            opt.selected = true;
            matched = true;
          }
          this.selectEntityParentArtist.appendChild(opt);
        }
        const newOpt = document.createElement('option');
        newOpt.value = '__new__';
        newOpt.textContent = '+ Add New Zemari / Choir...';
        this.selectEntityParentArtist.appendChild(newOpt);
        if (!matched && entity.artistName) {
          newOpt.selected = true;
          if (this.editEntityNewArtistWrap) this.editEntityNewArtistWrap.style.display = 'grid';
          if (this.inputEntityNewArtist) this.inputEntityNewArtist.value = entity.artistName;
          if (this.inputEntityNewArtistEn) this.inputEntityNewArtistEn.value = '';
        } else {
          if (this.editEntityNewArtistWrap) this.editEntityNewArtistWrap.style.display = 'none';
          if (this.inputEntityNewArtist) this.inputEntityNewArtist.value = '';
          if (this.inputEntityNewArtistEn) this.inputEntityNewArtistEn.value = '';
        }
      }
      if (this.inputEntityYear) this.inputEntityYear.value = entity.year || '';
    }

    this.editEntityModal.classList.add('active');
    CustomDropdown.syncAll();
  }

  async handleSaveEntityEdit(e) {
    if (e) e.preventDefault();
    const kind = this._editingEntityKind;
    const entity = this._editingEntityTarget;
    if (!kind || !entity) return;

    const showErr = (msg) => {
      if (this.editEntityError) {
        this.editEntityError.textContent = msg;
        this.editEntityError.style.display = 'block';
      }
    };

    const primaryName = this.inputEntityName ? this.inputEntityName.value.trim() : '';
    if (!primaryName) {
      showErr(kind === 'artist' ? 'Please enter the Zemari / Choir name.' : 'Please enter the Collection title.');
      return;
    }

    if (this.btnSaveEntityEdit) {
      this.btnSaveEntityEdit.disabled = true;
      this.btnSaveEntityEdit.textContent = 'Saving...';
    }

    try {
      const hasCloudTracks = (entity.tracks || []).some(t => this.publicTracks.some(p => p.id === t.id));
      const needsCloudCoverUpload = Boolean(this._editEntityCoverFile && this.currentUser && (this.isAdmin || hasCloudTracks));

      let resolvedCover = (this.inputEntityCoverUrl && this.inputEntityCoverUrl.value.trim())
        || this._editEntityCoverUrl
        || entity.cover
        || 'brand/elm-default-cover.svg';

      if (this._editEntityCoverFile && this.currentUser) {
        try {
          const compCover = await compressCoverImage(this._editEntityCoverFile, {
            fileName: this._editEntityCoverFile.name || 'entity-cover.jpg',
            maxSize: 800,
            quality: 0.82
          });
          resolvedCover = await FirebaseService.uploadMediaToR2(compCover.blob, {
            kind: 'cover',
            fileName: compCover.fileName,
            scope: this.isAdmin ? 'live' : 'pending'
          });
        } catch (err) {
          if (needsCloudCoverUpload) {
            throw new Error(`Could not upload artwork to Cloudflare R2: ${err?.message || 'Upload unavailable on this host'}`);
          }
          console.warn('Entity cover R2 upload warning, continuing with local cover:', err);
        }
      }

      const toFirestoreCover = (val, fallback) => {
        if (typeof val === 'string' && !/^(data|blob):/i.test(val) && val.length <= 1000) {
          return val;
        }
        return (typeof fallback === 'string' && !/^(data|blob):/i.test(fallback) && fallback.length <= 1000)
          ? fallback
          : 'brand/elm-default-cover.svg';
      };

      if (kind === 'artist') {
        const nameEn = (this.inputEntityNameEn ? this.inputEntityNameEn.value.trim() : '') || primaryName;
        const bio = this.inputEntityBio ? this.inputEntityBio.value.trim() : '';
        const newArtistId = makeArtistId(primaryName, nameEn);
        const oldCover = entity.cover || 'brand/elm-default-cover.svg';

        const submittedForReview = !this.isAdmin && hasCloudTracks && !!this.currentUser;

        // Update local IndexedDB tracks matching old artist when not pending cloud moderation
        if (!submittedForReview) {
          let localChanged = false;
          for (const tr of this.tracks) {
            const derivedId = tr.artistId || makeArtistId(tr.artist || '', tr.artistEn || '');
            if (derivedId === entity.id || (tr.artist || '').trim() === (entity.name || '').trim()) {
              tr.artist = primaryName;
              tr.artistEn = nameEn;
              tr.artistId = newArtistId;
              tr.artistBio = bio;
              tr.artistCover = resolvedCover;
              tr.albumId = makeAlbumId(newArtistId, tr.album || 'Single');
              if (resolvedCover && (!tr.cover || tr.cover === 'brand/elm-default-cover.svg' || tr.cover === oldCover)) {
                tr.cover = resolvedCover;
                tr.discCenter = resolvedCover;
              }
              await Storage.saveTrack(tr);
              localChanged = true;
            }
          }
          if (localChanged) this.tracks = await Storage.getAllTracks();
        }

        if (this.isAdmin && hasCloudTracks) {
          await FirebaseService.updateArtistCatalog(entity, {
            name: primaryName,
            nameEn,
            bio,
            cover: resolvedCover,
            genres: entity.genres || []
          });
          await this.loadPublicCatalog();
        } else if (submittedForReview) {
          const cloudCover = toFirestoreCover(resolvedCover, entity.cover);
          const safeOriginalCover = toFirestoreCover(entity.cover, 'brand/elm-default-cover.svg');
          await FirebaseService.submitForReview({
            type: 'artist_edit',
            targetArtistId: entity.id,
            originalTitle: entity.name,
            originalArtist: entity.name,
            originalCover: safeOriginalCover,
            title: primaryName,
            titleEn: nameEn,
            artist: primaryName,
            artistEn: nameEn,
            artistId: newArtistId,
            bio,
            genres: entity.genres || [],
            cover: cloudCover
          });
        } else {
          // Local / optimistic state update
          this.firestoreArtists = (this.firestoreArtists || []).filter(a => a.id !== entity.id);
          this.firestoreArtists.push({ id: newArtistId, name: primaryName, nameEn, bio, cover: resolvedCover, genres: entity.genres || [] });
          this.publicTracks.forEach((tr) => {
            const derivedId = tr.artistId || makeArtistId(tr.artist || '', tr.artistEn || '');
            if (derivedId === entity.id || (tr.artist || '').trim() === (entity.name || '').trim()) {
              tr.artist = primaryName;
              tr.artistEn = nameEn;
              tr.artistId = newArtistId;
              tr.artistBio = bio;
              tr.artistCover = resolvedCover;
              tr.albumId = makeAlbumId(newArtistId, tr.album || 'Single');
              if (resolvedCover && (!tr.cover || tr.cover === 'brand/elm-default-cover.svg' || tr.cover === oldCover)) {
                tr.cover = resolvedCover;
              }
            }
          });
          this.rebuildCatalogIndex();
        }

        if (!submittedForReview && this.currentTrack) {
          const curArtistId = this.currentTrack.artistId || makeArtistId(this.currentTrack.artist || '', this.currentTrack.artistEn || '');
          if (curArtistId === entity.id || (this.currentTrack.artist || '').trim() === (entity.name || '').trim()) {
            this.currentTrack.artist = primaryName;
            this.currentTrack.artistEn = nameEn;
            this.currentTrack.artistId = newArtistId;
            if (this.artistAmharic) this.artistAmharic.textContent = primaryName;
            if (this.playerMiniArtist) this.playerMiniArtist.textContent = primaryName;
          }
        }

        if (this.editEntityModal) this.editEntityModal.classList.remove('active');
        this.renderArtistsDirectory();
        this.renderAlbumsDirectory();
        if (this.singleArtistView && this.singleArtistView.style.display !== 'none') {
          this.openArtistDetail(submittedForReview ? entity.id : newArtistId);
        }
        this.renderHomePage();
        this.populateTracksModal();

        if (this.isAdmin) {
          this.showToast(`Updated Zemari "${primaryName}" & synced archive!`, 3200);
        } else if (submittedForReview) {
          this.checkPendingSubmissionsCount();
          this.showToast(`Submitted edits for "${primaryName}" to Admin Review for global approval!`, 3800);
        } else {
          this.showToast(hasCloudTracks ? 'Updated locally. Sign in to submit archive edits.' : `Updated Zemari "${primaryName}"!`, 3200);
        }
      } else {
        // Collection / Album Edit
        const index = this.catalogIndex || this.rebuildCatalogIndex();
        const selArtistVal = this.selectEntityParentArtist ? this.selectEntityParentArtist.value : entity.artistId;
        let targetArtistName = entity.artistName || 'Unknown Zemari';
        let targetArtistEn = targetArtistName;
        let targetArtistId = entity.artistId || '';

        if (selArtistVal === '__new__') {
          const typedArtist = this.inputEntityNewArtist ? this.inputEntityNewArtist.value.trim() : '';
          if (!typedArtist) {
            showErr('Please enter the new Zemari / Choir name.');
            return;
          }
          targetArtistName = typedArtist;
          targetArtistEn = (this.inputEntityNewArtistEn ? this.inputEntityNewArtistEn.value.trim() : '') || typedArtist;
          targetArtistId = makeArtistId(targetArtistName, targetArtistEn);
        } else if (selArtistVal) {
          const artObj = index.getArtist(selArtistVal);
          if (artObj) {
            targetArtistName = artObj.name;
            targetArtistEn = artObj.nameEn || artObj.name;
            targetArtistId = artObj.id;
          }
        }

        const year = this.inputEntityYear ? this.inputEntityYear.value.trim() : '';
        const genre = entity.genre || '';
        const newAlbumId = makeAlbumId(targetArtistId, primaryName);
        const oldCover = entity.cover || 'brand/elm-default-cover.svg';

        const submittedForReview = !this.isAdmin && hasCloudTracks && !!this.currentUser;

        if (!submittedForReview) {
          let localChanged = false;
          for (const tr of this.tracks) {
            const trArtistId = tr.artistId || makeArtistId(tr.artist || '', tr.artistEn || '');
            const trAlbumId = tr.albumId || makeAlbumId(trArtistId, tr.album || 'Single');
            if (trAlbumId === entity.id) {
              tr.album = primaryName;
              tr.albumId = newAlbumId;
              tr.artist = targetArtistName;
              tr.artistEn = targetArtistEn;
              tr.artistId = targetArtistId;
              if (year) tr.year = year;
              if (genre) {
                tr.genre = genre;
                tr.hymnCategory = genre;
              }
              if (!isSingleAlbumName(primaryName) && resolvedCover && isCustomCover(oldCover) && tr.cover === oldCover && oldCover !== (tr.artistCover || '')) {
                tr.cover = resolvedCover;
                tr.discCenter = resolvedCover;
              }
              await Storage.saveTrack(tr);
              localChanged = true;
            }
          }
          if (localChanged) this.tracks = await Storage.getAllTracks();
        }

        if (this.isAdmin && hasCloudTracks) {
          await FirebaseService.updateAlbumCatalog(entity, {
            title: primaryName,
            artistId: targetArtistId,
            artistName: targetArtistName,
            artistEn: targetArtistEn,
            year,
            genre,
            cover: resolvedCover
          });
          await this.loadPublicCatalog();
        } else if (submittedForReview) {
          const cloudCover = toFirestoreCover(resolvedCover, entity.cover);
          const safeOriginalCover = toFirestoreCover(entity.cover, 'brand/elm-default-cover.svg');
          await FirebaseService.submitForReview({
            type: 'album_edit',
            targetAlbumId: entity.id,
            originalTitle: entity.title,
            originalArtistId: entity.artistId,
            originalArtist: entity.artistName,
            originalCover: safeOriginalCover,
            title: primaryName,
            titleEn: primaryName,
            artist: targetArtistName,
            artistEn: targetArtistEn,
            artistId: targetArtistId,
            album: primaryName,
            albumId: newAlbumId,
            year,
            genre,
            hymnCategory: genre,
            cover: cloudCover
          });
        } else {
          this.firestoreAlbums = (this.firestoreAlbums || []).filter(a => a.id !== entity.id);
          if (!isSingleAlbumName(primaryName)) {
            this.firestoreAlbums.push({
              id: newAlbumId,
              title: primaryName,
              artistId: targetArtistId,
              artistName: targetArtistName,
              year,
              genre,
              cover: resolvedCover,
              isSingle: false
            });
          }
          this.publicTracks.forEach((tr) => {
            const trArtistId = tr.artistId || makeArtistId(tr.artist || '', tr.artistEn || '');
            const trAlbumId = tr.albumId || makeAlbumId(trArtistId, tr.album || 'Single');
            if (trAlbumId === entity.id) {
              tr.album = primaryName;
              tr.albumId = newAlbumId;
              tr.artist = targetArtistName;
              tr.artistEn = targetArtistEn;
              tr.artistId = targetArtistId;
              if (year) tr.year = year;
              if (genre) {
                tr.genre = genre;
                tr.hymnCategory = genre;
              }
              if (!isSingleAlbumName(primaryName) && resolvedCover && isCustomCover(oldCover) && tr.cover === oldCover && oldCover !== (tr.artistCover || '')) {
                tr.cover = resolvedCover;
              }
            }
          });
          this.rebuildCatalogIndex();
        }

        if (this.editEntityModal) this.editEntityModal.classList.remove('active');
        this.renderArtistsDirectory();
        this.renderAlbumsDirectory();
        if (this.singleAlbumView && this.singleAlbumView.style.display !== 'none') {
          this.openAlbumDetail(submittedForReview ? entity.id : newAlbumId);
        }
        this.renderHomePage();
        this.populateTracksModal();

        if (this.isAdmin) {
          this.showToast(`Updated Collection "${primaryName}" & synced archive!`, 3200);
        } else if (submittedForReview) {
          this.checkPendingSubmissionsCount();
          this.showToast(`Submitted edits for "${primaryName}" to Admin Review for global approval!`, 3800);
        } else {
          this.showToast(hasCloudTracks ? 'Updated locally. Sign in to submit archive edits.' : `Updated Collection "${primaryName}"!`, 3200);
        }
      }
    } catch (err) {
      console.error('Entity edit error:', err);
      showErr(err.message || 'Could not save changes.');
    } finally {
      if (this.btnSaveEntityEdit) {
        this.btnSaveEntityEdit.disabled = false;
        this.btnSaveEntityEdit.textContent = this._editEntityBtnLabel || 'Save Changes';
      }
    }
  }

  async handleDeleteEntity(kind, entity, { fromModal = false } = {}) {
    if (!this.isAdmin || !entity || !kind) return;

    const tracks = entity.tracks || [];
    const entityLabel = kind === 'artist' ? 'Zemari' : 'Collection';
    const entityName = kind === 'artist' ? (entity.name || 'this Zemari') : (entity.title || 'this Collection');
    const trackCount = tracks.length;
    const trackWord = trackCount === 1 ? 'Mezmur' : 'Mezmurs';

    let message = '';
    if (kind === 'artist') {
      const albCount = typeof entity.albumCount === 'number'
        ? entity.albumCount
        : (entity.albums || []).filter((a) => !a.isSingle).length;
      const albWord = albCount === 1 ? 'collection' : 'collections';
      message = `Permanently delete Zemari "${entityName}" along with ${albCount} ${albWord} and ${trackCount} ${trackWord} from the Global Cloud Catalog, R2 storage, and local cache? This cannot be undone.`;
    } else {
      message = trackCount > 0
        ? `Permanently delete collection "${entityName}" and all ${trackCount} ${trackWord} in it from the Global Cloud Catalog, R2 storage, and local cache? This cannot be undone.`
        : `Permanently delete collection "${entityName}" from the Global Cloud Catalog? This cannot be undone.`;
    }

    const confirmed = await AppDialog.confirm({
      title: `Delete ${entityLabel} From Catalog`,
      message,
      confirmText: 'Delete Permanently',
      danger: true
    });
    if (!confirmed) return;

    const triggerBtn = fromModal
      ? this.btnDeleteEntity
      : (kind === 'artist' ? this.btnDeleteArtist : this.btnDeleteAlbum);
    const prevBtnHtml = triggerBtn ? triggerBtn.innerHTML : '';
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = 'Deleting...';
    }
    if (this.editEntityError) {
      this.editEntityError.style.display = 'none';
      this.editEntityError.textContent = '';
    }

    try {
      if (kind === 'artist') {
        await FirebaseService.deleteArtistCatalog(entity);
      } else {
        await FirebaseService.deleteAlbumCatalog(entity);
      }

      const deletedTrackIds = new Set(tracks.map((t) => t.id));
      let localChanged = false;
      for (const tr of [...this.tracks]) {
        const trArtistId = tr.artistId || makeArtistId(tr.artist || '', tr.artistEn || '');
        const trAlbumId = tr.albumId || makeAlbumId(trArtistId, tr.album || 'Single');
        const matchesLocal = kind === 'artist'
          ? (trArtistId === entity.id || (entity.name && (tr.artist || '').trim() === entity.name.trim()))
          : (trAlbumId === entity.id);
        if (matchesLocal || deletedTrackIds.has(tr.id)) {
          deletedTrackIds.add(tr.id);
          await Storage.deleteTrack(tr.id);
          localChanged = true;
        }
      }
      if (localChanged) {
        this.tracks = await Storage.getAllTracks();
      }

      if (this.editEntityModal && fromModal) {
        this.editEntityModal.classList.remove('active');
      }

      await this.loadPublicCatalog();

      if (this.currentTrack && deletedTrackIds.has(this.currentTrack.id)) {
        const allAvailable = [...this.publicTracks, ...this.tracks];
        if (allAvailable.length > 0) {
          await this.loadTrack(allAvailable[0], false);
        } else {
          this.renderEmptyLibraryState();
        }
      }

      if (kind === 'artist' && this._activeArtistEntity?.id === entity.id) {
        this._activeArtistEntity = null;
        if (this.singleArtistView && this.singleArtistView.style.display !== 'none') {
          this.singleArtistView.style.display = 'none';
          if (this.artistsContainer) this.artistsContainer.style.display = 'flex';
          if (this.catalogSearchWrap) this.catalogSearchWrap.style.display = 'flex';
          this._syncUrl({ name: 'zemarian' }, { replace: true });
        }
      } else if (kind === 'album' && this._activeAlbumEntity?.id === entity.id) {
        this._activeAlbumEntity = null;
        if (this.singleAlbumView && this.singleAlbumView.style.display !== 'none') {
          this.singleAlbumView.style.display = 'none';
          if (this.albumsContainer) this.albumsContainer.style.display = 'flex';
          if (this.catalogSearchWrap) this.catalogSearchWrap.style.display = 'flex';
          this._syncUrl({ name: 'collections' }, { replace: true });
        }
      }

      this.renderArtistsDirectory();
      this.renderAlbumsDirectory();
      if (this.currentView === 'library') this.renderLibraryView();
      this.renderHomePage();
      this.populateTracksModal();
      this.showToast(`Deleted ${entityLabel} "${entityName}" from catalog!`, 3400);
    } catch (err) {
      console.error('Entity delete error:', err);
      const errMsg = err?.message || `Could not delete ${entityLabel.toLowerCase()}.`;
      if (fromModal && this.editEntityError) {
        this.editEntityError.textContent = errMsg;
        this.editEntityError.style.display = 'block';
      } else {
        this.showToast(errMsg, 3800);
      }
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.innerHTML = prevBtnHtml;
      }
    }
  }

  _renderEntityTrackList(container, tracks, showTrackNumber = false) {
    container.innerHTML = '';
    const frag = document.createDocumentFragment();
    tracks.forEach((song, idx) => {
      const isCurrent = this.currentTrack && this.currentTrack.id === song.id;
      const numPrefix = showTrackNumber ? `${song.trackNumber || (idx + 1)}. ` : '';
      const row = document.createElement('div');
      row.className = `theme-card-option ${isCurrent ? 'active' : ''}`;
      row.style.padding = '0.7rem 0.95rem';
      row.innerHTML = `
        <div class="track-info-clickable" style="display:flex; align-items:center; gap:0.75rem; flex:1; min-width:0; cursor:pointer;">
          <img src="${this.resolveTrackCover(song)}" class="track-thumb-img" alt="${escapeHtml(song.title)}" loading="lazy" crossorigin="anonymous" onerror="this.src='brand/elm-default-cover.svg'">
          <div style="overflow:hidden;">
            <div style="font-weight:600; font-size:0.9rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
              ${escapeHtml(numPrefix)}${escapeHtml(song.title)}
            </div>
            <div style="font-size:0.75rem; color:var(--color-text-dim); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
              ${escapeHtml(song.artist)} • ${escapeHtml(song.album || 'Single')}${song.genre ? ` • ${escapeHtml(song.genre)}` : ''}
            </div>
          </div>
        </div>
        <div class="track-card-actions">
          <button class="btn-pill btn-track-icon btn-play-track" data-play-track-id="${escapeHtml(song.id)}" title="Play" aria-label="Play" type="button">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"/></svg>
          </button>
          <button class="btn-pill btn-track-icon btn-track-menu" title="More options" aria-label="More options" type="button">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>
          </button>
        </div>
      `;
      const playHandler = () => {
        if (this.currentTrack && this.currentTrack.id === song.id) {
          this.player.togglePlay();
        } else {
          this.setQueue(tracks, idx);
          this.loadTrack(song, true);
        }
      };
      row.querySelector('.track-info-clickable').addEventListener('click', playHandler);
      row.querySelector('.btn-play-track').addEventListener('click', (e) => {
        e.stopPropagation();
        playHandler();
      });
      const menuBtn = row.querySelector('.btn-track-menu');
      if (menuBtn) {
        menuBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.openTrackMenu(song, menuBtn);
        });
      }
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.openTrackMenu(song, null, e);
      });
      frag.appendChild(row);
    });
    container.appendChild(frag);
  }

  _createLibraryTrackItem(song, songIdx, tracksToDisplay, { mode = 'list', isOffline = false, isOfflineReady = false } = {}) {
    const isCurrent = this.currentTrack && this.currentTrack.id === song.id;
    const isSongPlaying = isCurrent && this.player.isPlaying;
    const safeTitle = escapeHtml(song.title || 'Untitled');
    const safeArtist = escapeHtml(song.artist || 'Unknown Artist');
    const safeAlbum = escapeHtml(song.album || 'Single');
    const safeYear = escapeHtml(song.year || '2024');
    const safeCover = this.resolveTrackCover(song);
    const safeId = escapeHtml(song.id);
    const playIconSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"/></svg>';
    const pauseIconSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';

    let el;
    if (mode === 'grid') {
      const dur = this.getTrackDuration(song);
      const durFormatted = dur > 0 ? LyricsParser.formatTime(dur) : '';
      const metaBits = [];
      if (song.lrc) metaBits.push('LRC');
      if (durFormatted) metaBits.push(durFormatted);
      if (isOffline) metaBits.push(song.isDownloaded ? 'Downloaded' : 'Upload');
      else if (isOfflineReady) metaBits.push('Offline');

      el = document.createElement('div');
      el.className = `music-card ${isCurrent ? 'playing' : ''}`;
      el.dataset.trackId = song.id || '';
      el.innerHTML = `
        <div class="card-art-wrap">
          <img src="${safeCover}" alt="${safeTitle}" class="card-art-img" loading="lazy" decoding="async" crossorigin="anonymous" onerror="this.src='brand/elm-default-cover.svg'">
          ${song.lrc ? '<span class="card-lrc-corner" title="Synced Lyrics Available">LRC</span>' : ''}
          <div class="card-play-overlay">
            <div class="card-play-icon ${isSongPlaying ? 'is-playing' : ''}" data-play-track-id="${safeId}">${isSongPlaying ? '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>' : '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"/></svg>'}</div>
          </div>
        </div>
        <div class="card-meta">
          <div class="card-meta-header">
            <div class="card-meta-text">
              <div class="card-title" title="${safeTitle}">${safeTitle}</div>
              <div class="card-artist" title="${safeArtist}">${safeArtist}</div>
            </div>
            <button class="card-btn-more btn-track-menu" title="More actions" aria-label="More actions for ${safeTitle}" type="button">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>
            </button>
          </div>
          <div class="card-subtle-meta">${escapeHtml(metaBits.join(' • ') || safeAlbum)}</div>
        </div>
      `;

      const playOverlayBtn = el.querySelector('.card-play-overlay');
      if (playOverlayBtn) {
        playOverlayBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          if (this.currentTrack && this.currentTrack.id === song.id) {
            this.player.togglePlay();
          } else {
            this.setQueue(tracksToDisplay, songIdx);
            await this.loadTrack(song, true);
          }
          this.syncDynamicPlayButtons();
        });
      }
    } else {
      const subHtml = isOffline
        ? `${safeAlbum} (${safeYear}) • ${song.isDownloaded ? 'Downloaded' : 'Custom Upload'}${song.submissionStatus === 'pending' ? ' • <span style="color:#f4a261; font-weight:600;">Pending Review</span>' : ''}${song.submissionStatus === 'published' ? ' • <span style="color:#10b981; font-weight:600;">Published</span>' : ''}`
        : `${safeAlbum} (${safeYear}) • ${song.lrc ? 'Synced Lyrics' : 'No Lyrics'}${isOfflineReady ? ' • Saved Offline' : ''}`;
      const playBtnClass = isOffline ? 'btn-play-custom' : 'btn-play-public';

      el = document.createElement('div');
      el.className = `theme-card-option ${isCurrent ? 'active' : ''}`;
      el.style.padding = '0.75rem 1rem';
      el.innerHTML = `
        <div class="track-info-clickable" style="display:flex; align-items:center; gap:0.75rem; flex:1; min-width:0; cursor:pointer;">
          <img src="${safeCover}" class="track-thumb-img" alt="${safeTitle}" loading="lazy" decoding="async" crossorigin="anonymous" onerror="this.src='brand/elm-default-cover.svg'">
          <div style="overflow:hidden;">
            <div style="font-weight:600; font-size:0.92rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
              ${safeTitle} - ${safeArtist}
            </div>
            <div style="font-size:0.75rem; color:var(--color-text-dim); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
              ${subHtml}
            </div>
          </div>
        </div>
        <div class="track-card-actions">
          <button class="btn-pill btn-track-icon ${playBtnClass} ${isSongPlaying ? 'is-playing' : ''}" data-play-track-id="${safeId}" title="${isSongPlaying ? 'Pause' : 'Play'}" aria-label="${isSongPlaying ? 'Pause' : 'Play'}" type="button">
            ${isSongPlaying ? pauseIconSvg : playIconSvg}
          </button>
          <button class="btn-pill btn-track-icon btn-track-menu" title="More options" aria-label="More options" type="button">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>
          </button>
        </div>
      `;

      el.querySelector(`.${playBtnClass}`).addEventListener('click', async (e) => {
        e.stopPropagation();
        if (this.currentTrack && this.currentTrack.id === song.id) {
          this.player.togglePlay();
        } else {
          this.setQueue(tracksToDisplay, songIdx);
          await this.loadTrack(song, true);
        }
        this.syncDynamicPlayButtons();
      });
    }

    const menuBtn = el.querySelector('.btn-track-menu');
    if (menuBtn) {
      menuBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openTrackMenu(song, menuBtn);
      });
    }

    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.openTrackMenu(song, null, e);
    });

    el.addEventListener('click', (e) => {
      if (e.target.closest('.btn-track-menu, .btn-play-public, .btn-play-custom, .card-play-overlay')) return;
      this.openSongDetails(song);
    });

    return el;
  }

  async renderPublicCatalog(filterText = '') {
    if (!this.globalCatalogList) return;
    this._catalogRenderToken = (this._catalogRenderToken || 0) + 1;
    const currentToken = this._catalogRenderToken;

    const mode = this._getLibraryViewMode('global');
    this.globalCatalogList.classList.toggle('library-tracks-grid', mode === 'grid');

    if (this._isCatalogLoading && this.publicTracks.length === 0) {
      this._syncLibraryViewToolbar('global', 'Loading Mezmurs...', true);
      this.globalCatalogList.innerHTML = this._buildLibraryTrackSkeletons(mode, 6);
      return;
    }

    this.globalCatalogList.innerHTML = '';

    let tracksToDisplay = this.publicTracks;
    if (filterText) {
      tracksToDisplay = searchCatalog(tracksToDisplay, filterText).results.map((r) => r.track);
    }

    this._syncLibraryViewToolbar('global', `${tracksToDisplay.length} ${tracksToDisplay.length === 1 ? 'Mezmur' : 'Mezmurs'}`, true);

    if (!tracksToDisplay || tracksToDisplay.length === 0) {
      this.globalCatalogList.classList.remove('library-tracks-grid');
      this.globalCatalogList.innerHTML = `
        <div style="text-align:center; padding:2rem; color:var(--color-text-dim); font-size:0.88rem;">
          ${this.publicTracks.length === 0 ? 'No songs currently in the Global Catalog.' : `No songs match "${escapeHtml(filterText)}"`}
        </div>
      `;
      return;
    }

    const offlineIds = await Storage.getOfflineTrackIds();
    if (this._catalogRenderToken !== currentToken) return;

    const frag = document.createDocumentFragment();
    tracksToDisplay.forEach((song, songIdx) => {
      frag.appendChild(this._createLibraryTrackItem(song, songIdx, tracksToDisplay, {
        mode,
        isOffline: false,
        isOfflineReady: offlineIds.has(song.id)
      }));
    });
    this.globalCatalogList.appendChild(frag);
  }

  renderOfflineLibrary(filterText = '') {
    if (!this.localTracksList) return;
    const mode = this._getLibraryViewMode('offline');
    this.localTracksList.classList.toggle('library-tracks-grid', mode === 'grid');
    this.localTracksList.innerHTML = '';

    let tracksToDisplay = this.tracks;
    if (filterText) {
      tracksToDisplay = searchCatalog(tracksToDisplay, filterText).results.map((r) => r.track);
    }

    this._syncLibraryViewToolbar('offline', `${tracksToDisplay.length} ${tracksToDisplay.length === 1 ? 'Mezmur' : 'Mezmurs'}`, true);

    if (!tracksToDisplay || tracksToDisplay.length === 0) {
      this.localTracksList.classList.remove('library-tracks-grid');
      this.localTracksList.innerHTML = `
        <div class="empty-library-state">
          <div style="margin-bottom:0.25rem;">
            <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" style="opacity:0.6;"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          </div>
          <div style="font-weight:600; font-size:1rem; color:#fff;">No Offline Tracks Yet</div>
          <div style="font-size:0.82rem; color:var(--color-text-dim); max-width:340px; margin-top:0.25rem; line-height:1.4;">
            Upload your own audio files or download songs from the Global Catalog to listen offline.
          </div>
          <button id="btnModalAddFirstTrack" class="btn-pill btn-primary-action" style="margin-top:0.75rem; padding:0.5rem 1.1rem; font-size:0.85rem;">
            + Upload Your First Song
          </button>
        </div>
      `;
      const addBtn = this.localTracksList.querySelector('#btnModalAddFirstTrack');
      if (addBtn) addBtn.addEventListener('click', () => this.showTrackForm());
      return;
    }

    const frag = document.createDocumentFragment();
    tracksToDisplay.forEach((song, songIdx) => {
      frag.appendChild(this._createLibraryTrackItem(song, songIdx, tracksToDisplay, {
        mode,
        isOffline: true,
        isOfflineReady: true
      }));
    });
    this.localTracksList.appendChild(frag);
  }

  populateTracksModal() {
    if (this.currentLibraryTab === 'global') {
      this.renderPublicCatalog(this.inputCatalogSearch ? this.inputCatalogSearch.value : '');
    } else {
      this.renderOfflineLibrary(this.inputCatalogSearch ? this.inputCatalogSearch.value : '');
    }
  }

  showTrackList({ skipUrlSync = false } = {}) {
    const wasFormOpen = this._isTrackFormOpen;
    this._isTrackFormOpen = false;
    this.editingTrackId = null;
    this.clearFormErrors();
    if (this.trackListView) this.trackListView.style.display = 'block';
    if (this.trackFormView) this.trackFormView.style.display = 'none';
    if (this.btnShowUploadForm) this.btnShowUploadForm.style.display = 'inline-flex';
    if (wasFormOpen && !skipUrlSync && this.currentView === 'library') {
      this._syncUrl(this._getRouteForLibraryTab(this.currentLibraryTab));
    }
  }

  getEffectiveUploadAudioFile() {
    if (this.selectedAudioFile) return this.selectedAudioFile;
    if (this.editingTrackId) {
      const existing = this.tracks.find(t => t.id === this.editingTrackId);
      if (existing && existing.audioBlob) return existing.audioBlob;
    }
    return null;
  }

  setR2UploadStatus(message, { percent = null, state = 'idle' } = {}) {
    if (this.r2UploadStatusText) {
      this.r2UploadStatusText.textContent = message;
      this.r2UploadStatusText.classList.remove('is-uploading', 'is-ready', 'is-error');
      if (state === 'uploading') this.r2UploadStatusText.classList.add('is-uploading');
      else if (state === 'ready') this.r2UploadStatusText.classList.add('is-ready');
      else if (state === 'error') this.r2UploadStatusText.classList.add('is-error');
    }
    if (this.r2UploadProgressBar && this.r2UploadProgressFill) {
      if (typeof percent === 'number') {
        this.r2UploadProgressBar.style.display = 'block';
        this.r2UploadProgressFill.style.width = `${Math.min(100, Math.max(0, percent))}%`;
      } else {
        this.r2UploadProgressBar.style.display = 'none';
        this.r2UploadProgressFill.style.width = '0%';
      }
    }
  }

  async startBackgroundR2AudioUpload(fileOrBlob = null) {
    const file = fileOrBlob || this.getEffectiveUploadAudioFile();
    if (!file) return null;
    if (this.uploadedR2AudioUrl && !fileOrBlob) return this.uploadedR2AudioUrl;
    if (this.isUploadingToR2 && this._r2UploadPromise) return this._r2UploadPromise;

    if (!this.currentUser) {
      this.setR2UploadStatus('Please sign in with Google in Settings to upload to Cloudflare R2.', { state: 'error' });
      this.updatePublicSubmitButtonState();
      return null;
    }

    const fallbackTitle = (this.inputCustomTitle && this.inputCustomTitle.value.trim()) || 'song';
    const rawFileName = (file && file.name) ? file.name : `${fallbackTitle}.mp3`;
    const scope = this.isAdmin ? 'live' : 'pending';

    this.isUploadingToR2 = true;
    this.setR2UploadStatus('Optimizing & compressing audio before upload...', { percent: 5, state: 'uploading' });
    this.updatePublicSubmitButtonState();

    this._r2UploadPromise = (async () => {
      try {
        const comp = await compressAudioForUpload(file, {
          fileName: rawFileName,
          onProgress: (pct) => {
            this.setR2UploadStatus(`Compressing audio (${pct}%)...`, { percent: Math.round(pct * 0.45), state: 'uploading' });
          }
        });
        if (comp.durationSec) {
          this._uploadedAudioDurationSec = Math.round(comp.durationSec);
        }
        const uploadTarget = comp.blob || file;
        const uploadName = comp.fileName || rawFileName;
        const savingsLabel = comp.compressed
          ? ` (${formatBytesCompact(comp.originalBytes)} → ${formatBytesCompact(comp.compressedBytes)})`
          : ` (${formatBytesCompact(uploadTarget.size || 0)})`;

        this.setR2UploadStatus(`Uploading${savingsLabel} to R2 ${scope === 'pending' ? 'staging' : 'storage'} (0%)...`, { percent: 45, state: 'uploading' });
        const publicUrl = await FirebaseService.uploadMediaToR2(uploadTarget, {
          kind: 'audio',
          fileName: uploadName,
          scope,
          onProgress: (pct) => {
            const totalPct = 45 + Math.round(pct * 0.55);
            this.setR2UploadStatus(`Uploading${savingsLabel} (${pct}%)...`, { percent: totalPct, state: 'uploading' });
          }
        });
        this.uploadedR2AudioUrl = publicUrl;
        this.setR2UploadStatus(
          comp.compressed
            ? `Compressed & uploaded${savingsLabel} — ready!`
            : `Uploaded${savingsLabel} to Cloudflare R2 — ready!`,
          { percent: 100, state: 'ready' }
        );
        return publicUrl;
      } catch (err) {
        console.error('R2 upload failed:', err);
        this.uploadedR2AudioUrl = null;
        this.setR2UploadStatus(`Upload failed: ${err.message || 'Check connection & sign in.'}`, { state: 'error' });
        return null;
      } finally {
        this.isUploadingToR2 = false;
        this._r2UploadPromise = null;
        this.updatePublicSubmitButtonState();
      }
    })();

    return this._r2UploadPromise;
  }

  showTrackForm(trackToEdit = null, { skipUrlSync = false } = {}) {
    this._isTrackFormOpen = true;
    this.clearFormErrors();
    if (this.trackListView) this.trackListView.style.display = 'none';
    if (this.trackFormView) this.trackFormView.style.display = 'flex';
    if (this.btnShowUploadForm) this.btnShowUploadForm.style.display = 'none';
    if (!skipUrlSync && !trackToEdit) {
      this._syncUrl({ name: 'upload' });
    }

    this.selectedCoverFile = null;
    this.uploadedR2CoverUrl = null;
    this.isUploadingToR2 = false;
    this._r2UploadPromise = null;

    this.rebuildCatalogIndex();

    if (trackToEdit) {
      this.editingTrackId = trackToEdit.id;
      if (this.trackFormModeTitle) this.trackFormModeTitle.textContent = 'Edit Mezmur Metadata & Artwork';
      if (this.audioRequiredBadge) {
        this.audioRequiredBadge.textContent = '(Optional - keep existing audio)';
        this.audioRequiredBadge.className = 'optional-badge';
      }

      const editArtistId = trackToEdit.artistId || makeArtistId(trackToEdit.artist, trackToEdit.artistEn);
      this.populateArtistPicker(editArtistId, trackToEdit.artist || '', trackToEdit.artistEn || '');
      const editAlbumVal = isSingleAlbumName(trackToEdit.album) ? 'Single' : (trackToEdit.albumId || trackToEdit.album);
      this.populateAlbumPickerForArtist(editArtistId, editAlbumVal, trackToEdit.album || '');

      this.inputCustomTitle.value = trackToEdit.title || '';
      if (this.selectCustomGenre) this.selectCustomGenre.value = trackToEdit.hymnCategory || trackToEdit.genre || '';
      this.inputCustomYear.value = trackToEdit.year || '';
      if (this.inputCustomTrackNumber) this.inputCustomTrackNumber.value = trackToEdit.trackNumber || '';
      if (this.selectCustomSeason) this.selectCustomSeason.value = trackToEdit.liturgicalSeason || '';
      if (this.inputCustomFeast) this.inputCustomFeast.value = trackToEdit.feastOrDedication || '';
      if (this.selectCustomZema) this.selectCustomZema.value = trackToEdit.zemaMode || '';
      if (this.selectCustomVocal) this.selectCustomVocal.value = trackToEdit.vocalStyle || '';
      if (this.selectCustomLanguage) this.selectCustomLanguage.value = trackToEdit.language || '';
      if (this.selectCustomMood) this.selectCustomMood.value = trackToEdit.devotionalMood || '';
      if (this.selectCustomEra) this.selectCustomEra.value = trackToEdit.era || '';
      if (this.inputCustomComposer) this.inputCustomComposer.value = trackToEdit.composer || '';
      if (this.inputCustomScripture) this.inputCustomScripture.value = trackToEdit.scriptureReference || '';
      if (this.inputCustomDebir) this.inputCustomDebir.value = trackToEdit.churchDebir || '';
      if (this.inputCustomExternalUrl) this.inputCustomExternalUrl.value = trackToEdit.externalUrl || '';
      if (this.inputCustomTags) {
        this.inputCustomTags.value = Array.isArray(trackToEdit.tags) ? trackToEdit.tags.join(', ') : (trackToEdit.tags || '');
      }
      this.inputCustomLrc.value = trackToEdit.lrc || '';

      this.selectedAudioFile = null;
      this.uploadedR2AudioUrl = trackToEdit.publicAudioUrl || trackToEdit.audioUrl || null;
      if (this.audioFileInput) this.audioFileInput.value = '';
      if (this.audioDropzoneLabel) this.audioDropzoneLabel.textContent = 'Existing Audio Attached (Click to replace file)';

      this.selectedCoverDataUrl = trackToEdit.cover || null;
      if (this.coverPreviewImg) this.coverPreviewImg.src = trackToEdit.cover || 'brand/elm-default-cover.svg';
      if (this.checkSubmitToPublic) {
        this.checkSubmitToPublic.checked = !!(trackToEdit.publicAudioUrl || trackToEdit.submissionStatus === 'pending');
      }
      if (this.formPublicPendingBadge) {
        this.formPublicPendingBadge.style.display = trackToEdit.submissionStatus === 'pending' ? 'inline-flex' : 'none';
      }
      if (this.uploadedR2AudioUrl) {
        this.setR2UploadStatus('Audio already uploaded to Cloudflare R2 & ready.', { percent: 100, state: 'ready' });
      } else {
        this.setR2UploadStatus('Audio will upload to Cloudflare R2 automatically before publishing.');
      }
      this.updatePublicSubmitButtonState();
    } else {
      this.editingTrackId = null;
      if (this.trackFormModeTitle) this.trackFormModeTitle.textContent = 'Upload New Mezmur';
      if (this.audioRequiredBadge) {
        this.audioRequiredBadge.textContent = '* Required';
        this.audioRequiredBadge.className = 'required-badge';
      }

      this.populateArtistPicker('');
      this.populateAlbumPickerForArtist('', 'Single');
      this.inputCustomTitle.value = '';
      if (this.selectCustomGenre) this.selectCustomGenre.value = '';
      this.inputCustomYear.value = '';
      if (this.inputCustomTrackNumber) this.inputCustomTrackNumber.value = '';
      if (this.selectCustomSeason) this.selectCustomSeason.value = '';
      if (this.inputCustomFeast) this.inputCustomFeast.value = '';
      if (this.selectCustomZema) this.selectCustomZema.value = '';
      if (this.selectCustomVocal) this.selectCustomVocal.value = '';
      if (this.selectCustomLanguage) this.selectCustomLanguage.value = '';
      if (this.selectCustomMood) this.selectCustomMood.value = '';
      if (this.selectCustomEra) this.selectCustomEra.value = '';
      if (this.inputCustomComposer) this.inputCustomComposer.value = '';
      if (this.inputCustomScripture) this.inputCustomScripture.value = '';
      if (this.inputCustomDebir) this.inputCustomDebir.value = '';
      if (this.inputCustomExternalUrl) this.inputCustomExternalUrl.value = '';
      if (this.inputCustomTags) this.inputCustomTags.value = '';
      this.inputCustomLrc.value = '';

      this.selectedAudioFile = null;
      this.uploadedR2AudioUrl = null;
      if (this.audioFileInput) this.audioFileInput.value = '';
      if (this.audioDropzoneLabel) this.audioDropzoneLabel.textContent = 'Click or Drag & Drop Audio File (MP3, WAV, AAC, M4A)';

      this.selectedCoverDataUrl = null;
      if (this.coverPreviewImg) this.coverPreviewImg.src = 'brand/elm-default-cover.svg';
      if (this.coverFileInput) this.coverFileInput.value = '';
      if (this.checkSubmitToPublic) this.checkSubmitToPublic.checked = false;
      if (this.formPublicPendingBadge) this.formPublicPendingBadge.style.display = 'none';
      this.setR2UploadStatus('Audio will upload automatically to Cloudflare R2.');
      this.updatePublicSubmitButtonState();
    }
    CustomDropdown.syncAll();
  }

  updatePublicSubmitButtonState() {
    const isPublicChecked = !!(this.checkSubmitToPublic && this.checkSubmitToPublic.checked);
    if (this.publicCloudStatusPanel) {
      this.publicCloudStatusPanel.style.display = isPublicChecked ? 'block' : 'none';
    }
    if (!this.btnApplyCustomTrack) return;

    if (!isPublicChecked) {
      this.btnApplyCustomTrack.disabled = false;
      this.btnApplyCustomTrack.style.opacity = '1';
      this.btnApplyCustomTrack.style.cursor = 'pointer';
      this.btnApplyCustomTrack.textContent = this.editingTrackId ? 'Save Changes' : 'Save & Play Mezmur';
      return;
    }

    if (this.isUploadingToR2) {
      this.btnApplyCustomTrack.disabled = true;
      this.btnApplyCustomTrack.style.opacity = '0.55';
      this.btnApplyCustomTrack.style.cursor = 'not-allowed';
      this.btnApplyCustomTrack.textContent = 'Uploading Audio...';
      return;
    }

    if (this.isAdmin) {
      const audioAvailable = !!(this.uploadedR2AudioUrl || this.getEffectiveUploadAudioFile());
      this.btnApplyCustomTrack.disabled = !audioAvailable;
      this.btnApplyCustomTrack.style.opacity = audioAvailable ? '1' : '0.55';
      this.btnApplyCustomTrack.style.cursor = audioAvailable ? 'pointer' : 'not-allowed';
      this.btnApplyCustomTrack.textContent = this.editingTrackId ? 'Update & Publish Mezmur' : 'Publish Mezmur';
      if (!audioAvailable) {
        this.setR2UploadStatus('Select an audio file to compress and publish to the Global Catalog.');
      } else if (!this.uploadedR2AudioUrl) {
        this.setR2UploadStatus('Ready: Audio & artwork will compress and upload to R2 on Publish.');
      }
      return;
    }

    // Standard user: allow Submit when signed in and audio is available (compress & stage on submit)
    const audioAvailable = !!(this.uploadedR2AudioUrl || this.getEffectiveUploadAudioFile());
    const canSubmit = audioAvailable && !!this.currentUser;
    this.btnApplyCustomTrack.disabled = !canSubmit;
    this.btnApplyCustomTrack.style.opacity = canSubmit ? '1' : '0.55';
    this.btnApplyCustomTrack.style.cursor = canSubmit ? 'pointer' : 'not-allowed';
    this.btnApplyCustomTrack.textContent = 'Submit for Review';

    if (!audioAvailable) {
      this.setR2UploadStatus('Select an audio file first.');
    } else if (!this.currentUser) {
      this.setR2UploadStatus('Sign in with Google in Settings before submitting.', { state: 'error' });
    } else if (!this.uploadedR2AudioUrl) {
      this.setR2UploadStatus('Ready: Audio & artwork will compress and upload to staging on Submit (kept only if approved).');
    }
  }

  showFormError(msg) {
    if (this.trackFormError) {
      this.trackFormError.textContent = msg;
      this.trackFormError.style.display = 'block';
    }
  }

  populateArtistPicker(selectedArtistId = '', fallbackName = '', fallbackNameEn = '') {
    if (!this.selectCustomArtist) return;
    const index = this.catalogIndex || this.rebuildCatalogIndex();
    const artists = index.artists || [];

    this.selectCustomArtist.innerHTML = '<option value="">-- Select Existing Zemari / Choir --</option>';
    let matched = false;
    for (const art of artists) {
      if (!art.id || art.id === 'art_unknown') continue;
      const opt = document.createElement('option');
      opt.value = art.id;
      opt.textContent = `${art.name}${art.nameEn && art.nameEn !== art.name ? ` (${art.nameEn})` : ''} — ${art.trackCount} ${art.trackCount === 1 ? 'Mezmur' : 'Mezmurs'}`;
      if (selectedArtistId && art.id === selectedArtistId) {
        opt.selected = true;
        matched = true;
      }
      this.selectCustomArtist.appendChild(opt);
    }

    const newOpt = document.createElement('option');
    newOpt.value = '__new__';
    newOpt.textContent = '+ Add New Zemari / Choir...';
    this.selectCustomArtist.appendChild(newOpt);

    if (!matched && fallbackName) {
      newOpt.selected = true;
      if (this.newArtistFieldsWrap) this.newArtistFieldsWrap.style.display = 'flex';
      if (this.inputCustomArtist) this.inputCustomArtist.value = fallbackName;
      if (this.inputCustomArtistEn) this.inputCustomArtistEn.value = fallbackNameEn || '';
    } else {
      if (this.newArtistFieldsWrap) this.newArtistFieldsWrap.style.display = 'none';
      if (this.inputCustomArtist) this.inputCustomArtist.value = '';
      if (this.inputCustomArtistEn) this.inputCustomArtistEn.value = '';
    }
  }

  onArtistPickerChange() {
    if (!this.selectCustomArtist) return;
    const val = this.selectCustomArtist.value;
    const isNew = val === '__new__';
    if (this.newArtistFieldsWrap) {
      this.newArtistFieldsWrap.style.display = isNew ? 'flex' : 'none';
    }
    if (isNew && this.inputCustomArtist) {
      this.inputCustomArtist.focus();
    }
    this.populateAlbumPickerForArtist(isNew ? '' : val, 'Single');
  }

  populateAlbumPickerForArtist(artistId = '', selectedValue = 'Single', fallbackAlbumName = '') {
    if (!this.selectCustomAlbum) return;
    const index = this.catalogIndex || this.rebuildCatalogIndex();
    const albums = artistId ? index.getAlbumsByArtist(artistId).filter(a => !a.isSingle) : [];

    this.selectCustomAlbum.innerHTML = '<option value="Single">Single (Standalone Mezmur)</option>';
    let matched = selectedValue === 'Single' || !selectedValue;
    for (const alb of albums) {
      const opt = document.createElement('option');
      opt.value = alb.id;
      opt.textContent = `${alb.title}${alb.year ? ` (${alb.year})` : ''} — ${alb.trackCount} ${alb.trackCount === 1 ? 'Mezmur' : 'Mezmurs'}`;
      if (selectedValue && (alb.id === selectedValue || alb.title === selectedValue)) {
        opt.selected = true;
        matched = true;
      }
      this.selectCustomAlbum.appendChild(opt);
    }

    const newOpt = document.createElement('option');
    newOpt.value = '__new__';
    newOpt.textContent = '+ Add New Collection...';
    this.selectCustomAlbum.appendChild(newOpt);

    if (!matched && fallbackAlbumName && !isSingleAlbumName(fallbackAlbumName)) {
      newOpt.selected = true;
      if (this.newAlbumFieldsWrap) this.newAlbumFieldsWrap.style.display = 'block';
      if (this.inputCustomAlbum) this.inputCustomAlbum.value = fallbackAlbumName;
    } else {
      if (this.newAlbumFieldsWrap) this.newAlbumFieldsWrap.style.display = 'none';
      if (this.inputCustomAlbum) this.inputCustomAlbum.value = '';
    }
  }

  onAlbumPickerChange() {
    if (!this.selectCustomAlbum) return;
    const val = this.selectCustomAlbum.value;
    const isNew = val === '__new__';
    if (this.newAlbumFieldsWrap) {
      this.newAlbumFieldsWrap.style.display = isNew ? 'block' : 'none';
    }
    if (isNew && this.inputCustomAlbum) {
      this.inputCustomAlbum.focus();
      return;
    }
    if (val && val !== 'Single') {
      const index = this.catalogIndex || this.rebuildCatalogIndex();
      const alb = index.getAlbum(val);
      if (alb) {
        if (this.inputCustomYear && !this.inputCustomYear.value.trim() && alb.year) {
          this.inputCustomYear.value = alb.year;
        }
        if (this.selectCustomGenre && !this.selectCustomGenre.value && alb.genre) {
          this.selectCustomGenre.value = alb.genre;
        }
      }
    }
  }

  resetTrackFormFields() {
    this.populateArtistPicker('');
    this.populateAlbumPickerForArtist('', 'Single');
    if (this.inputCustomArtist) this.inputCustomArtist.value = '';
    if (this.inputCustomArtistEn) this.inputCustomArtistEn.value = '';
    if (this.inputCustomTitle) this.inputCustomTitle.value = '';
    if (this.inputCustomAlbum) this.inputCustomAlbum.value = '';
    if (this.selectCustomGenre) this.selectCustomGenre.value = '';
    if (this.inputCustomYear) this.inputCustomYear.value = '';
    if (this.inputCustomTrackNumber) this.inputCustomTrackNumber.value = '';
    if (this.selectCustomSeason) this.selectCustomSeason.value = '';
    if (this.inputCustomFeast) this.inputCustomFeast.value = '';
    if (this.selectCustomZema) this.selectCustomZema.value = '';
    if (this.selectCustomVocal) this.selectCustomVocal.value = '';
    if (this.selectCustomLanguage) this.selectCustomLanguage.value = '';
    if (this.selectCustomMood) this.selectCustomMood.value = '';
    if (this.selectCustomEra) this.selectCustomEra.value = '';
    if (this.inputCustomComposer) this.inputCustomComposer.value = '';
    if (this.inputCustomScripture) this.inputCustomScripture.value = '';
    if (this.inputCustomDebir) this.inputCustomDebir.value = '';
    if (this.inputCustomExternalUrl) this.inputCustomExternalUrl.value = '';
    if (this.inputCustomTags) this.inputCustomTags.value = '';
    if (this.inputCustomLrc) this.inputCustomLrc.value = '';
    this.selectedAudioFile = null;
    this.selectedCoverDataUrl = null;
    this.selectedCoverFile = null;
    this.uploadedR2AudioUrl = null;
    this.uploadedR2CoverUrl = null;
    if (this.checkSubmitToPublic) this.checkSubmitToPublic.checked = false;
  }

  clearFormErrors() {
    if (this.trackFormError) {
      this.trackFormError.textContent = '';
      this.trackFormError.style.display = 'none';
    }
    if (this.selectCustomArtist) this.selectCustomArtist.style.borderColor = '';
    if (this.inputCustomArtist) this.inputCustomArtist.style.borderColor = '';
    if (this.inputCustomTitle) this.inputCustomTitle.style.borderColor = '';
    if (this.inputCustomAlbum) this.inputCustomAlbum.style.borderColor = '';
  }

  async _resolvePublicCoverUrl(fallbackCover = 'brand/elm-default-cover.svg') {
    if (this.uploadedR2CoverUrl) return this.uploadedR2CoverUrl;
    if (this.selectedCoverFile && this.currentUser) {
      try {
        this.setR2UploadStatus('Compressing & uploading cover artwork to Cloudflare R2...', { state: 'uploading' });
        const comp = await compressCoverImage(this.selectedCoverFile, {
          fileName: this.selectedCoverFile.name || 'cover.jpg',
          maxSize: 800,
          quality: 0.82
        });
        const url = await FirebaseService.uploadMediaToR2(comp.blob, {
          kind: 'cover',
          fileName: comp.fileName,
          scope: this.isAdmin ? 'live' : 'pending'
        });
        this.uploadedR2CoverUrl = url;
        return url;
      } catch (err) {
        console.warn('Cover R2 upload failed, falling back to default cover:', err);
      }
    }
    const candidate = this.selectedCoverDataUrl || fallbackCover || 'brand/elm-default-cover.svg';
    // Firestore security rules limit cover URLs to 1000 chars (never send inline base64 data URIs)
    if (typeof candidate === 'string' && (/^(data|blob):/i.test(candidate) || candidate.length > 1000)) {
      return (typeof fallbackCover === 'string' && !/^(data|blob):/i.test(fallbackCover) && fallbackCover.length <= 1000)
        ? fallbackCover
        : 'brand/elm-default-cover.svg';
    }
    return candidate;
  }

  _resolveFormArtistAndAlbum() {
    const index = this.catalogIndex || this.rebuildCatalogIndex();
    const artistVal = this.selectCustomArtist ? this.selectCustomArtist.value : '__new__';
    let artist = '';
    let artistEn = '';
    let artistId = '';

    if (artistVal === '__new__' || !artistVal) {
      artist = this.inputCustomArtist ? this.inputCustomArtist.value.trim() : '';
      artistEn = (this.inputCustomArtistEn ? this.inputCustomArtistEn.value.trim() : '') || artist;
      artistId = artist ? makeArtistId(artist, artistEn) : '';
    } else {
      const existingArtist = index.getArtist(artistVal);
      if (existingArtist) {
        artist = existingArtist.name;
        artistEn = existingArtist.nameEn || existingArtist.name;
        artistId = existingArtist.id;
      }
    }

    const albumVal = this.selectCustomAlbum ? this.selectCustomAlbum.value : 'Single';
    let album = 'Single';
    let albumId = '';
    if (albumVal === '__new__') {
      album = (this.inputCustomAlbum ? this.inputCustomAlbum.value.trim() : '') || 'Single';
      albumId = artistId ? makeAlbumId(artistId, album) : '';
    } else if (albumVal && albumVal !== 'Single') {
      const existingAlbum = index.getAlbum(albumVal);
      album = existingAlbum ? existingAlbum.title : 'Single';
      albumId = existingAlbum ? existingAlbum.id : (artistId ? makeAlbumId(artistId, album) : '');
    } else {
      album = 'Single';
      albumId = artistId ? makeAlbumId(artistId, 'Single') : '';
    }

    const genre = this.selectCustomGenre ? this.selectCustomGenre.value.trim() : '';
    const trackNumberRaw = this.inputCustomTrackNumber ? parseInt(this.inputCustomTrackNumber.value, 10) : NaN;
    const trackNumber = Number.isFinite(trackNumberRaw) && trackNumberRaw > 0 ? trackNumberRaw : null;

    const hymnMeta = {
      hymnCategory: genre,
      liturgicalSeason: this.selectCustomSeason ? this.selectCustomSeason.value.trim() : '',
      feastOrDedication: this.inputCustomFeast ? this.inputCustomFeast.value.trim() : '',
      zemaMode: this.selectCustomZema ? this.selectCustomZema.value.trim() : '',
      vocalStyle: this.selectCustomVocal ? this.selectCustomVocal.value.trim() : '',
      language: this.selectCustomLanguage ? this.selectCustomLanguage.value.trim() : '',
      devotionalMood: this.selectCustomMood ? this.selectCustomMood.value.trim() : '',
      era: this.selectCustomEra ? this.selectCustomEra.value.trim() : '',
      composer: this.inputCustomComposer ? this.inputCustomComposer.value.trim() : '',
      scriptureReference: this.inputCustomScripture ? this.inputCustomScripture.value.trim() : '',
      churchDebir: this.inputCustomDebir ? this.inputCustomDebir.value.trim() : '',
      externalUrl: normalizeExternalUrl(this.inputCustomExternalUrl ? this.inputCustomExternalUrl.value.trim() : ''),
      tags: normalizeTags(this.inputCustomTags ? this.inputCustomTags.value : '')
    };

    return { artist, artistEn, artistId, album, albumId, genre, trackNumber, hymnMeta };
  }

  async applyCustomTrack() {
    this.clearFormErrors();

    const { artist, artistEn, artistId, album, albumId, genre, trackNumber, hymnMeta } = this._resolveFormArtistAndAlbum();
    const title = this.inputCustomTitle.value.trim();
    const year = this.inputCustomYear.value.trim() || new Date().getFullYear().toString();
    const lrc = this.inputCustomLrc.value.trim() || '';
    const submitToPublic = this.checkSubmitToPublic ? this.checkSubmitToPublic.checked : false;

    let hasError = false;
    if (!artist) {
      if (this.selectCustomArtist && this.selectCustomArtist.value !== '__new__') {
        this.selectCustomArtist.style.borderColor = '#ef4444';
      } else if (this.inputCustomArtist) {
        this.inputCustomArtist.style.borderColor = '#ef4444';
      }
      hasError = true;
    }
    if (!title) {
      this.inputCustomTitle.style.borderColor = '#ef4444';
      hasError = true;
    }

    if (hasError) {
      this.showFormError('Zemari / Choir and Mezmur Title are required.');
      if (!artist) {
        if (this.selectCustomArtist && this.selectCustomArtist.value === '__new__' && this.inputCustomArtist) {
          this.inputCustomArtist.focus();
        } else if (this.selectCustomArtist) {
          this.selectCustomArtist.focus();
        }
      } else if (!title) {
        this.inputCustomTitle.focus();
      }
      return;
    }

    const existingTrack = this.editingTrackId
      ? this.tracks.find(t => t.id === this.editingTrackId)
      : null;

    if (!this.editingTrackId && !this.selectedAudioFile) {
      this.showFormError('Please select or drop an audio file for your track.');
      return;
    }

    // Handle Direct Publish (Admin) or Submit for Review (User)
    if (submitToPublic) {
      if (!this.currentUser) {
        this.showFormError('Please sign in with Google in Settings first.');
        return;
      }

      const newlyUploadedR2Urls = [];
      const hadExistingR2Audio = !!this.uploadedR2AudioUrl;
      const hadExistingR2Cover = !!this.uploadedR2CoverUrl;

      const audioSource = this.getEffectiveUploadAudioFile();
      if (!this.uploadedR2AudioUrl) {
        if (!audioSource) {
          this.showFormError('Please select an audio file to upload.');
          return;
        }
        const uploadedUrl = await this.startBackgroundR2AudioUpload(audioSource);
        if (!uploadedUrl) {
          this.showFormError('Audio upload to Cloudflare R2 failed. Please try again.');
          return;
        }
        if (!hadExistingR2Audio) newlyUploadedR2Urls.push(uploadedUrl);
      }

      if (this.btnApplyCustomTrack) {
        this.btnApplyCustomTrack.disabled = true;
        this.btnApplyCustomTrack.textContent = this.isAdmin ? 'Publishing...' : 'Submitting...';
      }

      try {
        const publicCoverUrl = await this._resolvePublicCoverUrl(existingTrack ? existingTrack.cover : 'brand/elm-default-cover.svg');
        if (!hadExistingR2Cover && this.uploadedR2CoverUrl) {
          newlyUploadedR2Urls.push(this.uploadedR2CoverUrl);
        }
        const publicAudioUrl = this.uploadedR2AudioUrl;

        if (this.isAdmin) {
          const published = await FirebaseService.publishTrack({
            title,
            artist,
            artistEn,
            artistId,
            album,
            albumId,
            genre,
            ...hymnMeta,
            trackNumber,
            year,
            cover: publicCoverUrl,
            lrc,
            audioUrl: publicAudioUrl,
            duration: this._uploadedAudioDurationSec || (existingTrack && existingTrack.duration) || 180,
            localSourceTrackId: existingTrack ? existingTrack.id : null
          });

          // Remove any local draft copy so the Mezmur only appears once in the Public Archive
          if (existingTrack) {
            this._migrateTrackIdReferences(existingTrack.id, published.id);
            await Storage.deleteTrack(existingTrack.id);
            this.tracks = await Storage.getAllTracks();
          }

          await this.loadPublicCatalog();
          const globalTrack = this.publicTracks.find(t => t.id === published.id) || published;

          this.resetTrackFormFields();

          await this.loadTrack(globalTrack, true);
          this.showTrackList();
          this.switchTab('lyrics');
          this.renderHomePage();
          this.populateTracksModal();
          this.showToast(`Published "${title}" to the Public Archive!`, 3500);
          return;
        }

        // Standard User Submission (audio is already uploaded to R2)
        let localTrackId = existingTrack ? existingTrack.id : `track_${Date.now()}`;
        const localTrackObj = existingTrack ? {
          ...existingTrack,
          title,
          titleEn: title,
          artist,
          artistEn,
          artistId,
          album,
          albumId,
          genre,
          ...hymnMeta,
          trackNumber,
          year,
          lrc,
          cover: this.selectedCoverDataUrl || existingTrack.cover || 'brand/elm-default-cover.svg',
          discCenter: this.selectedCoverDataUrl || existingTrack.discCenter || 'brand/elm-default-cover.svg',
          audioBlob: this.selectedAudioFile || existingTrack.audioBlob || null,
          publicAudioUrl,
          submissionStatus: 'pending'
        } : {
          id: localTrackId,
          title,
          titleEn: title,
          artist,
          artistEn,
          artistId,
          album,
          albumId,
          genre,
          ...hymnMeta,
          trackNumber,
          year,
          cover: this.selectedCoverDataUrl || 'brand/elm-default-cover.svg',
          discCenter: this.selectedCoverDataUrl || 'brand/elm-default-cover.svg',
          duration: 180,
          lrc,
          audioBlob: this.selectedAudioFile,
          publicAudioUrl,
          submissionStatus: 'pending'
        };

        await Storage.saveTrack(localTrackObj);
        this.tracks = await Storage.getAllTracks();

        await FirebaseService.submitForReview({
          title,
          artist,
          artistEn,
          artistId,
          album,
          albumId,
          genre,
          ...hymnMeta,
          trackNumber,
          year,
          cover: publicCoverUrl,
          lrc,
          audioUrl: publicAudioUrl,
          audioFileName: (this.selectedAudioFile && this.selectedAudioFile.name) || `${title}.mp3`,
          localSourceTrackId: localTrackId
        });
        FirebaseService.trackEvent('submit_mezmur', {
          submission_type: 'new_song',
          hymn_category: genre || ''
        });

        this.resetTrackFormFields();

        await this.loadTrack(localTrackObj, true);
        this.showTrackList();
        this.switchTab('lyrics');
        this.renderHomePage();
        this.populateTracksModal();
        this.showToast(`"${title}" submitted for review! When approved, the archive version replaces your local draft.`, 4200);
        return;
      } catch (err) {
        console.error('Public upload/publish error:', err);
        if (newlyUploadedR2Urls.length > 0) {
          await FirebaseService.deleteMediaFromR2(newlyUploadedR2Urls).catch(() => { });
          this.uploadedR2AudioUrl = null;
          this.uploadedR2CoverUrl = null;
        }
        this.showFormError(err.message || 'Could not publish/submit Mezmur. Please try again.');
        return;
      } finally {
        this.updatePublicSubmitButtonState();
      }
    }

    // Offline-only Save / Edit Mode
    let coverArt = this.selectedCoverDataUrl;
    if (!coverArt && !this.editingTrackId) {
      coverArt = 'brand/elm-default-cover.svg';
    }
    let discArt = this.selectedCoverDataUrl;
    if (!discArt && !this.editingTrackId) {
      discArt = 'brand/elm-default-cover.svg';
    }

    if (existingTrack) {
      existingTrack.title = title;
      existingTrack.titleEn = title;
      existingTrack.artist = artist;
      existingTrack.artistEn = artistEn;
      existingTrack.artistId = artistId;
      existingTrack.album = album;
      existingTrack.albumId = albumId;
      existingTrack.genre = genre;
      Object.assign(existingTrack, hymnMeta);
      existingTrack.trackNumber = trackNumber;
      existingTrack.year = year;
      existingTrack.lrc = lrc;

      if (this.selectedCoverDataUrl !== null) {
        existingTrack.cover = this.selectedCoverDataUrl || 'brand/elm-default-cover.svg';
        existingTrack.discCenter = this.selectedCoverDataUrl || 'brand/elm-default-cover.svg';
      }

      if (this.selectedAudioFile) {
        existingTrack.audioBlob = this.selectedAudioFile;
      }

      await Storage.saveTrack(existingTrack);
      this.tracks = await Storage.getAllTracks();
      this.rebuildCatalogIndex();

      if (this.currentTrack && this.currentTrack.id === existingTrack.id) {
        await this.loadTrack(existingTrack, this.player.isPlaying);
      }

      this.showTrackList();
      this.renderHomePage();
      this.populateTracksModal();
      return;
    }

    const newTrack = {
      id: `track_${Date.now()}`,
      title: title,
      titleEn: title,
      artist: artist,
      artistEn: artistEn,
      artistId: artistId,
      album: album,
      albumId: albumId,
      genre: genre,
      ...hymnMeta,
      trackNumber: trackNumber,
      year: year,
      cover: coverArt || 'brand/elm-default-cover.svg',
      discCenter: discArt || 'brand/elm-default-cover.svg',
      duration: 180,
      lrc: lrc,
      audioBlob: this.selectedAudioFile,
      publicAudioUrl: '',
      submissionStatus: null
    };

    await Storage.saveTrack(newTrack);
    this.tracks = await Storage.getAllTracks();
    this.rebuildCatalogIndex();

    // Reset inputs
    this.resetTrackFormFields();

    // Load and play
    await this.loadTrack(newTrack, true);
    this.showTrackList();
    this.switchTab('lyrics');
    this.renderHomePage();
    this.populateTracksModal();
    this.showToast(`Saved "${newTrack.title}" to Offline Library 🎵`);
  }

  initPullToRefresh() {
    const indicator = document.getElementById('pullToRefreshIndicator');
    const ptrText = indicator ? indicator.querySelector('.ptr-text') : null;
    const ptrSpinner = indicator ? indicator.querySelector('.ptr-spinner') : null;

    let startX = 0;
    let startY = 0;
    let gestureMode = null; // null | 'vertical' | 'horizontal'
    let activeScrollTab = null;
    let overscrollOffset = 0;
    let isRefreshing = false;
    const threshold = 68;

    const getScrollInfo = (tabEl) => {
      if (!tabEl) return { top: 0, max: 0 };
      const top = tabEl.scrollTop || 0;
      const max = Math.max(0, (tabEl.scrollHeight || 0) - (tabEl.clientHeight || 0));
      return { top, max };
    };

    const applyTabOffset = (tabEl, px, spring = false) => {
      if (!tabEl) return;
      tabEl.classList.toggle('is-overscrolling', !spring && px !== 0);
      tabEl.classList.toggle('is-overscroll-spring', spring);
      const val = px === 0 ? '' : `translate3d(0, ${px.toFixed(1)}px, 0)`;
      for (let i = 0; i < tabEl.children.length; i++) {
        tabEl.children[i].style.transform = val;
      }
    };

    const resetSpring = (tabEl) => {
      if (!tabEl) return;
      applyTabOffset(tabEl, 0, true);
      setTimeout(() => {
        tabEl.classList.remove('is-overscroll-spring', 'is-overscrolling');
      }, 400);
    };

    // Logarithmic rubber-band damping curve for natural elastic resistance
    const rubberBand = (rawPx, maxPx) => {
      const sign = rawPx < 0 ? -1 : 1;
      const abs = Math.abs(rawPx);
      const damped = maxPx * (1 - Math.exp(-abs / (maxPx * 2.1)));
      return sign * damped;
    };

    window.addEventListener('touchstart', (e) => {
      if (isRefreshing || !e.touches || e.touches.length !== 1) return;
      const activeTab = document.querySelector('.tab-view.active');
      if (!activeTab || !['tabViewHome', 'tabViewLibrary', 'tabViewSettings'].includes(activeTab.id)) {
        activeScrollTab = null;
        return;
      }
      if (e.target.closest('#dockedControlsWrapper, .mobile-bottom-nav, .modal-overlay, input, button, select, textarea, .scrubber-track, .elm-dropdown-menu')) {
        activeScrollTab = null;
        return;
      }

      activeScrollTab = activeTab;
      activeScrollTab.classList.remove('is-overscroll-spring');
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      gestureMode = null;
      overscrollOffset = 0;
    }, { passive: true });

    window.addEventListener('touchmove', (e) => {
      if (!activeScrollTab || isRefreshing || !e.touches || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;

      if (!gestureMode) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        gestureMode = Math.abs(dy) > Math.abs(dx) * 1.15 ? 'vertical' : 'horizontal';
      }
      if (gestureMode !== 'vertical') return;

      const { top, max } = getScrollInfo(activeScrollTab);
      const allowRefresh = activeScrollTab.id === 'tabViewHome' || activeScrollTab.id === 'tabViewLibrary';

      if (dy > 0 && top <= 1) {
        // Elastic resistance at top of page
        const resisted = rubberBand(dy * 0.65, 58);
        overscrollOffset = resisted;
        if (!this.isPerfLite) applyTabOffset(activeScrollTab, resisted, false);

        if (indicator && allowRefresh) {
          indicator.classList.add('dragging');
          const pullDist = Math.min(82, dy * 0.45);
          indicator.classList.toggle('is-ready', pullDist >= threshold);
          indicator.style.transform = `translateX(-50%) translateY(${pullDist - 65}px)`;
          indicator.style.opacity = Math.min(1, pullDist / 38);
          if (pullDist >= threshold) {
            if (ptrText) ptrText.textContent = 'Release to refresh';
            if (ptrSpinner) ptrSpinner.style.transform = 'rotate(180deg)';
          } else {
            if (ptrText) ptrText.textContent = 'Pull to refresh';
            if (ptrSpinner) ptrSpinner.style.transform = `rotate(${(pullDist / threshold) * 180}deg)`;
          }
        }
      } else if (dy < 0 && top >= max - 1) {
        // Elastic resistance at bottom end of page
        const resisted = rubberBand(dy * 0.55, 38);
        overscrollOffset = resisted;
        if (!this.isPerfLite) applyTabOffset(activeScrollTab, resisted, false);
      } else if (overscrollOffset !== 0) {
        overscrollOffset = 0;
        applyTabOffset(activeScrollTab, 0, false);
        if (indicator) {
          indicator.classList.remove('dragging', 'is-ready');
          indicator.style.opacity = '0';
          indicator.style.transform = 'translateX(-50%) translateY(-65px)';
        }
      }
    }, { passive: true });

    const finishTouch = async (e) => {
      if (!activeScrollTab) return;
      const tabRef = activeScrollTab;
      activeScrollTab = null;

      if (overscrollOffset !== 0) {
        resetSpring(tabRef);
      }

      if (!indicator || isRefreshing) {
        overscrollOffset = 0;
        return;
      }

      indicator.classList.remove('dragging');
      const touchEndY = e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientY : startY;
      const deltaY = touchEndY - startY;
      const allowRefresh = (tabRef.id === 'tabViewHome' || tabRef.id === 'tabViewLibrary') && gestureMode === 'vertical';
      const pullDist = Math.min(82, deltaY * 0.45);

      if (allowRefresh && overscrollOffset > 0 && pullDist >= threshold) {
        isRefreshing = true;
        indicator.style.transform = 'translateX(-50%) translateY(15px)';
        indicator.style.opacity = '1';
        if (ptrText) ptrText.textContent = 'Refreshing...';
        if (ptrSpinner) ptrSpinner.classList.add('spinning');

        try {
          await this.refreshContent();
          if (ptrText) ptrText.textContent = 'Updated!';
        } catch (err) {
          console.warn('Refresh error:', err);
          if (ptrText) ptrText.textContent = 'Refreshed';
        }

        setTimeout(() => {
          indicator.classList.remove('is-ready');
          indicator.style.transform = 'translateX(-50%) translateY(-65px)';
          indicator.style.opacity = '0';
          if (ptrSpinner) {
            ptrSpinner.classList.remove('spinning');
            ptrSpinner.style.transform = 'rotate(0deg)';
          }
          if (ptrText) ptrText.textContent = 'Pull to refresh';
          isRefreshing = false;
        }, 500);
      } else {
        indicator.classList.remove('is-ready');
        indicator.style.transform = 'translateX(-50%) translateY(-65px)';
        indicator.style.opacity = '0';
      }
      overscrollOffset = 0;
    };

    window.addEventListener('touchend', finishTouch, { passive: true });
    window.addEventListener('touchcancel', finishTouch, { passive: true });
  }

  async refreshContent() {
    await this.loadPublicCatalog();
    if (this.isAdmin) {
      await this.checkPendingSubmissionsCount();
    }
    if (this.currentView === 'home') {
      this.renderHomePage();
    } else if (this.currentView === 'library') {
      this.renderLibraryView();
    } else if (this.currentView === 'settings') {
      this.renderSettingsView();
    }
  }

  async deleteTrack(trackId, { skipConfirm = false } = {}) {
    const existing = this.tracks.find((t) => t.id === trackId);
    if (!existing) return;

    if (!skipConfirm) {
      const isCachedCloud = Boolean(existing.isDownloaded);
      const confirmed = await AppDialog.confirm({
        title: isCachedCloud ? 'Remove Offline Download' : 'Delete Custom Song',
        message: isCachedCloud
          ? `Remove the offline cached copy of "${existing.title || 'this song'}"? You can re-download it anytime.`
          : `Permanently delete custom upload "${existing.title || 'this song'}" from device storage?`,
        confirmText: isCachedCloud ? 'Remove Download' : 'Delete Song',
        danger: !isCachedCloud
      });
      if (!confirmed) return;
    }

    await Storage.deleteTrack(trackId);
    this.tracks = await Storage.getAllTracks();
    this.populateTracksModal();
    this.renderHomePage();
    this.showToast(existing.isDownloaded ? `Removed offline copy of "${existing.title}"` : `Deleted "${existing.title}"`);

    if (this.currentTrack && this.currentTrack.id === trackId) {
      const allAvailable = [...this.publicTracks, ...this.tracks];
      if (allAvailable.length > 0) {
        await this.loadTrack(allAvailable[0], false);
      } else {
        this.renderEmptyLibraryState();
      }
    }
  }

  // --------------------------------------------------------------------------
  // Admin Studio Moderation
  // --------------------------------------------------------------------------
  async loadAdminSubmissions() {
    if (!this.adminSubmissionsList) return;
    this.adminSubmissionsList.innerHTML = `
      <div style="text-align:center; padding:1.5rem; color:var(--color-text-dim);">
        <div style="display:flex; justify-content:center; margin-bottom:0.4rem;">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" class="ptr-spinner spinning" style="color:var(--color-gold);"><circle cx="12" cy="12" r="10" stroke-opacity="0.25"/><path d="M12 2a10 10 0 0 1 10 10"/></svg>
        </div>
        <div style="font-size:0.82rem;">Loading pending submissions...</div>
      </div>
    `;

    try {
      const list = await FirebaseService.getSubmissions();
      this.adminSubmissionsList.innerHTML = '';

      if (this.adminPendingBadge) {
        this.adminPendingBadge.textContent = list.length;
        this.adminPendingBadge.style.display = list.length > 0 ? 'inline-flex' : 'none';
      }
      if (this.adminSubmissionsBadge) {
        this.adminSubmissionsBadge.textContent = list.length;
        this.adminSubmissionsBadge.style.display = list.length > 0 ? 'inline-flex' : 'none';
      }

      if (list.length === 0) {
        this.adminSubmissionsList.innerHTML = `
          <div style="text-align:center; padding:2.5rem; color:var(--color-text-dim); font-size:0.88rem;">
            All caught up! There are currently no pending submissions in the queue.
          </div>
        `;
        return;
      }

      list.forEach(sub => {
        const isEntityEdit = sub.type === 'artist_edit' || sub.type === 'album_edit';
        const isMetadataEdit = sub.type === 'metadata_edit' || isEntityEdit;
        const badgeLabel = sub.type === 'artist_edit'
          ? 'ZEMARI EDIT'
          : (sub.type === 'album_edit' ? 'COLLECTION EDIT' : (sub.type === 'metadata_edit' ? 'COMMUNITY EDIT' : 'NEW MEZMUR'));
        const safeSubTitle = escapeHtml(sub.title || 'Untitled');
        const safeSubArtist = escapeHtml(sub.artist || 'Unknown Zemari');
        const safeOrigTitle = escapeHtml(sub.originalTitle || '');
        const safeOrigArtist = escapeHtml(sub.originalArtist || '');
        const safeSubAlbum = escapeHtml(sub.album || 'Single');
        const safeSubYear = escapeHtml(sub.year || '2024');
        const safeSubEmail = escapeHtml(sub.submittedByEmail || 'Visitor');
        const safeSubNote = escapeHtml(sub.contributorNote || '');
        const safeSubCover = sanitizeUrl(sub.cover);
        const safeAudioFileName = escapeHtml(sub.audioFileName || 'Local File');
        const safeAudioInputVal = escapeHtml(sub.audioUrl && !isMetadataEdit ? sub.audioUrl : (isMetadataEdit ? '' : `${R2_PUBLIC_BASE}/`));
        const safeSubId = escapeHtml(sub.id);
        const extraMetaBits = [
          sub.hymnCategory || sub.genre,
          sub.liturgicalSeason,
          sub.feastOrDedication,
          sub.zemaMode,
          sub.language,
          sub.bio ? `Bio: ${sub.bio}` : '',
          sub.churchDebir ? `ደብር: ${sub.churchDebir}` : '',
          sub.scriptureReference ? `ጥቅስ: ${sub.scriptureReference}` : ''
        ].filter(Boolean).map(v => escapeHtml(v));

        const item = document.createElement('div');
        item.className = 'admin-submission-item';
        item.innerHTML = `
          <div class="submission-meta-row">
            <img src="${safeSubCover}" class="submission-thumb" alt="${safeSubTitle}" crossorigin="anonymous" onerror="this.src='brand/elm-default-cover.svg'">
            <div style="flex:1; min-width:0;">
              <div style="display:flex; align-items:center; gap:0.4rem; flex-wrap:wrap; margin-bottom:2px;">
                ${isMetadataEdit ? `<span style="background:rgba(229,185,90,0.2); color:var(--color-gold); font-size:0.68rem; padding:0.12rem 0.45rem; border-radius:4px; font-weight:700; border:1px solid rgba(229,185,90,0.4);">${badgeLabel}</span>` : `<span style="background:rgba(59,130,246,0.2); color:#93c5fd; font-size:0.68rem; padding:0.12rem 0.45rem; border-radius:4px; font-weight:700;">${badgeLabel}</span>`}
                <span style="font-weight:700; font-size:0.95rem; color:#fff;">${safeSubTitle}${sub.type === 'artist_edit' ? '' : ` - ${safeSubArtist}`}</span>
              </div>
              <div style="font-size:0.75rem; color:var(--color-text-dim);">
                ${isMetadataEdit && safeOrigTitle ? `Original: <span style="color:#d1d5db;">${safeOrigTitle}${safeOrigArtist && safeOrigArtist !== safeOrigTitle ? ` (${safeOrigArtist})` : ''}</span> • ` : ''}
                ${sub.type === 'artist_edit' ? '' : `Collection: ${safeSubAlbum} (${safeSubYear}) • `}By: <b style="color:#fce7b2;">${safeSubEmail}</b>
              </div>
              ${extraMetaBits.length > 0 ? `<div style="font-size:0.72rem; color:#d1d5db; margin-top:3px;">${extraMetaBits.join(' • ')}</div>` : ''}
              ${safeSubNote ? `<div style="font-size:0.73rem; color:#fce7b2; background:rgba(255,255,255,0.04); padding:0.3rem 0.55rem; border-radius:6px; margin-top:4px; border-left:2px solid var(--color-gold);"><b>Contributor Note:</b> ${safeSubNote}</div>` : ''}
              ${isEntityEdit ? '' : `<div style="font-size:0.72rem; color:var(--color-accent); margin-top:3px;">
                ${sub.lrc ? '✓ Timed LRC Lyrics Included' : 'No Lyrics'} • Audio: ${isMetadataEdit ? 'Retains Original Audio Stream' : (sub.audioUrl ? 'Direct Link' : safeAudioFileName)}
              </div>`}
            </div>
          </div>

          <div style="${isEntityEdit ? 'display:none;' : 'display:flex; flex-direction:column; gap:0.4rem;'}">
            <label style="font-size:0.75rem; color:var(--color-gold);">${isMetadataEdit ? 'Audio URL (Optional Override - Leave empty to keep catalog audio):' : 'Cloudflare R2 Audio URL:'}</label>
            <input type="text" class="form-input r2-url-input" value="${safeAudioInputVal}" placeholder="${isMetadataEdit ? 'Leave blank to preserve existing audio file' : `${R2_PUBLIC_BASE}/song.mp3`}" style="font-size:0.8rem; padding:0.4rem 0.6rem;">
          </div>

          <div class="submission-actions-row">
            <div style="${isEntityEdit ? 'display:none;' : 'display:flex; gap:0.4rem;'}">
              <button class="btn-pill btn-sub-preview-audio" style="font-size:0.75rem; padding:0.3rem 0.65rem;">
                Play Preview
              </button>
              <button class="btn-pill btn-sub-preview-lyrics" style="font-size:0.75rem; padding:0.3rem 0.65rem;">
                View Lyrics
              </button>
            </div>
            <div style="display:flex; gap:0.4rem;">
              <button class="btn-pill btn-approve-submission" data-id="${safeSubId}" style="${isMetadataEdit ? 'background:rgba(229,185,90,0.18); border-color:var(--color-gold); color:var(--color-gold); font-weight:700;' : ''}">
                ${isMetadataEdit ? 'Approve &amp; Apply Edits' : 'Approve &amp; Publish'}
              </button>
              <button class="btn-pill btn-reject-submission" data-id="${safeSubId}">
                Reject
              </button>
            </div>
          </div>
        `;

        item.querySelector('.btn-sub-preview-audio').addEventListener('click', () => {
          const url = item.querySelector('.r2-url-input').value.trim();
          this.player.loadTrack({ ...sub, audioUrl: url || sub.audioUrl });
          this.player.play();
        });

        item.querySelector('.btn-sub-preview-lyrics').addEventListener('click', () => {
          AppDialog.alert({
            title: `${sub.title || 'Submission'} — Lyrics Preview`,
            message: sub.lrc ? 'Submitted synchronized LRC lyrics:' : 'No synchronized LRC lyrics attached to this submission.',
            preText: sub.lrc || ''
          });
        });

        item.querySelector('.btn-approve-submission').addEventListener('click', async () => {
          const customUrl = item.querySelector('.r2-url-input').value.trim();
          try {
            await FirebaseService.approveSubmission(sub, customUrl || null);
            item.remove();
            if (sub.localSourceTrackId) {
              await Storage.deleteTrack(sub.localSourceTrackId);
              this.tracks = await Storage.getAllTracks();
            }
            await this.loadPublicCatalog();
            this.checkPendingSubmissionsCount();
            this.refreshR2StorageAudit(false);
            this.renderHomePage();
            this.populateTracksModal();
            this.showToast(
              isMetadataEdit
                ? `Applied edits & lyrics to "${sub.title}"!`
                : `Published "${sub.title}" to Global Catalog!`,
              3400
            );
          } catch (err) {
            AppDialog.alert({
              title: 'Approval Failed',
              message: err.message || 'Unable to approve submission.'
            });
          }
        });

        item.querySelector('.btn-reject-submission').addEventListener('click', async () => {
          const confirmed = await AppDialog.confirm({
            title: 'Reject Submission',
            message: `Reject and delete submission for "${sub.title}"? This will also delete any uploaded audio from Cloudflare R2.`,
            confirmText: 'Reject & Delete',
            danger: true
          });
          if (confirmed) {
            try {
              await FirebaseService.rejectSubmission(sub);
              item.remove();
              this.checkPendingSubmissionsCount();
              this.refreshR2StorageAudit(false);
              this.showToast(`Rejected submission "${sub.title}" and cleaned up R2.`, 3000);
            } catch (err) {
              AppDialog.alert({
                title: 'Rejection Failed',
                message: err.message || 'Check your internet connection.'
              });
            }
          }
        });

        this.adminSubmissionsList.appendChild(item);
      });
    } catch (e) {
      console.warn('Submissions load error:', e);
      this.adminSubmissionsList.innerHTML = `<div style="color:#fca5a5; padding:1rem; text-align:center;">Failed to load submissions: ${escapeHtml(e.message)}</div>`;
    }
  }

  _extractR2Key(urlOrKey) {
    if (!urlOrKey || typeof urlOrKey !== 'string') return '';
    let s = urlOrKey.trim();
    if (s.startsWith('http://') || s.startsWith('https://')) {
      try {
        s = new URL(s).pathname.replace(/^\/+/, '');
      } catch {
        return '';
      }
    }
    try { s = decodeURIComponent(s); } catch { }
    return s.replace(/^\/+/, '');
  }

  async refreshR2StorageAudit(showToastOnComplete = false) {
    if (!this.isAdmin || !this.r2StorageUsageText) return;
    this.r2StorageUsageText.textContent = 'Scanning R2 bucket & checking for orphaned files...';
    if (this.btnRefreshR2Stats) this.btnRefreshR2Stats.disabled = true;

    try {
      const [audit, tracks, artists, albums, submissions] = await Promise.all([
        FirebaseService.listR2Media(),
        FirebaseService.getPublicTracks(),
        FirebaseService.getArtists(),
        FirebaseService.getAlbums(),
        FirebaseService.getSubmissions()
      ]);

      const referencedKeys = new Set();
      const addRef = (val) => {
        if (FirebaseService.isR2Url(val)) {
          const k = this._extractR2Key(val);
          if (k) referencedKeys.add(k);
        }
      };

      (tracks || []).forEach((t) => { addRef(t.audioUrl); addRef(t.cover); addRef(t.discCenter); addRef(t.artistCover); addRef(t.albumCover); });
      (artists || []).forEach((a) => addRef(a.cover));
      (albums || []).forEach((al) => addRef(al.cover));
      (submissions || []).forEach((s) => { addRef(s.audioUrl); addRef(s.cover); addRef(s.discCenter); });

      const nowMs = Date.now();
      const cleanable = [];
      const orphans = [];

      for (const obj of (audit.objects || [])) {
        const key = this._extractR2Key(obj.key);
        if (!key) continue;
        const uploadedMs = obj.uploaded ? new Date(obj.uploaded).getTime() : 0;
        const ageMs = uploadedMs > 0 ? Math.max(0, nowMs - uploadedMs) : 0;
        const size = Number(obj.size) || 0;
        const url = obj.url || '';

        if (key.startsWith('renders/')) {
          cleanable.push({
            key, url, size, uploadedMs, ageMs,
            category: 'render',
            label: 'Video Render',
            reason: 'Cloud Video Studio MP4 export',
            safeJunk: false
          });
          continue;
        }
        if (key.startsWith('render-bg/')) {
          cleanable.push({
            key, url, size, uploadedMs, ageMs,
            category: 'backdrop',
            label: 'Backdrop',
            reason: 'Video Studio custom backdrop media',
            safeJunk: false
          });
          continue;
        }
        if (key.startsWith('render-jobs/')) {
          if (ageMs > 24 * 3600 * 1000) {
            const item = {
              key, url, size, uploadedMs, ageMs,
              category: 'stale_job',
              label: 'Stale Job',
              reason: 'Render job manifest > 24h old',
              safeJunk: true
            };
            cleanable.push(item);
            orphans.push(item);
          }
          continue;
        }
        if (!referencedKeys.has(key)) {
          const isPending = key.startsWith('pending/');
          const item = {
            key, url, size, uploadedMs, ageMs,
            category: isPending ? 'pending' : 'orphan',
            label: isPending ? 'Abandoned Pending' : 'Orphan',
            reason: isPending ? 'Pending upload not linked to any submission' : 'Unreferenced in catalog or submissions',
            safeJunk: true
          };
          cleanable.push(item);
          orphans.push(item);
        }
      }

      this._lastR2Orphans = orphans;
      this._r2CleanableItems = cleanable;
      // Pre-select safe junk by default; preserve any manual selections still present
      const validCleanableKeys = new Set(cleanable.map((c) => c.key));
      const nextSelected = new Set();
      if (this._r2SelectedKeys) {
        this._r2SelectedKeys.forEach((k) => {
          if (validCleanableKeys.has(k)) nextSelected.add(k);
        });
      }
      orphans.forEach((o) => nextSelected.add(o.key));
      this._r2SelectedKeys = nextSelected;

      const orphanBytes = orphans.reduce((acc, o) => acc + (o.size || 0), 0);
      const rendersCount = cleanable.filter((c) => c.category === 'render').length;
      const rendersBytes = cleanable.filter((c) => c.category === 'render').reduce((acc, c) => acc + c.size, 0);
      const backdropsCount = cleanable.filter((c) => c.category === 'backdrop').length;
      const freeLimitBytes = 10 * 1024 * 1024 * 1024;
      const usedPct = Math.min(100, Math.max(0, (audit.totalBytes / freeLimitBytes) * 100));

      if (this.r2StorageProgressFill) {
        this.r2StorageProgressFill.style.width = `${Math.max(audit.totalBytes > 0 ? 1.5 : 0, usedPct).toFixed(1)}%`;
      }

      const pendingInfo = audit.byPrefix?.pending ? ` • ${audit.byPrefix.pending.count} pending` : '';
      const renderInfo = rendersCount > 0 ? ` • ${rendersCount} render${rendersCount === 1 ? '' : 's'} (${formatBytesCompact(rendersBytes)})` : '';
      const backdropInfo = backdropsCount > 0 ? ` • ${backdropsCount} backdrop${backdropsCount === 1 ? '' : 's'}` : '';
      const truncWarn = audit.truncated ? ' • <span style="color:#fcd34d;">List truncated</span>' : '';

      this.r2StorageUsageText.innerHTML =
        `Used: <strong style="color:#fff;">${formatBytesCompact(audit.totalBytes)}</strong> / 10 GB Free (${audit.totalCount} files${pendingInfo}${renderInfo}${backdropInfo})` +
        (orphans.length > 0
          ? ` • <span style="color:#fca5a5;">${orphans.length} junk (${formatBytesCompact(orphanBytes)})</span>`
          : ` • <span style="color:#86efac;">0 orphans</span>`) +
        truncWarn;

      if (this.btnOpenR2Cleaner) {
        this.btnOpenR2Cleaner.style.display = cleanable.length > 0 ? 'inline-flex' : 'none';
        this.btnOpenR2Cleaner.textContent = `Inspect & Clean (${cleanable.length})`;
      }
      if (this.btnCleanR2Orphans) {
        this.btnCleanR2Orphans.style.display = orphans.length > 0 ? 'inline-flex' : 'none';
        this.btnCleanR2Orphans.textContent = `Quick Clean ${orphans.length} Junk (${formatBytesCompact(orphanBytes)})`;
      }
      if (this.r2CleanerDrawer && this.r2CleanerDrawer.style.display !== 'none') {
        this.renderR2CleanerList();
      }
      if (showToastOnComplete) {
        this.showToast(orphans.length > 0
          ? `Found ${orphans.length} junk file(s) (${formatBytesCompact(orphanBytes)}) + ${rendersCount} render(s).`
          : `R2 catalog is clean (${cleanable.length} cleanable studio/render item(s) available).`);
      }
    } catch (err) {
      console.warn('R2 audit error:', err);
      this.r2StorageUsageText.textContent = `R2 scan unavailable: ${err.message || 'Check connection.'}`;
    } finally {
      if (this.btnRefreshR2Stats) this.btnRefreshR2Stats.disabled = false;
    }
  }

  toggleR2CleanerDrawer(forceState = null) {
    if (!this.r2CleanerDrawer) return;
    const isOpen = this.r2CleanerDrawer.style.display !== 'none';
    const nextOpen = forceState === null ? !isOpen : Boolean(forceState);
    this.r2CleanerDrawer.style.display = nextOpen ? 'flex' : 'none';
    if (nextOpen) {
      this.renderR2CleanerList();
    }
  }

  _formatR2Age(ageMs) {
    if (!ageMs || ageMs < 60000) return 'just now';
    const mins = Math.floor(ageMs / 60000);
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    return `${days}d ago`;
  }

  _getFilteredR2CleanerItems() {
    const items = Array.isArray(this._r2CleanableItems) ? this._r2CleanableItems : [];
    const filter = this._r2CleanerFilter || 'all';
    const q = (this._r2CleanerQuery || '').trim().toLowerCase();
    const sort = this._r2CleanerSort || 'size-desc';

    const filtered = items.filter((item) => {
      if (filter !== 'all' && item.category !== filter) return false;
      if (q && !item.key.toLowerCase().includes(q) && !item.label.toLowerCase().includes(q)) return false;
      return true;
    });

    filtered.sort((a, b) => {
      if (sort === 'age-desc') return (a.uploadedMs || 0) - (b.uploadedMs || 0);
      if (sort === 'age-asc') return (b.uploadedMs || 0) - (a.uploadedMs || 0);
      if (sort === 'name-asc') return a.key.localeCompare(b.key);
      return (b.size || 0) - (a.size || 0);
    });
    return filtered;
  }

  _updateR2CleanerSelectionSummary() {
    const items = Array.isArray(this._r2CleanableItems) ? this._r2CleanableItems : [];
    const selected = this._r2SelectedKeys || new Set();
    let count = 0;
    let bytes = 0;
    for (const item of items) {
      if (selected.has(item.key)) {
        count++;
        bytes += item.size || 0;
      }
    }
    if (this.r2CleanerSelectionSummary) {
      this.r2CleanerSelectionSummary.textContent = `${count} file${count === 1 ? '' : 's'} selected (${formatBytesCompact(bytes)} to reclaim)`;
    }
    if (this.btnR2DeleteSelected) {
      this.btnR2DeleteSelected.disabled = count === 0;
      this.btnR2DeleteSelected.textContent = count > 0 ? `Delete ${count} (${formatBytesCompact(bytes)})` : 'Delete Selected';
    }
  }

  renderR2CleanerList() {
    if (!this.r2CleanerList) return;
    const allItems = Array.isArray(this._r2CleanableItems) ? this._r2CleanableItems : [];
    const filter = this._r2CleanerFilter || 'all';
    const selected = this._r2SelectedKeys || new Set();

    if (this.r2CleanerFilters) {
      const counts = {
        all: allItems.length,
        orphan: allItems.filter((i) => i.category === 'orphan').length,
        pending: allItems.filter((i) => i.category === 'pending').length,
        stale_job: allItems.filter((i) => i.category === 'stale_job').length,
        backdrop: allItems.filter((i) => i.category === 'backdrop').length,
        render: allItems.filter((i) => i.category === 'render').length
      };
      const defs = [
        ['all', 'All'],
        ['orphan', 'Orphans'],
        ['pending', 'Abandoned Pending'],
        ['stale_job', 'Stale Jobs'],
        ['backdrop', 'Backdrops'],
        ['render', 'Video Renders']
      ];
      this.r2CleanerFilters.innerHTML = defs
        .filter(([id]) => id === 'all' || counts[id] > 0)
        .map(([id, label]) => `<button type="button" class="r2-filter-chip${filter === id ? ' active' : ''}" data-filter="${id}">${label} (${counts[id]})</button>`)
        .join('');
    }

    const visible = this._getFilteredR2CleanerItems();
    if (visible.length === 0) {
      this.r2CleanerList.innerHTML = `<div style="padding:1rem; text-align:center; font-size:0.76rem; color:var(--color-text-dim);">No R2 files match this filter.</div>`;
      this._updateR2CleanerSelectionSummary();
      return;
    }

    this.r2CleanerList.innerHTML = visible.map((item) => {
      const checked = selected.has(item.key);
      const shortName = item.key.split('/').pop() || item.key;
      const ageLabel = this._formatR2Age(item.ageMs);
      const safeUrl = sanitizeUrl(item.url);
      const openLink = safeUrl
        ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="r2-cleaner-open" onclick="event.stopPropagation()">View</a>`
        : '';
      return `
        <label class="r2-cleaner-row${checked ? ' is-selected' : ''}">
          <input type="checkbox" data-r2-key="${escapeHtml(item.key)}" ${checked ? 'checked' : ''} />
          <div class="r2-cleaner-row-main">
            <div class="r2-cleaner-row-title">
              <span class="r2-cleaner-badge r2-badge-${escapeHtml(item.category)}">${escapeHtml(item.label)}</span>
              <span class="r2-cleaner-key" title="${escapeHtml(item.key)}">${escapeHtml(shortName)}</span>
            </div>
            <div class="r2-cleaner-row-sub" title="${escapeHtml(item.key)}">${escapeHtml(item.reason)} • ${escapeHtml(ageLabel)} • ${escapeHtml(item.key)}</div>
          </div>
          <div class="r2-cleaner-row-right">
            <span class="r2-cleaner-size">${formatBytesCompact(item.size)}</span>
            ${openLink}
          </div>
        </label>
      `;
    }).join('');

    this._updateR2CleanerSelectionSummary();
  }

  async cleanSelectedR2Files(explicitItems = null) {
    const allItems = Array.isArray(this._r2CleanableItems) ? this._r2CleanableItems : [];
    const selectedSet = this._r2SelectedKeys || new Set();
    const targets = Array.isArray(explicitItems)
      ? explicitItems
      : allItems.filter((item) => selectedSet.has(item.key));
    if (targets.length === 0) return;

    const totalBytes = targets.reduce((acc, o) => acc + (o.size || 0), 0);
    const hasRendersOrBackdrops = targets.some((t) => t.category === 'render' || t.category === 'backdrop');
    const previewList = targets.slice(0, 10).map((o) => `[${o.label}] ${o.key} (${formatBytesCompact(o.size)})`).join('\n')
      + (targets.length > 10 ? `\n...and ${targets.length - 10} more` : '');

    const confirmed = await AppDialog.confirm({
      title: 'Clean Selected R2 Files',
      message: `Permanently delete ${targets.length} selected file(s) (${formatBytesCompact(totalBytes)}) from Cloudflare R2?` +
        (hasRendersOrBackdrops ? '\n\nNote: Your selection includes Video Renders or Studio Backdrops.' : '\n\nActive catalog tracks and pending submissions remain protected.'),
      preText: previewList,
      confirmText: `Delete ${targets.length} File${targets.length === 1 ? '' : 's'}`,
      danger: true
    });
    if (!confirmed) return;

    try {
      if (this.btnR2DeleteSelected) {
        this.btnR2DeleteSelected.disabled = true;
        this.btnR2DeleteSelected.textContent = 'Deleting...';
      }
      if (this.btnCleanR2Orphans) {
        this.btnCleanR2Orphans.disabled = true;
        this.btnCleanR2Orphans.textContent = 'Cleaning...';
      }
      const res = await FirebaseService.deleteMediaFromR2(targets.map((o) => o.key), { rawKeys: true });
      const deletedSet = new Set(Array.isArray(res?.deleted) ? res.deleted : []);
      const deletedBytes = targets.filter((t) => deletedSet.has(t.key)).reduce((acc, t) => acc + (t.size || 0), 0);
      const deletedCount = deletedSet.size > 0 ? deletedSet.size : targets.length;
      const failedCount = Array.isArray(res?.failed) ? res.failed.length : 0;

      if (failedCount > 0) {
        this.showToast(`Deleted ${deletedCount} file(s) (${formatBytesCompact(deletedBytes)}), ${failedCount} failed.`, 4000);
      } else {
        this.showToast(`Reclaimed ${formatBytesCompact(deletedBytes || totalBytes)} from ${deletedCount} R2 file(s)!`, 3600);
      }
      await this.refreshR2StorageAudit(false);
    } catch (err) {
      AppDialog.alert({
        title: 'Cleanup Error',
        message: err.message || 'Could not delete selected R2 files.'
      });
    } finally {
      if (this.btnR2DeleteSelected) this.btnR2DeleteSelected.disabled = false;
      if (this.btnCleanR2Orphans) this.btnCleanR2Orphans.disabled = false;
    }
  }

  async cleanOrphanedR2Files() {
    const orphans = Array.isArray(this._lastR2Orphans) ? this._lastR2Orphans : [];
    if (orphans.length === 0) return;
    await this.cleanSelectedR2Files(orphans);
  }

  initLyricsViewPreferences() {
    // Clean up any legacy localStorage keys & classes for removed options
    if (this.appEl) {
      this.appEl.classList.remove(
        'lyrics-bullet-on',
        'lyrics-bullet-off',
        'lyrics-show-timestamps',
        'lyrics-two-tone-on',
        'lyrics-two-tone-off',
        'stage-motion-off'
      );
      this.appEl.removeAttribute('data-stage-backdrop');
      this.appEl.removeAttribute('data-stage-scrim');
    }
    try {
      localStorage.removeItem('ethio_lyrics_bullet_enabled');
      localStorage.removeItem('ethio_lyrics_show_ts');
      localStorage.removeItem('ethio_stage_backdrop');
      localStorage.removeItem('ethio_stage_scrim');
      localStorage.removeItem('ethio_lyrics_two_tone');
      localStorage.removeItem('ethio_stage_motion');
    } catch (e) { }

    // 1. Active Lyric Underline Fill (default: OFF)
    let underlineOn = false;
    try {
      const savedUnderline = localStorage.getItem('ethio_lyrics_underline');
      if (savedUnderline !== null) underlineOn = savedUnderline === '1';
    } catch (e) { }
    this.applyLyricsUnderlineSetting(underlineOn, false);
    if (this.toggleLyricsUnderline) {
      this.toggleLyricsUnderline.checked = underlineOn;
      this.toggleLyricsUnderline.addEventListener('change', (e) => {
        this.applyLyricsUnderlineSetting(!!e.target.checked, true);
      });
    }

    // 1. Lyrics View Mode (synced | sheet)
    let savedMode = 'synced';
    try {
      const raw = localStorage.getItem('ethio_lyrics_view_mode');
      if (raw === 'sheet' || raw === 'synced') savedMode = raw;
    } catch (e) { }
    this.setLyricsViewMode(savedMode, false);
    if (this.selectLyricsViewMode) {
      this.selectLyricsViewMode.value = savedMode;
      this.selectLyricsViewMode.addEventListener('change', (e) => {
        this.setLyricsViewMode(e.target.value, true);
      });
    }

    // 2. Lyrics Text Size (compact | standard | large | xlarge)
    let savedSize = 'standard';
    try {
      const rawSize = localStorage.getItem('ethio_lyrics_font_size');
      if (['compact', 'standard', 'large', 'xlarge'].includes(rawSize)) savedSize = rawSize;
    } catch (e) { }
    this.setLyricsFontSize(savedSize, false);
    if (this.selectLyricsFontSize) {
      this.selectLyricsFontSize.value = savedSize;
      this.selectLyricsFontSize.addEventListener('change', (e) => {
        this.setLyricsFontSize(e.target.value, true);
      });
    }

    // 3. Play on Lyric Tap Toggle (default: ON)
    let playOnClick = true;
    try {
      const savedPlay = localStorage.getItem('ethio_lyrics_play_on_click');
      if (savedPlay !== null) playOnClick = savedPlay === '1';
    } catch (e) { }
    this.applyPlayOnLyricClickSetting(playOnClick, false);
    if (this.togglePlayOnLyricClick) {
      this.togglePlayOnLyricClick.checked = playOnClick;
      this.togglePlayOnLyricClick.addEventListener('change', (e) => {
        this.applyPlayOnLyricClickSetting(!!e.target.checked, true);
      });
    }

    // 4. Auto-Collapse Media Controller
    this.initPlayerAutoCollapse();
  }

  _syncLyricsUnderlineControl() {
    if (!this.toggleLyricsUnderline) return;
    const isClassic = this.themeManager?.currentTheme === 'theme-ethio-classic';
    const row = this.toggleLyricsUnderline.closest('.settings-pref-row');
    this.toggleLyricsUnderline.disabled = isClassic;
    if (isClassic) {
      this.toggleLyricsUnderline.checked = false;
      if (row) {
        row.style.opacity = '0.5';
        row.title = 'Disabled on 1999 Classic theme';
      }
    } else {
      this.toggleLyricsUnderline.checked = Boolean(this.appEl?.classList.contains('lyrics-underline-on'));
      if (row) {
        row.style.opacity = '';
        row.title = '';
      }
    }
  }

  applyLyricsUnderlineSetting(enabled, persist = true) {
    const isClassic = this.themeManager?.currentTheme === 'theme-ethio-classic';
    if (isClassic && enabled) {
      this._syncLyricsUnderlineControl();
      return;
    }
    if (this.appEl) {
      this.appEl.classList.toggle('lyrics-underline-on', !!enabled);
      this.appEl.classList.toggle('lyrics-underline-off', !enabled);
    }
    this._syncLyricsUnderlineControl();
    if (persist) {
      this._lastLocalPrefChangeMs = Date.now();
      try { localStorage.setItem('ethio_lyrics_underline', enabled ? '1' : '0'); } catch (e) { }
      if (this.currentUser) this.pushCloudSyncDebounced();
    }
    if (enabled && this.currentTrack) {
      this._updateActiveLyricSweep(this.player ? this.player.currentTime : 0, this.activeLyricIndex);
    }
  }

  applyPlayOnLyricClickSetting(enabled, persist = true) {
    this._playOnLyricClick = !!enabled;
    if (this.togglePlayOnLyricClick) {
      this.togglePlayOnLyricClick.checked = this._playOnLyricClick;
    }
    if (persist) {
      this._lastLocalPrefChangeMs = Date.now();
      try { localStorage.setItem('ethio_lyrics_play_on_click', this._playOnLyricClick ? '1' : '0'); } catch (e) { }
      if (this.currentUser) this.pushCloudSyncDebounced();
    }
  }

  setLyricsViewMode(mode, persist = true) {
    const valid = mode === 'sheet' ? 'sheet' : 'synced';
    if (this.appEl) {
      this.appEl.classList.remove('lyrics-mode-synced', 'lyrics-mode-focus', 'lyrics-mode-sheet');
      this.appEl.classList.add(`lyrics-mode-${valid}`);
    }
    if (this.selectLyricsViewMode && this.selectLyricsViewMode.value !== valid) {
      this.selectLyricsViewMode.value = valid;
    }
    CustomDropdown.sync(this.selectLyricsViewMode);
    if (persist) {
      this._lastLocalPrefChangeMs = Date.now();
      try { localStorage.setItem('ethio_lyrics_view_mode', valid); } catch (e) { }
      if (this.currentUser) this.pushCloudSyncDebounced();
    }
    requestAnimationFrame(() => {
      this._measureLyricPositions();
      this.syncLyrics(this.player ? this.player.currentTime : 0, true, false);
    });
  }

  setLyricsFontSize(sizeKey, persist = true) {
    const valid = ['compact', 'standard', 'large', 'xlarge'].includes(sizeKey) ? sizeKey : 'standard';
    if (this.appEl) {
      this.appEl.classList.remove('lyrics-size-compact', 'lyrics-size-standard', 'lyrics-size-large', 'lyrics-size-xlarge');
      this.appEl.classList.add(`lyrics-size-${valid}`);
    }
    if (this.selectLyricsFontSize && this.selectLyricsFontSize.value !== valid) {
      this.selectLyricsFontSize.value = valid;
    }
    CustomDropdown.sync(this.selectLyricsFontSize);
    if (persist) {
      this._lastLocalPrefChangeMs = Date.now();
      try { localStorage.setItem('ethio_lyrics_font_size', valid); } catch (e) { }
      if (this.currentUser) this.pushCloudSyncDebounced();
    }
    requestAnimationFrame(() => {
      this._measureLyricPositions();
      this.syncLyrics(this.player ? this.player.currentTime : 0, true, false);
    });
  }

  _syncPlayerDockMode() {
    if (!this.playerBarDock) return;
    const isBrowseTab = this.currentView !== 'lyrics';
    const shouldMini = Boolean(this._compactDockEnabled && isBrowseTab);
    this.playerBarDock.classList.toggle('is-collapsed', shouldMini);
    if (this.appEl) this.appEl.classList.toggle('dock-is-mini', shouldMini);
    if (this.btnDockCollapse) {
      this.btnDockCollapse.title = shouldMini ? 'Expand Player Controls' : 'Minimize Player';
    }
  }

  initPlayerAutoCollapse() {
    let enabled = typeof window !== 'undefined' ? window.innerWidth <= 820 : false;
    try {
      const saved = localStorage.getItem('ethio_player_mini_browse');
      if (saved !== null) {
        enabled = saved === '1';
      } else {
        const legacy = localStorage.getItem('ethio_player_compact_dock');
        if (legacy !== null) enabled = legacy === '1';
      }
      localStorage.removeItem('ethio_player_dock_collapsed');
    } catch (e) { }
    this._compactDockEnabled = enabled;
    this._autoCollapseEnabled = enabled;

    if (this.toggleAutoCollapsePlayer) {
      this.toggleAutoCollapsePlayer.checked = enabled;
      this.toggleAutoCollapsePlayer.addEventListener('change', (e) => {
        this.applyPlayerAutoCollapseSetting(!!e.target.checked, true);
      });
    }

    this._syncPlayerDockMode();
  }

  applyPlayerAutoCollapseSetting(enabled, persist = true) {
    this._compactDockEnabled = !!enabled;
    this._autoCollapseEnabled = this._compactDockEnabled;
    if (this.toggleAutoCollapsePlayer) {
      this.toggleAutoCollapsePlayer.checked = this._compactDockEnabled;
    }
    if (persist) {
      this._lastLocalPrefChangeMs = Date.now();
      try { localStorage.setItem('ethio_player_mini_browse', this._compactDockEnabled ? '1' : '0'); } catch (err) { }
      if (this.currentUser) this.pushCloudSyncDebounced();
    }
    this._syncPlayerDockMode();
  }

  applyLyricsFontStyleSetting(fontStyle, persist = true) {
    const valid = LYRICS_FONT_STYLES.some((f) => f.id === fontStyle) ? fontStyle : 'poster-black';
    if (this.appEl) this.appEl.setAttribute('data-font-style', valid);
    if (this.selectLyricsFontStyle && this.selectLyricsFontStyle.value !== valid) {
      this.selectLyricsFontStyle.value = valid;
    }
    CustomDropdown.sync(this.selectLyricsFontStyle);
    if (persist) {
      this._lastLocalPrefChangeMs = Date.now();
      try { localStorage.setItem('ethio_lyrics_font_style', valid); } catch { }
      if (this.currentUser) this.pushCloudSyncDebounced();
    }
    requestAnimationFrame(() => {
      this._measureLyricPositions();
      this.syncLyrics(this.player ? this.player.currentTime : 0, true, false);
    });
  }

  _syncSettingsAudioFxUI() {
    const fx = this.player?.equalizer?.fx || normalizeAudioFxOptions({ preset: 'original' });
    const presetMeta = AUDIO_FX_PRESETS[fx.preset] || AUDIO_FX_PRESETS.original;
    if (this.settingsAudioFxBadge) {
      this.settingsAudioFxBadge.textContent = presetMeta.label;
    }
    if (this.settingsAudioFxChips) {
      this.settingsAudioFxChips.querySelectorAll('[data-settings-fx]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.settingsFx === fx.preset);
      });
    }
    if (this.settingsAudioSpeed) {
      this.settingsAudioSpeed.value = fx.speedRate.toFixed(2);
    }
    if (this.settingsAudioSpeedVal) {
      this.settingsAudioSpeedVal.textContent = `${fx.speedRate.toFixed(2)}x`;
    }
    if (this.selectSettingsReverb) {
      this.selectSettingsReverb.value = fx.reverbLevel;
      CustomDropdown.sync(this.selectSettingsReverb);
    }
    if (this.toggleSettingsPitchShift) {
      this.toggleSettingsPitchShift.checked = Boolean(fx.shiftPitch);
    }
    if (this.toggleSettings8d) {
      this.toggleSettings8d.checked = Boolean(fx.spatial8d);
    }
  }

  applyLiveAudioFx(rawFx, persistCloud = true) {
    if (!this.player) return;
    const applied = this.player.setAudioFx(rawFx);
    this._syncSettingsAudioFxUI();
    if (persistCloud && this.currentUser) {
      this._lastLocalPrefChangeMs = Date.now();
      this.pushCloudSyncDebounced();
    }
    return applied;
  }

  initSettingsAudioFx() {
    this._syncSettingsAudioFxUI();
    if (this.settingsAudioFxChips) {
      this.settingsAudioFxChips.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-settings-fx]');
        if (!chip) return;
        const presetId = chip.dataset.settingsFx;
        const p = AUDIO_FX_PRESETS[presetId] || AUDIO_FX_PRESETS.original;
        this.applyLiveAudioFx({ ...p, preset: presetId });
        const needsCors = p.reverbLevel !== 'none' || p.warmthPreset !== 'flat' || p.spatial8d;
        if (needsCors && !this.player.isCorsSafeStream()) {
          this.showToast(`${p.label} saved — speed works everywhere, reverb/EQ applies to offline & CORS streams`, 2600);
        } else {
          this.showToast(`Mastering: ${p.label}`, 1600);
        }
      });
    }
    const readManualFx = () => {
      const prev = this.player?.equalizer?.fx || AUDIO_FX_PRESETS.original;
      return {
        preset: prev.preset,
        speedRate: this.settingsAudioSpeed ? Number(this.settingsAudioSpeed.value) : prev.speedRate,
        shiftPitch: this.toggleSettingsPitchShift ? Boolean(this.toggleSettingsPitchShift.checked) : prev.shiftPitch,
        reverbLevel: this.selectSettingsReverb ? this.selectSettingsReverb.value : prev.reverbLevel,
        warmthPreset: prev.warmthPreset,
        spatial8d: this.toggleSettings8d ? Boolean(this.toggleSettings8d.checked) : prev.spatial8d
      };
    };
    if (this.settingsAudioSpeed) {
      this.settingsAudioSpeed.addEventListener('input', () => {
        if (this.settingsAudioSpeedVal) {
          this.settingsAudioSpeedVal.textContent = `${Number(this.settingsAudioSpeed.value).toFixed(2)}x`;
        }
        this.applyLiveAudioFx(readManualFx(), false);
      });
      this.settingsAudioSpeed.addEventListener('change', () => {
        this.applyLiveAudioFx(readManualFx(), true);
      });
    }
    if (this.selectSettingsReverb) {
      this.selectSettingsReverb.addEventListener('change', () => {
        this.applyLiveAudioFx(readManualFx(), true);
      });
    }
    if (this.toggleSettingsPitchShift) {
      this.toggleSettingsPitchShift.addEventListener('change', () => {
        this.applyLiveAudioFx(readManualFx(), true);
      });
    }
    if (this.toggleSettings8d) {
      this.toggleSettings8d.addEventListener('change', () => {
        this.applyLiveAudioFx(readManualFx(), true);
      });
    }
    if (this.btnSettingsResetAudioFx) {
      this.btnSettingsResetAudioFx.addEventListener('click', () => {
        this.applyLiveAudioFx({ ...AUDIO_FX_PRESETS.original, preset: 'original' }, true);
        if (this.selectEqPreset) {
          this.selectEqPreset.value = 'flat';
          CustomDropdown.sync(this.selectEqPreset);
        }
        this.player?.setEqPreset('flat');
        this.showToast('Audio FX & EQ reset to Original Master', 1800);
      });
    }
  }

  initThemeSystem() {
    if (!this.themeOptionsList) return;
    this.themeOptionsList.innerHTML = '';

    // Apply the saved theme to app element immediately on startup
    this.themeManager.applyTheme(this.themeManager.currentTheme);

    const curTheme = THEMES.find(t => t.id === this.themeManager.currentTheme) || THEMES[0];
    const badgeLabel = document.getElementById('activeThemeBadgeLabel');
    const descText = document.getElementById('themeDescText');
    if (badgeLabel && curTheme) {
      badgeLabel.textContent = curTheme.name;
    }
    if (descText && curTheme) {
      descText.textContent = curTheme.description;
    }

    THEMES.forEach(t => {
      const card = document.createElement('button');
      card.type = 'button';
      const isActive = this.themeManager.currentTheme === t.id;
      card.className = `theme-compact-card ${isActive ? 'active' : ''}`;
      card.dataset.themeId = t.id;
      card.innerHTML = `
        <span class="screen-thumb ${escapeHtml(t.thumbClass || 'screen-thumb-kinetic')}" aria-hidden="true"></span>
        <div class="theme-compact-name">${escapeHtml(t.name)}</div>
        <span class="theme-compact-badge">${escapeHtml(t.badge)}</span>
      `;
      card.title = `${t.name}: ${t.description}`;

      card.addEventListener('click', () => {
        this._lastLocalPrefChangeMs = Date.now();
        this.themeManager.applyTheme(t.id);
        document.querySelectorAll('.theme-compact-card').forEach(c => c.classList.remove('active'));
        card.classList.add('active');
        if (badgeLabel) badgeLabel.textContent = t.name;
        if (descText) descText.textContent = t.description;
        if (this.currentUser) {
          this.pushCloudSyncDebounced(300);
        }
        FirebaseService.trackEvent('theme_change', {
          theme_id: t.id,
          theme_name: t.name
        });
        requestAnimationFrame(() => {
          this._measureLyricPositions();
          if (this.currentView === 'stage' || this.currentView === 'lyrics') {
            this.syncLyrics(this.player ? this.player.currentTime : 0, true, false);
          }
        });
      });
      this.themeOptionsList.appendChild(card);
    });

    // Hydrate Ethiopic Typeface setting
    let savedFontStyle = 'poster-black';
    try {
      const rawFs = localStorage.getItem('ethio_lyrics_font_style');
      if (rawFs) savedFontStyle = rawFs;
    } catch { }

    this.applyLyricsFontStyleSetting(savedFontStyle, false);
    if (!this._themeSystemListenersBound) {
      this._themeSystemListenersBound = true;
      if (this.selectLyricsFontStyle) {
        this.selectLyricsFontStyle.addEventListener('change', (e) => {
          this._lastLocalPrefChangeMs = Date.now();
          this.applyLyricsFontStyleSetting(e.target.value, true);
        });
      }

      // Keep active theme state in sync if cloud sync or anything else changes theme
      this.themeManager.onThemeChange((theme) => {
        document.querySelectorAll('.theme-compact-card').forEach(c => {
          c.classList.toggle('active', c.dataset.themeId === theme.id);
        });
        if (badgeLabel) badgeLabel.textContent = theme.name;
        if (descText) descText.textContent = theme.description;
        this._syncLyricsUnderlineControl();
      });
    }
    this._syncLyricsUnderlineControl();
  }

  _detectAutoPerformanceLite() {
    const reasons = [];
    try {
      if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        reasons.push('reduced-motion preference');
      }
    } catch (e) { }

    try {
      if (typeof navigator !== 'undefined') {
        if (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4) {
          reasons.push(`${navigator.hardwareConcurrency} CPU cores`);
        }
        if (navigator.deviceMemory && navigator.deviceMemory <= 4) {
          reasons.push(`${navigator.deviceMemory}GB RAM`);
        }
      }
    } catch (e) { }

    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
      if (!gl) {
        reasons.push('no WebGL hardware acceleration');
      } else {
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        if (dbg) {
          const renderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
          if (/swiftshader|llvmpipe|software|basic render|mesa offscreen/i.test(renderer)) {
            reasons.push('software GPU rasterizer');
          }
        }
      }
    } catch (e) { }

    return {
      isLite: reasons.length > 0,
      reason: reasons.join(', ')
    };
  }

  initPerformanceMode() {
    let saved = 'auto';
    try {
      const raw = localStorage.getItem('ethio_perf_mode');
      if (raw === 'auto' || raw === 'high' || raw === 'lite') {
        saved = raw;
      }
    } catch (e) { }

    this._perfAutoInfo = this._detectAutoPerformanceLite();
    this.perfModeSetting = saved;
    this.applyPerformanceMode();

    try {
      if (window.matchMedia) {
        const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
        if (mq && mq.addEventListener) {
          mq.addEventListener('change', () => {
            if (this.perfModeSetting === 'auto') {
              this._perfAutoInfo = this._detectAutoPerformanceLite();
              this.applyPerformanceMode();
            }
          });
        }
      }
    } catch (e) { }
  }

  setPerformanceMode(mode) {
    if (mode !== 'auto' && mode !== 'high' && mode !== 'lite') mode = 'auto';
    this.perfModeSetting = mode;
    try {
      localStorage.setItem('ethio_perf_mode', mode);
    } catch (e) { }
    this.applyPerformanceMode();
    const label = this.isPerfLite ? 'Lite (Potato PC)' : 'High Quality';
    this.showToast(`Performance mode: ${mode === 'auto' ? `Auto → ${label}` : label}`);
  }

  applyPerformanceMode() {
    let resolvedLite = false;
    if (this.isRenderMode) {
      resolvedLite = false;
    } else if (this.perfModeSetting === 'lite') {
      resolvedLite = true;
    } else if (this.perfModeSetting === 'high') {
      resolvedLite = false;
    } else {
      resolvedLite = !!(this._perfAutoInfo && this._perfAutoInfo.isLite);
    }

    this.isPerfLite = resolvedLite;
    if (this.appEl) {
      this.appEl.classList.toggle('perf-lite', resolvedLite);
    }
    if (this.player && this.player.setTickIntervalMs) {
      this.player.setTickIntervalMs(resolvedLite ? 100 : 50);
    }
    if (this.ambientParticles) {
      this.ambientParticles.setEnabled(!resolvedLite);
      this.ambientParticles.setActiveContext({
        isLyricsTab: this.currentView === 'lyrics',
        isPlaying: !!(this.player && this.player.isPlaying)
      });
    }

    if (this.perfModeGroup) {
      this.perfModeGroup.querySelectorAll('.perf-mode-btn[data-perf-mode]').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-perf-mode') === this.perfModeSetting);
      });
    }
    if (this.perfModeResolvedBadge) {
      if (this.perfModeSetting === 'auto') {
        this.perfModeResolvedBadge.textContent = resolvedLite ? 'Auto • Lite' : 'Auto • High';
      } else {
        this.perfModeResolvedBadge.textContent = resolvedLite ? 'Lite' : 'High Quality';
      }
    }
    if (this.perfModeStatusNote) {
      if (this.perfModeSetting === 'auto') {
        this.perfModeStatusNote.textContent = resolvedLite
          ? `Auto selected Lite Mode (${this._perfAutoInfo.reason || 'low-spec hardware detected'}) to keep Chrome smooth.`
          : 'Auto selected High Quality Mode (hardware acceleration detected).';
      } else if (resolvedLite) {
        this.perfModeStatusNote.textContent = 'Lite Mode active: blur filters, floating particles, and decorative animations are disabled.';
      } else {
        this.perfModeStatusNote.textContent = 'High Quality Mode active: glass blur and Lyrics stage particles enabled.';
      }
    }
  }

  // --------------------------------------------------------------------------
  // Cross-Device Cloud Sync Engine (Favorites, History, Themes & Playlists)
  // --------------------------------------------------------------------------
  async initCloudSync(userId) {
    if (!userId) return;

    if (this.syncStatusBadge) {
      this.syncStatusBadge.textContent = 'Syncing...';
    }

    try {
      // 1. Fetch remote cloud state from Firestore
      const remoteData = await FirebaseService.getUserSync(userId);

      if (remoteData) {
        // Merge favorites (Union of local and remote)
        const localFavs = Storage.getFavorites() || [];
        const remoteFavs = Array.isArray(remoteData.favorites) ? remoteData.favorites : [];
        const mergedFavs = Array.from(new Set([...remoteFavs, ...localFavs]));
        this.favorites = mergedFavs;
        Storage.setFavorites(mergedFavs);

        // Merge recently played (Combine preserving order)
        const localRecent = Storage.getRecentlyPlayed() || [];
        const remoteRecent = Array.isArray(remoteData.recentlyPlayed) ? remoteData.recentlyPlayed : [];
        const mergedRecent = Array.from(new Set([...remoteRecent, ...localRecent])).slice(0, 30);
        this.recentlyPlayed = mergedRecent;
        Storage.setRecentlyPlayed(mergedRecent);

        // Merge custom playlists by id (preferring newer updatedAt)
        if (Array.isArray(remoteData.playlists)) {
          const localPlaylists = Storage.getPlaylists() || [];
          const mergedMap = new Map();
          for (const pl of localPlaylists) {
            if (pl && pl.id) mergedMap.set(pl.id, pl);
          }
          for (const pl of remoteData.playlists) {
            if (!pl || !pl.id) continue;
            const existing = mergedMap.get(pl.id);
            if (!existing || (pl.updatedAt || 0) > (existing.updatedAt || 0)) {
              mergedMap.set(pl.id, pl);
            }
          }
          const mergedPlaylists = Array.from(mergedMap.values());
          this.playlists = mergedPlaylists;
          Storage.setPlaylists(mergedPlaylists);
        }

        const hasPendingAtInit = Boolean(
          this._cloudSyncTimer ||
          (this._lastLocalPrefChangeMs && (Date.now() - this._lastLocalPrefChangeMs) < 10000)
        );

        // Sync preferred theme if stored (normalize legacy IDs)
        if (remoteData.preferredTheme) {
          const normalizedRemote = normalizeStageThemeId(remoteData.preferredTheme);
          this._lastRemoteTheme = normalizedRemote;
          if (!hasPendingAtInit && normalizedRemote !== this.themeManager.currentTheme) {
            this.themeManager.applyTheme(normalizedRemote);
            const badgeLabel = document.getElementById('activeThemeBadgeLabel');
            const tObj = THEMES.find(t => t.id === normalizedRemote);
            if (badgeLabel && tObj) badgeLabel.textContent = tObj.name;
          }
        } else {
          this._lastRemoteTheme = this.themeManager.currentTheme;
        }

        // Sync Lyrics & Player Display preferences
        this._lastRemotePrefsSnapshot = this._serializeDisplayPrefs(remoteData);
        if (!hasPendingAtInit) {
          this.applyRemoteDisplayPrefs(remoteData);
        }

        // Push combined state back to cloud so both sides are completely reconciled
        await this.pushCloudSync(false);
      } else {
        // No remote document yet; push initial local state
        this._lastRemoteTheme = this.themeManager.currentTheme;
        await this.pushCloudSync(false);
      }

      if (this.syncStatusBadge) {
        this.syncStatusBadge.textContent = 'Real-Time Active';
      }
      if (this.lastSyncedTimeLabel) {
        this.lastSyncedTimeLabel.textContent = `Last synced: ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
      }

      this.updateFavoriteButtonsState();
      this.renderHomePage();

      // 2. Subscribe to real-time changes across devices
      if (this.userSyncUnsubscribe) {
        this.userSyncUnsubscribe();
      }

      this.userSyncUnsubscribe = FirebaseService.subscribeUserSync(userId, (remote, meta) => {
        if (!remote) return;
        let changed = false;

        if (Array.isArray(remote.favorites)) {
          const currentStr = JSON.stringify(this.favorites);
          const remoteStr = JSON.stringify(remote.favorites);
          if (currentStr !== remoteStr) {
            this.favorites = remote.favorites;
            Storage.setFavorites(remote.favorites);
            changed = true;
          }
        }

        if (Array.isArray(remote.recentlyPlayed)) {
          const currentStr = JSON.stringify(this.recentlyPlayed);
          const remoteStr = JSON.stringify(remote.recentlyPlayed);
          if (currentStr !== remoteStr) {
            this.recentlyPlayed = remote.recentlyPlayed;
            Storage.setRecentlyPlayed(remote.recentlyPlayed);
            changed = true;
          }
        }

        if (Array.isArray(remote.playlists)) {
          const currentPlStr = JSON.stringify(this.playlists);
          const remotePlStr = JSON.stringify(remote.playlists);
          if (currentPlStr !== remotePlStr) {
            this.playlists = remote.playlists;
            Storage.setPlaylists(remote.playlists);
            changed = true;
            if (this.currentView === 'library' && this.currentLibraryTab === 'playlists') {
              this.renderPlaylists();
            }
          }
        }

        const hasPendingLocalPref = Boolean(
          this.isSyncing ||
          this._cloudSyncTimer ||
          meta?.hasPendingWrites ||
          (this._lastLocalPrefChangeMs && (Date.now() - this._lastLocalPrefChangeMs) < 8000)
        );

        if (!hasPendingLocalPref && remote.preferredTheme) {
          const normalizedRemote = normalizeStageThemeId(remote.preferredTheme);
          const remoteThemeChanged = this._lastRemoteTheme !== null && normalizedRemote !== this._lastRemoteTheme;
          this._lastRemoteTheme = normalizedRemote;
          if (remoteThemeChanged && normalizedRemote !== this.themeManager.currentTheme) {
            this.themeManager.applyTheme(normalizedRemote);
            const badgeLabel = document.getElementById('activeThemeBadgeLabel');
            const tObj = THEMES.find(t => t.id === normalizedRemote);
            if (badgeLabel && tObj) badgeLabel.textContent = tObj.name;
          }
        }

        if (!hasPendingLocalPref) {
          const nextRemotePrefs = this._serializeDisplayPrefs(remote);
          if (this._lastRemotePrefsSnapshot !== null && nextRemotePrefs !== this._lastRemotePrefsSnapshot) {
            this.applyRemoteDisplayPrefs(remote);
          }
          this._lastRemotePrefsSnapshot = nextRemotePrefs;
        }

        if (this.lastSyncedTimeLabel) {
          this.lastSyncedTimeLabel.textContent = `Last synced: ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
        }

        if (changed) {
          this.updateFavoriteButtonsState();
          if (this.activeFilter === 'favorites' || this.activeFilter === 'recent') {
            this.renderHomePage();
          }
        }
      });
    } catch (e) {
      console.warn('initCloudSync error:', e);
      if (this.syncStatusBadge) {
        this.syncStatusBadge.textContent = 'Offline (Local)';
      }
    }
  }

  _serializeDisplayPrefs(remote) {
    if (!remote || typeof remote !== 'object') return '{}';
    return JSON.stringify({
      lyricsViewMode: remote.lyricsViewMode ?? null,
      lyricsFontSize: remote.lyricsFontSize ?? null,
      lyricsPlayOnClick: typeof remote.lyricsPlayOnClick === 'boolean' ? remote.lyricsPlayOnClick : null,
      playerAutoCollapse: typeof remote.playerAutoCollapse === 'boolean' ? remote.playerAutoCollapse : null,
      lyricsFontStyle: remote.lyricsFontStyle ?? null,
      lyricsUnderline: typeof remote.lyricsUnderline === 'boolean' ? remote.lyricsUnderline : null,
      eqPreset: remote.eqPreset ?? null,
      liveAudioFx: remote.liveAudioFx ?? null
    });
  }

  applyRemoteDisplayPrefs(remote) {
    if (!remote || typeof remote !== 'object') return;
    if (remote.lyricsViewMode === 'synced' || remote.lyricsViewMode === 'sheet') {
      this.setLyricsViewMode(remote.lyricsViewMode, false);
      try { localStorage.setItem('ethio_lyrics_view_mode', remote.lyricsViewMode); } catch (e) { }
    }
    if (['compact', 'standard', 'large', 'xlarge'].includes(remote.lyricsFontSize)) {
      this.setLyricsFontSize(remote.lyricsFontSize, false);
      try { localStorage.setItem('ethio_lyrics_font_size', remote.lyricsFontSize); } catch (e) { }
    }
    if (typeof remote.lyricsPlayOnClick === 'boolean') {
      this.applyPlayOnLyricClickSetting(remote.lyricsPlayOnClick, false);
      try { localStorage.setItem('ethio_lyrics_play_on_click', remote.lyricsPlayOnClick ? '1' : '0'); } catch (e) { }
    }
    if (typeof remote.playerAutoCollapse === 'boolean') {
      this.applyPlayerAutoCollapseSetting(remote.playerAutoCollapse, false);
      try { localStorage.setItem('ethio_player_mini_browse', remote.playerAutoCollapse ? '1' : '0'); } catch (e) { }
    }
    if (typeof remote.lyricsFontStyle === 'string') {
      this.applyLyricsFontStyleSetting(remote.lyricsFontStyle, false);
      try { localStorage.setItem('ethio_lyrics_font_style', remote.lyricsFontStyle); } catch (e) { }
    }
    if (typeof remote.lyricsUnderline === 'boolean') {
      this.applyLyricsUnderlineSetting(remote.lyricsUnderline, false);
      try { localStorage.setItem('ethio_lyrics_underline', remote.lyricsUnderline ? '1' : '0'); } catch (e) { }
    }
    if (remote.liveAudioFx && typeof remote.liveAudioFx === 'object') {
      this.applyLiveAudioFx(remote.liveAudioFx, false);
    }
    if (typeof remote.eqPreset === 'string' && this.player) {
      this.player.setEqPreset(remote.eqPreset);
      if (this.selectEqPreset) {
        this.selectEqPreset.value = this.player.equalizer?.preset || 'flat';
        CustomDropdown.sync(this.selectEqPreset);
      }
    }
  }

  async pushCloudSync(updateBadge = true) {
    if (!this.currentUser) return false;
    try {
      this.isSyncing = true;
      const syncData = {
        favorites: Storage.getFavorites(),
        recentlyPlayed: Storage.getRecentlyPlayed(),
        playlists: Storage.getPlaylists(),
        preferredTheme: this.themeManager.currentTheme,
        lastActiveTrackId: this.currentTrack ? this.currentTrack.id : null,
        lyricsViewMode: this.appEl?.classList.contains('lyrics-mode-sheet') ? 'sheet' : 'synced',
        lyricsFontSize: (this.selectLyricsFontSize && this.selectLyricsFontSize.value) || 'standard',
        lyricsPlayOnClick: this._playOnLyricClick !== false,
        playerAutoCollapse: !!this._autoCollapseEnabled,
        lyricsFontStyle: (this.appEl && this.appEl.getAttribute('data-font-style')) || 'poster-black',
        lyricsUnderline: this.appEl ? this.appEl.classList.contains('lyrics-underline-on') : false,
        eqPreset: this.player?.equalizer?.preset || 'flat',
        liveAudioFx: this.player?.equalizer?.fx || { preset: 'original' }
      };

      const res = await FirebaseService.saveUserSync(this.currentUser.uid, syncData);
      if (!res || !res.ok) {
        return false;
      }

      this._lastRemoteTheme = syncData.preferredTheme;
      if (!res.usedFallback) {
        this._lastRemotePrefsSnapshot = this._serializeDisplayPrefs(syncData);
      }

      if (updateBadge && this.lastSyncedTimeLabel) {
        this.lastSyncedTimeLabel.textContent = `Last synced: ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
      }
      return true;
    } catch (e) {
      console.warn('pushCloudSync error:', e);
      return false;
    } finally {
      this.isSyncing = false;
    }
  }

  pushCloudSyncDebounced(delayMs = 1200) {
    if (!this.currentUser) return;
    if (this._cloudSyncTimer) clearTimeout(this._cloudSyncTimer);
    this._cloudSyncTimer = setTimeout(() => {
      this._cloudSyncTimer = null;
      this.pushCloudSync(true);
    }, Math.max(100, Number(delayMs) || 1200));
  }

  async triggerManualSync() {
    if (!this.currentUser) {
      AppDialog.alert({
        title: 'Sign In Required',
        message: 'Sign in with Google to sync your favorites, playlists, and settings across devices.'
      });
      return;
    }
    if (this.syncNowIcon) this.syncNowIcon.classList.add('sync-spinning');
    if (this.syncStatusBadge) {
      this.syncStatusBadge.textContent = 'Syncing...';
    }

    try {
      const ok = await this.pushCloudSync(true);
      if (this.syncStatusBadge) {
        this.syncStatusBadge.textContent = ok ? 'Synced!' : 'Sync Error';
        setTimeout(() => {
          if (this.syncStatusBadge) this.syncStatusBadge.textContent = 'Real-Time Active';
        }, 1500);
      }
    } catch (err) {
      if (this.syncStatusBadge) this.syncStatusBadge.textContent = 'Sync Error';
    } finally {
      if (this.syncNowIcon) this.syncNowIcon.classList.remove('sync-spinning');
    }
  }

  toggleTrackFavorite(trackId) {
    if (!trackId) return;
    const isNowFav = Storage.toggleFavorite(trackId);
    this.favorites = Storage.getFavorites();
    this.updateFavoriteButtonsState();

    if (this.currentUser) {
      this.pushCloudSyncDebounced();
    }

    this.renderHomePage();
    return isNowFav;
  }

  updateFavoriteButtonsState() {
    const track = this.currentTrack || (this.publicTracks.length > 0 ? this.publicTracks[0] : (this.tracks.length > 0 ? this.tracks[0] : null));
    const isFav = track ? Storage.isFavorite(track.id) : false;

    [this.btnDockFavorite].forEach(btn => {
      if (!btn) return;
      if (isFav) {
        btn.classList.add('is-favorite');
        btn.title = 'Remove from Favorites';
      } else {
        btn.classList.remove('is-favorite');
        btn.title = 'Add to Favorites';
      }
    });

    if (this._detailTrack && this.btnDetailToggleFavorite) {
      const isDetailFav = Storage.isFavorite(this._detailTrack.id);
      this.btnDetailToggleFavorite.classList.toggle('is-favorite', isDetailFav);
      if (this.detailFavLabel) this.detailFavLabel.textContent = isDetailFav ? 'Favorited' : 'Favorite';
    }
  }

  // --------------------------------------------------------------------------
  // Full-Size Artwork Lightbox
  // --------------------------------------------------------------------------
  openArtworkLightbox(src, caption = '') {
    if (!this.artworkLightboxModal || !this.artworkLightboxImg) return;
    this.artworkLightboxImg.src = src || 'brand/elm-default-cover.svg';
    if (this.artworkLightboxCaption) {
      this.artworkLightboxCaption.textContent = caption;
      this.artworkLightboxCaption.style.display = caption ? 'block' : 'none';
    }
    this.artworkLightboxModal.classList.add('active');
  }

  // --------------------------------------------------------------------------
  // Song Details Modal & Lyric Excerpt Preview
  // --------------------------------------------------------------------------
  closeSongDetailsModal({ skipUrlSync = false } = {}) {
    if (this.songDetailsModal) {
      this.songDetailsModal.classList.remove('active');
    }
    if (!skipUrlSync && typeof window !== 'undefined' && !this.isRenderMode && !this._isApplyingRoute) {
      const pathNow = window.location.pathname || '/';
      if (pathNow.startsWith('/mezmurs/')) {
        const returnPath = (this._preDetailsReturnUrl && !this._preDetailsReturnUrl.startsWith('/mezmurs/'))
          ? this._preDetailsReturnUrl
          : '/mezmurs';
        const returnRoute = parseRoute(returnPath);
        this._syncUrl(returnRoute, { replace: true });
      }
    }
  }

  async openSongDetails(track, { skipUrlSync = false } = {}) {
    if (!track || !this.songDetailsModal) return;
    if (!skipUrlSync && typeof window !== 'undefined') {
      const currentPath = window.location.pathname || '/';
      if (!currentPath.startsWith('/mezmurs/')) {
        this._preDetailsReturnUrl = `${currentPath}${window.location.search || ''}`;
      }
      if (track.id) {
        this._syncUrl({ name: 'mezmur-detail', entityId: track.id }, { titleLabel: track.title || '' });
      }
    }
    this._detailTrack = track;
    this._detailModalActiveTrack = track;

    if (this.detailModalCover) {
      this.detailModalCover.src = this.resolveTrackCover(track);
    }
    if (this.detailModalTitle) {
      this.detailModalTitle.textContent = track.title || 'Untitled Mezmur';
    }
    if (this.detailModalArtist) {
      this.detailModalArtist.textContent = track.artist || 'Unknown Zemari';
    }
    if (this.detailModalArtistEn) {
      const hasDistinctEn = track.artistEn && track.artistEn.trim().toLowerCase() !== (track.artist || '').trim().toLowerCase();
      if (hasDistinctEn) {
        this.detailModalArtistEn.textContent = track.artistEn;
        this.detailModalArtistEn.style.display = 'block';
      } else {
        this.detailModalArtistEn.textContent = '';
        this.detailModalArtistEn.style.display = 'none';
      }
    }
    if (this.detailModalAlbum) {
      const trackNumStr = track.trackNumber ? ` • #${track.trackNumber}` : '';
      this.detailModalAlbum.textContent = `${track.album || 'Single'} • ${track.year || '2024'}${trackNumStr}`;
    }

    const setDetailChip = (el, val) => {
      if (!el) return;
      if (val && String(val).trim()) {
        el.textContent = String(val).trim();
        el.style.display = 'inline-flex';
      } else {
        el.style.display = 'none';
      }
    };
    setDetailChip(this.detailModalGenreChip, track.hymnCategory || track.genre);
    setDetailChip(this.detailModalSeasonChip, track.liturgicalSeason);
    setDetailChip(this.detailModalZemaChip, track.zemaMode);
    setDetailChip(this.detailModalLangChip, track.language);
    setDetailChip(this.detailModalVocalChip, track.vocalStyle);

    if (this.detailModalMetaGrid) {
      const metaRows = [];
      if (track.feastOrDedication) metaRows.push(['Saint / Feast', track.feastOrDedication]);
      if (track.scriptureReference) metaRows.push(['Scripture (ጥቅስ)', track.scriptureReference]);
      if (track.churchDebir) metaRows.push(['Church / Debir (ደብር)', track.churchDebir]);
      if (track.composer) metaRows.push(['Composer / Source', track.composer]);
      if (track.devotionalMood) metaRows.push(['Devotional Mood', track.devotionalMood]);
      if (track.era) metaRows.push(['Tradition / Era', track.era]);
      if (Array.isArray(track.tags) && track.tags.length > 0) metaRows.push(['Themes', track.tags.join(', ')]);

      if (metaRows.length > 0) {
        this.detailModalMetaGrid.innerHTML = metaRows.map(([k, v]) => `
          <div class="detail-meta-cell">
            <span class="detail-meta-k">${escapeHtml(k)}</span>
            <span class="detail-meta-v">${escapeHtml(v)}</span>
          </div>
        `).join('');
        this.detailModalMetaGrid.style.display = 'grid';
      } else {
        this.detailModalMetaGrid.innerHTML = '';
        this.detailModalMetaGrid.style.display = 'none';
      }
    }

    if (this.btnDetailExternalLink) {
      const safeExternal = normalizeExternalUrl(track.externalUrl);
      if (safeExternal) {
        this.btnDetailExternalLink.href = safeExternal;
        this.btnDetailExternalLink.style.display = 'inline-flex';
        if (this.detailExternalLinkLabel) {
          let label = 'Listen Online';
          if (/youtu\.be|youtube\.com/i.test(safeExternal)) label = 'Listen on YouTube';
          else if (/spotify\.com/i.test(safeExternal)) label = 'Listen on Spotify';
          else if (/soundcloud\.com/i.test(safeExternal)) label = 'Listen on SoundCloud';
          else if (/music\.apple\.com/i.test(safeExternal)) label = 'Listen on Apple Music';
          this.detailExternalLinkLabel.textContent = label;
        }
      } else {
        this.btnDetailExternalLink.removeAttribute('href');
        this.btnDetailExternalLink.style.display = 'none';
      }
    }

    // LRC status & lyrics preview snippet
    const hasLrc = !!(track.lrc && track.lrc.trim());
    if (this.detailModalLrcChip) {
      this.detailModalLrcChip.textContent = hasLrc ? 'Synced LRC Lyrics' : 'Mezmur Audio';
      this.detailModalLrcChip.className = `detail-badge ${hasLrc ? 'detail-badge-lrc' : 'detail-badge-offline'}`;
    }

    if (this.detailModalLyricsSnippet) {
      if (hasLrc) {
        // Strip timestamps for a clean text preview
        const lines = track.lrc.split('\n')
          .map(l => l.replace(/\[\d{2}:\d{2}\.\d{2,3}\]/g, '').trim())
          .filter(l => l.length > 0)
          .slice(0, 5);
        this.detailModalLyricsSnippet.textContent = lines.join('\n') || 'No readable lyrics lines.';
      } else {
        this.detailModalLyricsSnippet.innerHTML = '<span style="color:var(--color-text-dim); font-style:italic;">No synchronized lyrics for this Mezmur yet. Tap "Edit LRC" to add lyrics.</span>';
      }
    }

    // Offline status
    const isOffline = await Storage.hasTrack(track.id);
    if (this.detailModalOfflineChip) {
      this.detailModalOfflineChip.textContent = isOffline ? 'Saved Offline' : 'Cloud Stream';
      this.detailModalOfflineChip.className = `detail-badge ${isOffline ? 'detail-badge-lrc' : 'detail-badge-offline'}`;
    }
    if (this.detailSaveLabel) {
      this.detailSaveLabel.textContent = isOffline ? 'Saved' : 'Download';
    }
    if (this.btnDetailSaveOffline) {
      this.btnDetailSaveOffline.classList.toggle('downloaded', isOffline);
    }

    // Favorite status
    const isFav = Storage.isFavorite(track.id);
    if (this.btnDetailToggleFavorite) {
      this.btnDetailToggleFavorite.classList.toggle('is-favorite', isFav);
    }
    if (this.detailFavLabel) {
      this.detailFavLabel.textContent = isFav ? 'Favorited' : 'Favorite';
    }

    // Playing state
    const isPlayingThis = !!(this.currentTrack && this.currentTrack.id === track.id && this.player.isPlaying);
    this._setDetailPlayButtonState(isPlayingThis);

    this.songDetailsModal.classList.add('active');
  }

  _setDetailPlayButtonState(isPlaying) {
    if (this.detailPlayNowLabel) {
      this.detailPlayNowLabel.textContent = isPlaying ? 'Pause' : 'Play Now';
    }
    if (this.detailPlayNowIcon) {
      this.detailPlayNowIcon.innerHTML = isPlaying
        ? '<rect x="6" y="4" width="4" height="16" /><rect x="14" y="4" width="4" height="16" />'
        : '<polygon points="6 3 20 12 6 21 6 3" />';
    }
  }

  syncDynamicPlayButtons() {
    const curId = this.currentTrack ? this.currentTrack.id : null;
    const isPlaying = !!(this.player && this.player.isPlaying);

    const playSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"/></svg>';
    const pauseSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';
    const cardPlaySvg = '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"/></svg>';
    const cardPauseSvg = '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';

    document.querySelectorAll('[data-play-track-id]').forEach((btn) => {
      const id = btn.getAttribute('data-play-track-id');
      const isCurrentTrack = !!(curId && id === curId);
      const activePlaying = isCurrentTrack && isPlaying;
      const isLargeCardIcon = btn.classList.contains('card-play-icon');
      btn.innerHTML = activePlaying
        ? (isLargeCardIcon ? cardPauseSvg : pauseSvg)
        : (isLargeCardIcon ? cardPlaySvg : playSvg);
      btn.classList.toggle('is-playing', activePlaying);
      if (btn.tagName === 'BUTTON') {
        btn.title = activePlaying ? 'Pause' : 'Play';
        btn.setAttribute('aria-label', activePlaying ? 'Pause' : 'Play');
      }

      const card = btn.closest('.theme-card-option');
      if (card) {
        card.classList.toggle('active', isCurrentTrack);
      }
      const homeCard = btn.closest('.music-card, .jump-card');
      if (homeCard) {
        homeCard.classList.toggle('playing', isCurrentTrack);
      }
    });

    if (this._detailTrack && this.songDetailsModal && this.songDetailsModal.classList.contains('active')) {
      const detailPlaying = !!(curId && this._detailTrack.id === curId && isPlaying);
      this._setDetailPlayButtonState(detailPlaying);
    }
  }

  // --------------------------------------------------------------------------
  // Community Metadata & Synchronized Lyrics Review Flow
  // --------------------------------------------------------------------------
  _clearEditReviewCoverSelection() {
    this._editReviewCoverFile = null;
    if (this._editReviewCoverPreviewUrl) {
      try { URL.revokeObjectURL(this._editReviewCoverPreviewUrl); } catch { }
      this._editReviewCoverPreviewUrl = '';
    }
    if (this.inputEditReviewCoverFile) {
      this.inputEditReviewCoverFile.value = '';
    }
  }

  _setEditReviewSubmitButtonIdle(isDirectCatalogSave = false) {
    if (!this.btnSubmitEditReview) return;
    this.btnSubmitEditReview.disabled = false;
    const label = isDirectCatalogSave ? 'Save Changes to Catalog' : 'Submit for Admin Review';
    this.btnSubmitEditReview.innerHTML = `
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polyline points="20 6 9 17 4 12" />
      </svg>
      <span>${label}</span>
    `;
  }

  openEditSongReviewModal(track) {
    if (!track || !this.editSongReviewModal) return;
    this._editingReviewTrack = track;
    this._clearEditReviewCoverSelection();

    // Close song details modal if it was open
    if (this.songDetailsModal) this.songDetailsModal.classList.remove('active');

    const currentArtUrl = this.resolveTrackCover(track);
    // Target song preview
    if (this.editReviewCurrentArt) {
      this.editReviewCurrentArt.src = currentArtUrl;
    }
    if (this.editReviewCoverImg) {
      this.editReviewCoverImg.src = currentArtUrl;
    }
    if (this.editReviewCurrentTitle) {
      this.editReviewCurrentTitle.textContent = track.title || 'Untitled Mezmur';
    }
    if (this.editReviewCurrentArtist) {
      this.editReviewCurrentArtist.textContent = track.artist || 'Unknown Zemari';
    }

    this.rebuildCatalogIndex();

    // Pre-populate structured fields
    if (this.inputEditReviewTitle) this.inputEditReviewTitle.value = track.title || '';
    if (this.inputEditReviewTitleEn) this.inputEditReviewTitleEn.value = track.titleEn || '';

    const artistId = track.artistId || makeArtistId(track.artist, track.artistEn);
    this.populateEditReviewArtistPicker(artistId, track.artist || '', track.artistEn || '');
    const albumVal = isSingleAlbumName(track.album) ? 'Single' : (track.albumId || track.album);
    this.populateEditReviewAlbumPicker(artistId, albumVal, track.album || '');

    if (this.selectEditReviewGenre) this.selectEditReviewGenre.value = track.hymnCategory || track.genre || '';
    if (this.inputEditReviewYear) this.inputEditReviewYear.value = track.year || '';
    if (this.inputEditReviewTrackNumber) this.inputEditReviewTrackNumber.value = track.trackNumber || '';
    if (this.selectEditReviewSeason) this.selectEditReviewSeason.value = track.liturgicalSeason || '';
    if (this.inputEditReviewFeast) this.inputEditReviewFeast.value = track.feastOrDedication || '';
    if (this.selectEditReviewZema) this.selectEditReviewZema.value = track.zemaMode || '';
    if (this.selectEditReviewVocal) this.selectEditReviewVocal.value = track.vocalStyle || '';
    if (this.selectEditReviewLanguage) this.selectEditReviewLanguage.value = track.language || '';
    if (this.selectEditReviewMood) this.selectEditReviewMood.value = track.devotionalMood || '';
    if (this.selectEditReviewEra) this.selectEditReviewEra.value = track.era || '';
    if (this.inputEditReviewComposer) this.inputEditReviewComposer.value = track.composer || '';
    if (this.inputEditReviewScripture) this.inputEditReviewScripture.value = track.scriptureReference || '';
    if (this.inputEditReviewDebir) this.inputEditReviewDebir.value = track.churchDebir || '';
    if (this.inputEditReviewExternalUrl) this.inputEditReviewExternalUrl.value = track.externalUrl || '';
    if (this.inputEditReviewTags) {
      this.inputEditReviewTags.value = Array.isArray(track.tags) ? track.tags.join(', ') : (track.tags || '');
    }
    if (this.inputEditReviewCover) this.inputEditReviewCover.value = track.cover || '';
    if (this.inputEditReviewLrc) this.inputEditReviewLrc.value = track.lrc || '';
    if (this.inputEditReviewNote) this.inputEditReviewNote.value = '';
    if (this.editReviewErrorMsg) {
      this.editReviewErrorMsg.style.display = 'none';
      this.editReviewErrorMsg.textContent = '';
    }

    const isPublicTrack = this.publicTracks.some(p => p.id === track.id);
    this._setEditReviewSubmitButtonIdle(Boolean(this.isAdmin && isPublicTrack));

    this.editSongReviewModal.classList.add('active');
    CustomDropdown.syncAll();
  }

  populateEditReviewArtistPicker(selectedArtistId = '', fallbackName = '', fallbackNameEn = '') {
    if (!this.selectEditReviewArtist) return;
    const index = this.catalogIndex || this.rebuildCatalogIndex();
    const artists = index.artists || [];
    this.selectEditReviewArtist.innerHTML = '<option value="">-- Select Existing Zemari / Choir --</option>';
    let matched = false;
    for (const art of artists) {
      if (!art.id || art.id === 'art_unknown') continue;
      const opt = document.createElement('option');
      opt.value = art.id;
      opt.textContent = `${art.name}${art.nameEn && art.nameEn !== art.name ? ` (${art.nameEn})` : ''}`;
      if (selectedArtistId && art.id === selectedArtistId) {
        opt.selected = true;
        matched = true;
      }
      this.selectEditReviewArtist.appendChild(opt);
    }
    const newOpt = document.createElement('option');
    newOpt.value = '__new__';
    newOpt.textContent = '+ Add New Zemari / Choir...';
    this.selectEditReviewArtist.appendChild(newOpt);

    if (!matched && fallbackName) {
      newOpt.selected = true;
      if (this.editReviewNewArtistWrap) this.editReviewNewArtistWrap.style.display = 'grid';
      if (this.inputEditReviewArtist) this.inputEditReviewArtist.value = fallbackName;
      if (this.inputEditReviewArtistEn) this.inputEditReviewArtistEn.value = fallbackNameEn || '';
    } else {
      if (this.editReviewNewArtistWrap) this.editReviewNewArtistWrap.style.display = 'none';
      if (this.inputEditReviewArtist) this.inputEditReviewArtist.value = '';
      if (this.inputEditReviewArtistEn) this.inputEditReviewArtistEn.value = '';
    }
  }

  onEditReviewArtistChange() {
    if (!this.selectEditReviewArtist) return;
    const val = this.selectEditReviewArtist.value;
    const isNew = val === '__new__';
    if (this.editReviewNewArtistWrap) {
      this.editReviewNewArtistWrap.style.display = isNew ? 'grid' : 'none';
    }
    this.populateEditReviewAlbumPicker(isNew ? '' : val, 'Single');
  }

  populateEditReviewAlbumPicker(artistId = '', selectedValue = 'Single', fallbackAlbumName = '') {
    if (!this.selectEditReviewAlbum) return;
    const index = this.catalogIndex || this.rebuildCatalogIndex();
    const albums = artistId ? index.getAlbumsByArtist(artistId).filter(a => !a.isSingle) : [];
    this.selectEditReviewAlbum.innerHTML = '<option value="Single">Single (Standalone Mezmur)</option>';
    let matched = selectedValue === 'Single' || !selectedValue;
    for (const alb of albums) {
      const opt = document.createElement('option');
      opt.value = alb.id;
      opt.textContent = `${alb.title}${alb.year ? ` (${alb.year})` : ''}`;
      if (selectedValue && (alb.id === selectedValue || alb.title === selectedValue)) {
        opt.selected = true;
        matched = true;
      }
      this.selectEditReviewAlbum.appendChild(opt);
    }
    const newOpt = document.createElement('option');
    newOpt.value = '__new__';
    newOpt.textContent = '+ Add New Collection...';
    this.selectEditReviewAlbum.appendChild(newOpt);

    if (!matched && fallbackAlbumName && !isSingleAlbumName(fallbackAlbumName)) {
      newOpt.selected = true;
      if (this.editReviewNewAlbumWrap) this.editReviewNewAlbumWrap.style.display = 'block';
      if (this.inputEditReviewAlbum) this.inputEditReviewAlbum.value = fallbackAlbumName;
    } else {
      if (this.editReviewNewAlbumWrap) this.editReviewNewAlbumWrap.style.display = 'none';
      if (this.inputEditReviewAlbum) this.inputEditReviewAlbum.value = '';
    }
  }

  onEditReviewAlbumChange() {
    if (!this.selectEditReviewAlbum) return;
    const val = this.selectEditReviewAlbum.value;
    const isNew = val === '__new__';
    if (this.editReviewNewAlbumWrap) {
      this.editReviewNewAlbumWrap.style.display = isNew ? 'block' : 'none';
    }
    if (!isNew && val && val !== 'Single') {
      const index = this.catalogIndex || this.rebuildCatalogIndex();
      const alb = index.getAlbum(val);
      if (alb) {
        if (this.inputEditReviewYear && alb.year) this.inputEditReviewYear.value = alb.year;
        if (this.selectEditReviewGenre && alb.genre) this.selectEditReviewGenre.value = alb.genre;
      }
    }
  }

  async handleSubmitEditSongReview(e) {
    if (e) e.preventDefault();
    if (!this._editingReviewTrack) return;

    const index = this.catalogIndex || this.rebuildCatalogIndex();
    const title = this.inputEditReviewTitle ? this.inputEditReviewTitle.value.trim() : '';

    const artistSel = this.selectEditReviewArtist ? this.selectEditReviewArtist.value : '__new__';
    let artist = '';
    let artistEn = '';
    let artistId = '';
    if (artistSel === '__new__' || !artistSel) {
      artist = this.inputEditReviewArtist ? this.inputEditReviewArtist.value.trim() : '';
      artistEn = (this.inputEditReviewArtistEn ? this.inputEditReviewArtistEn.value.trim() : '') || artist;
      artistId = artist ? makeArtistId(artist, artistEn) : '';
    } else {
      const artObj = index.getArtist(artistSel);
      if (artObj) {
        artist = artObj.name;
        artistEn = artObj.nameEn || artObj.name;
        artistId = artObj.id;
      }
    }

    if (!title || !artist) {
      if (this.editReviewErrorMsg) {
        this.editReviewErrorMsg.textContent = 'Please select or enter both Mezmur Title and Zemari / Choir Name.';
        this.editReviewErrorMsg.style.display = 'block';
      }
      return;
    }

    const albumSel = this.selectEditReviewAlbum ? this.selectEditReviewAlbum.value : 'Single';
    let album = 'Single';
    let albumId = '';
    if (albumSel === '__new__') {
      album = (this.inputEditReviewAlbum ? this.inputEditReviewAlbum.value.trim() : '') || 'Single';
      albumId = artistId ? makeAlbumId(artistId, album) : '';
    } else if (albumSel && albumSel !== 'Single') {
      const albObj = index.getAlbum(albumSel);
      album = albObj ? albObj.title : 'Single';
      albumId = albObj ? albObj.id : (artistId ? makeAlbumId(artistId, album) : '');
    } else {
      album = 'Single';
      albumId = artistId ? makeAlbumId(artistId, 'Single') : '';
    }

    const genre = this.selectEditReviewGenre ? this.selectEditReviewGenre.value.trim() : '';
    const trackNumRaw = this.inputEditReviewTrackNumber ? parseInt(this.inputEditReviewTrackNumber.value, 10) : NaN;
    const trackNumber = Number.isFinite(trackNumRaw) && trackNumRaw > 0 ? trackNumRaw : null;

    const isPublicTrack = this.publicTracks.some(p => p.id === this._editingReviewTrack.id);
    const isDirectAdminSave = Boolean(this.isAdmin && isPublicTrack);

    const urlCover = this.inputEditReviewCover ? this.inputEditReviewCover.value.trim() : '';
    let resolvedCover = urlCover || 'brand/elm-default-cover.svg';

    try {
      if (this.btnSubmitEditReview) {
        this.btnSubmitEditReview.disabled = true;
        this.btnSubmitEditReview.innerHTML = this._editReviewCoverFile
          ? '<span>Uploading artwork &amp; saving...</span>'
          : (isDirectAdminSave ? '<span>Saving changes...</span>' : '<span>Submitting to Admin Queue...</span>');
      }

      if (this._editReviewCoverFile) {
        if (!this.currentUser) {
          throw new Error('Please sign in with Google before uploading custom artwork.');
        }
        const compCover = await compressCoverImage(this._editReviewCoverFile, {
          fileName: this._editReviewCoverFile.name || 'cover.jpg',
          maxSize: 800,
          quality: 0.85
        });
        resolvedCover = await FirebaseService.uploadMediaToR2(compCover.blob, {
          kind: 'cover',
          fileName: compCover.fileName,
          scope: this.isAdmin ? 'live' : 'pending'
        });
      }

      const baseFields = {
        title: title,
        titleEn: (this.inputEditReviewTitleEn ? this.inputEditReviewTitleEn.value.trim() : '') || title,
        artist: artist,
        artistEn: artistEn,
        artistId: artistId,
        album: album,
        albumId: albumId,
        genre: genre,
        hymnCategory: genre,
        liturgicalSeason: this.selectEditReviewSeason ? this.selectEditReviewSeason.value.trim() : '',
        feastOrDedication: this.inputEditReviewFeast ? this.inputEditReviewFeast.value.trim() : '',
        zemaMode: this.selectEditReviewZema ? this.selectEditReviewZema.value.trim() : '',
        vocalStyle: this.selectEditReviewVocal ? this.selectEditReviewVocal.value.trim() : '',
        language: this.selectEditReviewLanguage ? this.selectEditReviewLanguage.value.trim() : '',
        devotionalMood: this.selectEditReviewMood ? this.selectEditReviewMood.value.trim() : '',
        era: this.selectEditReviewEra ? this.selectEditReviewEra.value.trim() : '',
        composer: this.inputEditReviewComposer ? this.inputEditReviewComposer.value.trim() : '',
        scriptureReference: this.inputEditReviewScripture ? this.inputEditReviewScripture.value.trim() : '',
        churchDebir: this.inputEditReviewDebir ? this.inputEditReviewDebir.value.trim() : '',
        externalUrl: normalizeExternalUrl(this.inputEditReviewExternalUrl ? this.inputEditReviewExternalUrl.value.trim() : ''),
        tags: normalizeTags(this.inputEditReviewTags ? this.inputEditReviewTags.value : ''),
        trackNumber: trackNumber,
        year: this.inputEditReviewYear ? this.inputEditReviewYear.value.trim() : '2024',
        cover: resolvedCover,
        discCenter: resolvedCover,
        lrc: this.inputEditReviewLrc ? this.inputEditReviewLrc.value.trim() : ''
      };

      if (isDirectAdminSave) {
        const targetId = this._editingReviewTrack.id;
        await FirebaseService.updatePublicTrackMetadata(targetId, baseFields);
        await this.loadPublicCatalog();
        const refreshed = this.publicTracks.find(p => p.id === targetId);
        if (this.currentTrack && this.currentTrack.id === targetId && refreshed) {
          this.currentTrack = { ...this.currentTrack, ...refreshed };
          const nextArt = this.resolveTrackCover(this.currentTrack);
          this._setArtworkFallback(this.vinylDisc, this.discArtwork, nextArt);
          if (this.kineticSleeveArt) this.kineticSleeveArt.src = this._hasCustomArtwork(nextArt) ? nextArt : DEFAULT_COVER;
          if (this.stageMobileCoverImg) this.stageMobileCoverImg.src = this._hasCustomArtwork(nextArt) ? nextArt : DEFAULT_COVER;
          this._setArtworkFallback(this.playerMiniArtWrap, this.playerMiniArt, nextArt);
          PaletteExtractor.extractFromImage(nextArt).then(palette => {
            if (this.currentTrack && this.currentTrack.id === targetId) {
              this._currentPalette = palette;
              PaletteExtractor.applyToElement(this.appEl, palette);
            }
          });
        }
        this.renderHomePage();
        if (this.currentView === 'library') this.renderLibraryView();
        this._clearEditReviewCoverSelection();
        if (this.editSongReviewModal) this.editSongReviewModal.classList.remove('active');
        this.showToast(`Updated "${title}" in Global Catalog!`, 3200);
      } else {
        const payload = {
          type: 'metadata_edit',
          targetTrackId: this._editingReviewTrack.id,
          originalTitle: this._editingReviewTrack.title || 'Untitled',
          originalArtist: this._editingReviewTrack.artist || 'Unknown Zemari',
          originalCover: this._editingReviewTrack.cover || 'brand/elm-default-cover.svg',
          ...baseFields,
          audioUrl: this._editingReviewTrack.audioUrl || '',
          audioFileName: this._editingReviewTrack.audioFileName || '',
          contributorNote: this.inputEditReviewNote ? this.inputEditReviewNote.value.trim() : ''
        };
        await FirebaseService.submitForReview(payload);
        this._clearEditReviewCoverSelection();
        if (this.editSongReviewModal) this.editSongReviewModal.classList.remove('active');
        this.showToast(`Submitted edits for "${title}" to Admin Review!`, 3400);
        this.checkPendingSubmissionsCount();
      }
    } catch (err) {
      if (this.editReviewErrorMsg) {
        this.editReviewErrorMsg.textContent = 'Save error: ' + (err.message || 'Unknown error');
        this.editReviewErrorMsg.style.display = 'block';
      }
    } finally {
      this._setEditReviewSubmitButtonIdle(isDirectAdminSave);
    }
  }

  // --------------------------------------------------------------------------
  // Fullscreen / Clean Screen-Recording Mode
  // --------------------------------------------------------------------------
  toggleFullscreenMode() {
    if (this.btnToggleFullscreen) {
      this.btnToggleFullscreen.click();
    }
  }

  setFullscreenMode(active) {
    if (!this.appEl) return;
    this.appEl.classList.toggle('is-fullscreen', active);
    this.appEl.classList.toggle('creator-recording-mode', active);
    document.body.classList.toggle('is-fullscreen', active);

    if (this.tiktokWatermark) {
      this.tiktokWatermark.style.display = (active && (!this.currentView || this.currentView === 'lyrics')) ? 'block' : 'none';
    }

    if (this.btnToggleFullscreen) {
      this.btnToggleFullscreen.title = active ? 'Exit Fullscreen / Record Mode' : 'Fullscreen / Record Mode';
      this.btnToggleFullscreen.innerHTML = active
        ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/></svg>`
        : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>`;
    }

    if (active) {
      if (this.currentTrack && this.currentView !== 'lyrics') {
        this.switchTab('lyrics');
      }
      requestAnimationFrame(() => {
        this.syncLyrics(this.player.currentTime);
      });
    }
  }

  // --------------------------------------------------------------------------
  // Listen Together (Party Room Management & Synchronization v2)
  // --------------------------------------------------------------------------
  isGuestLocked(actionName = 'playback') {
    if (this.activeRoom && !this.isRoomHost) {
      this.showToast(`Only the Session Host controls ${actionName} 🎧`);
      return true;
    }
    return false;
  }

  getSyncService() {
    return this.syncMode === 'local' ? LocalSyncService : FirebaseService;
  }

  setSyncMode(mode) {
    if (this.activeRoom) {
      AppDialog.alert({
        title: 'Session Active',
        message: 'Leave your current Listen Together session before switching sync modes.'
      });
      return;
    }
    this.syncMode = mode;
    this.updateSyncModeUI();
  }

  async updateSyncModeUI() {
    if (this.btnSyncModeCloud) {
      this.btnSyncModeCloud.classList.toggle('active', this.syncMode === 'cloud');
    }
    if (this.btnSyncModeLocal) {
      this.btnSyncModeLocal.classList.toggle('active', this.syncMode === 'local');
    }

    this.updateLobbyViews();

    if (this.syncMode === 'local') {
      if (this.localHubInfoBanner) this.localHubInfoBanner.style.display = 'flex';
      if (this.btnSubmodeP2p) this.btnSubmodeP2p.classList.toggle('active', this.localSubmode === 'p2p');
      if (this.btnSubmodeServer) this.btnSubmodeServer.classList.toggle('active', this.localSubmode === 'server');

      const isServerOnline = await LocalSyncService.checkServerAvailable();
      if (isServerOnline) {
        const lanInfo = await LocalSyncService.fetchLanInfo();
        const firstLan = lanInfo.addresses.find(a => a.interface !== 'loopback') || lanInfo.addresses[0];
        const hostIp = firstLan ? firstLan.address : 'localhost';
        const port = lanInfo.port || 3000;

        if (this.localHubStatusBadge) {
          this.localHubStatusBadge.innerHTML = `<span class="live-pulse-dot-green"></span> Local Server Online`;
        }
        if (this.localTransportBadge) {
          this.localTransportBadge.textContent = '⚡ Low-Latency WS';
        }
        if (this.localHubAddressText) {
          this.localHubAddressText.textContent = `Wi-Fi URL: http://${hostIp}:${port}`;
        }
        this.localLanUrl = `http://${hostIp}:${port}`;
      } else {
        if (this.localHubStatusBadge) {
          this.localHubStatusBadge.innerHTML = `<span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:#10b981; margin-right:4px;"></span> Hotspot Direct Mode`;
        }
        if (this.localTransportBadge) {
          this.localTransportBadge.textContent = '📱 Mobile P2P';
        }
        if (this.localHubAddressText) {
          this.localHubAddressText.textContent = `Zero PC needed! Connect friends to host's hotspot`;
        }
        this.localLanUrl = window.location.origin;
      }
    } else {
      if (this.localHubInfoBanner) this.localHubInfoBanner.style.display = 'none';
      if (this.localRoomPairingCard) this.localRoomPairingCard.style.display = 'none';
      if (this.p2pLobbyView) this.p2pLobbyView.style.display = 'none';
      if (this.p2pPeersManagerCard) this.p2pPeersManagerCard.style.display = 'none';
    }
  }

  setLocalSubmode(submode) {
    this.localSubmode = submode;
    if (this.btnSubmodeP2p) this.btnSubmodeP2p.classList.toggle('active', this.localSubmode === 'p2p');
    if (this.btnSubmodeServer) this.btnSubmodeServer.classList.toggle('active', this.localSubmode === 'server');
    this.updateLobbyViews();
  }

  updateLocalSubmodeUI() {
    this.updateLobbyViews();
  }

  updateLobbyViews() {
    if (this.activeRoom) {
      if (this.roomLobbyView) this.roomLobbyView.style.display = 'none';
      if (this.p2pLobbyView) this.p2pLobbyView.style.display = 'none';
      if (this.roomActiveView) this.roomActiveView.style.display = 'flex';
      return;
    }

    if (this.roomActiveView) this.roomActiveView.style.display = 'none';

    if (this.syncMode === 'local') {
      if (this.localSubmode === 'p2p') {
        if (this.p2pLobbyView) this.p2pLobbyView.style.display = 'flex';
        if (this.roomLobbyView) this.roomLobbyView.style.display = 'none';
      } else {
        if (this.p2pLobbyView) this.p2pLobbyView.style.display = 'none';
        if (this.roomLobbyView) this.roomLobbyView.style.display = 'flex';
      }
    } else {
      if (this.p2pLobbyView) this.p2pLobbyView.style.display = 'none';
      if (this.roomLobbyView) this.roomLobbyView.style.display = 'flex';
    }
  }

  // --------------------------------------------------------------------------
  // Direct Phone-to-Phone WebRTC P2P Handlers (Up to 8 Phones)
  // --------------------------------------------------------------------------
  async handleStartP2pHost() {
    try {
      this.syncMode = 'local';
      this.localSubmode = 'p2p';
      this.myParticipant = Storage.getParticipant(this.currentUser);
      const currentTrack = this.currentTrack || (this.publicTracks.length > 0 ? this.publicTracks[0] : (this.tracks.length > 0 ? this.tracks[0] : null));

      const room = await LocalSyncService.createP2pHostRoom(
        this.myParticipant,
        currentTrack,
        this.player.isPlaying ? 'playing' : 'paused',
        this.player.currentTime || 0,
        this.player.getEffectivePlaybackRate ? this.player.getEffectivePlaybackRate() : 1.0
      );

      LocalSyncService.p2pAudioBlobGetter = (trackId) => {
        if (this.currentTrack && this.currentTrack.id === trackId) {
          return this.currentTrack.audioBlob || this.currentTrack._audioFile || null;
        }
        return null;
      };

      this.activeRoom = room;
      this.isRoomHost = true;
      document.body.classList.remove('is-party-guest');

      this.initHostBroadcaster();
      this.subscribeToRoom(room.roomCode);

      this.updateListenRoomUI(room);
      this.updateSyncChipUI({ state: 'host' });
      FirebaseService.trackEvent('create_listen_room', {
        sync_mode: this.syncMode || 'cloud',
        track_id: currentTrack?.id || '',
        track_title: currentTrack?.title || ''
      });

      // Show P2P Peer Manager Card
      if (this.p2pPeersManagerCard) {
        this.p2pPeersManagerCard.style.display = 'flex';
        this.renderP2pPeersList([]);
      }

      this.showToast('Mobile P2P Hub Active! Tap "+ Pair Phone" to add listeners 📱');
      this.handleGenerateP2pInvite();
    } catch (err) {
      AppDialog.alert({
        title: 'P2P Session Error',
        message: 'Failed to start P2P session: ' + (err.message || 'Unknown error')
      });
    }
  }

  async handleGenerateP2pInvite() {
    try {
      const invite = await LocalSyncService.createP2pInvite();
      this.pendingP2pCode = invite.inviteCode;

      if (this.p2pPairingModal) {
        if (this.listenTogetherModal && this.listenTogetherModal.classList.contains('active')) {
          this._wasInListenTogetherModal = true;
          this.listenTogetherModal.classList.remove('active');
        }
        if (this.p2pPairingModalTitle) this.p2pPairingModalTitle.textContent = `Pair Phone (${LocalSyncService.p2pConnectedCount + 1}/8)`;
        if (this.p2pPairingStepText) this.p2pPairingStepText.innerHTML = `Listener: tap <strong>"Join Friend's Session"</strong> and scan this QR code:`;
        if (this.p2pPairingQrContainer) this.p2pPairingQrContainer.innerHTML = invite.qrSvg;
        if (this.btnP2pScanFriendAnswer) this.btnP2pScanFriendAnswer.style.display = 'block';
        if (this.btnToggleHostPasteBox) this.btnToggleHostPasteBox.style.display = 'block';
        if (this.p2pHostPasteAnswerBox) this.p2pHostPasteAnswerBox.style.display = 'none';
        if (this.p2pHostAnswerInput) this.p2pHostAnswerInput.value = '';
        this.p2pPairingModal.classList.add('active');
      }
    } catch (err) {
      AppDialog.alert({
        title: 'Cannot Pair Phone',
        message: err.message || 'Unable to generate pairing QR code.'
      });
    }
  }

  handleScanFriendAnswer() {
    if (this.p2pPairingModal) this.p2pPairingModal.classList.remove('active');
    this.openP2pCameraScanner('host_answer', 'Scan Friend\'s Answer QR Code', (answerCode) => {
      this.submitHostAnswerCode(answerCode);
    });
  }

  submitHostAnswerCode(answerCode) {
    if (!answerCode || !answerCode.trim()) return;
    if (this._isSubmittingAnswer) return;
    this._isSubmittingAnswer = true;
    this.showToast('Connecting to friend... ⏳');
    LocalSyncService.acceptP2pAnswer(answerCode.trim()).then(() => {
      this.showToast('Answer verified! Establishing direct link... 🎧');
      if (this.p2pPairingModal) this.p2pPairingModal.classList.remove('active');
      this.closeP2pCameraScanner();
    }).catch(err => {
      AppDialog.alert({
        title: 'Pairing Failed',
        message: err.message || 'Invalid answer code.'
      });
    }).finally(() => {
      setTimeout(() => { this._isSubmittingAnswer = false; }, 1500);
    });
  }

  handleScanJoinP2p(rawOfferCode = null) {
    const processOffer = async (offerCode) => {
      try {
        this.syncMode = 'local';
        this.localSubmode = 'p2p';
        this.myParticipant = Storage.getParticipant(this.currentUser);
        this.showToast('Connecting to Session Host...');

        LocalSyncService.onP2pGuestConnected = () => {
          if (this.p2pPairingModal) this.p2pPairingModal.classList.remove('active');
          this.showToast('Connected to Session Host! 🎧');
          if (this.activeRoom) this.updateListenRoomUI(this.activeRoom);
        };

        LocalSyncService.onP2pTrackReceived = (trackId, blob) => {
          if (this.currentTrack && (this.currentTrack.id === trackId || !this.currentTrack.audioBlob)) {
            this.currentTrack.audioBlob = blob;
            this.player.loadAudioFile(blob);
            if (this.guestSync) {
              this.guestSync.setTrackReady(true);
              this.guestSync.requestResync();
            }
            this.showToast('Song audio ready! 🎵');
          }
        };

        const result = await LocalSyncService.joinP2pRoom(offerCode.trim(), this.myParticipant);

        // Show Guest Answer QR to Host
        if (this.p2pPairingModal) {
          if (this.p2pPairingModalTitle) this.p2pPairingModalTitle.textContent = 'Show Answer to Session Host';
          if (this.p2pPairingStepText) this.p2pPairingStepText.innerHTML = `Hold this QR code up so the <strong>Session Host</strong> can scan it:`;
          if (this.p2pPairingQrContainer) this.p2pPairingQrContainer.innerHTML = result.qrSvg;
          this.pendingP2pCode = result.answerCode;
          if (this.btnP2pScanFriendAnswer) this.btnP2pScanFriendAnswer.style.display = 'none';
          if (this.btnToggleHostPasteBox) this.btnToggleHostPasteBox.style.display = 'none';
          if (this.p2pHostPasteAnswerBox) this.p2pHostPasteAnswerBox.style.display = 'none';
          this.p2pPairingModal.classList.add('active');
        }

        // Initialize Guest Engine
        this.isRoomHost = false;
        document.body.classList.add('is-party-guest');
        this.initGuestSyncEngine();
        this.subscribeToRoom('P2P-PARTY');
      } catch (err) {
        AppDialog.alert({
          title: 'Could Not Join Session',
          message: err.message || 'Unable to connect to host.'
        });
      }
    };

    if (rawOfferCode) {
      processOffer(rawOfferCode);
    } else {
      this.openP2pCameraScanner('join_offer', 'Scan Host QR Code', (offerCode) => {
        processOffer(offerCode);
      });
    }
  }

  async openP2pCameraScanner(role, title, onCodeReceived) {
    if (!this.p2pCameraModal || !this.p2pScannerVideo) return;
    this.pendingP2pScanRole = role;
    if (this.p2pCameraTitle) this.p2pCameraTitle.textContent = title;
    this.p2pCameraModal.classList.add('active');

    this.onP2pScanSuccess = onCodeReceived;

    try {
      const CameraScanner = await loadCameraScanner();
      if (!this.p2pCameraModal.classList.contains('active')) return;
      CameraScanner.start(
        this.p2pScannerVideo,
        (detectedCode) => {
          this.closeP2pCameraScanner();
          if (this.onP2pScanSuccess) this.onP2pScanSuccess(detectedCode.trim());
        },
        (err) => {
          console.warn('Camera error:', err);
        }
      );
    } catch (err) {
      console.warn('Failed to load camera scanner:', err);
    }
  }

  closeP2pCameraScanner() {
    if (_cameraScannerModulePromise) {
      loadCameraScanner().then(CameraScanner => CameraScanner.stop()).catch(() => { });
    }
    if (this.p2pCameraModal) this.p2pCameraModal.classList.remove('active');
    if (this.pendingP2pScanRole === 'host_answer' && !this._isSubmittingAnswer) {
      if (this.p2pPairingModal) this.p2pPairingModal.classList.add('active');
    }
  }

  renderP2pPeersList(participants) {
    if (!this.p2pPeersList) return;
    const list = participants.filter(p => !p.isHost);
    const count = list.length;
    if (this.p2pPeersCountTitle) {
      this.p2pPeersCountTitle.textContent = `Connected Phones (${count} / 8)`;
    }

    if (list.length === 0) {
      this.p2pPeersList.innerHTML = `<div style="font-size:0.75rem; color:var(--color-text-dim); text-align:center; padding:0.4rem;">No other phones connected yet. Tap "+ Pair Phone" to add up to 8 friends!</div>`;
      return;
    }

    this.p2pPeersList.innerHTML = '';
    list.forEach(p => {
      const safeName = escapeHtml(p.name || 'Friend');
      const card = document.createElement('div');
      card.className = 'p2p-phone-card';
      card.innerHTML = `
        <div style="display:flex; align-items:center; gap:0.5rem;">
          <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:#10b981;"></span>
          <span style="font-weight:600; font-size:0.82rem; color:#fff;">📱 ${safeName}</span>
        </div>
        <span class="badge-status-sync" style="font-size:0.68rem; color:#6ee7b7; border-color:rgba(16,185,129,0.3);">In Sync</span>
      `;
      this.p2pPeersList.appendChild(card);
    });
  }

  async renderLocalPairingQr(roomCode) {
    if (!this.localRoomPairingCard || !this.localQrContainer) return;
    if (LocalSyncService.isP2pActive || this.localSubmode === 'p2p') {
      this.localRoomPairingCard.style.display = 'none';
      return;
    }
    this.localRoomPairingCard.style.display = 'flex';

    let baseUrl = this.localLanUrl;
    if (!baseUrl) {
      const lanInfo = await LocalSyncService.fetchLanInfo();
      const firstLan = lanInfo.addresses.find(a => a.interface !== 'loopback') || lanInfo.addresses[0];
      const hostIp = firstLan ? firstLan.address : window.location.hostname;
      const port = lanInfo.port || window.location.port || 3000;
      baseUrl = `http://${hostIp}:${port}`;
      this.localLanUrl = baseUrl;
    }

    const joinUrl = `${baseUrl}/room/${encodeURIComponent(roomCode)}?mode=local`;
    if (this.localQrUrlLabel) {
      this.localQrUrlLabel.textContent = joinUrl;
    }

    const QRCodeGenerator = await loadQRCodeGenerator();
    const svgMarkup = QRCodeGenerator.generateSVG(joinUrl, 160, '#000000', '#ffffff');
    this.localQrContainer.innerHTML = svgMarkup;
  }

  openListenTogetherModal() {
    if (!this.listenTogetherModal) return;
    this.myParticipant = Storage.getParticipant(this.currentUser);
    if (this.currentParticipantNameLabel) {
      this.currentParticipantNameLabel.textContent = this.myParticipant.name;
    }

    this.updateLobbyViews();
    this.updateSyncModeUI();

    if (this.activeRoom) {
      this.updateListenRoomUI(this.activeRoom);
      if (this.syncMode === 'local' && this.isRoomHost) {
        this.renderLocalPairingQr(this.activeRoom.roomCode);
      }
    } else {
      if (this.joinRoomError) this.joinRoomError.style.display = 'none';
    }
    this.listenTogetherModal.classList.add('active');
  }

  async handleCreateRoom() {
    try {
      this.myParticipant = Storage.getParticipant(this.currentUser);
      if (this.btnCreateRoom) {
        this.btnCreateRoom.disabled = true;
        this.btnCreateRoom.textContent = 'Starting...';
      }

      const syncService = this.getSyncService();
      await syncService.calibrateServerTime();

      const currentTrack = this.currentTrack || (this.publicTracks.length > 0 ? this.publicTracks[0] : (this.tracks.length > 0 ? this.tracks[0] : null));

      // In Local Mode: if track has local audio file or blob, upload to local hub relay so guests can stream it over Wi-Fi
      if (this.syncMode === 'local' && currentTrack) {
        try {
          const blobToUpload = currentTrack.audioBlob || currentTrack._audioFile;
          if (blobToUpload) {
            await LocalSyncService.uploadLocalAudio(currentTrack.id, blobToUpload);
          }
        } catch (e) {
          console.warn('[LocalSync] Audio relay upload warning:', e);
        }
      }

      const room = await syncService.createListenRoom(
        this.myParticipant,
        currentTrack,
        this.player.isPlaying ? 'playing' : 'paused',
        this.player.currentTime || 0,
        this.player.getEffectivePlaybackRate ? this.player.getEffectivePlaybackRate() : 1.0
      );

      this.activeRoom = room;
      this.isRoomHost = true;
      document.body.classList.remove('is-party-guest');

      this.initHostBroadcaster();
      this.startPresenceHeartbeat(room.roomCode, true);
      this.subscribeToRoom(room.roomCode);

      this.updateListenRoomUI(room);
      this.updateSyncChipUI({ state: 'host' });
      FirebaseService.trackEvent('create_listen_room', {
        sync_mode: this.syncMode || 'cloud',
        track_id: currentTrack?.id || '',
        track_title: currentTrack?.title || ''
      });

      if (this.syncMode === 'local') {
        this.renderLocalPairingQr(room.roomCode);
      }

      if (this.btnCreateRoom) {
        this.btnCreateRoom.disabled = false;
        this.btnCreateRoom.textContent = 'Start Session';
      }
    } catch (err) {
      AppDialog.alert({
        title: 'Live Session Error',
        message: 'Could not start live session: ' + (err.message || 'Check connection and retry.')
      });
      if (this.btnCreateRoom) {
        this.btnCreateRoom.disabled = false;
        this.btnCreateRoom.textContent = 'Start Session';
      }
    }
  }

  initHostBroadcaster() {
    if (this.hostBroadcaster) {
      this.hostBroadcaster.stop();
    }
    const syncService = this.getSyncService();
    this.hostBroadcaster = new HostBroadcaster({
      getState: () => ({
        trackId: this.currentTrack ? this.currentTrack.id : null,
        state: this.player.isPlaying ? 'playing' : 'paused',
        positionSec: this.player.currentTime || 0,
        rate: this.player.playbackRate || 1.0,
      }),
      publish: async (anchor, meta) => {
        if (!this.activeRoom) return;
        const currentTrack = this.currentTrack ? {
          id: this.currentTrack.id,
          title: this.currentTrack.title,
          artist: this.currentTrack.artist,
          album: this.currentTrack.album || 'Single',
          year: this.currentTrack.year || '2024',
          cover: this.resolveTrackCover(this.currentTrack),
          audioUrl: this.syncMode === 'local'
            ? (this.currentTrack.audioUrl || LocalSyncService.getStreamAudioUrl(this.currentTrack.id))
            : (this.currentTrack.audioUrl || ''),
          lrc: this.currentTrack.lrc || ''
        } : null;
        await syncService.publishPlaybackAnchor(this.activeRoom.roomCode, anchor, {
          currentTrack: currentTrack,
          playbackState: anchor.state,
          positionSec: anchor.positionSec,
          clientTimestamp: anchor.anchorServerMs,
          epoch: anchor.epoch
        });
      },
      clock: { now: () => syncService.getServerNow() },
      getLatencySec: () => this.audioDelaySec || 0,
    });
    this.hostBroadcaster.start();
  }

  initGuestSyncEngine() {
    if (this.guestSync) {
      this.guestSync.stop();
    }
    const syncService = this.getSyncService();
    const playerAdapter = {
      getPosition: () => this.player.currentTime || 0,
      isPlaying: () => !!this.player.isPlaying,
      getDuration: () => this.player.duration || 0,
      seek: (sec) => this.player.seek(sec),
      play: () => this.player.play(),
      pause: () => this.player.pause(),
      setRateMultiplier: (m) => this.player.setSyncRateMultiplier(m),
      setBaseRate: (r) => this.player.setPlaybackRate(r),
    };
    this.guestSync = new GuestSyncEngine({
      player: playerAdapter,
      clock: { now: () => syncService.getServerNow() },
      getLatencySec: () => this.audioDelaySec || 0,
      onStatus: (status) => {
        this.updateSyncChipUI(status);
        if (this.partySyncDebugOverlay && this.partySyncDebugOverlay.style.display !== 'none') {
          const debugInfo = this.guestSync.getDebugInfo();
          this.updateDebugOverlay(debugInfo);
        }
      }
    });
    this.guestSync.setTrackReady(!!this.currentTrack);
    this.guestSync.start();
  }

  startPresenceHeartbeat(roomCode, isHost) {
    this.stopPresenceHeartbeat();
    const syncService = this.getSyncService();
    const sendPulse = async () => {
      if (!this.activeRoom || !this.myParticipant) return;
      const drift = this.guestSync ? Math.round(this.guestSync.lastDriftSec * 1000) : 0;
      await syncService.heartbeatPresence(roomCode, this.myParticipant.id, drift);
    };

    sendPulse();

    this.presenceHeartbeatTimer = setInterval(async () => {
      if (!this.activeRoom || !this.myParticipant) return;
      await sendPulse();

      // Host Failover: if we are a guest, check if host is dark (> 90s)
      if (!this.isRoomHost && Array.isArray(this.presenceParticipants) && this.presenceParticipants.length > 0) {
        const now = Date.now();
        const hostP = this.presenceParticipants.find(p => p.isHost);
        const hostIsDark = !hostP || (now - (hostP.lastSeen?.toMillis ? hostP.lastSeen.toMillis() : (hostP.lastSeen || hostP.lastSeenMs || 0)) > 90000);
        if (hostIsDark) {
          const alive = this.presenceParticipants.filter(p => {
            const seen = p.lastSeen?.toMillis ? p.lastSeen.toMillis() : (p.lastSeen || p.lastSeenMs || 0);
            return (now - seen) <= 90000;
          });
          alive.sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0));
          if (alive.length > 0 && alive[0].id === this.myParticipant.id) {
            console.log('[PartySync] Host timed out. Claiming host as oldest active participant...');
            try {
              const claimed = await syncService.claimHost(roomCode, this.myParticipant);
              if (claimed) {
                this.isRoomHost = true;
                document.body.classList.remove('is-party-guest');
                if (this.guestSync) { this.guestSync.stop(); this.guestSync = null; }
                this.initHostBroadcaster();
                this.updateSyncChipUI({ state: 'host' });
                this.showToast('Session host disconnected. You are now the Session Host 👑');
              }
            } catch (err) {
              console.warn('[PartySync] Host takeover attempt failed:', err);
            }
          }
        }
      }
    }, 15000);
  }

  stopPresenceHeartbeat() {
    if (this.presenceHeartbeatTimer) {
      clearInterval(this.presenceHeartbeatTimer);
      this.presenceHeartbeatTimer = null;
    }
  }

  async handleJoinRoom(code = null) {
    const rawCode = code || (this.inputJoinRoomCode ? this.inputJoinRoomCode.value : '');
    const cleanCode = (rawCode || '').trim().toUpperCase();

    // Extract the 4-char suffix (e.g. S4XS) whether user typed S4XS or ETHIO-S4XS
    const suffix = cleanCode.replace(/^ETHIO-?/i, '').replace(/[^A-Z0-9]/g, '');
    let fullTargetCode = '';

    if (suffix.length === 4) {
      fullTargetCode = `ETHIO-${suffix}`;
    } else if (cleanCode.startsWith('ETHIO-') && cleanCode.length === 10) {
      fullTargetCode = cleanCode;
    } else if (suffix.length > 0) {
      fullTargetCode = `ETHIO-${suffix}`;
    }

    if (!suffix || suffix.length < 4) {
      if (this.joinRoomError) {
        this.joinRoomError.textContent = 'Please enter a 4-character room code (e.g. S4XS).';
        this.joinRoomError.style.display = 'block';
      }
      return;
    }

    if (this.btnJoinRoom) {
      this.btnJoinRoom.disabled = true;
      this.btnJoinRoom.textContent = 'Joining...';
    }
    if (this.joinRoomError) this.joinRoomError.style.display = 'none';

    try {
      this.myParticipant = Storage.getParticipant(this.currentUser);
      const syncService = this.getSyncService();
      await syncService.calibrateServerTime();

      const room = await syncService.joinListenRoom(fullTargetCode, this.myParticipant);

      this.activeRoom = room;
      this.isRoomHost = room.hostId === this.myParticipant.id;

      if (this.isRoomHost) {
        document.body.classList.remove('is-party-guest');
        this.initHostBroadcaster();
        this.updateSyncChipUI({ state: 'host' });
      } else {
        document.body.classList.add('is-party-guest');
        this.initGuestSyncEngine();
        this.updateSyncChipUI({ state: 'synced' });
      }

      this.startPresenceHeartbeat(room.roomCode, this.isRoomHost);
      this.subscribeToRoom(room.roomCode);
      this.updateListenRoomUI(room);
      FirebaseService.trackEvent('join_listen_room', {
        sync_mode: this.syncMode || 'cloud',
        is_host: this.isRoomHost
      });

      if (this.btnJoinRoom) {
        this.btnJoinRoom.disabled = false;
        this.btnJoinRoom.textContent = 'Join';
      }
      if (this.inputJoinRoomCode) this.inputJoinRoomCode.value = '';
    } catch (err) {
      if (this.joinRoomError) {
        this.joinRoomError.textContent = err.message || 'Room not found or session has ended.';
        this.joinRoomError.style.display = 'block';
      }
      if (this.btnJoinRoom) {
        this.btnJoinRoom.disabled = false;
        this.btnJoinRoom.textContent = 'Join';
      }
    }
  }

  subscribeToRoom(roomCode) {
    if (this.roomUnsubscribe) {
      this.roomUnsubscribe();
      this.roomUnsubscribe = null;
    }
    if (this.roomParticipantsUnsubscribe) {
      this.roomParticipantsUnsubscribe();
      this.roomParticipantsUnsubscribe = null;
    }
    if (this.roomReactionsUnsubscribe) {
      this.roomReactionsUnsubscribe();
      this.roomReactionsUnsubscribe = null;
    }

    const syncService = this.getSyncService();

    // 1. Room document listener (state & anchor)
    this.roomUnsubscribe = syncService.subscribeListenRoom(roomCode, async (room) => {
      if (!room || room.isActive === false) {
        this.showToast('The host has ended this Listen Together session.', 3500);
        this.handleLeaveRoom(false);
        return;
      }

      this.activeRoom = room;
      const isHostNow = room.hostId === this.myParticipant.id;

      if (isHostNow !== this.isRoomHost) {
        this.isRoomHost = isHostNow;
        if (isHostNow) {
          document.body.classList.remove('is-party-guest');
          if (this.guestSync) { this.guestSync.stop(); this.guestSync = null; }
          this.initHostBroadcaster();
          this.updateSyncChipUI({ state: 'host' });
          this.showToast('You are now the Session Host 👑');
        } else {
          document.body.classList.add('is-party-guest');
          if (this.hostBroadcaster) { this.hostBroadcaster.stop(); this.hostBroadcaster = null; }
          this.initGuestSyncEngine();
          this.updateSyncChipUI({ state: 'synced' });
        }
      }

      this.updateListenRoomUI(room);

      // Guest Playback Synchronization
      if (!this.isRoomHost && room.currentTrack) {
        if (!this.currentTrack || this.currentTrack.id !== room.currentTrack.id) {
          this._isApplyingRemoteSync = true;
          const existing = [...this.publicTracks, ...this.tracks].find(t => t.id === room.currentTrack.id);

          let trackAudioUrl = room.currentTrack.audioUrl || '';
          let trackAudioBlob = null;
          if (this.syncMode === 'local') {
            if (LocalSyncService.isP2pActive) {
              trackAudioBlob = LocalSyncService.getP2pGuestAudioBlob(room.currentTrack.id);
            } else if (!existing?.audioBlob && !trackAudioUrl) {
              trackAudioUrl = LocalSyncService.getStreamAudioUrl(room.currentTrack.id);
            }
          }

          const trackToLoad = existing || {
            id: room.currentTrack.id,
            title: room.currentTrack.title,
            artist: room.currentTrack.artist,
            album: room.currentTrack.album || 'Single',
            year: room.currentTrack.year || '2024',
            cover: room.currentTrack.cover || 'brand/elm-default-cover.svg',
            audioUrl: trackAudioUrl,
            audioBlob: trackAudioBlob,
            lrc: room.currentTrack.lrc || ''
          };

          await this.loadTrack(trackToLoad, false);
          this._isApplyingRemoteSync = false;
          if (this.guestSync) this.guestSync.setTrackReady(true);
        }

        const pb = room.playback || {
          trackId: room.currentTrack?.id,
          state: room.playbackState || 'paused',
          positionSec: room.positionSec || 0,
          anchorServerMs: room.anchorServerMs !== undefined ? room.anchorServerMs : (room.clientTimestamp || syncService.getServerNow()),
          rate: room.playbackRate || 1.0,
          epoch: room.epoch || 1
        };

        if (this.guestSync) {
          this.guestSync.setAnchor({
            trackId: pb.trackId || room.currentTrack?.id,
            state: pb.state || room.playbackState || 'paused',
            positionSec: pb.positionSec ?? (room.positionSec || 0),
            anchorServerMs: pb.anchorServerMs ?? (room.clientTimestamp || syncService.getServerNow()),
            rate: pb.rate ?? (room.playbackRate || 1.0),
            epoch: pb.epoch ?? (room.epoch || 1),
          });
        }
      }
    });

    // 2. Participants subcollection listener
    this.roomParticipantsUnsubscribe = syncService.subscribeParticipants(roomCode, (participants) => {
      this.presenceParticipants = participants;
      this.renderParticipantsList(participants);
    });

    // 3. Reactions subcollection listener
    this.roomReactionsUnsubscribe = syncService.subscribeReactions(roomCode, Date.now() - 1000, (rx) => {
      if (!this._seenReactionIds.has(rx.id)) {
        this._seenReactionIds.add(rx.id);
        const myId = this.myParticipant ? this.myParticipant.id : '';
        const myName = this.myParticipant ? this.myParticipant.name : '';
        const isOwn = rx.fromId ? (rx.fromId === myId) : (rx.from === myName);
        if (rx.from && !isOwn) {
          this.renderFloatingReaction(rx.type, rx.from);
        }
      }
    });
  }

  renderParticipantsList(participants) {
    const list = Array.isArray(participants) && participants.length > 0
      ? participants
      : (this.activeRoom?.participants || []);
    const pCount = list.length;

    if (this.roomBarListenersLabel) {
      this.roomBarListenersLabel.textContent = `${pCount} listening together`;
    }
    if (this.activeRoomCountBadge) {
      this.activeRoomCountBadge.textContent = `${pCount} in room`;
    }
    if (this.activeRoomParticipantsList) {
      this.activeRoomParticipantsList.innerHTML = '';
      list.forEach(p => {
        const isCurrent = p.id === (this.myParticipant ? this.myParticipant.id : '');
        const safeName = escapeHtml(p.name || 'Listener');
        const safeAvatar = p.avatar ? sanitizeUrl(p.avatar, '') : '';
        const initial = escapeHtml((p.name || 'M').trim().charAt(0).toUpperCase() || 'M');
        const pEl = document.createElement('div');
        pEl.className = 'participant-item';
        pEl.innerHTML = `
          <div class="participant-user-info">
            ${safeAvatar ? `<img src="${safeAvatar}" alt="${safeName}" class="participant-avatar-img" crossorigin="anonymous">` : `<div class="participant-avatar-badge">${initial}</div>`}
            <div>
              <div style="font-weight:600; font-size:0.88rem; color:#fff;">${safeName} ${isCurrent ? '<span style="color:var(--color-gold); font-size:0.75rem;">(You)</span>' : ''}</div>
              <div style="font-size:0.7rem; color:var(--color-text-dim);">${p.isHost ? 'Session Host' : 'Listener'}</div>
            </div>
          </div>
          ${p.isHost ? `<span class="room-role-pill" style="font-size:0.65rem;">Host</span>` : ''}
        `;
        this.activeRoomParticipantsList.appendChild(pEl);
      });
    }
    if (this.syncMode === 'local' && this.isRoomHost && this.p2pPeersManagerCard) {
      this.renderP2pPeersList(list);
    }
  }

  resyncGuestAudio() {
    if (!this.activeRoom) return;
    if (this.isRoomHost) {
      this.showToast('You are the Session Host (Broadcasting)');
      return;
    }
    if (this.guestSync) {
      this.guestSync.unlockFromGesture();
      this.showToast('Resyncing audio with Host... 🎧');
    }
  }

  updateSyncChipUI(status) {
    if (!this.roomBarSyncChip || !this.roomBarSyncChipText) return;
    if (!this.activeRoom) {
      this.roomBarSyncChip.style.display = 'none';
      return;
    }
    this.roomBarSyncChip.style.display = 'inline-flex';

    if (this.isRoomHost) {
      this.roomBarSyncChip.className = 'room-sync-chip status-host';
      this.roomBarSyncChipText.textContent = 'Host';
      this.roomBarSyncChip.title = 'You are the Live Session Host';
      return;
    }

    const state = status?.state || 'in-sync';
    const driftMs = Math.round(status?.driftMs || 0);
    this.roomBarSyncChip.classList.remove('status-insync', 'status-adjusting', 'status-seeking', 'status-buffering', 'status-host');

    switch (state) {
      case 'in-sync':
        this.roomBarSyncChip.classList.add('status-insync');
        this.roomBarSyncChipText.textContent = Math.abs(driftMs) > 0 ? `In sync (±${Math.abs(driftMs)}ms)` : 'In sync';
        this.roomBarSyncChip.title = `Synchronized within ${Math.abs(driftMs)}ms. Click to hard resync.`;
        break;
      case 'syncing':
        this.roomBarSyncChip.classList.add('status-adjusting');
        this.roomBarSyncChipText.textContent = `Nudging (${driftMs > 0 ? '+' : ''}${driftMs}ms)`;
        this.roomBarSyncChip.title = `Micro-adjusting tempo to align audio. Click to hard resync.`;
        break;
      case 'buffering':
      case 'waiting-host':
        this.roomBarSyncChip.classList.add('status-buffering');
        this.roomBarSyncChipText.textContent = 'Buffering...';
        this.roomBarSyncChip.title = 'Waiting for audio buffer...';
        break;
      case 'blocked':
        this.roomBarSyncChip.classList.add('status-seeking');
        this.roomBarSyncChipText.textContent = 'Tap to Play 🎧';
        this.roomBarSyncChip.title = 'Autoplay blocked. Tap to start synchronized audio.';
        break;
      case 'paused':
        this.roomBarSyncChip.classList.add('status-insync');
        this.roomBarSyncChipText.textContent = 'Paused';
        this.roomBarSyncChip.title = 'Host paused playback';
        break;
      case 'loading':
        this.roomBarSyncChip.classList.add('status-buffering');
        this.roomBarSyncChipText.textContent = 'Loading...';
        this.roomBarSyncChip.title = 'Loading track...';
        break;
      default:
        this.roomBarSyncChip.classList.add('status-insync');
        this.roomBarSyncChipText.textContent = 'Live Sync';
        break;
    }
  }

  initDebugOverlay() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('syncdebug') === '1' && this.partySyncDebugOverlay) {
      this.partySyncDebugOverlay.style.display = 'block';
      this.debugSparklineHistory = [];
    }
  }

  updateDebugOverlay(info) {
    if (!this.partySyncDebugOverlay || this.partySyncDebugOverlay.style.display === 'none') return;
    const syncService = this.getSyncService();
    const offset = syncService.getClockOffset ? syncService.getClockOffset() : 0;
    const bestRtt = syncService.getBestRtt ? syncService.getBestRtt() : 0;
    if (this.dbgClockOffset) this.dbgClockOffset.textContent = `${Math.round(offset)}ms`;
    if (this.dbgBestRtt) this.dbgBestRtt.textContent = `${Math.round(bestRtt)}ms`;
    if (this.dbgStatus) this.dbgStatus.textContent = info.state || '--';
    if (this.dbgDrift) this.dbgDrift.textContent = `${Math.round(info.driftMs || 0)}ms`;
    if (this.dbgMedian) this.dbgMedian.textContent = `${Math.round(info.medianMs || info.driftMs || 0)}ms`;
    if (this.dbgRate) this.dbgRate.textContent = `${(info.rate || 1.0).toFixed(3)}x`;
    if (this.dbgEpochAction) this.dbgEpochAction.textContent = `ep:${info.anchor?.epoch ?? '--'} | ${info.lastAction || 'idle'}`;
    if (this.dbgSeekStats) this.dbgSeekStats.textContent = `lead:${Math.round(info.seekLeadMs || 0)}ms | snaps:${info.stats?.hardSeeks || 0}`;

    this.debugSparklineHistory.push(info.medianMs || info.driftMs || 0);
    if (this.debugSparklineHistory.length > 50) {
      this.debugSparklineHistory.shift();
    }
    this.renderDebugSparkline();
  }

  renderDebugSparkline() {
    if (!this.dbgSparkline) return;
    const ctx = this.dbgSparkline.getContext('2d');
    if (!ctx) return;
    const w = this.dbgSparkline.width;
    const h = this.dbgSparkline.height;
    ctx.clearRect(0, 0, w, h);

    const midY = h / 2;
    ctx.strokeStyle = 'rgba(255,255,255,0.15)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    const maxRange = 150;
    const deadbandPx = (30 / maxRange) * (h / 2);
    ctx.fillStyle = 'rgba(16, 185, 129, 0.08)';
    ctx.fillRect(0, midY - deadbandPx, w, deadbandPx * 2);

    const history = this.debugSparklineHistory;
    if (history.length < 2) return;

    ctx.lineWidth = 1.6;
    ctx.beginPath();
    const step = w / 49;
    for (let i = 0; i < history.length; i++) {
      const val = history[i];
      const clampedVal = Math.max(-maxRange, Math.min(maxRange, val));
      const y = midY - (clampedVal / maxRange) * (midY - 3);
      const x = i * step;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    const lastVal = history[history.length - 1];
    const absLast = Math.abs(lastVal);
    ctx.strokeStyle = absLast <= 30 ? '#10b981' : (absLast <= 100 ? '#f59e0b' : '#ef4444');
    ctx.stroke();
  }

  async handleLeaveRoom(notifyCloud = true) {
    const syncService = this.getSyncService();
    let endSessionForAll = false;

    if (this.activeRoom && notifyCloud && this.myParticipant && this.isRoomHost) {
      const otherListeners = (this.presenceParticipants || []).filter((p) => p && p.id && p.id !== this.myParticipant.id);
      if (this.syncMode === 'cloud' && otherListeners.length > 0) {
        const decision = await AppDialog.choose({
          title: 'Leave Listen Together',
          message: `${otherListeners.length} listener${otherListeners.length === 1 ? ' is' : 's are'} still in the room.`,
          choices: [
            {
              id: 'transfer',
              label: 'Transfer Host & Leave',
              sublabel: `Hand host controls to ${otherListeners[0].name || 'the next listener'} and keep playing`,
              primary: true
            },
            {
              id: 'end',
              label: 'End Session for All',
              sublabel: 'Stop the room immediately for every listener',
              danger: true
            }
          ],
          cancelText: 'Stay in Room'
        });
        if (!decision) return;
        endSessionForAll = decision === 'end';
      } else {
        endSessionForAll = true;
      }
    }

    this.stopPresenceHeartbeat();
    if (this.player.setSyncRateMultiplier) {
      this.player.setSyncRateMultiplier(1.0);
    }
    if (this.guestSync) {
      this.guestSync.stop();
      this.guestSync = null;
    }
    if (this.hostBroadcaster) {
      this.hostBroadcaster.stop();
      this.hostBroadcaster = null;
    }

    if (this.activeRoom && notifyCloud && this.myParticipant) {
      if (this.isRoomHost && endSessionForAll) {
        await syncService.endListenRoom(this.activeRoom.roomCode);
      } else {
        await syncService.leaveListenRoom(this.activeRoom.roomCode, this.myParticipant.id);
      }
    }
    if (this.roomUnsubscribe) {
      this.roomUnsubscribe();
      this.roomUnsubscribe = null;
    }
    if (this.roomParticipantsUnsubscribe) {
      this.roomParticipantsUnsubscribe();
      this.roomParticipantsUnsubscribe = null;
    }
    if (this.roomReactionsUnsubscribe) {
      this.roomReactionsUnsubscribe();
      this.roomReactionsUnsubscribe = null;
    }

    if (this.activeRoom) {
      FirebaseService.trackEvent('leave_listen_room', {
        sync_mode: this.syncMode || 'cloud',
        was_host: this.isRoomHost,
        ended_for_all: Boolean(this.isRoomHost && endSessionForAll)
      });
    }
    this.activeRoom = null;
    this.isRoomHost = false;
    this.presenceParticipants = [];
    this._seenReactionIds.clear();
    document.body.classList.remove('in-active-room');
    document.body.classList.remove('is-party-guest');

    if (this.activeListenRoomBar) this.activeListenRoomBar.style.display = 'none';
    if (this.btnOpenListenTogether) this.btnOpenListenTogether.classList.remove('active');
    if (this.listenTogetherBtnText) this.listenTogetherBtnText.textContent = 'Listen';
    if (this.roomBarSyncChip) this.roomBarSyncChip.style.display = 'none';
    if (this.liveRoomActiveIndicator) this.liveRoomActiveIndicator.style.display = 'none';
    if (this.partySyncDebugOverlay) this.partySyncDebugOverlay.style.display = 'none';
    if (this.localRoomPairingCard) this.localRoomPairingCard.style.display = 'none';
    if (this.p2pPeersManagerCard) this.p2pPeersManagerCard.style.display = 'none';
    if (this.roomLobbyView) this.roomLobbyView.style.display = 'flex';
    if (this.roomActiveView) this.roomActiveView.style.display = 'none';
    if (this.listenTogetherModal) this.listenTogetherModal.classList.remove('active');
  }

  updateListenRoomUI(room) {
    if (!room) return;
    document.body.classList.add('in-active-room');

    if (this.roomLobbyView) this.roomLobbyView.style.display = 'none';
    if (this.roomActiveView) this.roomActiveView.style.display = 'flex';

    if (this.activeListenRoomBar) this.activeListenRoomBar.style.display = 'flex';
    if (this.btnOpenListenTogether) this.btnOpenListenTogether.classList.add('active');
    if (this.listenTogetherBtnText) this.listenTogetherBtnText.textContent = 'Live';
    if (this.liveRoomActiveIndicator) this.liveRoomActiveIndicator.style.display = 'inline-block';

    const isHost = room.hostId === (this.myParticipant ? this.myParticipant.id : '');

    if (this.roomBarCodeLabel) this.roomBarCodeLabel.textContent = room.roomCode;
    if (this.roomBarRolePill) {
      this.roomBarRolePill.textContent = isHost ? 'Host' : 'Listener';
      this.roomBarRolePill.style.background = isHost ? 'rgba(229,185,90,0.18)' : 'rgba(96,165,250,0.18)';
      this.roomBarRolePill.style.color = isHost ? '#fce7b2' : '#93c5fd';
      this.roomBarRolePill.style.borderColor = isHost ? 'rgba(229,185,90,0.4)' : 'rgba(96,165,250,0.4)';
    }

    if (this.activeRoomCodeTitle) this.activeRoomCodeTitle.textContent = room.roomCode;
    if (this.activeRoomRoleText) {
      this.activeRoomRoleText.textContent = isHost ? 'You are the Session Host' : `Connected to ${room.hostName || 'Host'}`;
    }

    if (room.currentTrack) {
      if (this.activeRoomTrackArt) this.activeRoomTrackArt.src = room.currentTrack.cover || 'brand/elm-default-cover.svg';
      if (this.activeRoomTrackTitle) this.activeRoomTrackTitle.textContent = room.currentTrack.title || 'Untitled';
      if (this.activeRoomTrackArtist) this.activeRoomTrackArtist.textContent = room.currentTrack.artist || 'Unknown Artist';
      if (this.activeRoomTrackStateBadge) {
        const isPlaying = (room.playback?.state || room.playbackState) === 'playing';
        this.activeRoomTrackStateBadge.textContent = isPlaying ? 'Playing' : 'Paused';
        this.activeRoomTrackStateBadge.style.color = isPlaying ? '#6ee7b7' : 'var(--color-text-dim)';
      }
    }

    // Local / P2P pairing cards visibility
    if (this.syncMode === 'local' && (LocalSyncService.isP2pActive || this.localSubmode === 'p2p')) {
      if (this.localRoomPairingCard) this.localRoomPairingCard.style.display = 'none';
      if (this.p2pPeersManagerCard) this.p2pPeersManagerCard.style.display = isHost ? 'flex' : 'none';
    } else if (this.syncMode === 'local') {
      if (this.p2pPeersManagerCard) this.p2pPeersManagerCard.style.display = 'none';
      if (isHost) this.renderLocalPairingQr(room.roomCode);
    } else {
      if (this.localRoomPairingCard) this.localRoomPairingCard.style.display = 'none';
      if (this.p2pPeersManagerCard) this.p2pPeersManagerCard.style.display = 'none';
    }

    this.renderParticipantsList(this.presenceParticipants);

    if (this.btnLeaveRoomModal) {
      this.btnLeaveRoomModal.textContent = isHost ? 'End Session for All' : 'Leave Session';
    }
  }

  handleSendReaction(type) {
    if (!this.activeRoom) return;
    const btn = document.querySelector(`.btn-reaction[data-reaction="${type}"]`);
    if (btn) {
      btn.style.transform = 'scale(1.35)';
      setTimeout(() => { if (btn) btn.style.transform = ''; }, 180);
    }
    const name = this.myParticipant ? this.myParticipant.name : 'Friend';
    const rxPayload = {
      type: type,
      from: name,
      fromId: this.myParticipant ? this.myParticipant.id : ''
    };
    if (this.syncMode === 'local') {
      LocalSyncService.sendReaction(this.activeRoom.roomCode, rxPayload);
    } else {
      FirebaseService.sendRoomReaction(this.activeRoom.roomCode, rxPayload);
    }
    FirebaseService.trackEvent('room_reaction', {
      reaction_type: type,
      sync_mode: this.syncMode || 'cloud'
    });
    this.renderFloatingReaction(type, 'You');
  }

  renderFloatingReaction(type, fromName) {
    if (!this.reactionFloatingStage) return;

    const reactionEl = document.createElement('div');
    reactionEl.className = 'reaction-floating-item';

    let iconSvg = '';
    if (type === 'fire') {
      iconSvg = '<svg width="18" height="18" viewBox="0 0 24 24" fill="#f43f5e" stroke="#f43f5e" stroke-width="1"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>';
    } else if (type === 'heart') {
      iconSvg = '<svg width="18" height="18" viewBox="0 0 24 24" fill="#ec4899" stroke="#ec4899" stroke-width="1"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>';
    } else if (type === 'music') {
      iconSvg = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#e5b95a" stroke-width="2.2"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';
    } else {
      iconSvg = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#60a5fa" stroke-width="2.2"><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/></svg>';
    }

    reactionEl.innerHTML = `
      ${iconSvg}
      <span class="reaction-from-name">${escapeHtml(fromName || 'Friend')}</span>
    `;

    const isMobile = window.innerWidth <= 680;
    const randomLeft = isMobile ? (52 + Math.random() * 38) : (20 + Math.random() * 60);
    reactionEl.style.left = `${randomLeft}%`;

    this.reactionFloatingStage.appendChild(reactionEl);

    setTimeout(() => {
      if (reactionEl.parentNode) {
        reactionEl.parentNode.removeChild(reactionEl);
      }
    }, 2400);
  }

  // ==========================================================================
  // Modern Audio Controls: Shuffle, Repeat, Queue & Sleep Timer
  // ==========================================================================

  showToast(message, duration = 2400) {
    let toast = document.getElementById('appGlobalToast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'appGlobalToast';
      toast.className = 'app-global-toast';
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.add('visible');
    if (this._toastTimer) clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      toast.classList.remove('visible');
    }, duration);
  }

  initPlaybackModeUI() {
    if (this.btnShuffle) {
      this.btnShuffle.classList.toggle('active', this.shuffleMode);
      this.btnShuffle.title = `Shuffle (${this.shuffleMode ? 'On' : 'Off'})`;
    }
    if (this.btnRepeat) {
      this.btnRepeat.classList.toggle('active', this.repeatMode !== 'off');
      this.btnRepeat.classList.toggle('repeat-one', this.repeatMode === 'one');
      this.btnRepeat.title = `Repeat (${this.repeatMode === 'one' ? 'Single Track' : (this.repeatMode === 'all' ? 'All' : 'Off')})`;
    }
  }

  toggleShuffle() {
    this.shuffleMode = !this.shuffleMode;
    Storage.setShuffleState(this.shuffleMode);
    this.initPlaybackModeUI();

    if (this.shuffleMode && this.queue.length > 1) {
      // Keep played history and current track, shuffle upcoming
      const played = this.queue.slice(0, this.queueIndex + 1);
      const upcoming = this.queue.slice(this.queueIndex + 1);
      for (let i = upcoming.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [upcoming[i], upcoming[j]] = [upcoming[j], upcoming[i]];
      }
      this.queue = [...played, ...upcoming];
      this.showToast('Shuffle: ON 🔀');
    } else {
      this.showToast('Shuffle: OFF');
    }
    this.updateQueueCountUI();
    if (this.queueDrawerModal && this.queueDrawerModal.classList.contains('active')) {
      this.renderQueueDrawer();
    }
  }

  toggleRepeat() {
    if (this.repeatMode === 'off') {
      this.repeatMode = 'all';
    } else if (this.repeatMode === 'all') {
      this.repeatMode = 'one';
    } else {
      this.repeatMode = 'off';
    }
    Storage.setRepeatState(this.repeatMode);
    this.initPlaybackModeUI();
    const label = this.repeatMode === 'one' ? 'Repeat 1 (Track)' : (this.repeatMode === 'all' ? 'Repeat All (Queue)' : 'Repeat OFF');
    this.showToast(`Repeat: ${label} 🔁`);
  }

  async playNextTrack() {
    if (this.repeatMode === 'one' && this.currentTrack) {
      this.player.seek(0);
      this.player.play();
      return;
    }

    if (this.queue.length > 0) {
      if (this.queueIndex < this.queue.length - 1) {
        this.queueIndex++;
        await this.loadTrack(this.queue[this.queueIndex], true);
      } else if (this.repeatMode === 'all') {
        this.queueIndex = 0;
        await this.loadTrack(this.queue[0], true);
      } else {
        const all = [...this.publicTracks, ...this.tracks];
        if (all.length > 1 && this.currentTrack) {
          const idx = all.findIndex(t => t.id === this.currentTrack.id);
          const next = all[(idx + 1) % all.length];
          if (next) await this.loadTrack(next, true);
        }
      }
    } else {
      const all = [...this.publicTracks, ...this.tracks];
      if (all.length > 1 && this.currentTrack) {
        const idx = all.findIndex(t => t.id === this.currentTrack.id);
        const next = all[(idx + 1) % all.length];
        if (next) await this.loadTrack(next, true);
      }
    }

    this.updateQueueCountUI();
    if (this.queueDrawerModal && this.queueDrawerModal.classList.contains('active')) {
      this.renderQueueDrawer();
    }
  }

  async playPrevTrack() {
    if (this.player.currentTime > 3.0) {
      this.player.seek(0);
      return;
    }

    if (this.queue.length > 0 && this.queueIndex > 0) {
      this.queueIndex--;
      await this.loadTrack(this.queue[this.queueIndex], true);
    } else if (this.queue.length > 0 && this.repeatMode === 'all') {
      this.queueIndex = this.queue.length - 1;
      await this.loadTrack(this.queue[this.queueIndex], true);
    } else {
      this.player.seek(0);
    }

    this.updateQueueCountUI();
    if (this.queueDrawerModal && this.queueDrawerModal.classList.contains('active')) {
      this.renderQueueDrawer();
    }
  }

  setQueue(tracksList, startIndex = 0) {
    if (!tracksList || tracksList.length === 0) return;
    this.queue = [...tracksList];
    this.queueIndex = Math.max(0, Math.min(startIndex, this.queue.length - 1));

    if (this.shuffleMode && this.queue.length > 1) {
      const current = this.queue[this.queueIndex];
      const rest = this.queue.filter((_, idx) => idx !== this.queueIndex);
      for (let i = rest.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [rest[i], rest[j]] = [rest[j], rest[i]];
      }
      this.queue = [current, ...rest];
      this.queueIndex = 0;
    }

    Storage.setLastQueueIds(this.queue.map((t) => t && t.id).filter(Boolean));
    this.updateQueueCountUI();
    if (this.queueDrawerModal && this.queueDrawerModal.classList.contains('active')) {
      this.renderQueueDrawer();
    }
  }

  addToQueue(track, playNext = false) {
    if (!track) return;
    if (playNext) {
      const insertIdx = Math.max(0, this.queueIndex + 1);
      this.queue.splice(insertIdx, 0, track);
      this.showToast(`"${track.title}" set to play next 🎵`);
    } else {
      this.queue.push(track);
      this.showToast(`Added "${track.title}" to Up Next 📋`);
    }
    Storage.setLastQueueIds(this.queue.map((t) => t && t.id).filter(Boolean));
    this.updateQueueCountUI();
    if (this.queueDrawerModal && this.queueDrawerModal.classList.contains('active')) {
      this.renderQueueDrawer();
    }
  }

  moveQueueItem(fromIndex, toIndex) {
    const minAllowed = Math.max(0, this.queueIndex + 1);
    if (fromIndex < minAllowed || toIndex < minAllowed || fromIndex >= this.queue.length || toIndex >= this.queue.length || fromIndex === toIndex) {
      return;
    }
    const [moved] = this.queue.splice(fromIndex, 1);
    this.queue.splice(toIndex, 0, moved);
    Storage.setLastQueueIds(this.queue.map((t) => t && t.id).filter(Boolean));
    this.renderQueueDrawer();
  }

  removeFromQueue(index) {
    if (index < 0 || index >= this.queue.length) return;
    this.queue.splice(index, 1);
    if (index < this.queueIndex) {
      this.queueIndex--;
    }
    Storage.setLastQueueIds(this.queue.map((t) => t && t.id).filter(Boolean));
    this.updateQueueCountUI();
    this.renderQueueDrawer();
  }

  clearQueue() {
    if (this.currentTrack) {
      this.queue = [this.currentTrack];
      this.queueIndex = 0;
    } else {
      this.queue = [];
      this.queueIndex = -1;
    }
    Storage.setLastQueueIds(this.queue.map((t) => t && t.id).filter(Boolean));
    this.updateQueueCountUI();
    this.renderQueueDrawer();
    this.showToast('Up Next queue cleared');
  }

  async saveQueueAsPlaylist() {
    const upcoming = this.queue.slice(Math.max(0, this.queueIndex));
    const tracks = upcoming.filter((t) => t && t.id);
    if (tracks.length === 0) {
      this.showToast('Queue is empty — add songs before saving a playlist');
      return;
    }
    const title = await AppDialog.prompt({
      title: 'Save Queue as Playlist',
      message: `Create a new playlist from ${tracks.length} queued song${tracks.length === 1 ? '' : 's'}.`,
      placeholder: 'My Queue Mix',
      defaultValue: tracks[0]?.title ? `${tracks[0].title} Mix` : 'Queue Mix',
      confirmText: 'Save Playlist'
    });
    if (!title || !title.trim()) return;
    const pl = Storage.createPlaylist({
      title: title.trim(),
      description: 'Saved from Up Next queue',
      trackIds: tracks.map((t) => t.id)
    });
    this.playlists = Storage.getPlaylists();
    this.showToast(`Saved playlist "${pl.title}" (${tracks.length} songs)`);
    if (this.currentView === 'library' && this.currentLibraryTab === 'playlists') {
      this.renderPlaylists();
    }
  }

  updateQueueCountUI() {
    const upcomingCount = Math.max(0, this.queue.length - 1 - this.queueIndex);
    if (this.queueCountBadge) {
      this.queueCountBadge.textContent = upcomingCount;
      this.queueCountBadge.style.display = upcomingCount > 0 ? 'flex' : 'none';
    }
  }

  openQueueDrawer() {
    if (this.queueDrawerModal) {
      this.queueDrawerModal.classList.add('active');
      this.renderQueueDrawer();
    }
  }

  renderQueueDrawer() {
    if (!this.queueDrawerModal) return;

    if (this.currentTrack) {
      if (this.queueNowPlayingArt) this.queueNowPlayingArt.src = this.resolveTrackCover(this.currentTrack);
      if (this.queueNowPlayingTitle) this.queueNowPlayingTitle.textContent = this.currentTrack.title || 'Untitled';
      if (this.queueNowPlayingArtist) this.queueNowPlayingArtist.textContent = this.currentTrack.artist || 'Unknown Artist';
    }

    if (!this.queueUpcomingList) return;
    this.queueUpcomingList.innerHTML = '';

    const upcoming = this.queue.slice(this.queueIndex + 1);
    if (this.queueUpcomingCount) {
      this.queueUpcomingCount.textContent = `${upcoming.length} tracks`;
    }

    if (upcoming.length === 0) {
      this.queueUpcomingList.innerHTML = `
        <div style="text-align:center; padding:2rem 1rem; color:var(--color-text-dim); font-size:0.85rem;">
          No upcoming tracks in queue.<br>Play a playlist or album to queue songs!
        </div>
      `;
      return;
    }

    upcoming.forEach((track, relIdx) => {
      const actualIdx = this.queueIndex + 1 + relIdx;
      const safeTitle = escapeHtml(track.title || 'Untitled');
      const safeArtist = escapeHtml(track.artist || 'Unknown Artist');
      const safeCover = this.resolveTrackCover(track);
      const item = document.createElement('div');
      item.className = 'queue-track-item';
      item.dataset.queueIdx = String(actualIdx);
      item.innerHTML = `
        <button class="queue-drag-handle" title="Drag to reorder" type="button"
          aria-label="Reorder ${safeTitle} (position ${relIdx + 1} of ${upcoming.length})"
          aria-roledescription="sortable" ${upcoming.length <= 1 ? 'disabled' : ''}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <circle cx="5.5" cy="3.5" r="1.25"></circle>
            <circle cx="10.5" cy="3.5" r="1.25"></circle>
            <circle cx="5.5" cy="8" r="1.25"></circle>
            <circle cx="10.5" cy="8" r="1.25"></circle>
            <circle cx="5.5" cy="12.5" r="1.25"></circle>
            <circle cx="10.5" cy="12.5" r="1.25"></circle>
          </svg>
        </button>
        <img src="${safeCover}" alt="${safeTitle}" class="queue-thumb-img" crossorigin="anonymous" onerror="this.src='brand/elm-default-cover.svg'">
        <div style="flex:1; min-width:0;">
          <div style="font-weight:600; font-size:0.88rem; color:#fff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${safeTitle}</div>
          <div style="font-size:0.75rem; color:var(--color-text-dim); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${safeArtist}</div>
        </div>
        <div style="display:flex; gap:0.3rem; align-items:center;">
          <button class="btn-pill btn-sm btn-queue-play" style="font-size:0.75rem; padding:0.3rem 0.65rem;" title="Play Now" type="button">Play</button>
          <button class="btn-remove-from-playlist btn-queue-remove" title="Remove from Queue" type="button">&times;</button>
        </div>
      `;

      const dragHandle = item.querySelector('.queue-drag-handle');
      if (dragHandle && upcoming.length > 1) {
        this._bindQueueDragReorder(item, dragHandle, relIdx, actualIdx, upcoming.length, track.title || 'Track');
      }

      item.querySelector('.btn-queue-play').addEventListener('click', async (e) => {
        e.stopPropagation();
        this.queueIndex = actualIdx;
        await this.loadTrack(track, true);
        this.renderQueueDrawer();
      });

      item.querySelector('.btn-queue-remove').addEventListener('click', (e) => {
        e.stopPropagation();
        this.removeFromQueue(actualIdx);
      });

      this.queueUpcomingList.appendChild(item);
    });
  }

  _announceQueueMove(title, newPos, total) {
    if (!this.queueAriaStatus) return;
    this.queueAriaStatus.textContent = `${title} moved to position ${newPos} of ${total} in queue.`;
  }

  _bindQueueDragReorder(item, handle, startRelIdx, startActualIdx, totalUpcoming, trackTitle) {
    // Keyboard accessibility (ArrowUp / ArrowDown to reorder and preserve focus)
    handle.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      e.stopPropagation();
      const delta = e.key === 'ArrowUp' ? -1 : 1;
      const targetRelIdx = startRelIdx + delta;
      if (targetRelIdx < 0 || targetRelIdx >= totalUpcoming) return;
      const targetActualIdx = this.queueIndex + 1 + targetRelIdx;
      this.moveQueueItem(startActualIdx, targetActualIdx);
      this._announceQueueMove(trackTitle, targetRelIdx + 1, totalUpcoming);
      const nextHandle = this.queueUpcomingList?.children?.[targetRelIdx]?.querySelector('.queue-drag-handle');
      nextHandle?.focus();
    });

    handle.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const listEl = this.queueUpcomingList;
      if (!listEl) return;
      const items = Array.from(listEl.querySelectorAll('.queue-track-item'));
      if (items.length <= 1) return;

      const scrollBody = this.queueDrawerBody;
      const rects = items.map((el) => el.getBoundingClientRect());
      const draggedRect = rects[startRelIdx];
      if (!draggedRect) return;

      const rowGap = items.length > 1
        ? Math.max(0, rects[1].top - rects[0].bottom)
        : 7;
      const shiftAmount = draggedRect.height + rowGap;
      const origMids = rects.map((r) => r.top + r.height / 2);
      const minDy = rects[0].top - draggedRect.top;
      const maxDy = rects[items.length - 1].bottom - draggedRect.bottom;

      const startClientY = e.clientY;
      const startScrollTop = scrollBody ? scrollBody.scrollTop : 0;
      let lastClientY = e.clientY;
      let targetRelIdx = startRelIdx;
      let autoScrollRaf = 0;
      let finished = false;

      listEl.classList.add('is-reordering');
      if (scrollBody) scrollBody.classList.add('is-reordering');
      item.classList.add('is-dragging');

      let captured = false;
      try {
        handle.setPointerCapture(e.pointerId);
        captured = true;
      } catch {}
      const eventTarget = captured ? handle : window;

      const updatePositions = () => {
        const scrollDelta = scrollBody ? (scrollBody.scrollTop - startScrollTop) : 0;
        const rawDy = (lastClientY - startClientY) + scrollDelta;
        const clampedDy = Math.max(minDy, Math.min(maxDy, rawDy));
        item.style.transform = `translate3d(0, ${clampedDy}px, 0) scale(1.02)`;

        const draggedCenter = origMids[startRelIdx] + clampedDy;
        let nextRelIdx = startRelIdx;

        for (let i = 0; i < items.length; i++) {
          if (i === startRelIdx) continue;
          let shift = 0;
          if (i < startRelIdx && draggedCenter < origMids[i]) {
            shift = shiftAmount;
            nextRelIdx--;
          } else if (i > startRelIdx && draggedCenter > origMids[i]) {
            shift = -shiftAmount;
            nextRelIdx++;
          }
          items[i].style.transform = shift !== 0 ? `translate3d(0, ${shift}px, 0)` : '';
        }
        targetRelIdx = nextRelIdx;
      };

      const stepAutoScroll = () => {
        if (finished || !scrollBody || scrollBody.scrollHeight <= scrollBody.clientHeight) {
          autoScrollRaf = 0;
          return;
        }
        const bodyRect = scrollBody.getBoundingClientRect();
        const edge = 48;
        let scrollVel = 0;
        if (lastClientY < bodyRect.top + edge) {
          scrollVel = -Math.max(3, Math.round(((bodyRect.top + edge) - lastClientY) / 4));
        } else if (lastClientY > bodyRect.bottom - edge) {
          scrollVel = Math.max(3, Math.round((lastClientY - (bodyRect.bottom - edge)) / 4));
        }

        if (scrollVel !== 0) {
          const prevScroll = scrollBody.scrollTop;
          scrollBody.scrollTop += scrollVel;
          if (scrollBody.scrollTop !== prevScroll) {
            updatePositions();
          }
          autoScrollRaf = requestAnimationFrame(stepAutoScroll);
        } else {
          autoScrollRaf = 0;
        }
      };

      const onPointerMove = (moveEvent) => {
        if (finished || moveEvent.pointerId !== e.pointerId) return;
        lastClientY = moveEvent.clientY;
        updatePositions();
        if (!autoScrollRaf && scrollBody && scrollBody.scrollHeight > scrollBody.clientHeight) {
          autoScrollRaf = requestAnimationFrame(stepAutoScroll);
        }
      };

      const finishDrag = (commit) => {
        if (finished) return;
        finished = true;
        if (autoScrollRaf) cancelAnimationFrame(autoScrollRaf);

        eventTarget.removeEventListener('pointermove', onPointerMove);
        eventTarget.removeEventListener('pointerup', onPointerUp);
        eventTarget.removeEventListener('pointercancel', onPointerCancel);
        handle.removeEventListener('lostpointercapture', onPointerCancel);

        try {
          if (captured && handle.hasPointerCapture(e.pointerId)) {
            handle.releasePointerCapture(e.pointerId);
          }
        } catch {}

        listEl.classList.remove('is-reordering');
        if (scrollBody) scrollBody.classList.remove('is-reordering');
        item.classList.remove('is-dragging');
        for (const el of items) {
          el.style.transform = '';
        }

        if (commit && targetRelIdx !== startRelIdx) {
          const targetActualIdx = this.queueIndex + 1 + targetRelIdx;
          this.moveQueueItem(startActualIdx, targetActualIdx);
          this._announceQueueMove(trackTitle, targetRelIdx + 1, totalUpcoming);
        }
      };

      const onPointerUp = (upEvent) => {
        if (upEvent.pointerId !== e.pointerId) return;
        finishDrag(true);
      };
      const onPointerCancel = (cancelEvent) => {
        if (cancelEvent.pointerId !== undefined && cancelEvent.pointerId !== e.pointerId) return;
        finishDrag(false);
      };

      eventTarget.addEventListener('pointermove', onPointerMove);
      eventTarget.addEventListener('pointerup', onPointerUp);
      eventTarget.addEventListener('pointercancel', onPointerCancel);
      if (captured) {
        handle.addEventListener('lostpointercapture', onPointerCancel);
      }
    });
  }

  // Sleep Timer
  openSleepTimerModal() {
    if (this.sleepTimerModal) {
      if (this.btnTurnOffSleepTimer) {
        this.btnTurnOffSleepTimer.style.display = this.sleepTimerTargetMs ? 'block' : 'none';
      }
      this.sleepTimerModal.classList.add('active');
    }
  }

  setSleepTimer(minutesOrEndOfTrack) {
    if (this.sleepTimerInterval) {
      clearInterval(this.sleepTimerInterval);
      this.sleepTimerInterval = null;
    }

    if (minutesOrEndOfTrack === 'end_of_track') {
      this.sleepTimerTargetMs = 'end_of_track';
      if (this.sleepTimerBadge) {
        this.sleepTimerBadge.textContent = '1S';
        this.sleepTimerBadge.style.display = 'block';
      }
      if (this.btnSleepTimer) this.btnSleepTimer.classList.add('active');
      this.showToast('Sleep timer set: End of Current Song 🌙');
      return;
    }

    const durationMs = minutesOrEndOfTrack * 60 * 1000;
    this.sleepTimerTargetMs = Date.now() + durationMs;
    if (this.btnSleepTimer) this.btnSleepTimer.classList.add('active');
    this.showToast(`Sleep timer set for ${minutesOrEndOfTrack} minutes 🌙`);

    this.updateSleepTimerBadge();
    this.sleepTimerInterval = setInterval(() => {
      this.updateSleepTimerBadge();
    }, 1000);
  }

  updateSleepTimerBadge() {
    if (!this.sleepTimerTargetMs || this.sleepTimerTargetMs === 'end_of_track') return;
    const remainingMs = this.sleepTimerTargetMs - Date.now();
    if (remainingMs <= 0) {
      this.triggerSleepTimerExpiry();
      return;
    }
    const remainingMin = Math.ceil(remainingMs / 60000);
    if (this.sleepTimerBadge) {
      this.sleepTimerBadge.textContent = `${remainingMin}m`;
      this.sleepTimerBadge.style.display = 'block';
    }
  }

  triggerSleepTimerExpiry() {
    this.clearSleepTimer();
    const startVol = this.player.volume;
    let fadeStep = 0;
    const fadeTimer = setInterval(() => {
      fadeStep++;
      const currentVol = Math.max(0, startVol * (1 - fadeStep / 8));
      this.player.setVolume(currentVol);
      if (fadeStep >= 8) {
        clearInterval(fadeTimer);
        this.player.pause();
        this.player.setVolume(startVol);
        this.showToast('Sleep timer expired. Playback paused 🌙');
      }
    }, 500);
  }

  clearSleepTimer() {
    if (this.sleepTimerInterval) {
      clearInterval(this.sleepTimerInterval);
      this.sleepTimerInterval = null;
    }
    this.sleepTimerTargetMs = null;
    if (this.sleepTimerBadge) this.sleepTimerBadge.style.display = 'none';
    if (this.btnSleepTimer) this.btnSleepTimer.classList.remove('active');
    this.showToast('Sleep timer turned OFF');
  }

  // ==========================================================================
  // Playlists System: CRUD, Views, Smart Playlists
  // ==========================================================================

  _buildPlaylistArtHtml(playlist, allTracks, fallbackIconHtml, imgClass = 'playlist-card-img') {
    const safePlCover = playlist?.cover ? sanitizeUrl(playlist.cover, '') : '';
    const safeTitle = escapeHtml(playlist?.title || 'Playlist');
    if (safePlCover) {
      return `<img src="${safePlCover}" class="${imgClass}" alt="${safeTitle}" crossorigin="anonymous" onerror="this.style.display='none'">`;
    }
    const covers = [];
    const seen = new Set();
    for (const id of (playlist?.trackIds || [])) {
      const t = allTracks.find((x) => x && x.id === id);
      const resolved = t ? this.resolveTrackCover(t) : '';
      const cov = this._hasCustomArtwork(resolved) ? sanitizeUrl(resolved, '') : '';
      if (cov && !seen.has(cov)) {
        seen.add(cov);
        covers.push(cov);
        if (covers.length === 4) break;
      }
    }
    if (covers.length >= 2) {
      while (covers.length < 4) covers.push(covers[covers.length % 2]);
      return `<div class="playlist-cover-mosaic">${covers.map((c) => `<img src="${c}" alt="" crossorigin="anonymous" onerror="this.src='brand/elm-default-cover.svg'">`).join('')}</div>`;
    }
    if (covers.length === 1) {
      return `<img src="${covers[0]}" class="${imgClass}" alt="${safeTitle}" crossorigin="anonymous" onerror="this.src='brand/elm-default-cover.svg'">`;
    }
    return fallbackIconHtml;
  }

  async _downloadTracksBatch(tracksList = [], triggerBtn = null, label = 'Collection') {
    const list = (tracksList || []).filter((t) => t && t.audioUrl && !t.audioBlob);
    if (list.length === 0) {
      this.showToast('No remote tracks available to download here');
      return;
    }
    const offlineIds = await Storage.getOfflineTrackIds();
    const pending = list.filter((t) => !offlineIds.has(t.id));
    if (pending.length === 0) {
      this.showToast(`All songs in "${label}" are already saved offline`);
      return;
    }
    const origHtml = triggerBtn ? triggerBtn.innerHTML : '';
    if (triggerBtn) triggerBtn.disabled = true;
    let saved = 0;
    try {
      for (let i = 0; i < pending.length; i++) {
        if (triggerBtn) {
          triggerBtn.textContent = `Saving ${i + 1}/${pending.length}...`;
        }
        try {
          await Storage.downloadTrackForOffline(pending[i]);
          saved += 1;
        } catch (err) {
          console.warn('Batch offline save skipped track:', pending[i]?.title, err);
        }
      }
      this.tracks = await Storage.getAllTracks();
      this._homeDirty = true;
      this.showToast(`Saved ${saved}/${pending.length} songs from "${label}" for offline playback`);
      if (this.currentView === 'library') this.renderLibraryView();
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.innerHTML = origHtml;
      }
    }
  }

  renderPlaylists() {
    this.playlists = Storage.getPlaylists();

    if (this.smartLikedSongsCount) {
      this.smartLikedSongsCount.textContent = `${this.favorites.length} ${this.favorites.length === 1 ? 'Mezmur' : 'Mezmurs'}`;
    }
    if (this.smartRecentSongsCount) {
      this.smartRecentSongsCount.textContent = `${this.recentlyPlayed.length} ${this.recentlyPlayed.length === 1 ? 'Mezmur' : 'Mezmurs'}`;
    }

    if (!this.playlistsGrid) return;
    this.playlistsGrid.innerHTML = '';

    if (this.playlists.length === 0) {
      this.playlistsGrid.innerHTML = `
        <div style="grid-column: 1 / -1; padding: 3rem 1.5rem; text-align: center; color: var(--color-text-dim); background: rgba(255,255,255,0.02); border-radius: 18px; border: 1px dashed rgba(255,255,255,0.08);">
          <div style="font-size: 1.1rem; font-weight: 700; color: #fff; margin-bottom: 0.4rem;">No Custom Playlists Yet</div>
          <p style="font-size: 0.85rem; margin-bottom: 1.2rem;">Create playlists to curate your favorite Ethiopian Mezmurs, fasting sessions, or praise collections.</p>
          <button class="btn-primary" id="btnEmptyCreatePlaylist" style="display:inline-flex; align-items:center; gap:0.5rem; font-size:0.85rem; padding:0.6rem 1.25rem;">
            <span>Create Your First Playlist</span>
          </button>
        </div>
      `;
      const emptyBtn = this.playlistsGrid.querySelector('#btnEmptyCreatePlaylist');
      if (emptyBtn) emptyBtn.addEventListener('click', () => this.openCreatePlaylistModal());
      return;
    }

    const allMerged = this._getUniqueTrackPool();
    const defaultSvg = `<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" style="opacity:0.85;"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;

    this.playlists.forEach(pl => {
      const songCount = (pl.trackIds || []).length;
      const safePlTitle = escapeHtml(pl.title || 'Playlist');
      const safePlGrad = escapeHtml(pl.gradient || 'linear-gradient(135deg, #e5b95a, #d97706)');
      const artInner = this._buildPlaylistArtHtml(pl, allMerged, defaultSvg, 'playlist-card-img');
      const card = document.createElement('div');
      card.className = 'playlist-card';
      card.innerHTML = `
        <div class="playlist-card-art" style="background: ${safePlGrad};">
          ${artInner}
          <button class="playlist-card-hover-play" title="Play Playlist" type="button">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 3 20 12 6 21 6 3"/></svg>
          </button>
        </div>
        <div class="playlist-card-title" title="${safePlTitle}">${safePlTitle}</div>
        <div class="playlist-card-sub">${songCount} ${songCount === 1 ? 'Mezmur' : 'Mezmurs'}</div>
      `;

      card.addEventListener('click', () => {
        this.openPlaylistDetail(pl.id);
      });

      const playBtn = card.querySelector('.playlist-card-hover-play');
      if (playBtn) {
        playBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.activePlaylist = pl;
          this.playCurrentPlaylist(false);
        });
      }

      this.playlistsGrid.appendChild(card);
    });
  }

  _getPlaylistPresetCovers() {
    const presets = [
      'brand/elm-default-cover.svg'
    ];
    const seen = new Set(presets);
    for (const t of this.getAllTracksMerged()) {
      if (t && t.cover && !t.cover.startsWith('data:') && !seen.has(t.cover)) {
        seen.add(t.cover);
        presets.push(t.cover);
        if (presets.length >= 12) break;
      }
    }
    return presets;
  }

  _renderPlaylistPresetGallery(selectedUrl = '') {
    if (!this.playlistPresetGallery) return;
    this.playlistPresetGallery.innerHTML = '';
    const presets = this._getPlaylistPresetCovers();
    for (const url of presets) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `playlist-preset-thumb ${selectedUrl === url ? 'selected' : ''}`;
      btn.dataset.coverUrl = url;
      btn.title = 'Use this artwork';
      btn.innerHTML = `<img src="${sanitizeUrl(url)}" alt="Cover preset" loading="lazy" crossorigin="anonymous" onerror="this.src='brand/elm-default-cover.svg'">`;
      btn.addEventListener('click', () => {
        this._selectedPlaylistCover = url;
        if (this.playlistCoverPreviewImg) this.playlistCoverPreviewImg.src = sanitizeUrl(url);
        this._highlightSelectedPlaylistPreset(url);
      });
      this.playlistPresetGallery.appendChild(btn);
    }
  }

  _highlightSelectedPlaylistPreset(url) {
    if (!this.playlistPresetGallery) return;
    this.playlistPresetGallery.querySelectorAll('.playlist-preset-thumb').forEach(btn => {
      btn.classList.toggle('selected', btn.dataset.coverUrl === url);
    });
  }

  openCreatePlaylistModal(playlistToEdit = null) {
    this._editingPlaylistId = playlistToEdit ? playlistToEdit.id : null;
    this._selectedPlaylistCover = playlistToEdit ? (playlistToEdit.cover || '') : '';
    if (this.createPlaylistModalTitle) {
      this.createPlaylistModalTitle.textContent = playlistToEdit ? 'Edit Playlist' : 'Create Playlist';
    }
    if (this.btnSubmitCreatePlaylist) {
      this.btnSubmitCreatePlaylist.textContent = playlistToEdit ? 'Save Changes' : 'Create';
    }
    if (this.inputPlaylistTitle) this.inputPlaylistTitle.value = playlistToEdit ? (playlistToEdit.title || '') : '';
    if (this.inputPlaylistDesc) this.inputPlaylistDesc.value = playlistToEdit ? (playlistToEdit.description || '') : '';
    if (this.inputPlaylistCoverFile) this.inputPlaylistCoverFile.value = '';
    if (this.playlistCoverPreviewImg) {
      this.playlistCoverPreviewImg.src = this._selectedPlaylistCover
        ? sanitizeUrl(this._selectedPlaylistCover)
        : 'brand/elm-default-cover.svg';
    }
    this._renderPlaylistPresetGallery(this._selectedPlaylistCover);
    if (this.createPlaylistModal) this.createPlaylistModal.classList.add('active');
  }

  handleCreatePlaylist(e) {
    e.preventDefault();
    const title = this.inputPlaylistTitle ? this.inputPlaylistTitle.value.trim() : '';
    if (!title) return;
    const desc = this.inputPlaylistDesc ? this.inputPlaylistDesc.value.trim() : '';
    const cover = this._selectedPlaylistCover || '';

    let targetPl = null;
    if (this._editingPlaylistId) {
      targetPl = Storage.updatePlaylist(this._editingPlaylistId, { title, description: desc, cover });
      this.showToast(`Playlist "${title}" updated!`);
    } else {
      targetPl = Storage.createPlaylist(title, desc, cover);
      this.showToast(`Playlist "${targetPl.title}" created! 🎉`);
    }

    this._editingPlaylistId = null;
    this.playlists = Storage.getPlaylists();
    if (this.currentUser) this.pushCloudSyncDebounced();
    if (this.createPlaylistModal) this.createPlaylistModal.classList.remove('active');
    this.renderPlaylists();
    if (targetPl) this.openPlaylistDetail(targetPl.id);
  }

  openSmartPlaylist(type, { skipUrlSync = false } = {}) {
    const all = [...this.publicTracks, ...this.tracks];
    let tracks = [];
    let title = '';
    let desc = '';
    let grad = '';

    if (type === 'liked') {
      title = 'Liked Songs';
      desc = 'All your favorited songs in one place.';
      grad = 'linear-gradient(135deg, #f43f5e, #a855f7)';
      tracks = this.favorites.map(id => all.find(t => t.id === id)).filter(Boolean);
    } else {
      title = 'Recently Played';
      desc = 'Your recent listening history and tracks.';
      grad = 'linear-gradient(135deg, #3b82f6, #14b8a6)';
      tracks = this.recentlyPlayed.map(id => all.find(t => t.id === id)).filter(Boolean);
    }

    const smartPl = {
      id: `smart_${type}`,
      isSmart: true,
      title: title,
      description: desc,
      gradient: grad,
      trackIds: tracks.map(t => t.id)
    };

    this.activePlaylist = smartPl;
    this.renderSinglePlaylistView(smartPl, tracks);
    if (!skipUrlSync) {
      this._syncUrl({ name: 'playlist-smart', entityId: type });
    }
  }

  openPlaylistDetail(playlistId, { skipUrlSync = false } = {}) {
    const pl = Storage.getPlaylist(playlistId);
    if (!pl) return false;
    this.activePlaylist = pl;

    const all = [...this.publicTracks, ...this.tracks];
    const tracks = (pl.trackIds || []).map(id => all.find(t => t.id === id)).filter(Boolean);
    this.renderSinglePlaylistView(pl, tracks);
    if (!skipUrlSync) {
      this._syncUrl({ name: 'playlist-detail', entityId: pl.id }, { titleLabel: pl.title });
    }
    return true;
  }

  renderSinglePlaylistView(playlist, tracks = null) {
    if (!this.singlePlaylistView) return;
    this._syncLibraryViewToolbar('playlists', '', false);
    if (this.playlistsContainer) this.playlistsContainer.style.display = 'none';
    this.singlePlaylistView.style.display = 'flex';
    if (this.tabViewLibrary) this.tabViewLibrary.scrollTop = 0;

    const all = this._getUniqueTrackPool();
    const playlistTracks = tracks || (playlist.trackIds || []).map(id => all.find(t => t.id === id)).filter(Boolean);
    this._activePlaylistTracks = playlistTracks;

    // Banner Header
    if (this.playlistBannerTitle) this.playlistBannerTitle.textContent = playlist.title;
    if (this.playlistBannerDesc) this.playlistBannerDesc.textContent = playlist.description || 'Custom playlist on ELM';
    if (this.playlistBannerArt) {
      this.playlistBannerArt.style.background = playlist.gradient || 'linear-gradient(135deg, #e5b95a, #d97706)';
      const fallbackIcon = `<svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;
      if (playlist.isSmart && !playlist.cover) {
        const smartCoverTrack = playlistTracks.find((t) => this._hasCustomArtwork(this.resolveTrackCover(t)));
        this.playlistBannerArt.innerHTML = smartCoverTrack
          ? `<img src="${this.resolveTrackCover(smartCoverTrack)}" style="width:100%; height:100%; object-fit:cover; border-radius:16px;" alt="${escapeHtml(playlist.title)}">`
          : fallbackIcon;
      } else {
        this.playlistBannerArt.innerHTML = this._buildPlaylistArtHtml(playlist, all, fallbackIcon, 'playlist-banner-img');
      }
    }

    const totalDurSec = playlistTracks.reduce((acc, t) => acc + (this.getTrackDuration(t) || 0), 0);
    const totalMin = Math.round(totalDurSec / 60);
    if (this.playlistBannerMeta) {
      this.playlistBannerMeta.textContent = `${playlistTracks.length} songs ${totalMin > 0 ? `• ~${totalMin} min` : ''}`;
    }

    if (this.btnPlaylistEdit) {
      this.btnPlaylistEdit.style.display = playlist.isSmart ? 'none' : 'inline-flex';
    }
    if (this.btnPlaylistDelete) {
      this.btnPlaylistDelete.style.display = playlist.isSmart ? 'none' : 'inline-flex';
    }
    if (this.btnPlaylistAddTracks) {
      this.btnPlaylistAddTracks.style.display = playlist.isSmart ? 'none' : 'inline-flex';
    }

    if (!this.playlistTracksList) return;
    this.playlistTracksList.innerHTML = '';

    if (playlistTracks.length === 0) {
      this.playlistTracksList.innerHTML = `
        <div style="text-align:center; padding:3rem 1.5rem; color:var(--color-text-dim); background:rgba(255,255,255,0.02); border-radius:16px; border:1px dashed rgba(255,255,255,0.08);">
          <p style="font-size:0.9rem; margin-bottom:1rem;">This playlist is currently empty.</p>
          ${!playlist.isSmart ? `<button class="btn-primary" id="btnEmptyAddSongs" style="font-size:0.85rem; padding:0.55rem 1.2rem;">Add Songs to Playlist</button>` : ''}
        </div>
      `;
      const addBtn = this.playlistTracksList.querySelector('#btnEmptyAddSongs');
      if (addBtn) addBtn.addEventListener('click', () => this.openAddTracksToPlaylistPicker());
      return;
    }

    playlistTracks.forEach((track, idx) => {
      const isCurrent = this.currentTrack && this.currentTrack.id === track.id;
      const row = document.createElement('div');
      row.className = `playlist-track-row ${isCurrent ? 'playing' : ''}`;
      const trackDur = this.getTrackDuration(track);
      const safeTitle = escapeHtml(track.title || 'Untitled');
      const safeArtist = escapeHtml(track.artist || 'Unknown Artist');
      const safeCover = this.resolveTrackCover(track);
      row.innerHTML = `
        <span class="playlist-track-idx">${idx + 1}</span>
        <img src="${safeCover}" alt="${safeTitle}" class="playlist-track-thumb" crossorigin="anonymous" onerror="this.src='brand/elm-default-cover.svg'">
        <div style="flex:1; min-width:0;">
          <div class="playlist-track-title">${safeTitle}</div>
          <div class="playlist-track-artist">${safeArtist}</div>
        </div>
        <span class="playlist-track-duration">${LyricsParser.formatTime(trackDur, '--:--')}</span>
        ${!playlist.isSmart ? `<button class="btn-reorder-row btn-pl-up" title="Move Up" type="button" ${idx === 0 ? 'disabled' : ''}>&uarr;</button><button class="btn-reorder-row btn-pl-down" title="Move Down" type="button" ${idx === playlistTracks.length - 1 ? 'disabled' : ''}>&darr;</button>` : ''}
        <button class="btn-pill btn-sm btn-play-row" style="padding:0.3rem 0.65rem; font-size:0.75rem;" type="button">Play</button>
        ${!playlist.isSmart ? `<button class="btn-remove-from-playlist btn-remove-track-from-pl" title="Remove from playlist" type="button">&times;</button>` : ''}
      `;

      row.querySelector('.btn-pl-up')?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (Storage.reorderPlaylistTracks(playlist.id, idx, idx - 1)) {
          this.activePlaylist = Storage.getPlaylist(playlist.id);
          this.renderSinglePlaylistView(this.activePlaylist);
        }
      });
      row.querySelector('.btn-pl-down')?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (Storage.reorderPlaylistTracks(playlist.id, idx, idx + 1)) {
          this.activePlaylist = Storage.getPlaylist(playlist.id);
          this.renderSinglePlaylistView(this.activePlaylist);
        }
      });

      row.querySelector('.btn-play-row').addEventListener('click', async (e) => {
        e.stopPropagation();
        this.setQueue(playlistTracks, idx);
        await this.loadTrack(track, true);
        this.renderSinglePlaylistView(playlist, playlistTracks);
      });

      row.addEventListener('click', async (e) => {
        if (e.target.closest('button')) return;
        this.setQueue(playlistTracks, idx);
        await this.loadTrack(track, true);
        this.renderSinglePlaylistView(playlist, playlistTracks);
      });

      const removeBtn = row.querySelector('.btn-remove-track-from-pl');
      if (removeBtn) {
        removeBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.removeTrackFromPlaylist(playlist.id, track.id);
        });
      }

      this.playlistTracksList.appendChild(row);
    });
  }

  playCurrentPlaylist(shuffle = false) {
    if (!this.activePlaylist) return;
    const all = [...this.publicTracks, ...this.tracks];
    const tracks = (this.activePlaylist.trackIds || []).map(id => all.find(t => t.id === id)).filter(Boolean);
    if (tracks.length === 0) {
      this.showToast('Playlist is empty.');
      return;
    }

    if (shuffle) {
      this.shuffleMode = true;
      Storage.setShuffleState(true);
      this.initPlaybackModeUI();
    }

    this.setQueue(tracks, 0);
    this.loadTrack(this.queue[0], true);
    this.showToast(`Playing "${this.activePlaylist.title}" 🎶`);
  }

  async deleteCurrentPlaylist() {
    if (!this.activePlaylist || this.activePlaylist.isSmart) return;
    const confirmed = await AppDialog.confirm({
      title: 'Delete Playlist',
      message: `Are you sure you want to delete "${this.activePlaylist.title}"? Your songs will stay in the catalog.`,
      confirmText: 'Delete Playlist',
      danger: true
    });
    if (confirmed) {
      Storage.deletePlaylist(this.activePlaylist.id);
      this.playlists = Storage.getPlaylists();
      if (this.currentUser) this.pushCloudSyncDebounced();
      this.activePlaylist = null;
      this.showToast('Playlist deleted');
      if (this.singlePlaylistView) this.singlePlaylistView.style.display = 'none';
      if (this.playlistsContainer) this.playlistsContainer.style.display = 'flex';
      this.renderPlaylists();
      this._syncUrl({ name: 'playlists' }, { replace: true });
    }
  }

  removeTrackFromPlaylist(playlistId, trackId) {
    Storage.removeTrackFromPlaylist(playlistId, trackId);
    this.playlists = Storage.getPlaylists();
    if (this.currentUser) this.pushCloudSyncDebounced();
    this.showToast('Song removed from playlist');
    this.openPlaylistDetail(playlistId);
  }

  // Add to Playlist Picker Dialog
  openAddToPlaylistModal(track) {
    this.currentPendingPlaylistTrack = track || this.currentTrack;
    if (!this.currentPendingPlaylistTrack) {
      this.showToast('Select or play a song first');
      return;
    }

    if (this.addToPlaylistCover) {
      this.addToPlaylistCover.src = this.resolveTrackCover(this.currentPendingPlaylistTrack);
    }
    if (this.addToPlaylistTitle) {
      this.addToPlaylistTitle.textContent = this.currentPendingPlaylistTrack.title || 'Untitled';
    }
    if (this.addToPlaylistArtist) {
      this.addToPlaylistArtist.textContent = this.currentPendingPlaylistTrack.artist || 'Unknown Artist';
    }

    this.renderAddToPlaylistChoices();
    if (this.addToPlaylistModal) this.addToPlaylistModal.classList.add('active');
  }

  renderAddToPlaylistChoices() {
    if (!this.addToPlaylistChoicesList) return;
    this.addToPlaylistChoicesList.innerHTML = '';
    this.playlists = Storage.getPlaylists();

    if (this.playlists.length === 0) {
      this.addToPlaylistChoicesList.innerHTML = `
        <div style="text-align:center; padding:1.5rem; color:var(--color-text-dim); font-size:0.82rem;">
          No custom playlists yet. Click "Create New Playlist" above to start!
        </div>
      `;
      return;
    }

    const trackId = this.currentPendingPlaylistTrack ? this.currentPendingPlaylistTrack.id : null;

    this.playlists.forEach(pl => {
      const isAlreadyIn = trackId && Storage.isTrackInPlaylist(pl.id, trackId);
      const safePlTitle = escapeHtml(pl.title || 'Playlist');
      const safePlGrad = escapeHtml(pl.gradient || '#e5b95a');
      const row = document.createElement('div');
      row.className = `playlist-choice-row ${isAlreadyIn ? 'in-playlist' : ''}`;
      row.innerHTML = `
        <div style="display:flex; align-items:center; gap:0.65rem;">
          <div style="width:12px; height:12px; border-radius:50%; background:${safePlGrad}; flex-shrink:0;"></div>
          <div>
            <div style="font-weight:600; font-size:0.88rem; color:#fff;">${safePlTitle}</div>
            <div style="font-size:0.72rem; color:var(--color-text-dim);">${(pl.trackIds || []).length} songs</div>
          </div>
        </div>
        <button class="btn-pill btn-sm" style="font-size:0.75rem; padding:0.25rem 0.65rem; border-color:${isAlreadyIn ? 'var(--color-gold)' : 'rgba(255,255,255,0.2)'}; color:${isAlreadyIn ? 'var(--color-gold)' : '#fff'};" type="button">
          ${isAlreadyIn ? '✓ In Playlist' : '+ Add'}
        </button>
      `;

      row.addEventListener('click', () => {
        if (isAlreadyIn) {
          Storage.removeTrackFromPlaylist(pl.id, trackId);
          this.showToast(`Removed from "${pl.title}"`);
        } else {
          Storage.addTrackToPlaylist(pl.id, trackId);
          this.showToast(`Added to "${pl.title}" ✨`);
        }
        if (this.currentUser) this.pushCloudSyncDebounced();
        this.renderAddToPlaylistChoices();
        if (this.activePlaylist && this.activePlaylist.id === pl.id) {
          this.openPlaylistDetail(pl.id);
        }
      });

      this.addToPlaylistChoicesList.appendChild(row);
    });
  }

  // Catalog Song Picker for Single Playlist View
  openAddTracksToPlaylistPicker() {
    if (!this.activePlaylist) return;
    if (this.inputPlaylistSongSearch) this.inputPlaylistSongSearch.value = '';
    this.renderAddTracksPickerList('');
    if (this.addTracksToPlaylistPickerModal) this.addTracksToPlaylistPickerModal.classList.add('active');
  }

  renderAddTracksPickerList(filterQuery = '') {
    if (!this.playlistSongPickerList || !this.activePlaylist) return;
    this.playlistSongPickerList.innerHTML = '';

    const all = [...this.publicTracks, ...this.tracks];
    let filtered = all;
    if (filterQuery) {
      filtered = all.filter(t =>
        (t.title && t.title.toLowerCase().includes(filterQuery)) ||
        (t.artist && t.artist.toLowerCase().includes(filterQuery))
      );
    }

    if (filtered.length === 0) {
      this.playlistSongPickerList.innerHTML = `
        <div style="text-align:center; padding:2rem; color:var(--color-text-dim); font-size:0.85rem;">
          No matching songs found.
        </div>
      `;
      return;
    }

    filtered.forEach(track => {
      const isAlreadyIn = Storage.isTrackInPlaylist(this.activePlaylist.id, track.id);
      const safeTitle = escapeHtml(track.title || 'Untitled');
      const safeArtist = escapeHtml(track.artist || 'Unknown Artist');
      const safeCover = this.resolveTrackCover(track);
      const row = document.createElement('div');
      row.className = 'playlist-choice-row';
      row.innerHTML = `
        <div style="display:flex; align-items:center; gap:0.75rem; flex:1; min-width:0;">
          <img src="${safeCover}" alt="${safeTitle}" style="width:36px; height:36px; border-radius:6px; object-fit:cover;" onerror="this.src='brand/elm-default-cover.svg'">
          <div style="overflow:hidden;">
            <div style="font-weight:600; font-size:0.88rem; color:#fff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${safeTitle}</div>
            <div style="font-size:0.72rem; color:var(--color-text-dim); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${safeArtist}</div>
          </div>
        </div>
        <button class="btn-pill btn-sm" style="font-size:0.75rem; padding:0.3rem 0.75rem; ${isAlreadyIn ? 'color:var(--color-gold); border-color:var(--color-gold);' : ''}" type="button">
          ${isAlreadyIn ? '✓ Added' : '+ Add'}
        </button>
      `;

      row.querySelector('button').addEventListener('click', (e) => {
        e.stopPropagation();
        if (isAlreadyIn) {
          Storage.removeTrackFromPlaylist(this.activePlaylist.id, track.id);
          this.showToast(`Removed "${track.title}"`);
        } else {
          Storage.addTrackToPlaylist(this.activePlaylist.id, track.id);
          this.showToast(`Added "${track.title}" to playlist!`);
        }
        if (this.currentUser) this.pushCloudSyncDebounced();
        this.renderAddTracksPickerList(this.inputPlaylistSongSearch ? this.inputPlaylistSongSearch.value.trim().toLowerCase() : '');
        this.openPlaylistDetail(this.activePlaylist.id);
      });

      this.playlistSongPickerList.appendChild(row);
    });
  }

  async shareRoomInvite(buttonEl, labelEl) {
    if (!this.activeRoom) return;
    const roomCode = this.activeRoom.roomCode;
    let baseUrl = window.location.origin;
    if (this.syncMode === 'local' && this.localLanUrl) {
      baseUrl = this.localLanUrl;
    }
    const url = `${baseUrl}/room/${encodeURIComponent(roomCode)}?mode=${encodeURIComponent(this.syncMode)}`;
    const trackTitle = (this.activeRoom.currentTrack && this.activeRoom.currentTrack.title)
      ? this.activeRoom.currentTrack.title
      : 'Ethiopian Mezmur';

    const shareData = {
      title: `Listen with me on ELM (${roomCode})`,
      text: `Join my live Mezmur listening session on ELM! We're playing "${trackTitle}". Room: ${roomCode}`,
      url: url
    };

    // 1. Try native Web Share API (mobile devices, Safari, Chrome)
    if (navigator.share) {
      try {
        await navigator.share(shareData);
        if (labelEl) {
          const origText = labelEl.textContent;
          labelEl.textContent = 'Shared!';
          setTimeout(() => { if (labelEl) labelEl.textContent = origText; }, 2000);
        }
        return;
      } catch (err) {
        if (err.name === 'AbortError') return; // User cancelled share dialog
      }
    }

    // 2. Clipboard fallback if Web Share is unavailable or declined
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(url);
        const origText = labelEl ? labelEl.textContent : 'Share';
        if (labelEl) labelEl.textContent = 'Link Copied!';
        if (this.showToast) this.showToast('Room link copied to clipboard!');
        setTimeout(() => {
          if (labelEl) labelEl.textContent = origText;
        }, 2200);
        return;
      } catch (e) {
        await AppDialog.prompt({
          title: 'Room Invite Link',
          message: 'Copy and send this invite link to friends:',
          defaultValue: url,
          readOnly: true,
          confirmText: 'Done'
        });
      }
    } else {
      await AppDialog.prompt({
        title: 'Room Invite Link',
        message: 'Copy and send this invite link to friends:',
        defaultValue: url,
        readOnly: true,
        confirmText: 'Done'
      });
    }
  }

  // Backwards compatibility alias
  copyRoomInviteLink(buttonEl, labelEl) {
    return this.shareRoomInvite(buttonEl, labelEl);
  }

  // --------------------------------------------------------------------------
  // Deterministic Render Mode (?renderMode=1) & Admin Cloud Video Studio
  // --------------------------------------------------------------------------
  initRenderMode() {
    if (!this.appEl) return;
    const format = (this.renderParams && this.renderParams.format) || '9x16';
    const theme = (this.renderParams && this.renderParams.theme) || 'theme-apple-kinetic';

    this.appEl.classList.add('render-mode', 'is-fullscreen', 'creator-recording-mode', 'is-playing');
    this.appEl.classList.toggle('render-vertical', format === '9x16');
    this.appEl.classList.toggle('render-landscape', format !== '9x16');
    document.body.classList.add('is-fullscreen');

    if (this.themeManager) {
      this.themeManager.applyTheme(theme);
    }
    this.applyPerformanceMode();
    this.switchTab('lyrics');

    if (this.tiktokWatermark) {
      this.tiktokWatermark.style.display = 'block';
    }
    if (this.vinylDisc) {
      this.vinylDisc.classList.remove('paused');
      this.vinylDisc.classList.add('spinning');
    }
    if (this.ambientParticles && this.ambientParticles.setRenderMode) {
      this.ambientParticles.setRenderMode(true);
    }

    this._renderScrollTop = null;
    window.__RENDER_API__ = {
      loadTrackData: async (trackData) => {
        if (!trackData) return false;
        this._renderScrollTop = null;
        if (trackData.lyricsPrefs && typeof trackData.lyricsPrefs === 'object') {
          const lp = trackData.lyricsPrefs;
          if (lp.viewMode) this.setLyricsViewMode(lp.viewMode, false);
          if (lp.fontSize) this.setLyricsFontSize(lp.fontSize, false);
        }
        await this.loadTrack(trackData, false);
        if (this.tiktokWatermark) this.tiktokWatermark.style.display = 'block';
        if (this.vinylDisc) {
          this.vinylDisc.classList.remove('paused');
          this.vinylDisc.classList.add('spinning');
        }
        try {
          if (document.fonts && document.fonts.ready) await document.fonts.ready;
        } catch (e) { }
        this._measureLyricPositions();
        return true;
      },
      seekFrame: (timeSec, deltaMs = 33.33) => {
        const t = Math.max(0, Number(timeSec) || 0);
        if (this.player) this.player.currentTime = t;

        // Synchronous lyric highlight without triggering manual-browse box
        this.syncLyrics(t, true, false);
        if (this.lyricsScrollWrap) {
          // Force style recalculation so newly activated CSS transitions register before scrubbing
          void this.lyricsScrollWrap.offsetWidth;
        }

        if (this.lyricsViewport && this.lyricsScrollWrap) {
          const lines = this.lyricsScrollWrap.children;
          if (!this._lyricPositions || this._lyricPositions.length !== lines.length) {
            this._measureLyricPositions();
          }
          const wrapHeight = this.lyricsViewport.clientHeight || 420;
          const targetIdx = this.activeLyricIndex >= 0 ? this.activeLyricIndex : 0;
          const pos = (this._lyricPositions && this._lyricPositions[targetIdx]) || {
            top: lines[targetIdx] ? lines[targetIdx].offsetTop : 0,
            height: lines[targetIdx] ? (lines[targetIdx].offsetHeight || 48) : 48
          };
          const totalHeight = this.lyricsScrollWrap.scrollHeight || this.lyricsViewport.scrollHeight || 0;
          const maxScrollTop = Math.max(0, totalHeight - wrapHeight);
          const targetTop = Math.max(0, Math.min(maxScrollTop, pos.top - (wrapHeight / 2) + (pos.height / 2)));

          if (this._renderScrollTop === null) {
            this._renderScrollTop = targetTop;
          } else {
            const alpha = 1 - Math.exp(-Math.max(1, deltaMs) / 165);
            this._renderScrollTop += (targetTop - this._renderScrollTop) * alpha;
          }
          this.lyricsViewport.scrollTop = 0;
          this.lyricsScrollWrap.style.transform = `translate3d(0, ${(-this._renderScrollTop).toFixed(3)}px, 0)`;
        }

        if (this.ambientParticles && this.ambientParticles.stepDeterministic) {
          this.ambientParticles.stepDeterministic(deltaMs);
        }

        try {
          const anims = document.getAnimations();
          for (const anim of anims) {
            if (anim.playState === 'running') anim.pause();
            if (typeof CSSAnimation !== 'undefined' && anim instanceof CSSAnimation) {
              anim.currentTime = t * 1000;
            } else {
              anim.currentTime = (Number(anim.currentTime) || 0) + deltaMs;
            }
          }
        } catch (e) { }
      }
    };
  }

  _parseTimelineSec(val) {
    const raw = String(val || '').trim();
    if (!raw) return 0;
    if (/^\d+(\.\d+)?$/.test(raw)) return Math.max(0, Number(raw));
    const parts = raw.split(':').map(Number);
    if (parts.some((n) => !isFinite(n) || n < 0)) return NaN;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return NaN;
  }

  _formatTimelineSec(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    return `${mins}:${String(rem).padStart(2, '0')}`;
  }

  _formatTimelineExactSec(sec) {
    const raw = Math.max(0, Number(sec) || 0);
    const rounded = Math.round(raw * 100) / 100;
    const mins = Math.floor(rounded / 60);
    const rem = Math.round((rounded - mins * 60) * 100) / 100;
    const whole = Math.floor(rem);
    const centis = Math.round((rem - whole) * 100);
    const base = `${mins}:${String(whole).padStart(2, '0')}`;
    return centis > 0 ? `${base}.${String(centis).padStart(2, '0')}` : base;
  }

  _hasVideoStudioSavedTheme() {
    try {
      const raw = localStorage.getItem('ethio_video_studio_prefs');
      if (!raw) return false;
      const p = JSON.parse(raw);
      return Boolean(p && p.theme);
    } catch {
      return false;
    }
  }

  _syncVideoStudioScreenCards() {
    if (!this.videoStudioScreenGrid || !this.videoStudioTheme) return;
    const activeTheme = this.videoStudioTheme.value || 'theme-apple-kinetic';
    this.videoStudioScreenGrid.querySelectorAll('[data-screen-theme]').forEach((card) => {
      card.classList.toggle('active', card.dataset.screenTheme === activeTheme);
    });
  }

  _syncVideoStudioContextStates() {
    const theme = this.videoStudioTheme ? this.videoStudioTheme.value : 'theme-apple-kinetic';
    const format = this.videoStudioFormat ? this.videoStudioFormat.value : '9x16';
    const rangeMode = this.videoStudioRangeMode ? this.videoStudioRangeMode.value : 'full';
    const isFullBg = isFullBleedVideoTheme(theme);
    const isClassic = theme === 'theme-ethio-classic';

    if (this.btnPresetTikTokShort) {
      this.btnPresetTikTokShort.classList.toggle('active', format === '9x16' && rangeMode === 'clip');
    }
    if (this.btnPresetYouTubeFull) {
      this.btnPresetYouTubeFull.classList.toggle('active', format === '16x9' && rangeMode === 'full');
    }
    if (this.videoStudioBgCard) {
      this.videoStudioBgCard.classList.toggle('is-context-muted', !isFullBg);
    }
    if (this.videoStudioBgContextHint) {
      this.videoStudioBgContextHint.textContent = isFullBg
        ? 'Active on selected full-backdrop screen'
        : 'Picking a backdrop switches to Sacred Player';
    }
    if (this.videoStudioTextPosField) this.videoStudioTextPosField.classList.toggle('is-context-muted', !isFullBg);
    if (this.videoStudioScrimField) this.videoStudioScrimField.classList.toggle('is-context-muted', !isFullBg);
    if (this.videoStudioTwoToneRow) this.videoStudioTwoToneRow.classList.toggle('is-context-muted', !isFullBg);
    if (this.videoStudioKenBurnsRow) this.videoStudioKenBurnsRow.classList.toggle('is-context-muted', !isFullBg);
    if (this.videoStudioProgressBarField) this.videoStudioProgressBarField.classList.toggle('is-context-muted', isFullBg);
    if (this.videoStudioSpectrumRingRow) this.videoStudioSpectrumRingRow.classList.toggle('is-context-muted', isFullBg);
    if (this.videoStudioClassicBeaconRow) this.videoStudioClassicBeaconRow.classList.toggle('is-context-muted', !isClassic);
    if (this.videoStudioAlbumPillRow) this.videoStudioAlbumPillRow.classList.toggle('is-context-muted', format === '9x16');
  }

  resetVideoStudioDefaults() {
    try { localStorage.removeItem('ethio_video_studio_prefs'); } catch { }
    this._revokeVideoStudioCustomBg();
    if (this.videoStudioBgFileInput) this.videoStudioBgFileInput.value = '';
    this._videoStudioBgPreset = 'auto';
    if (this.videoStudioFormat) this.videoStudioFormat.value = '9x16';
    if (this.videoStudioTheme) this.videoStudioTheme.value = 'theme-apple-kinetic';
    if (this.videoStudioRangeMode) this.videoStudioRangeMode.value = 'full';
    if (this.videoStudioFps) this.videoStudioFps.value = '60';
    if (this.videoStudioOnlyClipLyrics) this.videoStudioOnlyClipLyrics.checked = true;
    if (this.videoStudioClipIntroFx) this.videoStudioClipIntroFx.value = 'breath-swell';
    this._videoStudioAudioLeadSec = null;
    if (this.videoStudioFontStyle) this.videoStudioFontStyle.value = 'poster-black';
    if (this.videoStudioLyricSize) this.videoStudioLyricSize.value = 'auto';
    if (this.videoStudioProgressBar) this.videoStudioProgressBar.value = 'auto';
    if (this.videoStudioTextPosition) this.videoStudioTextPosition.value = 'auto';
    if (this.videoStudioScrimLevel) this.videoStudioScrimLevel.value = 'balanced';
    if (this.videoStudioShowLyrics) this.videoStudioShowLyrics.checked = true;
    if (this.videoStudioPreRollStar) this.videoStudioPreRollStar.checked = true;
    if (this.videoStudioTwoToneLyrics) this.videoStudioTwoToneLyrics.checked = true;
    if (this.videoStudioKenBurns) this.videoStudioKenBurns.checked = true;
    if (this.videoStudioNormalizeAudio) this.videoStudioNormalizeAudio.checked = true;
    if (this.videoStudioSmoothFades) this.videoStudioSmoothFades.checked = true;
    if (this.videoStudioFilmGrain) this.videoStudioFilmGrain.checked = true;
    if (this.videoStudioHighContrast) this.videoStudioHighContrast.checked = true;
    if (this.videoStudioParticles) this.videoStudioParticles.checked = true;
    if (this.videoStudioClassicBroadcast) this.videoStudioClassicBroadcast.checked = true;
    if (this.videoStudioShowWatermark) this.videoStudioShowWatermark.checked = true;
    if (this.videoStudioShowAlbumPill) this.videoStudioShowAlbumPill.checked = true;
    if (this.videoStudioAudioReactive) this.videoStudioAudioReactive.checked = true;
    if (this.videoStudioSpectrumRing) this.videoStudioSpectrumRing.checked = true;
    if (this.videoStudioLineSweep) this.videoStudioLineSweep.checked = true;
    if (this.videoStudioEndCard) this.videoStudioEndCard.checked = true;
    if (this.videoStudioHookText) this.videoStudioHookText.value = '';
    this._applyVideoStudioAudioFxPreset('original');
    this._videoStudioStemMode = 'full';
    this._hideStemError();
    this._syncStemMixUI();
    this._switchVideoStudioAudioSourcePreservingPlayback();
    this._syncVideoStudioRangeVisibility();
    this._syncVideoStudioScreenCards();
    this._syncVideoStudioBgChips();
    this._syncVideoStudioContextStates();
    CustomDropdown.syncAll();
    this._updateVideoStudioEstimate();
    this._rebuildVideoStudioPreview();
    this.showToast('Restored default Video Studio settings');
  }

  _syncVideoStudioBgChips() {
    const activePreset = this._videoStudioCustomBg ? 'custom' : (this._videoStudioBgPreset || 'auto');
    if (this.videoStudioBgChips) {
      this.videoStudioBgChips.querySelectorAll('[data-bg-preset]').forEach((chip) => {
        chip.classList.toggle('active', chip.dataset.bgPreset === activePreset);
      });
    }
    if (this.videoStudioBgFileChip && this.videoStudioBgFileName) {
      if (this._videoStudioCustomBg) {
        this.videoStudioBgFileChip.style.display = 'flex';
        const kindLabel = this._videoStudioCustomBg.kind === 'video' ? 'Video' : 'Photo';
        this.videoStudioBgFileName.textContent = `${this._videoStudioCustomBg.name} (${kindLabel} • ${formatBytesCompact(this._videoStudioCustomBg.file.size)})`;
      } else {
        this.videoStudioBgFileChip.style.display = 'none';
        this.videoStudioBgFileName.textContent = '';
      }
    }
  }

  _setVideoStudioBgPreset(preset) {
    this._videoStudioBgPreset = preset || 'auto';
    if (this._videoStudioCustomBg && preset !== 'custom') {
      this._revokeVideoStudioCustomBg();
    }
    if (preset && preset !== 'auto' && this.videoStudioTheme && !isFullBleedVideoTheme(this.videoStudioTheme.value)) {
      this.videoStudioTheme.value = 'theme-sacred-player';
      CustomDropdown.syncAll();
      this._syncVideoStudioScreenCards();
      this.showToast('Switched to Sacred Player screen for full-bleed backdrop');
    }
    this._syncVideoStudioBgChips();
    this._syncVideoStudioContextStates();
    this._saveVideoStudioPrefs();
    this._updateVideoStudioEstimate();
    this._rebuildVideoStudioPreview();
  }

  _revokeVideoStudioCustomBg() {
    if (!this._videoStudioCustomBg) return;
    try {
      if (this._videoStudioCustomBg.videoEl) {
        this._videoStudioCustomBg.videoEl.pause();
        this._videoStudioCustomBg.videoEl.removeAttribute('src');
        this._videoStudioCustomBg.videoEl.load();
      }
      if (this._videoStudioCustomBg.objectUrl) {
        URL.revokeObjectURL(this._videoStudioCustomBg.objectUrl);
      }
    } catch { }
    this._videoStudioCustomBg = null;
  }

  _clearVideoStudioCustomBg() {
    this._revokeVideoStudioCustomBg();
    if (this.videoStudioBgFileInput) this.videoStudioBgFileInput.value = '';
    this._videoStudioBgPreset = 'auto';
    this._syncVideoStudioBgChips();
    this._updateVideoStudioEstimate();
    this._rebuildVideoStudioPreview();
  }

  async _handleVideoStudioBgFileSelect(file) {
    if (!file) return;
    const isVideo = (file.type && file.type.startsWith('video/')) || /\.(mp4|webm|mov|m4v)$/i.test(file.name || '');
    const isImage = (file.type && file.type.startsWith('image/')) || /\.(png|jpe?g|webp|gif)$/i.test(file.name || '');
    if (!isVideo && !isImage) {
      this.showToast('Please choose an image (.jpg, .png, .webp) or video (.mp4, .webm, .mov).');
      return;
    }
    const MAX_BG_VIDEO_BYTES = 500 * 1024 * 1024;
    const MAX_BG_IMAGE_BYTES = 20 * 1024 * 1024;
    if (isVideo && file.size > MAX_BG_VIDEO_BYTES) {
      AppDialog.alert({
        title: 'Backdrop Video Too Large',
        message: `Selected video is ${formatBytesCompact(file.size)}. Maximum supported backdrop video size is 500 MB.`
      });
      return;
    }
    if (!isVideo && file.size > MAX_BG_IMAGE_BYTES) {
      AppDialog.alert({
        title: 'Backdrop Photo Too Large',
        message: `Selected image is ${formatBytesCompact(file.size)}. Maximum supported backdrop photo size is 20 MB.`
      });
      return;
    }

    this._revokeVideoStudioCustomBg();
    const objectUrl = URL.createObjectURL(file);
    let mediaEl = null;

    if (isVideo) {
      const v = document.createElement('video');
      v.muted = true;
      v.loop = true;
      v.playsInline = true;
      v.preload = 'metadata';
      v.src = objectUrl;
      await new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(done, 6000);
        v.onloadeddata = done;
        v.onloadedmetadata = done;
        v.onerror = done;
      });
      mediaEl = v;
    } else {
      mediaEl = await this._loadPreviewImage(objectUrl);
    }

    this._videoStudioCustomBg = {
      file,
      kind: isVideo ? 'video' : 'image',
      name: file.name || (isVideo ? 'backdrop.mp4' : 'backdrop.jpg'),
      objectUrl,
      mediaEl,
      uploadedUrl: ''
    };
    this._videoStudioBgPreset = 'custom';

    if (this.videoStudioTheme && !isFullBleedVideoTheme(this.videoStudioTheme.value)) {
      this.videoStudioTheme.value = 'theme-sacred-player';
      CustomDropdown.syncAll();
      this._syncVideoStudioScreenCards();
      this.showToast(`Applied ${isVideo ? 'video' : 'photo'} backdrop on Sacred Player screen`);
    } else {
      this.showToast(`Loaded ${isVideo ? 'video' : 'photo'} backdrop in Live Preview`);
    }

    this._syncVideoStudioBgChips();
    this._syncVideoStudioContextStates();
    this._updateVideoStudioEstimate();
    this._rebuildVideoStudioPreview();
  }

  _applyVideoStudioAudioFxPreset(presetId) {
    const p = AUDIO_FX_PRESETS[presetId] || AUDIO_FX_PRESETS.original;
    this._videoStudioAudioFxPreset = p.id;
    if (this.videoStudioAudioSpeed) this.videoStudioAudioSpeed.value = p.speedRate.toFixed(2);
    if (this.videoStudioAudioSpeedLabel) this.videoStudioAudioSpeedLabel.textContent = `${p.speedRate.toFixed(2)}x`;
    if (this.videoStudioAudioPitchShift) this.videoStudioAudioPitchShift.checked = p.shiftPitch;
    if (this.videoStudioAudioReverb) this.videoStudioAudioReverb.value = p.reverbLevel;
    if (this.videoStudioAudioWarmth) this.videoStudioAudioWarmth.value = p.warmthPreset;
    if (this.videoStudioAudio8d) this.videoStudioAudio8d.checked = p.spatial8d;
    CustomDropdown.syncAll();
    this._syncAudioFxSummaryAndLive();
    this._saveVideoStudioPrefs();
    this._updateVideoStudioEstimate();
    this._rebuildVideoStudioPreview();
    this.showToast(`Audio FX: ${p.label}`);
  }

  _syncAudioFxSummaryAndLive() {
    const speed = this.videoStudioAudioSpeed ? Number(this.videoStudioAudioSpeed.value || 1) : 1.0;
    const shiftPitch = this.videoStudioAudioPitchShift ? this.videoStudioAudioPitchShift.checked : false;
    const reverb = this.videoStudioAudioReverb ? this.videoStudioAudioReverb.value : 'none';
    const warmth = this.videoStudioAudioWarmth ? this.videoStudioAudioWarmth.value : 'flat';
    const spatial8d = this.videoStudioAudio8d ? this.videoStudioAudio8d.checked : false;

    let matchedPreset = 'original';
    let foundMatch = false;
    for (const [id, p] of Object.entries(AUDIO_FX_PRESETS)) {
      if (Math.abs(p.speedRate - speed) < 0.005 && p.shiftPitch === shiftPitch &&
          p.reverbLevel === reverb && p.warmthPreset === warmth && p.spatial8d === spatial8d) {
        matchedPreset = id;
        foundMatch = true;
        break;
      }
    }
    this._videoStudioAudioFxPreset = foundMatch ? matchedPreset : 'custom';
    if (this.videoStudioAudioFxChips) {
      this.videoStudioAudioFxChips.querySelectorAll('[data-audio-fx]').forEach((chip) => {
        chip.classList.toggle('active', foundMatch && chip.dataset.audioFx === matchedPreset);
      });
    }
    if (this.videoStudioAudioSpeedLabel) {
      this.videoStudioAudioSpeedLabel.textContent = `${speed.toFixed(2)}x`;
    }
    if (this.videoStudioAudioFxSummary) {
      const label = foundMatch ? (AUDIO_FX_PRESETS[matchedPreset]?.label || 'Custom FX') : 'Custom FX';
      const parts = [label, `${speed.toFixed(2)}x`];
      if (reverb !== 'none') parts.push(reverb);
      if (spatial8d) parts.push('8D');
      this.videoStudioAudioFxSummary.textContent = parts.join(' • ');
    }
    const stemMix = this._getVideoStudioStemMix();
    if (this._videoAudioFxPreview && this._videoStudioAuditionEnabled) {
      this._videoAudioFxPreview.applyFx({
        preset: foundMatch ? matchedPreset : 'original',
        speedRate: speed,
        shiftPitch,
        reverbLevel: reverb,
        warmthPreset: warmth,
        spatial8d
      }, stemMix);
    }
    const bgVideoEl = (this._videoStudioCustomBg && this._videoStudioCustomBg.kind === 'video')
      ? this._videoStudioCustomBg.mediaEl
      : null;
    if (bgVideoEl) {
      try { bgVideoEl.playbackRate = Math.max(0.25, Math.min(4, speed)); } catch { }
    }
  }

  toggleVideoStudioAuditionAudio() {
    this._videoStudioAuditionEnabled = !this._videoStudioAuditionEnabled;
    if (this.btnVideoStudioAuditionAudio) {
      this.btnVideoStudioAuditionAudio.textContent = this._videoStudioAuditionEnabled ? 'Sound: On' : 'Sound: Off';
      this.btnVideoStudioAuditionAudio.classList.toggle('video-studio-audition-active', this._videoStudioAuditionEnabled);
    }
    if (this._videoStudioAuditionEnabled) {
      if (this.player && this.player.isPlaying) {
        this.togglePlay();
      }
      if (this._previewPlayRaf && this._previewSceneCfg) {
        const cfg = this._previewSceneCfg;
        const audioUrl = this._getActiveVideoStudioAudioUrl(cfg);
        if (audioUrl) {
          if (!this._videoAudioFxPreview) this._videoAudioFxPreview = new VideoAudioFxPreview();
          this._videoAudioFxPreview.loadSource(audioUrl);
          const ratio = this.videoStudioPreviewScrubber ? (Number(this.videoStudioPreviewScrubber.value) || 0) / 1000 : 0;
          const baseStart = cfg.audioStartSec ?? cfg.startSec;
          const sourceSpan = Math.max(0.5, cfg.endSec - baseStart);
          const outSec = ratio * (cfg.outputDurationSec || sourceSpan);
          const activeStretch = Math.max(0.5, sourceSpan / (cfg.audioFx?.speedRate || 1.0));
          const srcSec = baseStart + Math.min(1, outSec / activeStretch) * sourceSpan;
          this._videoAudioFxPreview.playFromSourceTime(
            this._toStemAudioTimeSec(cfg, srcSec),
            cfg.audioFx,
            cfg.rangeMode === 'clip'
              ? { preRollSec: cfg.preRollSec, introMode: cfg.clipIntroFx, lyricStartSec: cfg.lyricStartSec }
              : null,
            null
          );
        }
      }
    } else if (this._videoAudioFxPreview) {
      this._videoAudioFxPreview.pause();
    }
  }

  _setClipPickMode(mode) {
    this._clipPickMode = mode === 'end' ? 'end' : 'start';
    if (this.btnClipPickStart) this.btnClipPickStart.classList.toggle('active', this._clipPickMode === 'start');
    if (this.btnClipPickEnd) this.btnClipPickEnd.classList.toggle('active', this._clipPickMode === 'end');
  }

  _renderVideoStudioLyricPicker() {
    if (!this.videoStudioLyricPickerList) return;
    const isClip = this.videoStudioRangeMode && this.videoStudioRangeMode.value === 'clip';
    if (this.videoStudioLyricPickerBox) {
      this.videoStudioLyricPickerBox.style.display = isClip ? 'flex' : 'none';
    }
    if (!isClip) return;

    const cfg = this._getVideoStudioConfig();
    if (this.videoStudioClipSpanBadge) {
      if (cfg.rangeValid) {
        const coreDur = Math.max(0, cfg.endSec - cfg.startSec);
        const leadRounded = Math.round(cfg.preRollSec * 10) / 10;
        const leadLabel = leadRounded >= 60
          ? this._formatTimelineSec(leadRounded)
          : `${Number.isInteger(leadRounded) ? leadRounded : leadRounded.toFixed(1)}s`;
        this.videoStudioClipSpanBadge.textContent = cfg.preRollSec >= 0.35
          ? `Clip: ${this._formatTimelineSec(coreDur)} (+${leadLabel} lead-in)`
          : `Clip: ${this._formatTimelineSec(coreDur)}`;
      } else {
        this.videoStudioClipSpanBadge.textContent = 'Invalid range';
      }
    }

    const parsed = cfg.track ? LyricsParser.parse(cfg.track.lrc || '') : [];
    this._cachedPickerLyrics = parsed;
    this.videoStudioLyricPickerList.innerHTML = '';

    if (parsed.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = 'font-size:0.75rem; color:var(--color-text-dim); padding:0.4rem 0.25rem;';
      empty.textContent = 'No synced lyrics on this track — adjust Start/End times above.';
      this.videoStudioLyricPickerList.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    let startIdx = -1;
    let bestStartDiff = Infinity;
    for (let i = 0; i < parsed.length; i++) {
      const diff = Math.abs(parsed[i].time - cfg.startSec);
      if (diff <= 0.65 && diff < bestStartDiff) {
        bestStartDiff = diff;
        startIdx = i;
      }
    }
    if (startIdx === -1) {
      startIdx = Math.max(0, LyricsParser.getActiveIndex(parsed, cfg.startSec + 0.15));
    }

    let endIdx = -1;
    for (let i = 0; i < parsed.length; i++) {
      if (parsed[i].time < cfg.endSec - 0.05) endIdx = i;
    }

    for (let i = 0; i < parsed.length; i++) {
      const item = parsed[i];
      const inRange = cfg.rangeValid && i >= Math.max(0, startIdx) && i <= endIdx;
      const isStart = i === startIdx;
      const isEnd = i === endIdx && endIdx >= Math.max(0, startIdx);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `video-studio-lyric-pick-row${inRange ? ' is-in-range' : ''}${(isStart || isEnd) ? ' is-bound' : ''}`;
      btn.dataset.lyricIdx = String(i);

      const ts = document.createElement('span');
      ts.className = 'video-studio-lyric-pick-ts';
      ts.textContent = this._formatTimelineSec(item.time);

      const txt = document.createElement('span');
      txt.className = 'video-studio-lyric-pick-text';
      txt.textContent = item.text || '♪';

      btn.appendChild(ts);
      btn.appendChild(txt);

      if (isStart) {
        const tag = document.createElement('span');
        tag.className = 'video-studio-lyric-pick-tag';
        tag.textContent = 'START';
        btn.appendChild(tag);
      } else if (isEnd) {
        const tag = document.createElement('span');
        tag.className = 'video-studio-lyric-pick-tag';
        tag.textContent = 'END';
        btn.appendChild(tag);
      }

      frag.appendChild(btn);
    }
    this.videoStudioLyricPickerList.appendChild(frag);
  }

  _handleClipLyricLinePick(idx) {
    const parsed = Array.isArray(this._cachedPickerLyrics) ? this._cachedPickerLyrics : [];
    const line = parsed[idx];
    if (!line) return;

    const totalDur = Math.max(1, Math.round((this.currentTrack ? this.getTrackDuration(this.currentTrack) : 0) || 180));
    const curStart = this._parseTimelineSec(this.videoStudioStartInput?.value || '0') || 0;
    const curEnd = this._parseTimelineSec(this.videoStudioEndInput?.value || '45') || 45;
    const mode = this._clipPickMode || 'start';

    if (mode === 'start' || line.time < curStart) {
      const nextStart = Math.max(0, line.time);
      if (this.videoStudioStartInput) {
        this.videoStudioStartInput.value = this._formatTimelineExactSec(nextStart);
      }
      if (curEnd <= nextStart + 1 && this.videoStudioEndInput) {
        const fallbackEnd = Math.min(totalDur, Math.round(nextStart + 35));
        this.videoStudioEndInput.value = this._formatTimelineExactSec(fallbackEnd);
      }
      this._setClipPickMode('end');
    } else {
      const nextLine = idx + 1 < parsed.length ? parsed[idx + 1] : null;
      const targetEnd = nextLine
        ? Math.max(curStart + 1.5, nextLine.time - 0.18)
        : Math.min(totalDur, line.time + 5);
      if (this.videoStudioEndInput) {
        this.videoStudioEndInput.value = this._formatTimelineExactSec(targetEnd);
      }
    }

    this._renderVideoStudioLyricPicker();
    this._updateVideoStudioEstimate();
    this._rebuildVideoStudioPreview();
  }

  _syncVideoStudioRangeVisibility() {
    const isClip = this.videoStudioRangeMode && this.videoStudioRangeMode.value === 'clip';
    if (this.videoStudioStartField) this.videoStudioStartField.style.display = isClip ? 'flex' : 'none';
    if (this.videoStudioEndField) this.videoStudioEndField.style.display = isClip ? 'flex' : 'none';
    if (this.videoStudioOnlyClipField) this.videoStudioOnlyClipField.style.display = isClip ? 'flex' : 'none';
    if (this.videoStudioClipIntroField) this.videoStudioClipIntroField.style.display = isClip ? 'flex' : 'none';
    if (!this._clipPickMode) this._setClipPickMode('start');
    this._renderVideoStudioLyricPicker();
    this._syncAudioLeadControls();
    if (this._syncStemMixUI) {
      const cfg = this._getVideoStudioConfig ? this._getVideoStudioConfig() : null;
      const state = cfg?.track ? this._getVideoStudioStemState(cfg.track, cfg) : null;
      if (this._videoStudioStemMode !== 'full' && (!state || !state.vocalUrl || !state.instrumentalUrl)) {
        this._videoStudioStemMode = 'full';
        this._switchVideoStudioAudioSourcePreservingPlayback();
      }
      this._syncStemMixUI();
    }
  }

  _getVideoStudioStemRange(cfg) {
    const isClip = cfg?.rangeMode === 'clip' && cfg?.rangeValid;
    if (isClip) {
      const startSec = Math.max(0, Number(cfg.audioStartSec ?? cfg.startSec) || 0);
      const endSec = Math.max(startSec + 0.5, Number(cfg.endSec) || 0);
      return {
        isClip: true,
        startSec,
        endSec,
        rangeKey: `clip_${Math.round(startSec * 100)}_${Math.round(endSec * 100)}`
      };
    }
    return {
      isClip: false,
      startSec: null,
      endSec: null,
      rangeKey: 'full'
    };
  }

  _getVideoStudioStemMix() {
    const mode = ['full', 'vocals', 'instrumental'].includes(this._videoStudioStemMode)
      ? this._videoStudioStemMode
      : 'full';
    return normalizeStemMixOptions({ stemMode: mode, engine: 'ai' });
  }

  _getVideoStudioStemTrackId(track) {
    if (!track) return '';
    const raw = String(track.id || track.title || '').trim();
    return raw.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^[._]+|[._]+$/g, '');
  }

  _getVideoStudioStemState(track, cfgOverride = null) {
    const trackId = this._getVideoStudioStemTrackId(track);
    if (!trackId) return null;
    if (!this._videoStudioStemCache) this._videoStudioStemCache = new Map();
    const cfg = cfgOverride || (this._getVideoStudioConfig ? this._getVideoStudioConfig() : null);
    const range = this._getVideoStudioStemRange(cfg);
    const cacheKey = `${trackId}|${range.rangeKey}`;
    const originalUrl = track?.audio || track?.audioUrl || '';
    const existing = this._videoStudioStemCache.get(cacheKey);
    if (existing && existing.originalUrl === originalUrl) {
      return existing;
    }
    const fresh = {
      trackId,
      cacheKey,
      originalUrl,
      vocalUrl: '',
      instrumentalUrl: '',
      isTrimmedClip: range.isClip,
      clipStartSec: range.isClip ? range.startSec : 0,
      clipEndSec: range.isClip ? range.endSec : null
    };
    this._videoStudioStemCache.set(cacheKey, fresh);
    return fresh;
  }

  _isUsingTrimmedStemAudio(cfgOverride = null) {
    const cfg = cfgOverride || (this._getVideoStudioConfig ? this._getVideoStudioConfig() : null);
    const track = cfg?.track || this.currentTrack;
    if (!track) return false;
    const mode = cfg?.stemMix?.stemMode || this._videoStudioStemMode || 'full';
    if (mode !== 'vocals' && mode !== 'instrumental') return false;
    const state = this._getVideoStudioStemState(track, cfg);
    return Boolean(state?.isTrimmedClip && state?.vocalUrl && state?.instrumentalUrl);
  }

  _toStemAudioTimeSec(cfg, sourceTimeSec) {
    const sec = Math.max(0, Number(sourceTimeSec) || 0);
    if (!this._isUsingTrimmedStemAudio(cfg)) return sec;
    const state = this._getVideoStudioStemState(cfg?.track || this.currentTrack, cfg);
    return Math.max(0, sec - (state?.clipStartSec || 0));
  }

  _getActiveVideoStudioAudioUrl(cfg) {
    const track = cfg?.track || this.currentTrack;
    if (!track) return '';
    const originalUrl = track.audio || track.audioUrl || '';
    const mode = cfg?.stemMix?.stemMode || this._videoStudioStemMode || 'full';
    const state = this._getVideoStudioStemState(track, cfg);
    if (mode === 'vocals' && state?.vocalUrl) return state.vocalUrl;
    if (mode === 'instrumental' && state?.instrumentalUrl) return state.instrumentalUrl;
    return originalUrl;
  }

  _setVideoStudioRenderButtonsDisabled(disabled) {
    const isBusy = Boolean(disabled);
    if (this.btnStartCloudRender) this.btnStartCloudRender.disabled = isBusy;
    if (this.btnStartLocalRender) this.btnStartLocalRender.disabled = isBusy;
    if (this.videoStudioStemModeChips) {
      this.videoStudioStemModeChips.querySelectorAll('[data-stem-mode]').forEach((btn) => {
        btn.disabled = isBusy;
      });
    }
  }

  _setStemProgressUI(pct, message = '') {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
    this._stemProgressCurrent = clamped;
    if (this.videoStudioStemProgressWrap) {
      this.videoStudioStemProgressWrap.style.display = 'flex';
    }
    if (this.videoStudioStemProgressBar) {
      this.videoStudioStemProgressBar.style.width = `${clamped}%`;
    }
    if (this.videoStudioStemProgressPct) {
      this.videoStudioStemProgressPct.textContent = `${clamped}%`;
    }
    if (this.videoStudioStemStatus && message) {
      this.videoStudioStemStatus.textContent = message;
    }
  }

  _stopStemProgressInterpolation() {
    if (this._stemProgressTimer) {
      clearInterval(this._stemProgressTimer);
      this._stemProgressTimer = null;
    }
  }

  _startStemProgressInterpolation() {
    this._stopStemProgressInterpolation();
    this._stemProgressCurrent = 2;
    this._stemProgressTarget = 8;
    this._stemStage = 'downloading';
    this._stemProgressTimer = setInterval(() => {
      if (!this._isSeparatingModalStems) {
        this._stopStemProgressInterpolation();
        return;
      }
      const cur = Number(this._stemProgressCurrent) || 0;
      const target = Number(this._stemProgressTarget) || 0;
      if (cur < target) {
        const step = Math.max(0.5, (target - cur) * 0.35);
        this._setStemProgressUI(Math.min(target, cur + step));
      } else if (this._stemStage === 'separating' && cur < 84) {
        // Gentle client-side glide between GPU inference ticks
        this._setStemProgressUI(Math.min(84, cur + 0.4));
      }
    }, 250);
  }

  _hideStemError() {
    if (this.videoStudioStemErrorWrap) {
      this.videoStudioStemErrorWrap.style.display = 'none';
    }
  }

  _showStemError(message, retryMode = 'vocals') {
    this._lastFailedStemMode = retryMode;
    if (this.videoStudioStemErrorText) {
      this.videoStudioStemErrorText.textContent = message || 'Stem separation failed.';
    }
    if (this.videoStudioStemErrorWrap) {
      this.videoStudioStemErrorWrap.style.display = 'flex';
    }
  }

  _syncStemMixUI() {
    const mode = ['full', 'vocals', 'instrumental'].includes(this._videoStudioStemMode)
      ? this._videoStudioStemMode
      : 'full';
    this._videoStudioStemMode = mode;

    if (this.videoStudioStemModeChips) {
      this.videoStudioStemModeChips.querySelectorAll('[data-stem-mode]').forEach((chip) => {
        chip.classList.toggle('active', chip.dataset.stemMode === mode);
      });
    }

    const track = this.currentTrack;
    const state = track ? this._getVideoStudioStemState(track) : null;
    const hasStems = Boolean(state && state.vocalUrl && state.instrumentalUrl);

    if (this.videoStudioStemBadge) {
      if (this._isSeparatingModalStems) {
        this.videoStudioStemBadge.textContent = 'Separating on Cloud GPU...';
        this.videoStudioStemBadge.style.color = 'var(--color-gold, #e5b95a)';
      } else {
        const modeLabel = mode === 'vocals'
          ? 'Vocals Only'
          : (mode === 'instrumental' ? 'Instrumental Only' : 'Original Mix');
        this.videoStudioStemBadge.textContent = hasStems
          ? `${modeLabel} • Cloud AI Ready`
          : modeLabel;
        this.videoStudioStemBadge.style.color = (mode !== 'full' || hasStems)
          ? 'var(--color-gold, #e5b95a)'
          : 'var(--color-text-dim)';
      }
    }
  }

  async _applyVideoStudioStemMode(mode) {
    const nextMode = ['full', 'vocals', 'instrumental'].includes(mode) ? mode : 'full';
    if (this._isSeparatingModalStems) return;

    this._hideStemError();

    if (nextMode === 'full') {
      this._videoStudioStemMode = 'full';
      this._syncStemMixUI();
      this._saveVideoStudioPrefs();
      this._switchVideoStudioAudioSourcePreservingPlayback();
      return;
    }

    const track = this.currentTrack;
    if (!track) {
      this.showToast('Play or select a Mezmur first.');
      return;
    }
    const originalUrl = track.audio || track.audioUrl || '';
    if (!originalUrl || !/^https?:\/\//i.test(originalUrl)) {
      this.showToast('Cloud R2 audio URL is required for stem separation.');
      return;
    }

    const cfg = this._getVideoStudioConfig();
    if (!cfg.rangeValid) {
      this.showToast('End time must be greater than Start time.');
      return;
    }
    const state = this._getVideoStudioStemState(track, cfg);
    if (state && state.vocalUrl && state.instrumentalUrl) {
      this._videoStudioStemMode = nextMode;
      this._syncStemMixUI();
      this._saveVideoStudioPrefs();
      this._switchVideoStudioAudioSourcePreservingPlayback();
      return;
    }

    await this._fetchOrSeparateModalStems(track, originalUrl, nextMode, cfg);
  }

  async _fetchOrSeparateModalStems(track, originalUrl, targetMode, cfgOverride = null) {
    const previousMode = this._videoStudioStemMode || 'full';
    const trackId = this._getVideoStudioStemTrackId(track);
    if (!trackId) {
      this.showToast('Track ID is missing.');
      return;
    }
    const cfg = cfgOverride || this._getVideoStudioConfig();
    const range = this._getVideoStudioStemRange(cfg);

    this._isSeparatingModalStems = true;
    this._setVideoStudioRenderButtonsDisabled(true);
    this._syncStemMixUI();
    this._setStemProgressUI(4, range.isClip
      ? `Checking cache for clip (${this._formatTimelineSec(range.startSec)}–${this._formatTimelineSec(range.endSec)})...`
      : 'Checking cloud stem cache...');
    this._startStemProgressInterpolation();

    try {
      const reqBody = { trackId, audioUrl: originalUrl };
      if (range.isClip) {
        reqBody.startSec = range.startSec;
        reqBody.endSec = range.endSec;
      }
      const response = await fetch('/api/stems/separate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'text/event-stream, application/json'
        },
        body: JSON.stringify(reqBody)
      });

      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (!response.ok) {
        let errMsg = `Stem separation failed (${response.status}).`;
        try {
          if (contentType.includes('application/json')) {
            const errJson = await response.json();
            if (errJson?.error) errMsg = errJson.error;
          } else {
            const txt = await response.text();
            if (txt) errMsg = txt;
          }
        } catch { }
        throw new Error(errMsg);
      }

      if (contentType.includes('application/json')) {
        const data = await response.json();
        if (!data?.vocalUrl || !data?.instrumentalUrl) {
          throw new Error(data?.error || 'Stem cache response missing stem URLs.');
        }
        const state = this._getVideoStudioStemState(track, cfg);
        state.vocalUrl = data.vocalUrl;
        state.instrumentalUrl = data.instrumentalUrl;
        this._stemStage = 'ready';
        this._stemProgressTarget = 100;
        this._setStemProgressUI(100, 'Stems loaded from R2 cache');
        this._videoStudioStemMode = targetMode;
        this._syncStemMixUI();
        this._saveVideoStudioPrefs();
        this._switchVideoStudioAudioSourcePreservingPlayback();
        this.showToast('Vocals & Instrumental loaded instantly from cache!', 2600);
        return;
      }

      if (!response.body) {
        throw new Error('Streaming response body is unavailable.');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let sseBuffer = '';
      let readyPayload = null;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });
        const lines = sseBuffer.split(/\r?\n/);
        sseBuffer = lines.pop() || '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr) continue;

          let evt;
          try {
            evt = JSON.parse(jsonStr);
          } catch {
            continue;
          }

          if (evt.stage === 'error') {
            throw new Error(evt.message || 'Remote GPU separation failed.');
          }
          if (evt.stage) {
            this._stemStage = evt.stage;
          }
          if (typeof evt.progress === 'number' && isFinite(evt.progress)) {
            this._stemProgressTarget = Math.max(this._stemProgressTarget || 0, Math.min(100, evt.progress));
            if (evt.progress > (this._stemProgressCurrent || 0)) {
              this._setStemProgressUI(evt.progress, evt.message || '');
            } else if (evt.message && this.videoStudioStemStatus) {
              this.videoStudioStemStatus.textContent = evt.message;
            }
          } else if (evt.message && this.videoStudioStemStatus) {
            this.videoStudioStemStatus.textContent = evt.message;
          }

          if (evt.stage === 'ready') {
            readyPayload = evt;
          }
        }
      }

      if (!readyPayload?.vocalUrl || !readyPayload?.instrumentalUrl) {
        throw new Error('Stem separation stream ended without stem URLs.');
      }

      const state = this._getVideoStudioStemState(track, cfg);
      state.vocalUrl = readyPayload.vocalUrl;
      state.instrumentalUrl = readyPayload.instrumentalUrl;
      this._setStemProgressUI(100, readyPayload.message || 'Stems ready');
      this._videoStudioStemMode = targetMode;
      this._syncStemMixUI();
      this._saveVideoStudioPrefs();
      this._switchVideoStudioAudioSourcePreservingPlayback();
      this.showToast('Vocals & Instrumental stems ready!', 3000);
    } catch (err) {
      this._videoStudioStemMode = previousMode;
      if (this.videoStudioStemProgressWrap) {
        this.videoStudioStemProgressWrap.style.display = 'none';
      }
      const msg = err?.message || 'Cloud stem separation failed.';
      this._showStemError(msg, targetMode);
      this.showToast(msg, 3600);
    } finally {
      this._isSeparatingModalStems = false;
      this._stopStemProgressInterpolation();
      this._setVideoStudioRenderButtonsDisabled(false);
      this._syncStemMixUI();
    }
  }

  _switchVideoStudioAudioSourcePreservingPlayback() {
    const cfg = this._getVideoStudioConfig();
    const activeUrl = this._getActiveVideoStudioAudioUrl(cfg);
    if (!activeUrl) return;

    const baseStart = cfg.audioStartSec ?? cfg.startSec;
    const sourceSpan = Math.max(0.5, cfg.endSec - baseStart);
    const ratio = this.videoStudioPreviewScrubber ? (Number(this.videoStudioPreviewScrubber.value) || 0) / 1000 : 0;
    const outSec = ratio * (cfg.outputDurationSec || sourceSpan);
    const activeStretch = Math.max(0.5, sourceSpan / (cfg.audioFx?.speedRate || 1.0));
    const computedSourceSec = baseStart + Math.min(1, outSec / activeStretch) * sourceSpan;
    const sourceTimeSec = (this._previewPlayRaf && typeof this._previewCurrentSourceTimeSec === 'number')
      ? this._previewCurrentSourceTimeSec
      : computedSourceSec;

    if (!this._videoAudioFxPreview) {
      this._videoAudioFxPreview = new VideoAudioFxPreview();
    }
    this._videoAudioFxPreview.loadSource(activeUrl);

    if (this._previewPlayRaf && this._videoStudioAuditionEnabled) {
      this._videoAudioFxPreview.playFromSourceTime(this._toStemAudioTimeSec(cfg, sourceTimeSec), cfg.audioFx, null, null);
    }
  }

  _restartPreviewAuditionIfPlaying() {
    if (!this._previewPlayRaf || !this._videoStudioAuditionEnabled || !this._previewSceneCfg) return;
    const cfg = this._getVideoStudioConfig();
    this._previewSceneCfg = cfg;
    const audioUrl = this._getActiveVideoStudioAudioUrl(cfg);
    if (!audioUrl || !this._videoAudioFxPreview) return;

    const baseStart = cfg.audioStartSec ?? cfg.startSec;
    const sourceSpan = Math.max(0.5, cfg.endSec - baseStart);
    const ratio = this.videoStudioPreviewScrubber ? (Number(this.videoStudioPreviewScrubber.value) || 0) / 1000 : 0;
    const outSec = ratio * (cfg.outputDurationSec || sourceSpan);
    const activeStretch = Math.max(0.5, sourceSpan / (cfg.audioFx?.speedRate || 1.0));
    const srcSec = baseStart + Math.min(1, outSec / activeStretch) * sourceSpan;
    const introOpts = cfg.rangeMode === 'clip'
      ? { preRollSec: cfg.preRollSec, introMode: cfg.clipIntroFx, lyricStartSec: cfg.lyricStartSec }
      : null;

    this._videoAudioFxPreview.loadSource(audioUrl);
    this._videoAudioFxPreview.playFromSourceTime(this._toStemAudioTimeSec(cfg, srcSec), cfg.audioFx, introOpts, null);
  }

  _getVideoStudioConfig() {
    const track = this.currentTrack;
    const totalDur = Math.max(1, Math.round((track ? this.getTrackDuration(track) : 0) || 180));
    const rangeMode = this.videoStudioRangeMode ? this.videoStudioRangeMode.value : 'full';
    let startSec = 0;
    let endSec = totalDur;
    let rangeValid = true;

    if (rangeMode === 'clip') {
      const parsedStart = this._parseTimelineSec(this.videoStudioStartInput ? this.videoStudioStartInput.value : '0');
      const parsedEnd = this._parseTimelineSec(this.videoStudioEndInput ? this.videoStudioEndInput.value : String(totalDur));
      if (!isFinite(parsedStart) || !isFinite(parsedEnd) || parsedEnd <= parsedStart) {
        rangeValid = false;
      } else {
        startSec = Math.max(0, parsedStart);
        endSec = Math.min(totalDur, parsedEnd);
      }
    }

    const format = this.videoStudioFormat ? this.videoStudioFormat.value : '9x16';
    const theme = this.videoStudioTheme ? this.videoStudioTheme.value : 'theme-apple-kinetic';
    const fps = Number(this.videoStudioFps ? this.videoStudioFps.value : 60) === 30 ? 30 : 60;
    const onlyClipLyrics = rangeMode === 'clip' && (this.videoStudioOnlyClipLyrics ? this.videoStudioOnlyClipLyrics.checked : true);
    const bgPreset = this._videoStudioCustomBg ? 'custom' : (this._videoStudioBgPreset || 'auto');
    const clipIntroFx = rangeMode === 'clip'
      ? normalizeClipIntroFx(this.videoStudioClipIntroFx ? this.videoStudioClipIntroFx.value : 'breath-swell')
      : 'off';
    const audioFx = normalizeAudioFxOptions({
      preset: (this._videoStudioAudioFxPreset && this._videoStudioAudioFxPreset !== 'custom') ? this._videoStudioAudioFxPreset : 'original',
      speedRate: this.videoStudioAudioSpeed ? Number(this.videoStudioAudioSpeed.value) : 1.0,
      shiftPitch: this.videoStudioAudioPitchShift ? this.videoStudioAudioPitchShift.checked : false,
      reverbLevel: this.videoStudioAudioReverb ? this.videoStudioAudioReverb.value : 'none',
      warmthPreset: this.videoStudioAudioWarmth ? this.videoStudioAudioWarmth.value : 'flat',
      spatial8d: this.videoStudioAudio8d ? this.videoStudioAudio8d.checked : false
    });
    const timing = resolveClipTiming({
      startSec,
      endSec,
      rangeMode,
      clipIntroFx,
      audioLeadSec: this._videoStudioAudioLeadSec,
      audioFx
    });

    const renderOptions = {
      lyricSize: this.videoStudioLyricSize ? this.videoStudioLyricSize.value : 'auto',
      fontStyle: this.videoStudioFontStyle ? this.videoStudioFontStyle.value : 'poster-black',
      progressBarMode: this.videoStudioProgressBar ? this.videoStudioProgressBar.value : 'auto',
      textPosition: this.videoStudioTextPosition ? this.videoStudioTextPosition.value : 'auto',
      scrimLevel: this.videoStudioScrimLevel ? this.videoStudioScrimLevel.value : 'balanced',
      showLyrics: this.videoStudioShowLyrics ? this.videoStudioShowLyrics.checked : true,
      preRollStar: this.videoStudioPreRollStar ? this.videoStudioPreRollStar.checked : true,
      twoToneLyrics: this.videoStudioTwoToneLyrics ? this.videoStudioTwoToneLyrics.checked : true,
      kenBurns: this.videoStudioKenBurns ? this.videoStudioKenBurns.checked : true,
      bgPreset,
      normalizeAudio: this.videoStudioNormalizeAudio ? this.videoStudioNormalizeAudio.checked : true,
      smoothFades: this.videoStudioSmoothFades ? this.videoStudioSmoothFades.checked : true,
      filmGrain: this.videoStudioFilmGrain ? this.videoStudioFilmGrain.checked : true,
      highContrastLyrics: this.videoStudioHighContrast ? this.videoStudioHighContrast.checked : true,
      particlesEnabled: this.videoStudioParticles ? this.videoStudioParticles.checked : true,
      classicBroadcast: this.videoStudioClassicBroadcast ? this.videoStudioClassicBroadcast.checked : true,
      showWatermark: this.videoStudioShowWatermark ? this.videoStudioShowWatermark.checked : true,
      showAlbumPill: this.videoStudioShowAlbumPill ? this.videoStudioShowAlbumPill.checked : true,
      audioReactive: this.videoStudioAudioReactive ? this.videoStudioAudioReactive.checked : true,
      spectrumRing: this.videoStudioSpectrumRing ? this.videoStudioSpectrumRing.checked : true,
      lineSweep: this.videoStudioLineSweep ? this.videoStudioLineSweep.checked : true,
      endCard: this.videoStudioEndCard ? this.videoStudioEndCard.checked : true,
      hookText: this.videoStudioHookText ? this.videoStudioHookText.value.trim().slice(0, 90) : ''
    };

    return {
      track,
      totalDur,
      rangeMode,
      startSec,
      lyricStartSec: timing.lyricStartSec,
      audioStartSec: timing.audioStartSec,
      preRollSec: timing.preRollSec,
      clipIntroFx: timing.introMode,
      endSec: rangeValid ? timing.endSec : endSec,
      outputDurationSec: timing.outputDurationSec,
      rangeValid,
      format,
      theme,
      fps,
      onlyClipLyrics,
      audioFx,
      stemMix: this._getVideoStudioStemMix(),
      renderOptions
    };
  }

  _loadVideoStudioPrefs() {
    if (this._videoStudioPrefsLoaded) return;
    this._videoStudioPrefsLoaded = true;
    try {
      const raw = localStorage.getItem('ethio_video_studio_prefs');
      if (!raw) return;
      const p = JSON.parse(raw);
      if (this.videoStudioFormat && p.format) this.videoStudioFormat.value = p.format;
      if (this.videoStudioTheme && p.theme) this.videoStudioTheme.value = p.theme;
      if (this.videoStudioFps && p.fps) this.videoStudioFps.value = String(p.fps);
      if (this.videoStudioOnlyClipLyrics && typeof p.onlyClipLyrics === 'boolean') this.videoStudioOnlyClipLyrics.checked = p.onlyClipLyrics;
      if (this.videoStudioClipIntroFx && p.clipIntroFx) this.videoStudioClipIntroFx.value = normalizeClipIntroFx(p.clipIntroFx);
      if (typeof p.audioLeadSec === 'number' && isFinite(p.audioLeadSec) && p.audioLeadSec >= 0) {
        this._videoStudioAudioLeadSec = p.audioLeadSec;
      }
      if (this.videoStudioLyricSize && p.lyricSize) this.videoStudioLyricSize.value = p.lyricSize;
      if (this.videoStudioFontStyle && p.fontStyle) this.videoStudioFontStyle.value = p.fontStyle;
      if (this.videoStudioProgressBar && p.progressBarMode) this.videoStudioProgressBar.value = p.progressBarMode;
      if (this.videoStudioLocalResolution && p.localResolution) this.videoStudioLocalResolution.value = p.localResolution;
      if (this.videoStudioTextPosition && p.textPosition) this.videoStudioTextPosition.value = p.textPosition;
      if (this.videoStudioScrimLevel && p.scrimLevel) this.videoStudioScrimLevel.value = p.scrimLevel;
      if (this.videoStudioShowLyrics && typeof p.showLyrics === 'boolean') this.videoStudioShowLyrics.checked = p.showLyrics;
      if (this.videoStudioPreRollStar && typeof p.preRollStar === 'boolean') this.videoStudioPreRollStar.checked = p.preRollStar;
      if (this.videoStudioTwoToneLyrics && typeof p.twoToneLyrics === 'boolean') this.videoStudioTwoToneLyrics.checked = p.twoToneLyrics;
      if (this.videoStudioKenBurns && typeof p.kenBurns === 'boolean') this.videoStudioKenBurns.checked = p.kenBurns;
      if (p.bgPreset && p.bgPreset !== 'custom' && !this._videoStudioCustomBg) {
        this._videoStudioBgPreset = p.bgPreset;
      }
      if (p.audioFx && typeof p.audioFx === 'object') {
        const fx = normalizeAudioFxOptions(p.audioFx);
        this._videoStudioAudioFxPreset = fx.preset;
        if (this.videoStudioAudioSpeed) this.videoStudioAudioSpeed.value = fx.speedRate.toFixed(2);
        if (this.videoStudioAudioPitchShift) this.videoStudioAudioPitchShift.checked = fx.shiftPitch;
        if (this.videoStudioAudioReverb) this.videoStudioAudioReverb.value = fx.reverbLevel;
        if (this.videoStudioAudioWarmth) this.videoStudioAudioWarmth.value = fx.warmthPreset;
        if (this.videoStudioAudio8d) this.videoStudioAudio8d.checked = fx.spatial8d;
      }
      if (p.stemMix && typeof p.stemMix === 'object') {
        const sm = normalizeStemMixOptions(p.stemMix);
        this._videoStudioStemMode = ['full', 'vocals', 'instrumental'].includes(sm.stemMode) ? sm.stemMode : 'full';
      }
      if (this.videoStudioNormalizeAudio && typeof p.normalizeAudio === 'boolean') this.videoStudioNormalizeAudio.checked = p.normalizeAudio;
      if (this.videoStudioSmoothFades && typeof p.smoothFades === 'boolean') this.videoStudioSmoothFades.checked = p.smoothFades;
      if (this.videoStudioFilmGrain && typeof p.filmGrain === 'boolean') this.videoStudioFilmGrain.checked = p.filmGrain;
      if (this.videoStudioHighContrast && typeof p.highContrastLyrics === 'boolean') this.videoStudioHighContrast.checked = p.highContrastLyrics;
      if (this.videoStudioParticles && typeof p.particlesEnabled === 'boolean') this.videoStudioParticles.checked = p.particlesEnabled;
      if (this.videoStudioClassicBroadcast && typeof p.classicBroadcast === 'boolean') this.videoStudioClassicBroadcast.checked = p.classicBroadcast;
      if (this.videoStudioShowWatermark && typeof p.showWatermark === 'boolean') this.videoStudioShowWatermark.checked = p.showWatermark;
      if (this.videoStudioShowAlbumPill && typeof p.showAlbumPill === 'boolean') this.videoStudioShowAlbumPill.checked = p.showAlbumPill;
      if (this.videoStudioAudioReactive && typeof p.audioReactive === 'boolean') this.videoStudioAudioReactive.checked = p.audioReactive;
      if (this.videoStudioSpectrumRing && typeof p.spectrumRing === 'boolean') this.videoStudioSpectrumRing.checked = p.spectrumRing;
      if (this.videoStudioLineSweep && typeof p.lineSweep === 'boolean') this.videoStudioLineSweep.checked = p.lineSweep;
      if (this.videoStudioEndCard && typeof p.endCard === 'boolean') this.videoStudioEndCard.checked = p.endCard;
      if (this.videoStudioHookText && typeof p.hookText === 'string') this.videoStudioHookText.value = p.hookText;
    } catch { }
  }

  applyVideoStudioPreset(preset) {
    if (preset === 'tiktok') {
      if (this.videoStudioFormat) this.videoStudioFormat.value = '9x16';
      if (this.videoStudioRangeMode) this.videoStudioRangeMode.value = 'clip';
      if (this.videoStudioFps) this.videoStudioFps.value = '60';
      if (this.videoStudioLyricSize) this.videoStudioLyricSize.value = 'auto';
      if (this.videoStudioProgressBar) this.videoStudioProgressBar.value = 'off';
      if (this.videoStudioOnlyClipLyrics) this.videoStudioOnlyClipLyrics.checked = true;
    } else {
      if (this.videoStudioFormat) this.videoStudioFormat.value = '16x9';
      if (this.videoStudioRangeMode) this.videoStudioRangeMode.value = 'full';
      if (this.videoStudioFps) this.videoStudioFps.value = '60';
      if (this.videoStudioLyricSize) this.videoStudioLyricSize.value = 'auto';
      if (this.videoStudioProgressBar) this.videoStudioProgressBar.value = 'auto';
    }
    this._syncVideoStudioRangeVisibility();
    this._syncVideoStudioContextStates();
    CustomDropdown.syncAll();
    this._saveVideoStudioPrefs();
    this._updateVideoStudioEstimate();
    this._rebuildVideoStudioPreview();
    this.showToast(preset === 'tiktok' ? 'Applied TikTok / Shorts preset' : 'Applied YouTube Full Release preset');
  }

  async copyVideoStudioCaption() {
    const cfg = this._getVideoStudioConfig();
    const track = cfg.track;
    if (!track) {
      this.showToast('Play or select a Mezmur first.');
      return;
    }
    const parsed = LyricsParser.parse(track.lrc || '');
    const lines = parsed
      .filter((l) => cfg.rangeMode !== 'clip' || (l.time >= cfg.startSec && l.time <= cfg.endSec))
      .map((l) => l.text)
      .filter(Boolean);

    const artistLine = track.artistEn && track.artistEn.toLowerCase() !== (track.artist || '').toLowerCase()
      ? `${track.artist || 'Unknown'} (${track.artistEn})`
      : (track.artist || 'Unknown');

    const parts = [
      `${track.title || 'Ethiopian Mezmur'} — ${artistLine}`,
      track.album ? `Album: ${track.album}${track.year ? ` (${track.year})` : ''}` : '',
      '',
      ...(lines.length > 0 ? ['Lyrics:', ...lines, ''] : []),
      'Listen & sync lyrics live: https://ethio-lyrics-player.pages.dev',
      '#Mezmur #EthiopianMezmur #OrthodoxMezmur #EthioLyricsMedia #መዝሙር'
    ].filter((v, i, arr) => !(v === '' && (i === 0 || arr[i - 1] === '')));

    const text = parts.join('\n');
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        this.showToast('Copied ready-to-post caption & lyrics!');
      } else {
        await AppDialog.prompt({
          title: 'Copy Caption & Lyrics',
          message: 'Copy this description for YouTube or TikTok:',
          defaultValue: text,
          readOnly: true,
          confirmText: 'Done'
        });
      }
    } catch {
      await AppDialog.prompt({
        title: 'Copy Caption & Lyrics',
        message: 'Copy this description for YouTube or TikTok:',
        defaultValue: text,
        readOnly: true,
        confirmText: 'Done'
      });
    }
  }

  _saveVideoStudioPrefs() {
    try {
      const cfg = this._getVideoStudioConfig();
      localStorage.setItem('ethio_video_studio_prefs', JSON.stringify({
        format: cfg.format,
        theme: cfg.theme,
        fps: cfg.fps,
        onlyClipLyrics: this.videoStudioOnlyClipLyrics ? this.videoStudioOnlyClipLyrics.checked : true,
        localResolution: this.videoStudioLocalResolution ? this.videoStudioLocalResolution.value : '1080p',
        clipIntroFx: this.videoStudioClipIntroFx ? this.videoStudioClipIntroFx.value : 'breath-swell',
        audioLeadSec: this._videoStudioAudioLeadSec,
        audioFx: cfg.audioFx,
        stemMix: cfg.stemMix,
        ...cfg.renderOptions
      }));
    } catch { }
    this._syncAudioFxSummaryAndLive();
  }

  _getRenderCalibration() {
    try {
      const raw = localStorage.getItem('ethio_render_perf_calibration');
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && Number.isFinite(parsed.framesPerSec) && parsed.framesPerSec > 5 && parsed.samples > 0) {
        return parsed;
      }
    } catch { }
    return null;
  }

  _calibrateRenderThroughput(runs) {
    if (!Array.isArray(runs) || runs.length === 0) return;
    const samples = [];
    for (const run of runs) {
      if (run.status !== 'completed' || run.conclusion !== 'success') continue;
      const totalFrames = Number(run.totalFrames);
      const startMs = Date.parse(run.runStartedAt || run.createdAt || '');
      const endMs = Date.parse(run.updatedAt || '');
      if (!Number.isFinite(totalFrames) || totalFrames < 180 || !Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
      const wallSec = (endMs - startMs) / 1000;
      if (wallSec < 18 || wallSec > 7200) continue;
      // Subtract ~22s runner setup + R2 upload overhead to isolate render+encode rate
      const setupSec = run.format === 'both' ? 30 : 22;
      const workSec = Math.max(8, wallSec - setupSec);
      const fpsThroughput = totalFrames / workSec;
      if (fpsThroughput >= 6 && fpsThroughput <= 120) {
        samples.push({ fpsThroughput, wallSec, totalFrames });
      }
    }
    if (samples.length === 0) return;

    const sorted = samples.map((s) => s.fpsThroughput).sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const medianFps = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    try {
      localStorage.setItem('ethio_render_perf_calibration', JSON.stringify({
        framesPerSec: Math.round(medianFps * 10) / 10,
        samples: samples.length,
        updatedAt: Date.now()
      }));
      this._updateVideoStudioEstimate();
    } catch { }
  }

  _estimateRenderSeconds(cfg) {
    const clipDur = Math.max(1, cfg.outputDurationSec || (cfg.endSec - cfg.startSec));
    const formatCount = cfg.format === 'both' ? 2 : 1;
    const totalFrames = Math.ceil(clipDur * cfg.fps) * formatCount;
    const ro = cfg.renderOptions || {};

    // Complexity multiplier based on active canvas & FFmpeg effects
    const hasCustomVideoBg = Boolean(this._videoStudioCustomBg && this._videoStudioCustomBg.kind === 'video' && isFullBleedVideoTheme(cfg.theme));
    let complexity = 1.0;
    if (hasCustomVideoBg) complexity *= 1.42;
    if (cfg.theme === 'theme-apple-kinetic') complexity *= 1.12;
    if (ro.filmGrain !== false) complexity *= 1.08;
    if (ro.particlesEnabled !== false) complexity *= 1.05;
    if (ro.audioReactive !== false || ro.spectrumRing !== false) complexity *= 1.05;
    if (ro.highContrastLyrics !== false) complexity *= 1.04;
    if (cfg.audioFx && cfg.audioFx.preset && cfg.audioFx.preset !== 'original') complexity *= 1.06;

    const cal = this._getRenderCalibration();
    const baseThroughput = cal ? cal.framesPerSec : 28;
    const effectiveFps = Math.max(10, baseThroughput / complexity);

    // GitHub Actions runner setup (checkout + cache restore + font verify + R2 upload)
    const setupSec = (formatCount === 2 ? 32 : 24) + (hasCustomVideoBg ? 8 : 0);
    const renderSec = Math.max(8, Math.round(totalFrames / effectiveFps));
    const totalEstSec = setupSec + renderSec;

    // Tighter confidence band when calibrated from actual runner history
    const lowFactor = cal ? 0.86 : 0.78;
    const highFactor = cal ? 1.18 : 1.28;
    return {
      clipDur,
      totalFrames,
      setupSec,
      renderSec,
      calibrated: Boolean(cal),
      calibrationSamples: cal ? cal.samples : 0,
      effectiveFps: Math.round(effectiveFps * 10) / 10,
      minSec: Math.max(20, Math.round(totalEstSec * lowFactor)),
      maxSec: Math.max(28, Math.round(totalEstSec * highFactor)),
      estSec: totalEstSec
    };
  }

  _formatEstDuration(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    const r = s % 60;
    return r > 0 ? `${m}m ${r}s` : `${m}m`;
  }

  _updateVideoStudioEstimate() {
    if (!this.videoStudioEstimateText) return;
    const cfg = this._getVideoStudioConfig();
    if (!cfg.track) {
      this.videoStudioEstimateText.textContent = 'Select or play a Mezmur to preview and estimate render time.';
      return;
    }
    if (!cfg.rangeValid) {
      this.videoStudioEstimateText.textContent = 'End time must be greater than Start time.';
      return;
    }
    const est = this._estimateRenderSeconds(cfg);
    const badgeClass = est.calibrated ? 'video-studio-est-badge is-calibrated' : 'video-studio-est-badge';
    const badgeLabel = est.calibrated
      ? `Calibrated (${est.calibrationSamples} run${est.calibrationSamples === 1 ? '' : 's'})`
      : 'Cloud Estimate';

    this.videoStudioEstimateText.innerHTML = `
      <div class="video-studio-est-top">
        <span class="video-studio-est-range">Est. ${this._formatEstDuration(est.minSec)} – ${this._formatEstDuration(est.maxSec)}</span>
        <span class="${badgeClass}">${escapeHtml(badgeLabel)}</span>
      </div>
      <div class="video-studio-est-sub">${est.totalFrames.toLocaleString()} frames (${this._formatTimelineSec(est.clipDur)} @ ${cfg.fps} FPS) • ~${est.setupSec}s setup + ~${this._formatEstDuration(est.renderSec)} render</div>
    `;
  }

  async _ensureVideoStudioFontsLoaded(fontStyle) {
    if (typeof document === 'undefined' || !document.fonts || typeof document.fonts.load !== 'function') return;
    const sample = 'ሀለመአ';
    const fontLoads = [
      document.fonts.load(`700 48px "Inter"`, 'ELM'),
      document.fonts.load(`900 54px "Noto Sans Ethiopic"`, sample)
    ];
    if (fontStyle === 'sacred-serif') {
      fontLoads.push(document.fonts.load(`900 54px "Noto Serif Ethiopic"`, sample));
      fontLoads.push(document.fonts.load(`700 54px "Noto Serif Ethiopic"`, sample));
    } else if (fontStyle === 'manuscript') {
      fontLoads.push(document.fonts.load(`400 54px "Abyssinica SIL"`, sample));
    } else if (fontStyle === 'modern') {
      fontLoads.push(document.fonts.load(`700 54px "Noto Sans Ethiopic"`, sample));
    }
    try {
      await Promise.race([
        Promise.allSettled(fontLoads),
        new Promise((resolve) => setTimeout(resolve, 1200))
      ]);
    } catch { }
  }

  _loadPreviewImage(src) {
    if (!this._previewImgCache) this._previewImgCache = new Map();
    if (src && this._previewImgCache.has(src)) {
      return Promise.resolve(this._previewImgCache.get(src));
    }
    return new Promise((resolve) => {
      if (!src) {
        resolve(null);
        return;
      }
      const img = new Image();
      if (/^https?:\/\//i.test(src)) {
        img.crossOrigin = 'anonymous';
      }
      const timer = setTimeout(() => resolve(null), 4000);
      img.onload = () => {
        clearTimeout(timer);
        this._previewImgCache.set(src, img);
        resolve(img);
      };
      img.onerror = () => {
        clearTimeout(timer);
        resolve(null);
      };
      img.src = src;
    });
  }

  _syncVideoStudioFullscreenBtn() {
    if (!this.btnVideoStudioFullscreenPreview || !this.videoStudioPreviewSection) return;
    const isNativeFs = typeof document !== 'undefined' && document.fullscreenElement === this.videoStudioPreviewSection;
    const isFallbackFs = this.videoStudioPreviewSection.classList.contains('is-lightbox-fullscreen');
    this.btnVideoStudioFullscreenPreview.textContent = (isNativeFs || isFallbackFs) ? 'Exit Fullscreen' : 'Fullscreen';
  }

  async toggleVideoStudioFullscreenPreview() {
    if (!this.videoStudioPreviewSection) return;
    const el = this.videoStudioPreviewSection;
    const isNativeFs = typeof document !== 'undefined' && document.fullscreenElement === el;
    const isFallbackFs = el.classList.contains('is-lightbox-fullscreen');

    if (isNativeFs && document.exitFullscreen) {
      await document.exitFullscreen().catch(() => { });
      this._syncVideoStudioFullscreenBtn();
      return;
    }
    if (isFallbackFs) {
      el.classList.remove('is-lightbox-fullscreen');
      this._syncVideoStudioFullscreenBtn();
      return;
    }

    if (typeof el.requestFullscreen === 'function') {
      try {
        await el.requestFullscreen();
        this._syncVideoStudioFullscreenBtn();
        return;
      } catch { }
    }
    el.classList.add('is-lightbox-fullscreen');
    this._syncVideoStudioFullscreenBtn();
  }

  _nudgeVideoStudioAudioLead(deltaLeadSec) {
    const cfg = this._getVideoStudioConfig();
    if (cfg.rangeMode !== 'clip' || !cfg.rangeValid) return;
    const baseLead = typeof this._videoStudioAudioLeadSec === 'number' && isFinite(this._videoStudioAudioLeadSec)
      ? this._videoStudioAudioLeadSec
      : cfg.preRollSec;
    const nextLead = Math.max(0, Math.min(cfg.lyricStartSec, Math.round((baseLead + deltaLeadSec) * 100) / 100));
    this._videoStudioAudioLeadSec = nextLead;
    this._saveVideoStudioPrefs();
    this._renderVideoStudioLyricPicker();
    this._syncAudioLeadControls();
    this._updateVideoStudioEstimate();
    if (this.videoStudioPreviewScrubber) {
      this.videoStudioPreviewScrubber.value = '0';
    }
    this._rebuildVideoStudioPreview();
    if (this._previewPlayRaf && this._videoAudioFxPreview && this._videoStudioAuditionEnabled) {
      const updated = this._getVideoStudioConfig();
      this._videoAudioFxPreview.seekToSourceTime(this._toStemAudioTimeSec(updated, updated.audioStartSec));
    }
  }

  _syncAudioLeadControls(cfgOverride = null) {
    const cfg = cfgOverride || this._getVideoStudioConfig();
    const isClip = cfg.rangeMode === 'clip' && cfg.rangeValid;
    if (this.videoStudioPreviewStage) {
      this.videoStudioPreviewStage.querySelectorAll('.video-studio-audio-lead-side').forEach((el) => {
        el.style.display = isClip ? 'flex' : 'none';
      });
    }
    if (this.videoStudioAudioLeadBar) {
      this.videoStudioAudioLeadBar.style.display = isClip ? 'flex' : 'none';
    }
    if (!isClip) return;

    const lead = Math.max(0, cfg.preRollSec || 0);
    const maxLead = Math.max(0, cfg.lyricStartSec || 0);
    if (this.btnVideoStudioAudioBack1) this.btnVideoStudioAudioBack1.disabled = lead >= maxLead - 0.01;
    if (this.btnVideoStudioAudioBack5) this.btnVideoStudioAudioBack5.disabled = lead >= maxLead - 0.01;
    if (this.btnVideoStudioAudioFwd1) this.btnVideoStudioAudioFwd1.disabled = lead <= 0.01;
    if (this.btnVideoStudioAudioFwd5) this.btnVideoStudioAudioFwd5.disabled = lead <= 0.01;

    if (this.videoStudioAudioLeadBadge) {
      if (lead <= 0.01) {
        this.videoStudioAudioLeadBadge.textContent = `Audio Start: 0.0s (on lyric ${this._formatTimelineExactSec(cfg.lyricStartSec)})`;
      } else {
        const distText = lead >= 60
          ? `-${this._formatTimelineExactSec(lead)} (${lead.toFixed(1)}s)`
          : `-${lead.toFixed(1)}s`;
        this.videoStudioAudioLeadBadge.textContent = `Audio Start: ${distText} before lyric (${this._formatTimelineExactSec(cfg.audioStartSec)} → ${this._formatTimelineExactSec(cfg.lyricStartSec)})`;
      }
    }
  }

  async _rebuildVideoStudioPreview() {
    if (!this.videoStudioPreviewCanvas || !this.adminModal || !this.adminModal.classList.contains('active')) return;
    if (this.adminVideoStudioSection && this.adminVideoStudioSection.style.display === 'none') return;

    const rebuildToken = (this._previewRebuildToken || 0) + 1;
    this._previewRebuildToken = rebuildToken;

    const wasPlaying = Boolean(this._previewPlayRaf);
    const prevRatio = this.videoStudioPreviewScrubber ? (Number(this.videoStudioPreviewScrubber.value) || 0) / 1000 : 0;
    if (this._previewPlayRaf) {
      cancelAnimationFrame(this._previewPlayRaf);
      this._previewPlayRaf = null;
    }

    const cfg = this._getVideoStudioConfig();
    this._syncAudioLeadControls(cfg);
    const previewFmt = cfg.format === '16x9' ? '16x9' : '9x16';

    if (this.videoStudioPreviewStage) {
      this.videoStudioPreviewStage.classList.toggle('is-vertical', previewFmt === '9x16');
      this.videoStudioPreviewStage.classList.toggle('is-landscape', previewFmt === '16x9');
    }
    if (this.videoStudioPreviewSizeLabel) {
      this.videoStudioPreviewSizeLabel.textContent = previewFmt === '9x16'
        ? (cfg.format === 'both' ? '1080 × 1920 (Previewing 9:16)' : '1080 × 1920 • 9:16')
        : '1920 × 1080 • 16:9';
    }

    const track = cfg.track || {
      title: 'መዝሙር ይምረጡ',
      artist: 'Ethio Lyrics Media',
      album: 'ELM Studio',
      year: '2026',
      lrc: '[00:00.00]♪ Ethio Lyrics Media ♪\n[00:04.00]Select any Mezmur to preview'
    };

    const coverSrc = cfg.track ? this.resolveTrackCover(cfg.track) : 'brand/elm-default-cover.svg';
    const [coverImg, elmIconImg] = await Promise.all([
      this._loadPreviewImage(coverSrc),
      this._loadPreviewImage('brand/elm-icon.svg'),
      this._ensureVideoStudioFontsLoaded(cfg.renderOptions?.fontStyle)
    ]);
    if (this._previewRebuildToken !== rebuildToken) return;

    const previewTrack = {
      ...track,
      lyricsPrefs: {
        viewMode: this.selectLyricsViewMode ? this.selectLyricsViewMode.value : 'synced',
        fontSize: this.selectLyricsFontSize ? this.selectLyricsFontSize.value : 'standard'
      }
    };

    const bgMediaEl = this._videoStudioCustomBg ? this._videoStudioCustomBg.mediaEl : null;

    this._previewSceneCfg = cfg;
    this._previewScene = createVideoScene({
      createCanvas: (w, h) => {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        return c;
      },
      targetCanvas: this.videoStudioPreviewCanvas,
      track: previewTrack,
      coverImg,
      bgMedia: bgMediaEl,
      elmIconImg,
      format: previewFmt,
      theme: cfg.theme,
      startSec: cfg.audioStartSec ?? cfg.startSec,
      lyricStartSec: cfg.rangeMode === 'clip' ? cfg.lyricStartSec : null,
      endSec: cfg.endSec,
      outputDurationSec: cfg.outputDurationSec,
      playbackSpeed: cfg.audioFx?.speedRate || 1.0,
      onlyClipLyrics: cfg.onlyClipLyrics,
      renderOptions: cfg.renderOptions
    });

    const clampedRatio = Math.max(0, Math.min(0.995, prevRatio));
    if (this.videoStudioPreviewScrubber) {
      this.videoStudioPreviewScrubber.value = String(Math.round(clampedRatio * 1000));
    }

    if (wasPlaying) {
      if (this._videoAudioFxPreview && this._videoStudioAuditionEnabled) {
        this._videoAudioFxPreview.applyFx(cfg.audioFx);
      }
      this._startVideoStudioPreviewLoop(false);
    } else {
      this._renderPreviewAtSlider(true);
    }
  }

  _renderPreviewAtSlider(snap = true) {
    if (!this._previewScene || !this._previewSceneCfg) return;
    const cfg = this._previewSceneCfg;
    const ratio = this.videoStudioPreviewScrubber ? (Number(this.videoStudioPreviewScrubber.value) || 0) / 1000 : 0;
    const baseStart = cfg.audioStartSec ?? cfg.startSec;
    const outDur = Math.max(0.5, cfg.outputDurationSec || (cfg.endSec - baseStart));
    const outSec = ratio * outDur;
    const sourceSpan = Math.max(0.5, cfg.endSec - baseStart);
    const speedRate = cfg.audioFx?.speedRate || 1.0;
    const activeStretch = Math.max(0.5, sourceSpan / speedRate);
    const sourceTimeSec = baseStart + Math.min(1, outSec / activeStretch) * sourceSpan;

    const bgVideoEl = (this._videoStudioCustomBg && this._videoStudioCustomBg.kind === 'video')
      ? this._videoStudioCustomBg.mediaEl
      : null;
    if (bgVideoEl && bgVideoEl.duration > 0) {
      const targetVidTime = Math.max(0, (outSec * speedRate) % bgVideoEl.duration);
      if (Math.abs((bgVideoEl.currentTime || 0) - targetVidTime) > 0.08) {
        const seekToken = (this._previewSeekToken || 0) + 1;
        this._previewSeekToken = seekToken;
        bgVideoEl.addEventListener('seeked', () => {
          if (this._previewScene && this._previewSeekToken === seekToken && !this._previewPlayRaf) {
            this._previewScene.renderFrame(sourceTimeSec, 1000 / 30, true, null, outSec);
          }
        }, { once: true });
        try { bgVideoEl.currentTime = targetVidTime; } catch { }
      }
    }
    this._previewScene.renderFrame(sourceTimeSec, 1000 / 30, snap, null, outSec);
    if (this.videoStudioPreviewTimeLabel) {
      this.videoStudioPreviewTimeLabel.textContent = `${this._formatTimelineSec(outSec)} / ${this._formatTimelineSec(outDur)}`;
    }
    if (this._videoAudioFxPreview && this._videoStudioAuditionEnabled && this._previewPlayRaf) {
      this._videoAudioFxPreview.seekToSourceTime(this._toStemAudioTimeSec(this._previewSceneCfg, sourceTimeSec));
    }
  }

  _stopVideoStudioPreview() {
    if (this._previewPlayRaf) {
      cancelAnimationFrame(this._previewPlayRaf);
      this._previewPlayRaf = null;
    }
    if (this._videoAudioFxPreview) {
      this._videoAudioFxPreview.pause();
    }
    const bgVideoEl = (this._videoStudioCustomBg && this._videoStudioCustomBg.kind === 'video')
      ? this._videoStudioCustomBg.mediaEl
      : null;
    if (bgVideoEl) {
      try { bgVideoEl.pause(); } catch { }
    }
    if (this.btnVideoStudioPlayPreview) {
      this.btnVideoStudioPlayPreview.textContent = 'Play Preview';
    }
  }

  toggleVideoStudioPreviewPlayback() {
    if (this._previewPlayRaf) {
      this._stopVideoStudioPreview();
      return;
    }
    this._startVideoStudioPreviewLoop(true);
  }

  _startVideoStudioPreviewLoop(restartMedia = true) {
    if (!this._previewScene || !this._previewSceneCfg) return;
    if (this._previewPlayRaf) {
      cancelAnimationFrame(this._previewPlayRaf);
      this._previewPlayRaf = null;
    }

    const cfg = this._previewSceneCfg;
    const baseStart = cfg.audioStartSec ?? cfg.startSec;
    const outDur = Math.max(0.5, cfg.outputDurationSec || (cfg.endSec - baseStart));
    const sourceSpan = Math.max(0.5, cfg.endSec - baseStart);
    const speedRate = cfg.audioFx?.speedRate || 1.0;
    const activeStretch = Math.max(0.5, sourceSpan / speedRate);

    let ratio = this.videoStudioPreviewScrubber ? (Number(this.videoStudioPreviewScrubber.value) || 0) / 1000 : 0;
    if (ratio >= 0.99) ratio = 0;

    let outTimeSec = ratio * outDur;
    let sourceTimeSec = baseStart + Math.min(1, outTimeSec / activeStretch) * sourceSpan;
    let lastTs = performance.now();
    this._previewScene.snapToTime(sourceTimeSec);

    const introOpts = cfg.rangeMode === 'clip'
      ? { preRollSec: cfg.preRollSec, introMode: cfg.clipIntroFx, lyricStartSec: cfg.lyricStartSec }
      : null;

    if (restartMedia && this._videoStudioAuditionEnabled && cfg.track) {
      const audioUrl = this._getActiveVideoStudioAudioUrl(cfg);
      if (audioUrl) {
        if (this.player && this.player.isPlaying) this.togglePlay();
        if (!this._videoAudioFxPreview) this._videoAudioFxPreview = new VideoAudioFxPreview();
        this._videoAudioFxPreview.loadSource(audioUrl);
        this._videoAudioFxPreview.playFromSourceTime(this._toStemAudioTimeSec(cfg, sourceTimeSec), cfg.audioFx, introOpts, null);
      }
    }

    const bgVideoEl = (this._videoStudioCustomBg && this._videoStudioCustomBg.kind === 'video')
      ? this._videoStudioCustomBg.mediaEl
      : null;
    if (bgVideoEl) {
      try { bgVideoEl.playbackRate = Math.max(0.25, Math.min(4, speedRate)); } catch { }
      if (restartMedia && bgVideoEl.duration > 0) {
        try {
          bgVideoEl.currentTime = Math.max(0, (outTimeSec * speedRate) % bgVideoEl.duration);
          bgVideoEl.play().catch(() => { });
        } catch { }
      }
    }

    if (this.btnVideoStudioPlayPreview) {
      this.btnVideoStudioPlayPreview.textContent = 'Pause Preview';
    }

    const tick = (now) => {
      if (!this.adminModal || !this.adminModal.classList.contains('active') ||
          (this.adminVideoStudioSection && this.adminVideoStudioSection.style.display === 'none')) {
        this._stopVideoStudioPreview();
        return;
      }
      const dt = Math.min(80, Math.max(8, now - lastTs));
      lastTs = now;
      outTimeSec += dt / 1000;
      if (outTimeSec >= outDur) {
        outTimeSec = 0;
        this._previewScene.snapToTime(baseStart);
        if (this._videoAudioFxPreview && this._videoStudioAuditionEnabled) {
          this._videoAudioFxPreview.seekToSourceTime(this._toStemAudioTimeSec(cfg, baseStart));
          if (introOpts && introOpts.preRollSec >= 0.35 && introOpts.introMode && introOpts.introMode !== 'off') {
            this._videoAudioFxPreview.playPreRollSfx(introOpts.introMode, introOpts.preRollSec);
          }
        }
      }
      sourceTimeSec = baseStart + Math.min(1, outTimeSec / activeStretch) * sourceSpan;
      this._previewCurrentSourceTimeSec = sourceTimeSec;
      this._previewScene.renderFrame(sourceTimeSec, dt, false, null, outTimeSec);
      const nextRatio = Math.max(0, Math.min(1, outTimeSec / outDur));
      if (this.videoStudioPreviewScrubber) {
        this.videoStudioPreviewScrubber.value = String(Math.round(nextRatio * 1000));
      }
      if (this.videoStudioPreviewTimeLabel) {
        this.videoStudioPreviewTimeLabel.textContent = `${this._formatTimelineSec(outTimeSec)} / ${this._formatTimelineSec(outDur)}`;
      }
      this._previewPlayRaf = requestAnimationFrame(tick);
    };

    this._previewPlayRaf = requestAnimationFrame(tick);
  }

  _populateVideoStudioTrack() {
    this._loadVideoStudioPrefs();
    const track = this.currentTrack;
    const trackKey = track ? (track.id || track.title || '') : '';
    if (this._lastVideoStudioTrackId !== trackKey) {
      this._lastVideoStudioTrackId = trackKey;
      this._hideStemError();
      if (this.videoStudioStemProgressWrap) this.videoStudioStemProgressWrap.style.display = 'none';
      const stemState = track ? this._getVideoStudioStemState(track) : null;
      if (!stemState?.vocalUrl || !stemState?.instrumentalUrl) {
        this._videoStudioStemMode = 'full';
      }
      this._stopVideoStudioPreview();
      if (this.videoStudioPreviewScrubber) this.videoStudioPreviewScrubber.value = '0';
    }
    if (!track) {
      if (this.videoStudioTitle) this.videoStudioTitle.textContent = 'No Mezmur selected';
      if (this.videoStudioArtist) this.videoStudioArtist.textContent = 'Play any R2 catalog track first';
      if (this.videoStudioCover) this.videoStudioCover.src = 'brand/elm-default-cover.svg';
      if (this.videoStudioDurationBadge) this.videoStudioDurationBadge.style.display = 'none';
      this._syncVideoStudioRangeVisibility();
      this._syncVideoStudioScreenCards();
      this._syncVideoStudioBgChips();
      this._syncAudioFxSummaryAndLive();
      this._syncStemMixUI();
      this._syncVideoStudioContextStates();
      CustomDropdown.syncAll();
      this._updateVideoStudioEstimate();
      this._rebuildVideoStudioPreview();
      return;
    }
    const dur = Math.round(this.getTrackDuration(track) || 0);
    if (this.videoStudioTitle) this.videoStudioTitle.textContent = track.title || 'Untitled Mezmur';
    if (this.videoStudioArtist) this.videoStudioArtist.textContent = track.artist || 'Unknown Zemari';
    if (this.videoStudioCover) this.videoStudioCover.src = this.resolveTrackCover(track);
    if (this.videoStudioDurationBadge) {
      this.videoStudioDurationBadge.textContent = dur > 0 ? this._formatTimelineSec(dur) : '--:--';
      this.videoStudioDurationBadge.style.display = 'inline-block';
    }
    if (this.videoStudioTheme && !this._hasVideoStudioSavedTheme()) {
      const currentTheme = this.themeManager ? this.themeManager.currentTheme : '';
      this.videoStudioTheme.value = currentTheme === 'theme-ethio-classic'
        ? 'theme-ethio-classic'
        : 'theme-apple-kinetic';
    }
    if (this.videoStudioEndInput && dur > 0 && (!this.videoStudioEndInput.value || this.videoStudioEndInput.value === '0:45')) {
      this.videoStudioEndInput.value = this._formatTimelineSec(Math.min(dur, 45));
    }
    this._syncVideoStudioRangeVisibility();
    this._syncVideoStudioScreenCards();
    this._syncVideoStudioBgChips();
    this._syncAudioFxSummaryAndLive();
    this._syncStemMixUI();
    this._syncVideoStudioContextStates();
    CustomDropdown.syncAll();
    this._updateVideoStudioEstimate();
    this._rebuildVideoStudioPreview();
  }

  _xhrUploadBlob(url, headers, blob, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      xhr.timeout = 300000;
      for (const [k, v] of Object.entries(headers || {})) {
        xhr.setRequestHeader(k, String(v));
      }
      if (xhr.upload && typeof onProgress === 'function') {
        xhr.upload.onprogress = (ev) => {
          if (ev && ev.lengthComputable && ev.total > 0) {
            onProgress(Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
          }
        };
      }
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText || '{}'); } catch { }
        resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, data });
      };
      xhr.onerror = () => reject(new Error('Network connection dropped during upload.'));
      xhr.ontimeout = () => reject(new Error('Upload timed out — try a stronger connection.'));
      xhr.onabort = () => reject(new Error('Upload was cancelled.'));
      xhr.send(blob);
    });
  }

  async _hashBackdropBlobFingerprint(blob, name = '') {
    try {
      if (typeof crypto === 'undefined' || !crypto.subtle) return '';
      const total = Number(blob.size || 0);
      let bytes;
      if (total <= 4 * 1024 * 1024) {
        bytes = await blob.arrayBuffer();
      } else {
        // Sample head + mid + tail slices + file metadata so 500 MB videos hash without RAM spikes
        const sampleBytes = 256 * 1024;
        const midStart = Math.max(0, Math.floor((total - sampleBytes) / 2));
        const tailStart = Math.max(0, total - sampleBytes);
        const meta = new TextEncoder().encode(`${name}|${total}|${blob.type || ''}`);
        const [headBuf, midBuf, tailBuf] = await Promise.all([
          blob.slice(0, sampleBytes).arrayBuffer(),
          blob.slice(midStart, midStart + sampleBytes).arrayBuffer(),
          blob.slice(tailStart, total).arrayBuffer()
        ]);
        const combined = new Uint8Array(meta.byteLength + headBuf.byteLength + midBuf.byteLength + tailBuf.byteLength);
        let off = 0;
        combined.set(meta, off); off += meta.byteLength;
        combined.set(new Uint8Array(headBuf), off); off += headBuf.byteLength;
        combined.set(new Uint8Array(midBuf), off); off += midBuf.byteLength;
        combined.set(new Uint8Array(tailBuf), off);
        bytes = combined.buffer;
      }
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(digest))
        .slice(0, 8)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {
      return '';
    }
  }

  async _uploadVideoStudioCustomBg(token) {
    const custom = this._videoStudioCustomBg;
    if (!custom || !custom.file) return null;
    if (custom.uploadedUrl) {
      return { bgMediaUrl: custom.uploadedUrl, bgMediaType: custom.kind };
    }

    let uploadBlob = custom.file;
    let uploadName = custom.name || (custom.kind === 'video' ? 'backdrop.mp4' : 'backdrop.jpg');
    let uploadType = custom.file.type || (custom.kind === 'video' ? 'video/mp4' : 'image/jpeg');

    if (custom.kind === 'image') {
      const compressed = await compressCoverImage(custom.file, { maxSize: 1920, quality: 0.9 });
      uploadBlob = compressed.blob || custom.file;
      uploadName = compressed.fileName || uploadName;
      uploadType = compressed.contentType || uploadType;
    }

    const totalSize = Number(uploadBlob.size || 0);
    if (!totalSize) {
      throw new Error('Could not read the selected backdrop file — please re-pick it.');
    }

    const contentHash = await this._hashBackdropBlobFingerprint(uploadBlob, uploadName);
    const kindLabel = custom.kind === 'video' ? 'video' : 'photo';
    const sizeLabel = formatBytesCompact(totalSize);
    const MULTIPART_THRESHOLD_BYTES = 8 * 1024 * 1024;

    if (totalSize <= MULTIPART_THRESHOLD_BYTES) {
      const headers = {
        'Authorization': `Bearer ${token}`,
        'Content-Type': uploadType,
        'X-Upload-Kind': 'render-bg',
        'X-File-Name': encodeURIComponent(uploadName),
        'X-Upload-Scope': 'live',
        'X-File-Size': String(totalSize)
      };
      if (contentHash) headers['X-Content-Hash'] = contentHash;

      // Materialize small <= 8 MB payload in memory so Android Chrome content:// URIs never drop mid-XHR
      let singlePayload = uploadBlob;
      try {
        singlePayload = new Uint8Array(await uploadBlob.arrayBuffer());
      } catch { }

      const onProgress = (pct) => {
        if (this.videoStudioStatusMsg) {
          this.videoStudioStatusMsg.textContent = `Uploading custom ${kindLabel} backdrop (${sizeLabel}): ${pct}%...`;
        }
      };

      let result = null;
      let lastErr = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          if (attempt > 0 && this.videoStudioStatusMsg) {
            this.videoStudioStatusMsg.textContent = `Retrying ${kindLabel} backdrop upload (${sizeLabel})...`;
          }
          result = await this._xhrUploadBlob('/api/upload', headers, singlePayload, onProgress);
          if (result.ok) break;
          lastErr = new Error(result.data?.error || `Upload failed (${result.status})`);
        } catch (err) {
          lastErr = err;
        }
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
        }
      }
      if (!result) {
        throw new Error(`Backdrop upload failed: ${lastErr ? lastErr.message : 'Network error'}`);
      }
      if (!result.ok || !result.data?.url) {
        throw new Error(result.data?.error || `Backdrop upload failed (${result.status})`);
      }
      custom.uploadedUrl = result.data.url;
      return { bgMediaUrl: result.data.url, bgMediaType: custom.kind };
    }

    // Medium/Large high-quality video backdrop (> 8 MB): upload in streamed 8 MB R2 multipart chunks
    const initRes = await fetch('/api/upload', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        action: 'multipart-init',
        kind: 'render-bg',
        fileName: uploadName,
        contentType: uploadType,
        fileSize: totalSize,
        contentHash,
        scope: 'live'
      })
    });
    const initData = await initRes.json().catch(() => ({}));
    if (!initRes.ok || !initData?.ok) {
      throw new Error(initData?.error || `Failed to start large backdrop upload (${initRes.status})`);
    }
    if (initData.deduplicated && initData.url) {
      custom.uploadedUrl = initData.url;
      return { bgMediaUrl: initData.url, bgMediaType: custom.kind };
    }

    const chunkSize = Math.max(5 * 1024 * 1024, Math.min(8 * 1024 * 1024, Number(initData.chunkSize) || (8 * 1024 * 1024)));
    const totalParts = Math.ceil(totalSize / chunkSize);
    const uploadedParts = [];
    let completedBytes = 0;

    try {
      for (let partIndex = 0; partIndex < totalParts; partIndex++) {
        const partNumber = partIndex + 1;
        const start = partIndex * chunkSize;
        const end = Math.min(totalSize, start + chunkSize);
        const chunkSlice = uploadBlob.slice(start, end, 'application/octet-stream');
        const chunkLen = chunkSlice.size;
        // Materialize each 8 MB chunk into Uint8Array so Android scoped-storage URIs never stall mid-XHR
        let chunkPayload;
        try {
          chunkPayload = new Uint8Array(await chunkSlice.arrayBuffer());
        } catch {
          throw new Error(`Could not read video part ${partNumber}/${totalParts} — please re-pick the file.`);
        }

        const partHeaders = {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/octet-stream',
          'X-Upload-Kind': 'render-bg-part',
          'X-R2-Key': encodeURIComponent(initData.key),
          'X-Upload-Id': initData.uploadId,
          'X-Part-Number': String(partNumber),
          'X-File-Size': String(chunkLen)
        };

        let partRes = null;
        let lastPartErr = null;
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            if (attempt > 0 && this.videoStudioStatusMsg) {
              this.videoStudioStatusMsg.textContent = `Retrying part ${partNumber}/${totalParts} of ${sizeLabel} ${kindLabel}...`;
            }
            partRes = await this._xhrUploadBlob('/api/upload', partHeaders, chunkPayload, (partPct) => {
              if (this.videoStudioStatusMsg) {
                const overallBytes = completedBytes + Math.round((partPct / 100) * chunkLen);
                const overallPct = Math.min(99, Math.round((overallBytes / totalSize) * 100));
                this.videoStudioStatusMsg.textContent = `Uploading custom ${kindLabel} backdrop (${sizeLabel}): ${overallPct}% (part ${partNumber}/${totalParts})...`;
              }
            });
            if (partRes.ok && partRes.data?.etag) break;
            lastPartErr = new Error(partRes.data?.error || `Part ${partNumber} failed (${partRes.status})`);
          } catch (err) {
            lastPartErr = err;
          }
          if (attempt < 3) {
            await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
          }
        }

        if (!partRes || !partRes.ok || !partRes.data?.etag) {
          throw lastPartErr || new Error(`Failed uploading part ${partNumber}/${totalParts}`);
        }
        uploadedParts.push({ partNumber, etag: partRes.data.etag });
        completedBytes += chunkLen;
      }

      if (this.videoStudioStatusMsg) {
        this.videoStudioStatusMsg.textContent = `Finalizing ${sizeLabel} ${kindLabel} backdrop...`;
      }
      const completeRes = await fetch('/api/upload', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          action: 'multipart-complete',
          key: initData.key,
          uploadId: initData.uploadId,
          parts: uploadedParts,
          fileSize: totalSize,
          contentType: uploadType
        })
      });
      const completeData = await completeRes.json().catch(() => ({}));
      if (!completeRes.ok || !completeData?.url) {
        throw new Error(completeData?.error || `Failed to finalize backdrop upload (${completeRes.status})`);
      }

      custom.uploadedUrl = completeData.url;
      return { bgMediaUrl: completeData.url, bgMediaType: custom.kind };
    } catch (err) {
      fetch('/api/upload', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          action: 'multipart-abort',
          key: initData.key,
          uploadId: initData.uploadId
        })
      }).catch(() => { });
      throw err;
    }
  }

  switchAdminTab(tab) {
    const isVideo = tab === 'video';
    if (!isVideo) this._stopVideoStudioPreview();
    if (this.adminTabSubmissions) this.adminTabSubmissions.classList.toggle('active', !isVideo);
    if (this.adminTabVideoStudio) this.adminTabVideoStudio.classList.toggle('active', isVideo);
    if (this.adminSubmissionsSection) this.adminSubmissionsSection.style.display = isVideo ? 'none' : 'block';
    if (this.adminVideoStudioSection) this.adminVideoStudioSection.style.display = isVideo ? 'block' : 'none';
    if (isVideo) {
      this._populateVideoStudioTrack();
      this._updateVideoStudioGpuBadge();
      this.refreshVideoStudioJobs();
    }
  }

  openVideoStudioModal() {
    if (!this.isAdmin) {
      this.showToast('Cloud Video Studio is available to Admin only.');
      return;
    }
    this.openAdminModal('video');
  }

  async _updateVideoStudioGpuBadge() {
    if (!this.videoStudioGpuBadge) return;
    try {
      const caps = await probeLocalGpuRenderCapabilities({ width: 1080, height: 1920, fps: 60 });
      this.videoStudioGpuBadge.style.display = 'inline-block';
      if (caps.supported) {
        const gpuTag = caps.gpuLabel ? ` (${caps.gpuLabel})` : '';
        this.videoStudioGpuBadge.style.color = caps.hardwareAccelerated ? '#6ee7b7' : '#fde68a';
        this.videoStudioGpuBadge.textContent = caps.hardwareAccelerated
          ? `Device GPU Ready${gpuTag} • Hardware WebCodecs H.264 + AAC`
          : `Device Local Encoder Ready${gpuTag} • WebCodecs H.264`;
      } else {
        this.videoStudioGpuBadge.style.color = '#fca5a5';
        this.videoStudioGpuBadge.textContent = caps.reason || 'On-device MP4 render unavailable in this browser';
      }
    } catch {
      this.videoStudioGpuBadge.style.display = 'none';
    }
  }

  cancelLocalGpuRender() {
    if (this._localGpuRenderAbort) {
      this._localGpuRenderAbort.abort();
    }
  }

  _renderLocalGpuProgressCard({ title, message, pct = 0 }) {
    if (!this.videoStudioOngoingSection || !this.videoStudioOngoingList) return;
    this.videoStudioOngoingSection.style.display = 'flex';
    let card = this.videoStudioOngoingList.querySelector('[data-local-gpu-card="1"]');
    if (!card) {
      card = document.createElement('div');
      card.setAttribute('data-local-gpu-card', '1');
      card.className = 'render-job-card is-ongoing';
      card.innerHTML = `
        <div class="render-job-header">
          <div class="render-job-meta">
            <div class="render-job-title local-gpu-title"></div>
            <div class="render-job-sub local-gpu-sub"></div>
          </div>
          <div class="render-job-controls">
            <span class="render-status-pill in_progress">GPU Local</span>
          </div>
        </div>
        <div class="render-progress-track"><div class="render-progress-fill local-gpu-fill" style="width:4%;"></div></div>
      `;
      this.videoStudioOngoingList.prepend(card);
    }
    const tEl = card.querySelector('.local-gpu-title');
    const sEl = card.querySelector('.local-gpu-sub');
    const fEl = card.querySelector('.local-gpu-fill');
    if (tEl) tEl.textContent = title || 'On-Device GPU Render';
    if (sEl) sEl.textContent = message || 'Preparing GPU pipeline...';
    if (fEl) fEl.style.width = `${Math.max(2, Math.min(100, pct))}%`;
  }

  _removeLocalGpuProgressCard() {
    const card = this.videoStudioOngoingList
      ? this.videoStudioOngoingList.querySelector('[data-local-gpu-card="1"]')
      : null;
    if (card) card.remove();
    if (this.videoStudioOngoingSection && this.videoStudioOngoingList && this.videoStudioOngoingList.children.length === 0) {
      this.videoStudioOngoingSection.style.display = 'none';
    }
  }

  _triggerBlobDownload(blob, fileName) {
    try {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName || 'mezmur-render.mp4';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch { }
  }

  _addLocalRenderedVideoCard(item) {
    if (!this._localRenderedVideos) this._localRenderedVideos = [];
    const url = URL.createObjectURL(item.blob);
    this._localRenderedVideos.unshift({ ...item, url });
    if (this._localRenderedVideos.length > 6) {
      const removed = this._localRenderedVideos.pop();
      if (removed?.url) {
        try { URL.revokeObjectURL(removed.url); } catch { }
      }
    }
    this._renderLocalRenderedVideosList();
  }

  _renderLocalRenderedVideosList() {
    if (!this.videoStudioLocalReadyList) return;
    const list = Array.isArray(this._localRenderedVideos) ? this._localRenderedVideos : [];
    this.videoStudioLocalReadyList.innerHTML = '';
    if (list.length === 0) {
      this.videoStudioLocalReadyList.style.display = 'none';
      return;
    }
    this.videoStudioLocalReadyList.style.display = 'flex';
    list.forEach((entry, idx) => {
      const card = document.createElement('div');
      card.className = 'render-job-card';
      card.style.flexDirection = 'column';
      card.style.alignItems = 'stretch';
      card.style.gap = '0.55rem';
      const mb = formatBytesCompact(entry.sizeBytes || 0);
      const gpuNote = entry.hardwareAccelerated
        ? `GPU Accelerated${entry.gpuLabel ? ` (${entry.gpuLabel})` : ''}`
        : 'Device WebCodecs';
      const meta = `${gpuNote} • ${entry.width}×${entry.height} @ ${entry.fps}fps • ${mb} • ${entry.elapsedSec}s`;

      const row = document.createElement('div');
      row.className = 'render-job-header';
      row.innerHTML = `
        <div class="render-job-meta">
          <div class="render-job-title">${escapeHtml(entry.titleLabel)}</div>
          <div class="render-job-sub">${escapeHtml(meta)}</div>
        </div>
        <div class="render-job-controls">
          <span class="render-status-pill completed">Device MP4</span>
          <a class="btn-pill" style="font-size:0.75rem; padding:0.35rem 0.7rem; text-decoration:none;" href="${escapeHtml(entry.url)}" download="${escapeHtml(entry.fileName)}">Save MP4</a>
          <button type="button" class="btn-pill btn-share-local-mp4" style="font-size:0.75rem; padding:0.35rem 0.65rem;">Share</button>
          <button type="button" class="btn-pill btn-preview-local-mp4" style="font-size:0.75rem; padding:0.35rem 0.65rem;">Watch</button>
          <button type="button" class="btn-pill btn-remove-local-mp4" style="font-size:0.75rem; padding:0.35rem 0.55rem; color:#fca5a5;">✕</button>
        </div>
      `;

      const videoBox = document.createElement('div');
      videoBox.style.display = 'none';
      videoBox.innerHTML = `<video controls playsinline style="width:100%; max-height:360px; border-radius:10px; background:#000;" src="${escapeHtml(entry.url)}"></video>`;

      const shareBtn = row.querySelector('.btn-share-local-mp4');
      if (shareBtn) {
        const canShareFiles = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
        if (!canShareFiles) shareBtn.style.display = 'none';
        shareBtn.addEventListener('click', async () => {
          try {
            const file = new File([entry.blob], entry.fileName, { type: 'video/mp4' });
            if (navigator.canShare && !navigator.canShare({ files: [file] })) {
              this.showToast('Use Save MP4 to download and share from your Downloads folder.');
              return;
            }
            await navigator.share({ files: [file], title: entry.titleLabel });
          } catch (err) {
            if (err?.name !== 'AbortError') {
              this.showToast('Could not open native share sheet — use Save MP4 instead.');
            }
          }
        });
      }

      const previewBtn = row.querySelector('.btn-preview-local-mp4');
      if (previewBtn) {
        previewBtn.addEventListener('click', () => {
          const v = videoBox.querySelector('video');
          const showing = videoBox.style.display !== 'none';
          if (showing) {
            videoBox.style.display = 'none';
            previewBtn.textContent = 'Watch';
            if (v) v.pause();
          } else {
            videoBox.style.display = 'block';
            previewBtn.textContent = 'Hide';
            if (v) v.play().catch(() => { });
          }
        });
      }

      const removeBtn = row.querySelector('.btn-remove-local-mp4');
      if (removeBtn) {
        removeBtn.addEventListener('click', () => {
          if (entry.url) {
            try { URL.revokeObjectURL(entry.url); } catch { }
          }
          this._localRenderedVideos.splice(idx, 1);
          this._renderLocalRenderedVideosList();
        });
      }

      card.appendChild(row);
      card.appendChild(videoBox);
      this.videoStudioLocalReadyList.appendChild(card);
    });
  }

  async triggerLocalGpuRender() {
    if (!this.isAdmin) return;
    if (this._localGpuRenderAbort) {
      this.showToast('A device GPU render is already running.');
      return;
    }
    const track = this.currentTrack;
    if (!track) {
      this.showToast('Play or select a Mezmur first.');
      return;
    }
    const cfg = this._getVideoStudioConfig();
    if (!cfg.rangeValid) {
      this.showToast('End time must be greater than Start time.');
      return;
    }

    this._stopVideoStudioPreview();
    const abortCtrl = new AbortController();
    this._localGpuRenderAbort = abortCtrl;
    const resolution = this.videoStudioLocalResolution ? this.videoStudioLocalResolution.value : '1080p';
    const formatsToRender = cfg.format === 'both' ? ['9x16', '16x9'] : [cfg.format === '16x9' ? '16x9' : '9x16'];

    if (this.btnStartLocalRender) {
      this.btnStartLocalRender.disabled = true;
      this.btnStartLocalRender.textContent = 'Rendering GPU...';
    }
    if (this.btnStartCloudRender) this.btnStartCloudRender.disabled = true;
    if (this.btnCancelLocalRender) this.btnCancelLocalRender.style.display = 'inline-flex';

    const bgMediaEl = this._videoStudioCustomBg ? this._videoStudioCustomBg.mediaEl : null;

    try {
      for (let fIdx = 0; fIdx < formatsToRender.length; fIdx++) {
        const fmt = formatsToRender[fIdx];
        const fmtLabel = fmt === '9x16' ? '9:16' : '16:9';
        const multiPrefix = formatsToRender.length > 1 ? `[${fIdx + 1}/${formatsToRender.length} ${fmtLabel}] ` : '';
        const titleLabel = `${track.title || 'Mezmur'} (${fmtLabel})`;

        const activeAudioUrl = this._getActiveVideoStudioAudioUrl(cfg);
        const originalAudioUrl = track.audio || track.audioUrl || '';
        const usingRemoteStem = Boolean(activeAudioUrl && activeAudioUrl !== originalAudioUrl);
        const renderTrack = usingRemoteStem
          ? { ...track, audio: activeAudioUrl, audioUrl: activeAudioUrl, audioBlob: null }
          : track;
        const result = await renderVideoLocallyGpu({
          track: renderTrack,
          coverUrl: this.resolveTrackCover(track),
          bgMedia: bgMediaEl,
          config: {
            ...cfg,
            format: fmt,
            audioSourceTrimmed: this._isUsingTrimmedStemAudio(cfg),
            stemMix: { stemMode: 'full', engine: 'ai', vocalGain: 1, instGain: 1 }
          },
          cachedStems: null,
          resolution,
          previewCanvas: this.videoStudioPreviewCanvas,
          abortSignal: abortCtrl.signal,
          onProgress: (p) => {
            let msg = p.message || 'Rendering on device GPU...';
            if (p.phase === 'rendering' && p.totalFrames) {
              const fpsStr = p.actualFps ? ` • ${p.actualFps.toFixed(1)} fps` : '';
              const etaStr = p.etaSec > 0 ? ` • ~${this._formatEstDuration(p.etaSec)} left` : '';
              msg = `${multiPrefix}Frame ${p.currentFrame.toLocaleString()} / ${p.totalFrames.toLocaleString()} (${p.pct}%)${fpsStr}${etaStr}`;
            } else {
              msg = `${multiPrefix}${msg}`;
            }
            if (this.videoStudioStatusMsg) this.videoStudioStatusMsg.textContent = msg;
            this._renderLocalGpuProgressCard({
              title: `${titleLabel} — ${resolution}`,
              message: msg,
              pct: Number(p.pct) || 5
            });
          }
        });

        this._addLocalRenderedVideoCard({ ...result, titleLabel });
        this._triggerBlobDownload(result.blob, result.fileName);
        this.showToast(`GPU MP4 ready (${fmtLabel} • ${formatBytesCompact(result.sizeBytes)} in ${result.elapsedSec}s)!`, 3600);
      }

      if (this.videoStudioStatusMsg) {
        this.videoStudioStatusMsg.textContent = 'Device GPU render finished! Click Save MP4 or Share below.';
      }
    } catch (err) {
      const msg = err?.message === 'Render cancelled.'
        ? 'Device GPU render cancelled.'
        : (err?.message || 'Device GPU render failed.');
      if (this.videoStudioStatusMsg) this.videoStudioStatusMsg.textContent = msg;
      this.showToast(msg, 3500);
    } finally {
      this._localGpuRenderAbort = null;
      this._removeLocalGpuProgressCard();
      if (this.btnStartLocalRender) {
        this.btnStartLocalRender.disabled = false;
        this.btnStartLocalRender.textContent = 'Render on Device (GPU)';
      }
      if (this.btnStartCloudRender) this.btnStartCloudRender.disabled = false;
      if (this.btnCancelLocalRender) this.btnCancelLocalRender.style.display = 'none';
      this._rebuildVideoStudioPreview();
    }
  }

  async _getAdminBearerToken() {
    const user = FirebaseService.getCurrentUser();
    if (!user) throw new Error('Please sign in with Google first.');
    return user.getIdToken();
  }

  async triggerCloudRender() {
    if (!this.isAdmin) return;
    const track = this.currentTrack;
    if (!track) {
      this.showToast('Play or select a Mezmur first.');
      return;
    }
    const audioUrl = track.audio || track.audioUrl || '';
    if (!audioUrl || !/^https?:\/\//i.test(audioUrl)) {
      AppDialog.alert({
        title: 'Cloud R2 Audio Required',
        message: 'Cloud Video Studio requires a track hosted on R2 (public HTTPS audio URL). Publish or select a catalog track first.'
      });
      return;
    }

    const cfg = this._getVideoStudioConfig();
    if (!cfg.rangeValid) {
      this.showToast('End time must be greater than Start time.');
      return;
    }
    const est = this._estimateRenderSeconds(cfg);
    const { startSec, endSec, totalDur } = cfg;

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.showToast('You appear to be offline. Connect to the internet to render in cloud.');
      return;
    }

    if (this.btnStartCloudRender) {
      this.btnStartCloudRender.disabled = true;
      this.btnStartCloudRender.textContent = 'Dispatching...';
    }
    if (this.videoStudioStatusMsg) {
      this.videoStudioStatusMsg.textContent = 'Sending render job to GitHub Actions...';
    }

    try {
      const token = await this._getAdminBearerToken();
      let bgMedia = null;
      if (this._videoStudioCustomBg && isFullBleedVideoTheme(cfg.theme)) {
        if (this.videoStudioStatusMsg) {
          this.videoStudioStatusMsg.textContent = `Preparing ${this._videoStudioCustomBg.kind} backdrop...`;
        }
        bgMedia = await this._uploadVideoStudioCustomBg(token);
        if (this.videoStudioStatusMsg) {
          this.videoStudioStatusMsg.textContent = 'Sending render job to GitHub Actions...';
        }
      }

      const activeAudioUrl = this._getActiveVideoStudioAudioUrl(cfg) || audioUrl;
      const payload = {
        trackId: track.id || '',
        title: track.title || 'Untitled Mezmur',
        artist: track.artist || '',
        artistEn: track.artistEn || '',
        album: track.album || '',
        year: track.year || '',
        audioUrl: activeAudioUrl,
        audioSourceTrimmed: this._isUsingTrimmedStemAudio(cfg),
        coverUrl: this.resolveTrackCover(track),
        lrc: track.lrc || '',
        duration: totalDur,
        format: cfg.format,
        theme: cfg.theme,
        fps: cfg.fps,
        startSec: cfg.audioStartSec ?? startSec,
        lyricStartSec: cfg.rangeMode === 'clip' ? cfg.lyricStartSec : null,
        clipIntroFx: cfg.rangeMode === 'clip' ? cfg.clipIntroFx : 'off',
        endSec,
        onlyClipLyrics: cfg.onlyClipLyrics,
        bgMedia,
        audioFx: cfg.audioFx,
        stemMix: { stemMode: 'full', engine: 'ai', vocalGain: 1, instGain: 1 },
        renderOptions: cfg.renderOptions,
        estimatedRenderSec: est.estSec,
        lyricsPrefs: {
          viewMode: this.selectLyricsViewMode ? this.selectLyricsViewMode.value : 'synced',
          fontSize: this.selectLyricsFontSize ? this.selectLyricsFontSize.value : 'standard'
        }
      };

      let res = null;
      let dispatchErr = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          if (attempt > 0 && this.videoStudioStatusMsg) {
            this.videoStudioStatusMsg.textContent = 'Retrying render dispatch...';
          }
          res = await fetch('/api/render', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify(payload)
          });
          break;
        } catch (fetchErr) {
          dispatchErr = fetchErr;
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 800));
          }
        }
      }
      if (!res) {
        const msg = dispatchErr && /failed to fetch/i.test(String(dispatchErr.message || ''))
          ? 'Could not reach Cloud Render API — check your connection and try again.'
          : (dispatchErr?.message || 'Network error reaching Cloud Render API.');
        throw new Error(msg);
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Render dispatch failed (${res.status})`);
      }

      if (this.videoStudioStatusMsg) {
        this.videoStudioStatusMsg.textContent = `Queued job ${data.jobId || ''}! Rendering in the cloud...`;
      }
      this.showToast('Cloud video render queued! Check status below in ~2–5 mins.', 3800);
      setTimeout(() => this.refreshVideoStudioJobs(), 2500);
    } catch (err) {
      if (this.videoStudioStatusMsg) {
        this.videoStudioStatusMsg.textContent = err.message || 'Failed to dispatch render.';
      }
      this.showToast(err.message || 'Render trigger failed.', 3500);
    } finally {
      if (this.btnStartCloudRender) {
        this.btnStartCloudRender.disabled = false;
        this.btnStartCloudRender.textContent = 'Render in Cloud';
      }
    }
  }

  _stopLiveRenderEtaTicker() {
    if (this._renderEtaTicker) {
      clearInterval(this._renderEtaTicker);
      this._renderEtaTicker = null;
    }
  }

  _updateLiveRenderEtas() {
    if (!this.videoStudioOngoingList) return;
    const cards = this.videoStudioOngoingList.querySelectorAll('[data-run-started-ms]');
    if (cards.length === 0) {
      this._stopLiveRenderEtaTicker();
      return;
    }
    const nowMs = Date.now();
    cards.forEach((card) => {
      const startedMs = Number(card.getAttribute('data-run-started-ms')) || nowMs;
      const estTotalSec = Math.max(15, Number(card.getAttribute('data-est-sec')) || 240);
      const stepLabel = card.getAttribute('data-step-label') || 'Rendering in cloud...';
      const elapsedSec = Math.max(0, Math.round((nowMs - startedMs) / 1000));

      const hasLive = card.hasAttribute('data-live-pct');
      const livePhase = card.getAttribute('data-live-phase') || '';
      const livePct = Number(card.getAttribute('data-live-pct')) || 0;
      const liveFrame = Number(card.getAttribute('data-live-frame')) || 0;
      const liveTotalFrames = Number(card.getAttribute('data-live-total-frames')) || 0;
      const liveFps = Number(card.getAttribute('data-live-fps')) || 0;
      const liveEtaBase = Number(card.getAttribute('data-live-eta-sec')) || 0;
      const liveUpdatedMs = Number(card.getAttribute('data-live-updated-ms')) || nowMs;

      const subEl = card.querySelector('.render-job-eta-sub');
      const fillEl = card.querySelector('.render-progress-fill');

      if (hasLive && liveTotalFrames > 0) {
        const sincePollSec = Math.max(0, Math.round((nowMs - liveUpdatedMs) / 1000));
        const liveRemSec = Math.max(0, liveEtaBase - sincePollSec);
        const pct = Math.min(99, Math.max(2, livePct));
        if (fillEl) fillEl.style.width = `${pct}%`;
        if (subEl) {
          if (livePhase === 'uploading' || /upload/i.test(stepLabel)) {
            subEl.textContent = `Uploading MP4 to R2... (${pct}%) • ${this._formatEstDuration(elapsedSec)} elapsed`;
          } else if (livePhase === 'encoding') {
            subEl.textContent = `Finalizing MP4 encoding (${pct}%) • ${this._formatEstDuration(elapsedSec)} elapsed`;
          } else if (livePhase === 'preparing') {
            subEl.textContent = `Preparing audio & assets... • ${this._formatEstDuration(elapsedSec)} elapsed`;
          } else {
            const fpsStr = liveFps > 0 ? ` • ${liveFps.toFixed(1)} fps` : '';
            const etaStr = liveRemSec > 0 ? ` • ~${this._formatEstDuration(liveRemSec)} left` : ' • Finishing frames...';
            subEl.textContent = `Frame ${liveFrame.toLocaleString()} / ${liveTotalFrames.toLocaleString()} (${pct}%)${fpsStr}${etaStr}`;
          }
        }
        return;
      }

      const remSec = Math.max(0, estTotalSec - elapsedSec);
      const pct = Math.min(95, Math.max(4, Math.round((elapsedSec / estTotalSec) * 100)));
      if (subEl) {
        const isUploading = /upload/i.test(stepLabel);
        const tailText = isUploading
          ? 'Uploading MP4 to R2...'
          : (remSec > 0 ? `Est. ~${this._formatEstDuration(remSec)} left` : 'Still rendering (checking GitHub)...');
        subEl.textContent = `${stepLabel} • ${this._formatEstDuration(elapsedSec)} elapsed • ${tailText}`;
      }
      if (fillEl) {
        fillEl.style.width = `${pct}%`;
      }
    });
  }

  async refreshVideoStudioJobs() {
    if (!this.isAdmin || !this.videoStudioReadyList) return;
    try {
      const token = await this._getAdminBearerToken();
      const res = await fetch('/api/render?action=status', {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Status check failed (${res.status})`);
      }

      const runs = Array.isArray(data.runs) ? data.runs : [];
      const r2Files = Array.isArray(data.r2Files) ? data.r2Files : [];
      const ongoingRuns = runs.filter((r) => r.status !== 'completed');
      const historyRuns = runs.filter((r) => r.status === 'completed');
      this._calibrateRenderThroughput(historyRuns);

      // 1. Ongoing Jobs with Live ETA & Progress
      if (this.videoStudioOngoingSection && this.videoStudioOngoingList) {
        this.videoStudioOngoingList.innerHTML = '';
        if (ongoingRuns.length > 0) {
          this.videoStudioOngoingSection.style.display = 'flex';
          const fallbackCfg = this._getVideoStudioConfig();
          const fallbackEst = fallbackCfg.track && fallbackCfg.rangeValid
            ? this._estimateRenderSeconds(fallbackCfg).estSec
            : 240;

          ongoingRuns.forEach((run) => {
            const startedMs = run.runStartedAt ? Date.parse(run.runStartedAt) : (run.createdAt ? Date.parse(run.createdAt) : Date.now());
            const estTotalSec = Number(run.estimatedTotalSec) || fallbackEst;
            const stepLabel = run.currentStep || (run.status === 'queued' ? 'Queued on GitHub...' : 'Rendering in cloud...');
            const titleText = run.trackTitle
              ? `${run.trackTitle}${run.format ? ` (${run.format})` : ''}`
              : (run.displayTitle || `Run #${run.runNumber || run.id}`);
            const logsLinkHtml = run.htmlUrl
              ? `<a class="btn-pill" href="${escapeHtml(run.htmlUrl)}" target="_blank" rel="noopener noreferrer" style="font-size:0.72rem; padding:0.3rem 0.55rem; text-decoration:none;">Logs</a>`
              : '';

            const card = document.createElement('div');
            card.className = 'render-job-card is-ongoing';
            card.setAttribute('data-run-started-ms', String(startedMs));
            card.setAttribute('data-est-sec', String(estTotalSec));
            card.setAttribute('data-step-label', stepLabel);
            if (run.liveProgress && typeof run.liveProgress === 'object') {
              const lp = run.liveProgress;
              const lpUpdated = lp.updatedAt ? Date.parse(lp.updatedAt) : Date.now();
              card.setAttribute('data-live-phase', String(lp.phase || 'rendering'));
              card.setAttribute('data-live-pct', String(Number(lp.pct) || 0));
              card.setAttribute('data-live-frame', String(Number(lp.currentFrame) || 0));
              card.setAttribute('data-live-total-frames', String(Number(lp.totalFrames) || 0));
              card.setAttribute('data-live-fps', String(Number(lp.actualFps) || 0));
              card.setAttribute('data-live-eta-sec', String(Number(lp.etaSec) || 0));
              card.setAttribute('data-live-updated-ms', String(Number.isFinite(lpUpdated) ? lpUpdated : Date.now()));
            }
            card.innerHTML = `
              <div class="render-job-header">
                <div class="render-job-meta">
                  <div class="render-job-title" title="${escapeHtml(titleText)}">${escapeHtml(titleText)}</div>
                  <div class="render-job-sub render-job-eta-sub">${escapeHtml(stepLabel)}</div>
                </div>
                <div class="render-job-controls">
                  <span class="render-status-pill ${escapeHtml(run.status || 'queued')}">${escapeHtml((run.status || 'queued').replace('_', ' '))}</span>
                  ${logsLinkHtml}
                </div>
              </div>
              <div class="render-progress-track"><div class="render-progress-fill" style="width:10%;"></div></div>
            `;
            this.videoStudioOngoingList.appendChild(card);
          });
          this._updateLiveRenderEtas();
          this._stopLiveRenderEtaTicker();
          this._renderEtaTicker = setInterval(() => this._updateLiveRenderEtas(), 1000);
        } else {
          this.videoStudioOngoingSection.style.display = 'none';
          this._stopLiveRenderEtaTicker();
        }
      }

      // 2. Ready MP4 Downloads (R2)
      this.videoStudioReadyList.innerHTML = '';
      if (r2Files.length === 0) {
        this.videoStudioReadyList.innerHTML = '<div style="font-size:0.8rem; color:var(--color-text-dim); padding:0.35rem 0;">No ready MP4 downloads on R2 yet.</div>';
      } else {
        r2Files.forEach((file) => {
          const card = document.createElement('div');
          card.className = 'render-job-card';
          const rawName = String(file.name || file.key || 'render.mp4');
          const prettyMatch = rawName.match(/^(.+?)_(9x16|16x9)_render_\d+_[\w-]+\.mp4$/i);
          const displayTitle = prettyMatch
            ? `${prettyMatch[1].replace(/_/g, ' ')} (${prettyMatch[2].replace('x', ':')})`
            : rawName;
          const mb = file.size ? `${(file.size / (1024 * 1024)).toFixed(1)} MB` : '';
          const uploadedMs = file.uploaded ? Date.parse(file.uploaded) : 0;
          const ageLabel = uploadedMs > 0 ? this._formatR2Age(Math.max(0, Date.now() - uploadedMs)) : '';
          const metaParts = ['R2 Ready MP4', mb, ageLabel].filter(Boolean).join(' • ');

          card.innerHTML = `
            <div class="render-job-meta">
              <div class="render-job-title" title="${escapeHtml(rawName)}">${escapeHtml(displayTitle)}</div>
              <div class="render-job-sub" title="${escapeHtml(rawName)}">${escapeHtml(metaParts)}</div>
            </div>
            <div class="render-job-controls">
              <span class="render-status-pill completed">Ready</span>
              <a class="btn-pill" style="font-size:0.75rem; padding:0.35rem 0.7rem; text-decoration:none;" href="${escapeHtml(file.url)}" download>Download MP4</a>
              <button type="button" class="btn-pill btn-delete-r2-render" data-key="${escapeHtml(file.key)}" style="font-size:0.75rem; padding:0.35rem 0.6rem; color:#fca5a5;">Delete</button>
            </div>
          `;
          const delBtn = card.querySelector('.btn-delete-r2-render');
          if (delBtn) {
            delBtn.addEventListener('click', () => this.deleteRenderedVideo(file.key));
          }
          this.videoStudioReadyList.appendChild(card);
        });
      }

      // 3. Collapsible Workflow Runs & ZIP Archives
      if (this.videoStudioHistorySummary) {
        this.videoStudioHistorySummary.textContent = `Workflow Runs & ZIP Archives (${historyRuns.length})`;
      }
      if (this.videoStudioHistoryList) {
        this.videoStudioHistoryList.innerHTML = '';
        if (historyRuns.length === 0) {
          this.videoStudioHistoryList.innerHTML = '<div style="font-size:0.78rem; color:var(--color-text-dim); padding:0.35rem 0;">No completed workflow runs yet.</div>';
        } else {
          historyRuns.forEach((run) => {
            const card = document.createElement('div');
            card.className = 'render-job-card';
            const state = run.conclusion === 'success' ? 'completed' : 'failed';
            const created = run.createdAt ? new Date(run.createdAt).toLocaleString() : '';
            const artifacts = Array.isArray(run.artifacts) ? run.artifacts : [];
            const titleText = run.trackTitle
              ? `${run.trackTitle}${run.format ? ` (${run.format})` : ''}`
              : (run.displayTitle || `Run #${run.runNumber || run.id}`);

            const controlsHtml = artifacts.length > 0
              ? artifacts.map((art) => `<button type="button" class="btn-pill btn-download-artifact" data-artifact-id="${escapeHtml(String(art.id))}" data-artifact-name="${escapeHtml(art.name || 'render')}.zip" style="font-size:0.75rem; padding:0.35rem 0.7rem;">Download ZIP</button>`).join('')
              : '';
            const logsLinkHtml = run.htmlUrl
              ? `<a class="btn-pill" href="${escapeHtml(run.htmlUrl)}" target="_blank" rel="noopener noreferrer" style="font-size:0.72rem; padding:0.3rem 0.55rem; text-decoration:none;">Logs</a>`
              : '';

            card.innerHTML = `
              <div class="render-job-meta">
                <div class="render-job-title">${escapeHtml(titleText)}</div>
                <div class="render-job-sub">${escapeHtml(created)}</div>
              </div>
              <div class="render-job-controls">
                <span class="render-status-pill ${escapeHtml(state)}">${escapeHtml(state)}</span>
                ${controlsHtml}
                ${logsLinkHtml}
              </div>
            `;
            card.querySelectorAll('.btn-download-artifact').forEach((btn) => {
              btn.addEventListener('click', () => {
                this.downloadRenderArtifact(btn.getAttribute('data-artifact-id'), btn.getAttribute('data-artifact-name'));
              });
            });
            this.videoStudioHistoryList.appendChild(card);
          });
        }
      }

      if (this._renderPollTimer) clearTimeout(this._renderPollTimer);
      if (ongoingRuns.length > 0 && this.adminModal && this.adminModal.classList.contains('active')) {
        this._renderPollTimer = setTimeout(() => this.refreshVideoStudioJobs(), 8000);
      }
    } catch (err) {
      this.videoStudioReadyList.innerHTML = `<div style="font-size:0.8rem; color:#fca5a5; padding:0.5rem 0;">${escapeHtml(err.message || 'Unable to load cloud render jobs.')}</div>`;
    }
  }

  async downloadRenderArtifact(artifactId, filename = 'mezmur-render.zip') {
    if (!artifactId) return;
    try {
      this.showToast('Preparing artifact download...');
      const token = await this._getAdminBearerToken();
      const res = await fetch(`/api/render?action=download&artifactId=${encodeURIComponent(artifactId)}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Download failed (${res.status})`);
      }
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 30000);
    } catch (err) {
      this.showToast(err.message || 'Artifact download failed.', 3500);
    }
  }

  async deleteRenderedVideo(key) {
    if (!key) return;
    try {
      const token = await this._getAdminBearerToken();
      const res = await fetch(`/api/render?key=${encodeURIComponent(key)}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Delete failed');
      this.showToast('Rendered video deleted from R2.');
      this.refreshVideoStudioJobs();
    } catch (err) {
      this.showToast(err.message || 'Failed to delete video.', 3200);
    }
  }
}

// Instantiate on DOM ready
document.addEventListener('DOMContentLoaded', () => {
  window.lyricsApp = new LyricsApp();
});
