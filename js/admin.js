/**
 * ELM Admin Console — Standalone Dashboard Controller (`admin.html`)
 * Manages auth gating, 8 operational views, monitoring probes, analytics rollups,
 * submissions moderation, catalog CRUD, Video Studio delegation, R2 cleaner, and site controls.
 */
import { FirebaseService } from './firebase-service.js';
import { EthiopianCalendar } from './ethiopian-calendar.js';
import { RecommendationEngine } from './recommendation-engine.js';
import {
  CatalogSchema,
  DEFAULT_COVER,
  HYMN_CATEGORIES,
  LITURGICAL_SEASONS,
  FEAST_DEDICATIONS,
  ZEMA_MODES,
  VOCAL_STYLES,
  MEZMUR_LANGUAGES,
  DEVOTIONAL_MOODS,
  MEZMUR_ERAS,
  makeArtistId,
  makeAlbumId,
  normalizeTags
} from './catalog-schema.js';
import { LyricsParser } from './lyrics-parser.js';
import { AdminVideoStudioController } from './admin-video-studio.js';
import { compressAudioForUpload, compressCoverImage, formatBytesCompact } from './utils/media-compressor.js';
import { AppDialog } from './components/app-dialog.js';
import { CustomDropdown } from './components/custom-dropdown.js';
import { escapeHtml, sanitizeUrl } from './utils/sanitize.js';

const R2_FREE_TIER_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB

const VIEW_TITLES = {
  overview: 'Overview',
  monitoring: 'Monitoring & Health',
  analytics: 'WebApp Analytics',
  submissions: 'Moderation Queue',
  catalog: 'Catalog Manager',
  video: 'Video Studio',
  jobs: 'Live Jobs & Upload Queue',
  storage: 'R2 Storage Cleaner',
  controls: 'Website Controls'
};

class AdminDashboardApp {
  constructor() {
    this.user = null;
    this.currentView = 'overview';
    this.catalogSubtab = 'tracks';
    this.tracks = [];
    this.artists = [];
    this.albums = [];
    this.catalogIndex = null;
    this.submissions = [];
    this.dailyAnalytics = [];
    this.topTracks = [];
    this.userSyncOverview = null;
    this.telemetryLogs = [];
    this.listenRooms = [];
    this.healthData = null;
    this.r2Data = null;
    this.r2Orphans = [];
    this.r2SelectedKeys = new Set();
    this.r2ActiveFilter = 'orphans';
    this.siteConfig = null;
    this.editingTrack = null;
    this.editingEntity = null; // { kind: 'artist' | 'album', entity }
    this.monitoringTimer = null;
    this.selectedRoomCodes = new Set();
    this.mergedSubmissions = [];
    this.jobsMap = new Map();
    this.audioAuditByTrackId = new Map();
    this._stagedTrackAudioFile = null;
    this._stagedTrackCoverFile = null;
    this._selectedFeasts = new Set();
    this._customFeasts = this._loadCustomFeasts();

    this._cacheDom();
    this.videoStudio = new AdminVideoStudioController({
      onToast: (msg) => this.showToast(msg),
      onCustomDropdownSync: () => CustomDropdown.syncAll(),
      onJobUpdate: (job) => this.upsertJob(job)
    });
  }

  _cacheDom() {
    this.authGate = document.getElementById('adminAuthGate');
    this.authStatusText = document.getElementById('adminAuthStatusText');
    this.authErrorBox = document.getElementById('adminAuthErrorBox');
    this.btnGoogleSignIn = document.getElementById('btnAdminGoogleSignIn');
    this.btnSwitchAccount = document.getElementById('btnAdminSwitchAccount');
    this.dashboardShell = document.getElementById('adminDashboard');
    this.sidebar = document.getElementById('adminSidebar');
    this.btnMobileMenuToggle = document.getElementById('btnMobileMenuToggle');
    this.pageTitle = document.getElementById('adminPageTitle');
    this.topUserAvatar = document.getElementById('adminTopUserAvatar');
    this.topUserEmail = document.getElementById('adminTopUserEmail');
    this.btnRefreshAll = document.getElementById('btnAdminRefreshAll');
    this.btnSignOut = document.getElementById('btnAdminSignOut');
    this.navSubmissionsBadge = document.getElementById('navSubmissionsBadge');
    this.navTelemetryBadge = document.getElementById('navTelemetryBadge');

    // Overview
    this.kpiTotalTracks = document.getElementById('kpiTotalTracks');
    this.kpiLrcCoverage = document.getElementById('kpiLrcCoverage');
    this.kpiPendingSubs = document.getElementById('kpiPendingSubs');
    this.kpiPlaysToday = document.getElementById('kpiPlaysToday');
    this.kpiSearchesToday = document.getElementById('kpiSearchesToday');
    this.kpiActiveRooms = document.getElementById('kpiActiveRooms');
    this.kpiActiveListeners = document.getElementById('kpiActiveListeners');
    this.kpiR2Used = document.getElementById('kpiR2Used');
    this.kpiR2Files = document.getElementById('kpiR2Files');
    this.overviewHealthSummary = document.getElementById('overviewHealthSummary');
    this.overviewAlertsList = document.getElementById('overviewAlertsList');

    // Monitoring
    this.monitoringAutoRefresh = document.getElementById('monitoringAutoRefresh');
    this.btnRefreshMonitoring = document.getElementById('btnRefreshMonitoring');
    this.monitoringHealthGrid = document.getElementById('monitoringHealthGrid');
    this.monitoringRoomsCount = document.getElementById('monitoringRoomsCount');
    this.btnSelectActiveRooms = document.getElementById('btnSelectActiveRooms');
    this.btnEndSelectedRooms = document.getElementById('btnEndSelectedRooms');
    this.btnEndAllActiveRooms = document.getElementById('btnEndAllActiveRooms');
    this.monitoringRoomsList = document.getElementById('monitoringRoomsList');
    this.monitoringTelemetryFilter = document.getElementById('monitoringTelemetryFilter');
    this.btnClearResolvedLogs = document.getElementById('btnClearResolvedLogs');
    this.btnClearAllTelemetryLogs = document.getElementById('btnClearAllTelemetryLogs');
    this.monitoringTelemetryList = document.getElementById('monitoringTelemetryList');

    // Analytics
    this.analyticsRangeSelect = document.getElementById('analyticsRangeSelect');
    this.statPeriodPlays = document.getElementById('statPeriodPlays');
    this.statPeriodViews = document.getElementById('statPeriodViews');
    this.statPeriodSearches = document.getElementById('statPeriodSearches');
    this.statPeriodZeroSearch = document.getElementById('statPeriodZeroSearch');
    this.statPeriodRooms = document.getElementById('statPeriodRooms');
    this.statPeriodJoins = document.getElementById('statPeriodJoins');
    this.statSyncedUsers = document.getElementById('statSyncedUsers');
    this.statSyncedItems = document.getElementById('statSyncedItems');
    this.analyticsDailyChart = document.getElementById('analyticsDailyChart');
    this.analyticsTopTracksList = document.getElementById('analyticsTopTracksList');
    this.analyticsCatalogBreakdown = document.getElementById('analyticsCatalogBreakdown');
    this.analyticsSearchAndThemeList = document.getElementById('analyticsSearchAndThemeList');

    // Moderation
    this.submissionsFilterType = document.getElementById('submissionsFilterType');
    this.btnRefreshSubmissions = document.getElementById('btnRefreshSubmissions');
    this.adminSubmissionsList = document.getElementById('adminSubmissionsList');

    // Catalog
    this.catalogSearchInput = document.getElementById('catalogSearchInput');
    this.catalogFilterHealth = document.getElementById('catalogFilterHealth');
    this.btnAuditCatalogAudio = document.getElementById('btnAuditCatalogAudio');
    this.catalogAudioAuditSummary = document.getElementById('catalogAudioAuditSummary');
    this.btnOpenNewTrackModal = document.getElementById('btnOpenNewTrackModal');
    this.adminCatalogList = document.getElementById('adminCatalogList');

    // Live Jobs
    this.navJobsBadge = document.getElementById('navJobsBadge');
    this.jobsFilterStatus = document.getElementById('jobsFilterStatus');
    this.btnClearFinishedJobs = document.getElementById('btnClearFinishedJobs');
    this.adminJobsList = document.getElementById('adminJobsList');

    // R2 Storage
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
    this.r2PrefixBreakdownGrid = document.getElementById('r2PrefixBreakdownGrid');

    // Site Controls
    this.formSiteControls = document.getElementById('formSiteControls');
    this.btnSaveSiteControls = document.getElementById('btnSaveSiteControls');
    this.ctrlAnnouncementEnabled = document.getElementById('ctrlAnnouncementEnabled');
    this.ctrlAnnouncementType = document.getElementById('ctrlAnnouncementType');
    this.ctrlAnnouncementText = document.getElementById('ctrlAnnouncementText');
    this.ctrlAnnouncementLink = document.getElementById('ctrlAnnouncementLink');
    this.ctrlMaintenanceMode = document.getElementById('ctrlMaintenanceMode');
    this.ctrlMaintenanceMessage = document.getElementById('ctrlMaintenanceMessage');
    this.ctrlEnableSubmissions = document.getElementById('ctrlEnableSubmissions');
    this.ctrlEnablePartyMode = document.getElementById('ctrlEnablePartyMode');
    this.ctrlEnableStemSeparation = document.getElementById('ctrlEnableStemSeparation');
    this.ctrlFeaturedTrackId = document.getElementById('ctrlFeaturedTrackId');
    this.adminHeroSpotlightPreview = document.getElementById('adminHeroSpotlightPreview');
    this.adminHeroCurrentTitle = document.getElementById('adminHeroCurrentTitle');
    this.adminHeroCurrentMeta = document.getElementById('adminHeroCurrentMeta');
    this.btnClearHeroOverride = document.getElementById('btnClearHeroOverride');
    this.adminHeroTopRecsList = document.getElementById('adminHeroTopRecsList');
    this.adminHeroSearchInput = document.getElementById('adminHeroSearchInput');
    this.adminFeatureHighestBtn = document.getElementById('adminFeatureHighestBtn');
    this.adminFeatureResetBtn = document.getElementById('adminFeatureResetBtn');
    this.ctrlHeroCustomBadge = document.getElementById('ctrlHeroCustomBadge');
    this.ctrlSaintOverride = document.getElementById('ctrlSaintOverride');
    this.ctrlSeasonOverride = document.getElementById('ctrlSeasonOverride');
    this.ctrlTrendingCollection = document.getElementById('ctrlTrendingCollection');
    this.ctrlBoostedTrackIds = document.getElementById('ctrlBoostedTrackIds');
    this.ctrlPinnedSeasonalTrackIds = document.getElementById('ctrlPinnedSeasonalTrackIds');
    this.ctrlSeasonalWeight = document.getElementById('ctrlSeasonalWeight');
    this.ctrlTrendingWeight = document.getElementById('ctrlTrendingWeight');
    this.ctrlPersonalWeight = document.getElementById('ctrlPersonalWeight');
    this.ctrlDiversityEnabled = document.getElementById('ctrlDiversityEnabled');
    this.ctrlTrendingSnapshotStatus = document.getElementById('ctrlTrendingSnapshotStatus');
    this.btnSyncTrendingSnapshot = document.getElementById('btnSyncTrendingSnapshot');
    this.ctrlShowHeroSpotlight = document.getElementById('ctrlShowHeroSpotlight');
    this.ctrlShowSeasonalShelf = document.getElementById('ctrlShowSeasonalShelf');
    this.ctrlShowTrendingShelf = document.getElementById('ctrlShowTrendingShelf');
    this.ctrlShowContinueListening = document.getElementById('ctrlShowContinueListening');
    this.ctrlShowChosenForYou = document.getElementById('ctrlShowChosenForYou');
    this.ctrlShowZemariyanRow = document.getElementById('ctrlShowZemariyanRow');
    this.ctrlShowRecentlyAdded = document.getElementById('ctrlShowRecentlyAdded');
    this._pendingTrendingSnapshot = null;

    // Catalog controls
    this.btnOpenNewArtistModal = document.getElementById('btnOpenNewArtistModal');
    this.btnOpenNewAlbumModal = document.getElementById('btnOpenNewAlbumModal');

    // Modals
    this.adminTrackModal = document.getElementById('adminTrackModal');
    this.adminTrackModalTitle = document.getElementById('adminTrackModalTitle');
    this.formAdminTrack = document.getElementById('formAdminTrack');
    this.trkTitle = document.getElementById('trkTitle');
    this.trkTitleEn = document.getElementById('trkTitleEn');
    this.trkArtistSelect = document.getElementById('trkArtistSelect');
    this.trkNewArtistFields = document.getElementById('trkNewArtistFields');
    this.trkArtist = document.getElementById('trkArtist');
    this.trkArtistEn = document.getElementById('trkArtistEn');
    this.trkAlbumSelect = document.getElementById('trkAlbumSelect');
    this.trkNewAlbumField = document.getElementById('trkNewAlbumField');
    this.trkAlbum = document.getElementById('trkAlbum');
    this.trkGenre = document.getElementById('trkGenre');
    this.trkSeason = document.getElementById('trkSeason');
    this.trkZema = document.getElementById('trkZema');
    this.trkVocalStyle = document.getElementById('trkVocalStyle');
    this.trkLanguage = document.getElementById('trkLanguage');
    this.trkMood = document.getElementById('trkMood');
    this.trkEra = document.getElementById('trkEra');
    this.trkTrackNumber = document.getElementById('trkTrackNumber');
    this.trkYear = document.getElementById('trkYear');
    this.trkFeast = document.getElementById('trkFeast');
    this.trkFeastMulti = document.getElementById('trkFeastMulti');
    this.trkFeastTrigger = document.getElementById('trkFeastTrigger');
    this.trkFeastSummary = document.getElementById('trkFeastSummary');
    this.trkFeastDropdown = document.getElementById('trkFeastDropdown');
    this.trkFeastSearch = document.getElementById('trkFeastSearch');
    this.btnAddCustomFeast = document.getElementById('btnAddCustomFeast');
    this.trkFeastOptionsList = document.getElementById('trkFeastOptionsList');
    this.trkFeastSelectedChips = document.getElementById('trkFeastSelectedChips');
    this.trkComposer = document.getElementById('trkComposer');
    this.trkScripture = document.getElementById('trkScripture');
    this.trkDebir = document.getElementById('trkDebir');
    this.trkDuration = document.getElementById('trkDuration');
    this.trkTags = document.getElementById('trkTags');
    this.trkExternalUrl = document.getElementById('trkExternalUrl');
    this.trkAudioUrl = document.getElementById('trkAudioUrl');
    this.btnTrkUploadAudio = document.getElementById('btnTrkUploadAudio');
    this.trkAudioFile = document.getElementById('trkAudioFile');
    this.trkCoverUrl = document.getElementById('trkCoverUrl');
    this.btnTrkUploadCover = document.getElementById('btnTrkUploadCover');
    this.trkCoverFile = document.getElementById('trkCoverFile');
    this.trkDiscCenterUrl = document.getElementById('trkDiscCenterUrl');
    this.btnTrkUploadLrc = document.getElementById('btnTrkUploadLrc');
    this.trkLrcFile = document.getElementById('trkLrcFile');
    this.trkLrc = document.getElementById('trkLrc');
    this.btnTrkUploadLrcEn = document.getElementById('btnTrkUploadLrcEn');
    this.trkLrcEnFile = document.getElementById('trkLrcEnFile');
    this.trkLrcEn = document.getElementById('trkLrcEn');
    this.trkModalStatus = document.getElementById('trkModalStatus');
    this.btnSaveAdminTrack = document.getElementById('btnSaveAdminTrack');

    this.adminEntityModal = document.getElementById('adminEntityModal');
    this.adminEntityModalTitle = document.getElementById('adminEntityModalTitle');
    this.formAdminEntity = document.getElementById('formAdminEntity');
    this.entArtistSelectField = document.getElementById('entArtistSelectField');
    this.entArtistSelect = document.getElementById('entArtistSelect');
    this.entName = document.getElementById('entName');
    this.entNameEnField = document.getElementById('entNameEnField');
    this.entNameEn = document.getElementById('entNameEn');
    this.entPrefixesField = document.getElementById('entPrefixesField');
    this.entPrefixes = document.getElementById('entPrefixes');
    this.entPrefixChips = document.getElementById('entPrefixChips');
    this.entBioField = document.getElementById('entBioField');
    this.entBio = document.getElementById('entBio');
    this.entYearField = document.getElementById('entYearField');
    this.entYear = document.getElementById('entYear');
    this.entGenreField = document.getElementById('entGenreField');
    this.entGenre = document.getElementById('entGenre');
    this.entCoverUrl = document.getElementById('entCoverUrl');
    this.btnEntUploadCover = document.getElementById('btnEntUploadCover');
    this.entCoverFile = document.getElementById('entCoverFile');
    this.btnSaveAdminEntity = document.getElementById('btnSaveAdminEntity');
  }

  async init() {
    this._initSchemaDropdowns();
    this._bindEvents();
    CustomDropdown.enhanceAll();
    this.videoStudio.init();

    await FirebaseService.checkRedirectResult();
    FirebaseService.onAuthChanged((user) => this._handleAuthState(user));
  }

  _initSchemaDropdowns() {
    const fill = (sel, items, emptyLabel = '— Select —') => {
      if (!sel) return;
      sel.innerHTML = `<option value="">${escapeHtml(emptyLabel)}</option>` +
        items.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('');
    };
    fill(this.trkGenre, HYMN_CATEGORIES, '— Category —');
    fill(this.trkSeason, LITURGICAL_SEASONS, '— Season —');
    fill(this.trkZema, ZEMA_MODES, '— Zema Mode —');
    fill(this.trkVocalStyle, VOCAL_STYLES, '— Vocal Style —');
    fill(this.trkLanguage, MEZMUR_LANGUAGES, '— Language —');
    fill(this.trkMood, DEVOTIONAL_MOODS, '— Mood —');
    fill(this.trkEra, MEZMUR_ERAS, '— Era —');
    fill(this.entGenre, HYMN_CATEGORIES, '— Category —');
  }

  _bindEvents() {
    this.btnGoogleSignIn?.addEventListener('click', () => this._signIn());
    this.btnSwitchAccount?.addEventListener('click', async () => {
      await FirebaseService.logout();
      await this._signIn();
    });
    this.btnSignOut?.addEventListener('click', async () => {
      await FirebaseService.logout();
      this.showToast('Signed out of Admin Console');
    });
    this.btnRefreshAll?.addEventListener('click', () => this.refreshAllData());
    this.btnMobileMenuToggle?.addEventListener('click', () => {
      this.sidebar?.classList.toggle('open');
    });

    // Sidebar navigation + jump buttons
    document.querySelectorAll('.admin-nav-btn[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.switchView(btn.dataset.view);
        this.sidebar?.classList.remove('open');
      });
    });
    document.querySelectorAll('[data-jump-view]').forEach((btn) => {
      btn.addEventListener('click', () => this.switchView(btn.dataset.jumpView));
    });

    // Modal close buttons
    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => this._closeModal(btn.dataset.close));
    });
    [this.adminTrackModal, this.adminEntityModal].forEach((modal) => {
      modal?.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.remove('open');
      });
    });

    // Monitoring
    this.btnRefreshMonitoring?.addEventListener('click', () => this.refreshMonitoring());
    this.monitoringTelemetryFilter?.addEventListener('change', () => this.renderTelemetryLogs());
    this.btnClearResolvedLogs?.addEventListener('click', () => this.clearResolvedLogs());
    this.btnClearAllTelemetryLogs?.addEventListener('click', () => this.clearAllTelemetryLogs());
    this.btnAuditCatalogAudio?.addEventListener('click', () => this.auditCatalogAudioAndR2());
    this.jobsFilterStatus?.addEventListener('change', () => this.renderJobs());
    this.btnClearFinishedJobs?.addEventListener('click', () => this.clearFinishedJobs());
    this.adminJobsList?.addEventListener('click', (e) => {
      const cancelBtn = e.target.closest('[data-job-cancel]');
      if (cancelBtn) {
        const job = this.jobsMap.get(cancelBtn.dataset.jobCancel);
        job?.onCancel?.();
        return;
      }
      const retryBtn = e.target.closest('[data-job-retry]');
      if (retryBtn) {
        this.retryJob(retryBtn.dataset.jobRetry);
      }
    });
    this.monitoringAutoRefresh?.addEventListener('change', () => this._syncMonitoringTimer());
    this.btnSelectActiveRooms?.addEventListener('click', () => this.selectAllActiveRooms());
    this.btnEndSelectedRooms?.addEventListener('click', () => this.endSelectedRooms());
    this.btnEndAllActiveRooms?.addEventListener('click', () => this.endAllActiveRooms());

    this.monitoringRoomsList?.addEventListener('change', (e) => {
      const cb = e.target.closest('input[data-room-select]');
      if (!cb) return;
      if (cb.checked) this.selectedRoomCodes.add(cb.dataset.roomSelect);
      else this.selectedRoomCodes.delete(cb.dataset.roomSelect);
      this._syncRoomBulkButtons();
    });
    this.monitoringRoomsList?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-room-action]');
      if (!btn) return;
      this.handleRoomAction(btn.dataset.roomCode, btn.dataset.roomAction);
    });
    this.monitoringTelemetryList?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-log-action]');
      if (!btn) return;
      this.handleTelemetryAction(btn.dataset.logId, btn.dataset.logAction);
    });

    // Analytics
    this.analyticsRangeSelect?.addEventListener('change', () => this.refreshAnalytics());

    // Moderation
    this.submissionsFilterType?.addEventListener('change', () => this.renderSubmissions());
    this.btnRefreshSubmissions?.addEventListener('click', () => this.refreshSubmissions());
    this.adminSubmissionsList?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-sub-action]');
      if (!btn) return;
      this.handleSubmissionAction(btn.dataset.subId, btn.dataset.subAction);
    });

    // Catalog Manager
    document.querySelectorAll('.subtab-btn[data-catalog-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.subtab-btn[data-catalog-tab]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.catalogSubtab = btn.dataset.catalogTab || 'tracks';
        this.renderCatalogList();
      });
    });
    this.catalogSearchInput?.addEventListener('input', () => this.renderCatalogList());
    this.catalogFilterHealth?.addEventListener('change', () => this.renderCatalogList());
    this.btnOpenNewTrackModal?.addEventListener('click', () => this.openTrackModal(null));
    this.btnOpenNewArtistModal?.addEventListener('click', () => this.openEntityModal('artist', null));
    this.btnOpenNewAlbumModal?.addEventListener('click', () => this.openEntityModal('album', null));
    this.adminCatalogList?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cat-action]');
      if (!btn) return;
      this.handleCatalogAction(btn.dataset.catAction, btn.dataset.catKind, btn.dataset.catId);
    });

    // Track Modal Pickers, Uploads & Submit
    this.trkArtistSelect?.addEventListener('change', () => this._onTrackArtistSelectChange());
    this.trkAlbumSelect?.addEventListener('change', () => this._onTrackAlbumSelectChange());
    this.btnTrkUploadAudio?.addEventListener('click', () => this.trkAudioFile?.click());
    this.trkAudioFile?.addEventListener('change', (e) => this._handleTrackAudioUpload(e));
    this.btnTrkUploadCover?.addEventListener('click', () => this.trkCoverFile?.click());
    this.trkCoverFile?.addEventListener('change', (e) => this._handleTrackCoverUpload(e));
    this.btnTrkUploadLrc?.addEventListener('click', () => this.trkLrcFile?.click());
    this.trkLrcFile?.addEventListener('change', (e) => this._handleTrackLrcFile(e));
    this.btnTrkUploadLrcEn?.addEventListener('click', () => this.trkLrcEnFile?.click());
    this.trkLrcEnFile?.addEventListener('change', (e) => this._handleTrackLrcEnFile(e));
    this.trkFeastTrigger?.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = this.trkFeastDropdown?.style.display === 'block';
      if (this.trkFeastDropdown) this.trkFeastDropdown.style.display = isOpen ? 'none' : 'block';
      this.trkFeastTrigger?.setAttribute('aria-expanded', isOpen ? 'false' : 'true');
      if (!isOpen) {
        this._renderFeastMultiSelect();
        this.trkFeastSearch?.focus();
      }
    });
    this.trkFeastSearch?.addEventListener('input', () => this._renderFeastMultiSelect());
    this.trkFeastSearch?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this._addCustomFeast(this.trkFeastSearch?.value || '');
      }
    });
    this.btnAddCustomFeast?.addEventListener('click', () => {
      this._addCustomFeast(this.trkFeastSearch?.value || '');
    });
    this.trkFeastOptionsList?.addEventListener('change', (e) => {
      const cb = e.target.closest('input[type="checkbox"][data-feast-val]');
      if (!cb) return;
      const val = cb.dataset.feastVal;
      if (cb.checked) this._selectedFeasts.add(val);
      else this._selectedFeasts.delete(val);
      this._renderFeastMultiSelect();
    });
    this.trkFeastSelectedChips?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-remove-feast]');
      if (!btn) return;
      this._selectedFeasts.delete(btn.dataset.removeFeast);
      this._renderFeastMultiSelect();
    });
    document.addEventListener('click', (e) => {
      if (this.trkFeastDropdown?.style.display === 'block' && this.trkFeastMulti && !this.trkFeastMulti.contains(e.target)) {
        this.trkFeastDropdown.style.display = 'none';
        this.trkFeastTrigger?.setAttribute('aria-expanded', 'false');
      }
    });
    this.formAdminTrack?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.saveTrackModal();
    });

    // Entity Modal Prefix Chips, Upload & Submit
    this.entPrefixChips?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-prefix-chip]');
      if (!chip || !this.entPrefixes) return;
      const tag = chip.dataset.prefixChip;
      const cur = normalizeTags(this.entPrefixes.value);
      const exists = cur.some((p) => p === tag);
      const next = exists ? cur.filter((p) => p !== tag) : [...cur, tag];
      this.entPrefixes.value = next.join(', ');
      this._syncPrefixChips();
    });
    this.entPrefixes?.addEventListener('input', () => this._syncPrefixChips());
    this.btnEntUploadCover?.addEventListener('click', () => this.entCoverFile?.click());
    this.entCoverFile?.addEventListener('change', (e) => this._handleEntityCoverUpload(e));
    this.formAdminEntity?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.saveEntityModal();
    });

    // R2 Storage
    this.btnRefreshR2Stats?.addEventListener('click', () => this.refreshR2Stats());
    this.btnOpenR2Cleaner?.addEventListener('click', () => {
      if (!this.r2CleanerDrawer) return;
      const open = this.r2CleanerDrawer.style.display !== 'none';
      this.r2CleanerDrawer.style.display = open ? 'none' : 'flex';
      if (!open) this.renderR2Cleaner();
    });
    this.btnCloseR2Cleaner?.addEventListener('click', () => {
      if (this.r2CleanerDrawer) this.r2CleanerDrawer.style.display = 'none';
    });
    this.btnCleanR2Orphans?.addEventListener('click', () => this.cleanAllR2Orphans());
    this.r2CleanerFilters?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-r2-filter]');
      if (!btn) return;
      this.r2ActiveFilter = btn.dataset.r2Filter || 'orphans';
      this.renderR2Cleaner();
    });
    this.r2CleanerSearch?.addEventListener('input', () => this.renderR2Cleaner());
    this.r2CleanerSort?.addEventListener('change', () => this.renderR2Cleaner());
    this.btnR2SelectSafeJunk?.addEventListener('click', () => this.selectR2Preset('junk'));
    this.btnR2SelectOld7d?.addEventListener('click', () => this.selectR2Preset('old7d'));
    this.btnR2SelectVisible?.addEventListener('click', () => this.selectR2Preset('visible'));
    this.btnR2ClearSelection?.addEventListener('click', () => {
      this.r2SelectedKeys.clear();
      this.renderR2Cleaner();
    });
    this.btnR2DeleteSelected?.addEventListener('click', () => this.deleteSelectedR2Objects());
    this.r2CleanerList?.addEventListener('change', (e) => {
      const cb = e.target.closest('input[data-r2-key]');
      if (!cb) return;
      const key = cb.dataset.r2Key;
      if (cb.checked) this.r2SelectedKeys.add(key);
      else this.r2SelectedKeys.delete(key);
      this._updateR2SelectionSummary();
    });

    // Site Controls
    this.formSiteControls?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.saveSiteControls();
    });
    this.btnSyncTrendingSnapshot?.addEventListener('click', () => this.syncTrendingSnapshotFromAnalytics());
    this.ctrlFeaturedTrackId?.addEventListener('change', () => this._renderHeroSpotlightAdminPreview());
    this.ctrlSaintOverride?.addEventListener('input', () => this._renderHeroSpotlightAdminPreview());
    this.ctrlSeasonOverride?.addEventListener('change', () => this._renderHeroSpotlightAdminPreview());
    this.btnClearHeroOverride?.addEventListener('click', () => {
      if (this.ctrlFeaturedTrackId) {
        this.ctrlFeaturedTrackId.value = '';
        CustomDropdown.syncAll();
        this._renderHeroSpotlightAdminPreview();
      }
    });

    // Feature Highest Scored button
    this.adminFeatureHighestBtn?.addEventListener('click', () => {
      const allTracks = [...(this.catalogIndex?.tracks || this.tracks || [])];
      if (allTracks.length === 0) return this.showToast('No tracks in catalogue.');
      
      // Use RecommendationEngine to find the highest scored track
      const culturalCtx = EthiopianCalendar.getCulturalContext(new Date(), {
        featuredTrackId: '',
        saintOverride: '',
        liturgicalSeasonOverride: ''
      });
      
      const scored = allTracks.map(track => {
        let score = 0;
        // Score based on keyword matches (similar to _renderHeroSpotlightAdminPreview)
        const commem = culturalCtx.commemorations || [];
        const seasonKws = culturalCtx.season?.keywords || [];
        for (const c of commem) {
          const raw = RecommendationEngine._scoreKeywordMatch(track, c.keywords);
          score = Math.max(score, c.isAnnualFeast ? raw * 2.0 : raw);
        }
        score += RecommendationEngine._scoreKeywordMatch(track, seasonKws) * 0.6;
        if (track.lrc && track.lrc.length > 30) score += 18;
        return { track, score };
      }).sort((a, b) => b.score - a.score);
      
      const bestTrack = scored[0];
      if (this.ctrlFeaturedTrackId) {
        this.ctrlFeaturedTrackId.value = bestTrack.track.id;
        CustomDropdown.syncAll();
        this._renderHeroSpotlightAdminPreview();
        this.showToast(`Featured highest scored: ${bestTrack.track.title} — ${bestTrack.track.artist}`);
      }
    });

    // Reset to Auto button
    this.adminFeatureResetBtn?.addEventListener('click', () => {
      if (this.ctrlFeaturedTrackId) {
        this.ctrlFeaturedTrackId.value = '';
        CustomDropdown.syncAll();
        this._renderHeroSpotlightAdminPreview();
        this.showToast('Reset to auto recommendation engine');
      }
    });

    window.addEventListener('beforeunload', (e) => {
      const hasLocalRunning = Array.from(this.jobsMap.values()).some(
        (j) => j.status === 'running' && (j.category === 'Mezmur Upload' || j.category === 'Video (GPU)')
      );
      if (hasLocalRunning) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }

  async _signIn() {
    try {
      if (this.authErrorBox) this.authErrorBox.style.display = 'none';
      if (this.authStatusText) this.authStatusText.textContent = 'Opening Google Sign-In...';
      await FirebaseService.loginWithGoogle();
    } catch (err) {
      if (this.authErrorBox) {
        this.authErrorBox.style.display = 'block';
        this.authErrorBox.textContent = err.message || 'Sign-in failed.';
      }
    }
  }

  async _handleAuthState(user) {
    this.user = user;
    if (!user) {
      if (this.authGate) this.authGate.style.display = 'flex';
      if (this.dashboardShell) this.dashboardShell.style.display = 'none';
      if (this.authStatusText) this.authStatusText.textContent = 'Sign in with the administrator Google account to manage Ethio Lyrics Media.';
      if (this.btnGoogleSignIn) this.btnGoogleSignIn.style.display = 'inline-flex';
      if (this.btnSwitchAccount) this.btnSwitchAccount.style.display = 'none';
      return;
    }

    if (!FirebaseService.isAdmin(user)) {
      if (this.authGate) this.authGate.style.display = 'flex';
      if (this.dashboardShell) this.dashboardShell.style.display = 'none';
      if (this.authStatusText) this.authStatusText.textContent = `Signed in as ${user.email || 'unknown account'}`;
      if (this.authErrorBox) {
        this.authErrorBox.style.display = 'block';
        this.authErrorBox.textContent = 'Access Denied: This Google account does not have administrator permissions.';
      }
      if (this.btnGoogleSignIn) this.btnGoogleSignIn.style.display = 'none';
      if (this.btnSwitchAccount) this.btnSwitchAccount.style.display = 'inline-flex';
      return;
    }

    if (this.authGate) this.authGate.style.display = 'none';
    if (this.dashboardShell) this.dashboardShell.style.display = 'flex';
    if (this.topUserEmail) this.topUserEmail.textContent = user.email || '';
    if (this.topUserAvatar && user.photoURL) this.topUserAvatar.src = sanitizeUrl(user.photoURL, DEFAULT_COVER);

    await this.refreshAllData();
    await this._restoreJobsAndResume();
  }

  switchView(viewId) {
    if (!VIEW_TITLES[viewId]) return;
    this.currentView = viewId;
    document.querySelectorAll('.admin-nav-btn[data-view]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewId);
    });
    document.querySelectorAll('.admin-view').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${viewId}`);
    });
    if (this.pageTitle) this.pageTitle.textContent = VIEW_TITLES[viewId];
    if (viewId === 'video') {
      this.videoStudio.onTabActivated();
    } else if (viewId === 'storage' && !this.r2Data) {
      this.refreshR2Stats();
    }
  }

  async refreshAllData() {
    this.showToast('Refreshing Admin Console data...');
    await Promise.allSettled([
      this.refreshCatalog(),
      this.refreshSubmissions(),
      this.refreshAnalytics(),
      this.refreshMonitoring(),
      this.refreshSiteControls(),
      this.refreshR2Stats()
    ]);
    this.renderOverview();
  }

  async refreshCatalog() {
    const [tracks, artists, albums] = await Promise.all([
      FirebaseService.getPublicTracks(),
      FirebaseService.getArtists(),
      FirebaseService.getAlbums()
    ]);
    this.tracks = (tracks || []).map((t) => ({
      ...t,
      audio: t.audioUrl || t.audio || '',
      audioUrl: t.audioUrl || t.audio || '',
      lyrics: t.lrc || t.lyrics || '',
      lrc: t.lrc || t.lyrics || ''
    }));
    this.artists = artists || [];
    this.albums = albums || [];
    this.catalogIndex = CatalogSchema.buildCatalogIndex(this.tracks, this.artists, this.albums);
    this.videoStudio.setCatalogTracks(this.catalogIndex.tracks);
    this._populateFeaturedTrackOptions();
    this.renderCatalogList();
    this.renderCatalogAnalytics();
    this._computeR2Orphans();
    this._renderR2Summary();
    if (this.r2CleanerDrawer && this.r2CleanerDrawer.style.display !== 'none') {
      this.renderR2Cleaner();
    }
    this.renderOverview();
  }

  async refreshSubmissions() {
    this.submissions = await FirebaseService.getSubmissions();
    const count = this.submissions.length;
    if (this.navSubmissionsBadge) {
      this.navSubmissionsBadge.textContent = String(count);
      this.navSubmissionsBadge.style.display = count > 0 ? 'inline-block' : 'none';
    }
    this.renderSubmissions();
    this._computeR2Orphans();
    this._renderR2Summary();
    if (this.r2CleanerDrawer && this.r2CleanerDrawer.style.display !== 'none') {
      this.renderR2Cleaner();
    }
    this.renderOverview();
  }

  async refreshMonitoring() {
    const [healthRes, roomsRes, logsRes] = await Promise.allSettled([
      FirebaseService.getAdminHealthStatus(),
      FirebaseService.listListenRooms(40),
      FirebaseService.getTelemetryLogs(80)
    ]);

    if (healthRes.status === 'fulfilled') {
      this.healthData = healthRes.value;
    } else {
      this.healthData = {
        ok: false,
        error: healthRes.reason?.message || 'Health API unreachable (cross-origin or offline)',
        checks: {
          pagesFunctions: { status: 'error', error: healthRes.reason?.message || 'Request failed' }
        }
      };
    }
    this.listenRooms = roomsRes.status === 'fulfilled' ? roomsRes.value : [];
    this.telemetryLogs = logsRes.status === 'fulfilled' ? logsRes.value : [];

    const openLogs = this.telemetryLogs.filter((l) => !l.resolved).length;
    if (this.navTelemetryBadge) {
      this.navTelemetryBadge.textContent = String(openLogs);
      this.navTelemetryBadge.style.display = openLogs > 0 ? 'inline-block' : 'none';
    }

    this.renderHealthProbes();
    this.renderListenRooms();
    this.renderTelemetryLogs();
    this.renderOverview();
  }

  async refreshAnalytics() {
    const days = Number(this.analyticsRangeSelect?.value || 30);
    const [daily, topTracks, syncOverview] = await Promise.all([
      FirebaseService.getDailyAnalytics(days),
      FirebaseService.getTopTrackAnalytics(25),
      FirebaseService.getUserSyncOverview()
    ]);
    this.dailyAnalytics = daily || [];
    this.topTracks = topTracks || [];
    this.userSyncOverview = syncOverview || { totalUsers: 0, totalFavorites: 0, totalPlaylists: 0, themeCounts: {} };

    this.renderAnalytics();
    this.renderOverview();
  }

  async refreshSiteControls() {
    const cfg = await FirebaseService.getSiteConfig();
    this.siteConfig = cfg;
    if (!cfg) return;
    if (this.ctrlAnnouncementEnabled) this.ctrlAnnouncementEnabled.checked = Boolean(cfg.announcementEnabled);
    if (this.ctrlAnnouncementType) this.ctrlAnnouncementType.value = cfg.announcementType || 'gold';
    if (this.ctrlAnnouncementText) this.ctrlAnnouncementText.value = cfg.announcementText || '';
    if (this.ctrlAnnouncementLink) this.ctrlAnnouncementLink.value = cfg.announcementLink || '';
    if (this.ctrlMaintenanceMode) this.ctrlMaintenanceMode.checked = Boolean(cfg.maintenanceMode);
    if (this.ctrlMaintenanceMessage) this.ctrlMaintenanceMessage.value = cfg.maintenanceMessage || '';
    if (this.ctrlEnableSubmissions) this.ctrlEnableSubmissions.checked = cfg.enableSubmissions !== false;
    if (this.ctrlEnablePartyMode) this.ctrlEnablePartyMode.checked = cfg.enablePartyMode !== false;
    if (this.ctrlEnableStemSeparation) this.ctrlEnableStemSeparation.checked = cfg.enableStemSeparation !== false;
    if (this.ctrlFeaturedTrackId) {
      this.ctrlFeaturedTrackId.value = cfg.featuredTrackId || '';
      CustomDropdown.syncAll();
    }
    if (this.ctrlHeroCustomBadge) this.ctrlHeroCustomBadge.value = cfg.heroCustomBadge || '';
    if (this.ctrlSaintOverride) this.ctrlSaintOverride.value = cfg.saintOverride || '';
    if (this.ctrlSeasonOverride) this.ctrlSeasonOverride.value = cfg.liturgicalSeasonOverride || '';
    if (this.ctrlTrendingCollection) this.ctrlTrendingCollection.value = cfg.trendingCollection || '';
    if (this.ctrlSeasonalWeight) this.ctrlSeasonalWeight.value = cfg.seasonalWeight ?? 1;
    if (this.ctrlTrendingWeight) this.ctrlTrendingWeight.value = cfg.trendingWeight ?? 1;
    if (this.ctrlPersonalWeight) this.ctrlPersonalWeight.value = cfg.personalWeight ?? 1;
    if (this.ctrlDiversityEnabled) this.ctrlDiversityEnabled.checked = cfg.diversityEnabled !== false;
    if (this.ctrlShowHeroSpotlight) this.ctrlShowHeroSpotlight.checked = cfg.showHeroSpotlight !== false;
    if (this.ctrlShowSeasonalShelf) this.ctrlShowSeasonalShelf.checked = cfg.showSeasonalShelf !== false;
    if (this.ctrlShowTrendingShelf) this.ctrlShowTrendingShelf.checked = cfg.showTrendingShelf !== false;
    if (this.ctrlShowContinueListening) this.ctrlShowContinueListening.checked = cfg.showContinueListening !== false;
    if (this.ctrlShowChosenForYou) this.ctrlShowChosenForYou.checked = cfg.showChosenForYou !== false;
    if (this.ctrlShowZemariyanRow) this.ctrlShowZemariyanRow.checked = cfg.showZemariyanRow !== false;
    if (this.ctrlShowRecentlyAdded) this.ctrlShowRecentlyAdded.checked = cfg.showRecentlyAdded !== false;

    const boostedSet = new Set(Array.isArray(cfg.boostedTrackIds) ? cfg.boostedTrackIds : []);
    if (this.ctrlBoostedTrackIds) {
      Array.from(this.ctrlBoostedTrackIds.options).forEach(opt => {
        opt.selected = boostedSet.has(opt.value);
      });
    }
    const seasonalSet = new Set(Array.isArray(cfg.pinnedSeasonalTrackIds) ? cfg.pinnedSeasonalTrackIds : []);
    if (this.ctrlPinnedSeasonalTrackIds) {
      Array.from(this.ctrlPinnedSeasonalTrackIds.options).forEach(opt => {
        opt.selected = seasonalSet.has(opt.value);
      });
    }
    this._pendingTrendingSnapshot = Array.isArray(cfg.trendingSnapshot) ? cfg.trendingSnapshot : [];
    if (this.ctrlTrendingSnapshotStatus) {
      const count = this._pendingTrendingSnapshot.length;
      this.ctrlTrendingSnapshotStatus.textContent = count > 0
        ? `${count} trending track(s) synced`
        : 'No trending snapshot synced yet';
    }
    this._renderHeroSpotlightAdminPreview();
  }

  async refreshR2Stats() {
    if (this.r2StorageUsageText) this.r2StorageUsageText.textContent = 'Scanning ethio-lyrics-media bucket...';
    try {
      this.r2Data = await FirebaseService.listR2Media();
      this._computeR2Orphans();
      this._renderR2Summary();
      if (this.r2CleanerDrawer && this.r2CleanerDrawer.style.display !== 'none') {
        this.renderR2Cleaner();
      }
      this.renderOverview();
    } catch (err) {
      if (this.r2StorageUsageText) {
        this.r2StorageUsageText.textContent = `R2 Scan unavailable: ${err.message}`;
      }
    }
  }

  renderOverview() {
    const tracks = this.catalogIndex?.tracks || this.tracks || [];
    const totalTracks = tracks.length;
    const withLrc = tracks.filter((t) => Boolean((t.lrc || t.lyrics || '').trim())).length;
    const lrcPct = totalTracks ? Math.round((withLrc / totalTracks) * 100) : 0;

    const todayKey = new Date().toISOString().slice(0, 10);
    const todayDoc = this.dailyAnalytics.find((d) => (d.date || d.id) === todayKey) || {};
    const activeRooms = this.listenRooms.filter((r) => r.isActive !== false);
    const listeners = activeRooms.reduce((acc, r) => acc + Math.max(1, Number(r.participantCount || 0)), 0);

    if (this.kpiTotalTracks) this.kpiTotalTracks.textContent = String(totalTracks);
    if (this.kpiLrcCoverage) this.kpiLrcCoverage.textContent = `${lrcPct}% (${withLrc}/${totalTracks}) synced LRC`;
    if (this.kpiPendingSubs) this.kpiPendingSubs.textContent = String(this.submissions.length);
    if (this.kpiPlaysToday) this.kpiPlaysToday.textContent = String(Number(todayDoc.plays || 0));
    if (this.kpiSearchesToday) this.kpiSearchesToday.textContent = `${Number(todayDoc.searches || 0)} searches today`;
    if (this.kpiActiveRooms) this.kpiActiveRooms.textContent = String(activeRooms.length);
    if (this.kpiActiveListeners) this.kpiActiveListeners.textContent = `${listeners} listeners in rooms`;

    if (this.r2Data) {
      if (this.kpiR2Used) this.kpiR2Used.textContent = formatBytesCompact(this.r2Data.totalBytes || 0);
      if (this.kpiR2Files) this.kpiR2Files.textContent = `${this.r2Data.totalCount || 0} objects • ${this.r2Orphans.length} orphans`;
    }

    if (this.overviewHealthSummary) {
      const entries = this._getHealthEntries();
      if (!entries.length) {
        this.overviewHealthSummary.innerHTML = `<div class="data-sub">${escapeHtml(this.healthData?.error || 'Waiting for health probe...')}</div>`;
      } else {
        this.overviewHealthSummary.innerHTML = entries.map((item) => `
          <div class="data-row">
            <div class="data-row-main">
              <div class="data-title">${escapeHtml(item.label)}</div>
              <div class="data-sub">${escapeHtml(item.detail)}</div>
            </div>
            <span class="status-pill ${item.pillClass}">${escapeHtml(item.status)}</span>
          </div>
        `).join('');
      }
    }

    if (this.overviewAlertsList) {
      const alerts = [];
      if (this.submissions.length > 0) {
        alerts.push({ title: `${this.submissions.length} pending community submission(s)`, level: 'warn', view: 'submissions' });
      }
      const openErrors = this.telemetryLogs.filter((l) => !l.resolved).length;
      if (openErrors > 0) {
        alerts.push({ title: `${openErrors} unresolved WebApp error(s)`, level: 'error', view: 'monitoring' });
      }
      if (this.r2Orphans.length > 0) {
        alerts.push({ title: `${this.r2Orphans.length} orphan file(s) in Cloudflare R2`, level: 'warn', view: 'storage' });
      }
      const noLrc = totalTracks - withLrc;
      if (noLrc > 0) {
        alerts.push({ title: `${noLrc} Mezmur(s) missing synced LRC`, level: 'ok', view: 'catalog' });
      }
      if (!alerts.length) {
        this.overviewAlertsList.innerHTML = '<div class="data-sub">All systems nominal. No pending alerts.</div>';
      } else {
        this.overviewAlertsList.innerHTML = alerts.map((a) => `
          <div class="data-row">
            <div class="data-row-main"><div class="data-title">${escapeHtml(a.title)}</div></div>
            <span class="status-pill ${a.level}">${a.view}</span>
          </div>
        `).join('');
      }
    }
  }

  _getHealthEntries() {
    const checks = this.healthData?.checks || this.healthData?.services || {};
    const labels = {
      pagesFunctions: 'Cloudflare Pages Functions',
      r2: 'Cloudflare R2 Storage',
      github: 'GitHub Actions Renderer',
      modal: 'Modal AI Stem Separator'
    };
    return Object.entries(checks).map(([key, info]) => {
      const status = info?.status || 'unknown';
      const pillClass = status === 'ok' ? 'ok' : (status === 'warn' || status === 'degraded' || status === 'unconfigured' ? 'warn' : 'error');
      const parts = [];
      if (info?.detail) parts.push(info.detail);
      if (info?.error) parts.push(info.error);
      if (typeof info?.rateRemaining === 'number') parts.push(`API quota: ${info.rateRemaining}/${info.rateLimit || 5000} remaining`);
      if (typeof info?.activeRuns === 'number' && info.activeRuns > 0) parts.push(`${info.activeRuns} running`);
      if (typeof info?.sampleCount === 'number') parts.push(`Sample OK (${info.sampleCount})`);
      if (typeof info?.latencyMs === 'number') parts.push(`${info.latencyMs}ms`);
      return {
        key,
        label: labels[key] || key,
        status,
        pillClass,
        detail: parts.join(' • ') || 'Operational'
      };
    });
  }

  renderHealthProbes() {
    if (!this.monitoringHealthGrid) return;
    const entries = this._getHealthEntries();
    if (!entries.length) {
      this.monitoringHealthGrid.innerHTML = `<div class="health-card"><div class="health-card-title">Pages API</div><div class="data-sub">${escapeHtml(this.healthData?.error || 'Unavailable')}</div></div>`;
      return;
    }
    this.monitoringHealthGrid.innerHTML = entries.map((item) => `
      <div class="health-card">
        <div class="health-card-head">
          <span class="health-card-title">${escapeHtml(item.label)}</span>
          <span class="status-pill ${item.pillClass}">${escapeHtml(item.status)}</span>
        </div>
        <div class="data-sub">${escapeHtml(item.detail)}</div>
      </div>
    `).join('');
  }

  renderListenRooms() {
    if (!this.monitoringRoomsList) return;
    const activeRooms = this.listenRooms.filter((r) => r.isActive !== false);
    if (this.monitoringRoomsCount) {
      this.monitoringRoomsCount.textContent = `${activeRooms.length} active / ${this.listenRooms.length} total`;
    }
    if (this.btnEndAllActiveRooms) {
      this.btnEndAllActiveRooms.disabled = activeRooms.length === 0;
    }
    if (!this.listenRooms.length) {
      this.monitoringRoomsList.innerHTML = '<div class="data-sub">No Listen Together rooms found.</div>';
      this._syncRoomBulkButtons();
      return;
    }
    this.monitoringRoomsList.innerHTML = this.listenRooms.map((r) => {
      const code = r.roomCode || r.id;
      const members = Number(r.participantCount ?? (r.members && typeof r.members === 'object' ? Object.keys(r.members).length : 0));
      const isLive = r.isActive !== false;
      const playState = r.playback?.state === 'playing' ? 'Playing' : 'Paused';
      const checked = this.selectedRoomCodes.has(code) ? 'checked' : '';
      return `
        <div class="data-row">
          <div style="display:flex; align-items:center; gap:0.55rem; min-width:0; flex:1;">
            ${isLive ? `<input type="checkbox" data-room-select="${escapeHtml(code)}" ${checked} aria-label="Select room ${escapeHtml(code)}">` : ''}
            <div class="data-row-main">
              <div class="data-title">Room ${escapeHtml(code)} · ${escapeHtml(r.currentTrack?.title || 'Idle')}</div>
              <div class="data-sub">Host: ${escapeHtml(r.hostName || 'Unknown')} • ${members} listener(s) • ${escapeHtml(playState)}</div>
            </div>
          </div>
          <div class="data-row-actions">
            <span class="status-pill ${isLive ? 'ok' : 'warn'}">${isLive ? 'Live' : 'Ended'}</span>
            ${isLive ? `<button type="button" class="btn-pill" data-room-action="end" data-room-code="${escapeHtml(code)}" style="font-size:0.74rem; padding:0.28rem 0.62rem;">Force End</button>` : ''}
            <button type="button" class="btn-pill btn-danger-pill" data-room-action="delete" data-room-code="${escapeHtml(code)}" style="font-size:0.74rem; padding:0.28rem 0.62rem;">Delete</button>
          </div>
        </div>
      `;
    }).join('');
    this._syncRoomBulkButtons();
  }

  _syncRoomBulkButtons() {
    if (this.btnEndSelectedRooms) {
      this.btnEndSelectedRooms.disabled = this.selectedRoomCodes.size === 0;
      this.btnEndSelectedRooms.textContent = this.selectedRoomCodes.size > 0
        ? `End Selected (${this.selectedRoomCodes.size})`
        : 'End Selected';
    }
  }

  selectAllActiveRooms() {
    const activeCodes = this.listenRooms.filter((r) => r.isActive !== false).map((r) => r.roomCode || r.id);
    if (!activeCodes.length) {
      this.showToast('No active rooms to select.');
      return;
    }
    const allAlready = activeCodes.every((c) => this.selectedRoomCodes.has(c));
    if (allAlready) this.selectedRoomCodes.clear();
    else activeCodes.forEach((c) => this.selectedRoomCodes.add(c));
    this.renderListenRooms();
  }

  async endSelectedRooms() {
    const codes = Array.from(this.selectedRoomCodes);
    if (!codes.length) return;
    const ok = await AppDialog.confirm({
      title: `Force-End ${codes.length} Room(s)?`,
      message: `Disconnect listeners and mark ${codes.length} selected room(s) inactive?`,
      confirmText: `End ${codes.length} Room(s)`,
      danger: true
    });
    if (!ok) return;
    await Promise.all(codes.map((c) => FirebaseService.adminEndOrDeleteListenRoom(c, { remove: false })));
    this.selectedRoomCodes.clear();
    this.showToast(`Ended ${codes.length} room(s).`);
    await this.refreshMonitoring();
  }

  async endAllActiveRooms() {
    const activeCodes = this.listenRooms.filter((r) => r.isActive !== false).map((r) => r.roomCode || r.id);
    if (!activeCodes.length) {
      this.showToast('No active rooms to end.');
      return;
    }
    const ok = await AppDialog.confirm({
      title: `Force-End All ${activeCodes.length} Active Rooms?`,
      message: `This will immediately end all ${activeCodes.length} active Listen Together sessions.`,
      confirmText: 'End All Active',
      danger: true
    });
    if (!ok) return;
    await Promise.all(activeCodes.map((c) => FirebaseService.adminEndOrDeleteListenRoom(c, { remove: false })));
    this.selectedRoomCodes.clear();
    this.showToast(`Ended ${activeCodes.length} active room(s).`);
    await this.refreshMonitoring();
  }

  async handleRoomAction(roomCode, action) {
    if (!roomCode) return;
    const isDelete = action === 'delete';
    const ok = await AppDialog.confirm({
      title: isDelete ? 'Delete Listen Room?' : 'Force-End Listen Room?',
      message: isDelete ? `Permanently delete room ${roomCode}?` : `Mark room ${roomCode} inactive and disconnect listeners?`,
      confirmText: isDelete ? 'Delete Room' : 'End Room',
      danger: true
    });
    if (!ok) return;
    await FirebaseService.adminEndOrDeleteListenRoom(roomCode, { remove: isDelete });
    this.showToast(isDelete ? `Deleted room ${roomCode}` : `Ended room ${roomCode}`);
    await this.refreshMonitoring();
  }

  renderTelemetryLogs() {
    if (!this.monitoringTelemetryList) return;
    const filter = this.monitoringTelemetryFilter?.value || 'open';
    const filtered = this.telemetryLogs.filter((l) => {
      const kind = l.kind || l.type || 'js_error';
      if (filter === 'open') return !l.resolved;
      if (filter === 'all') return true;
      return kind === filter;
    });
    if (!filtered.length) {
      this.monitoringTelemetryList.innerHTML = '<div class="data-sub">No matching error telemetry logs.</div>';
      return;
    }
    this.monitoringTelemetryList.innerHTML = filtered.map((l) => {
      const timeStr = l.createdAt?.toDate ? l.createdAt.toDate().toLocaleString() : 'Recent';
      const kind = l.kind || l.type || 'error';
      const route = l.path || l.route || '/';
      return `
        <div class="data-row">
          <div class="data-row-main">
            <div class="data-title">${escapeHtml(l.message || 'Unknown error')}</div>
            <div class="data-sub">${escapeHtml(kind)} • ${escapeHtml(timeStr)} • ${escapeHtml(route)}</div>
          </div>
          <div class="data-row-actions">
            <span class="status-pill ${l.resolved ? 'ok' : 'error'}">${l.resolved ? 'Resolved' : 'Open'}</span>
            ${!l.resolved ? `<button type="button" class="btn-pill" data-log-action="resolve" data-log-id="${escapeHtml(l.id)}" style="font-size:0.74rem; padding:0.28rem 0.62rem;">Resolve</button>` : ''}
            <button type="button" class="btn-pill btn-danger-pill" data-log-action="delete" data-log-id="${escapeHtml(l.id)}" style="font-size:0.74rem; padding:0.28rem 0.62rem;">Delete</button>
          </div>
        </div>
      `;
    }).join('');
  }

  async handleTelemetryAction(logId, action) {
    if (!logId) return;
    if (action === 'resolve') {
      await FirebaseService.resolveTelemetryLog(logId, true);
      this.showToast('Telemetry log resolved');
    } else if (action === 'delete') {
      await FirebaseService.deleteTelemetryLog(logId);
      this.showToast('Telemetry log deleted');
    }
    await this.refreshMonitoring();
  }

  async clearResolvedLogs() {
    const resolved = this.telemetryLogs.filter((l) => l.resolved);
    if (!resolved.length) {
      this.showToast('No resolved logs to clear.');
      return;
    }
    await Promise.all(resolved.map((l) => FirebaseService.deleteTelemetryLog(l.id)));
    this.showToast(`Cleared ${resolved.length} resolved log(s).`);
    await this.refreshMonitoring();
  }

  async clearAllTelemetryLogs() {
    if (!this.telemetryLogs.length) {
      this.showToast('No telemetry logs to clear.');
      return;
    }
    const ok = await AppDialog.confirm({
      title: `Clear All ${this.telemetryLogs.length} Telemetry Logs?`,
      message: 'Permanently delete all WebApp error & playback telemetry logs?',
      confirmText: 'Clear All Logs',
      danger: true
    });
    if (!ok) return;
    await Promise.all(this.telemetryLogs.map((l) => FirebaseService.deleteTelemetryLog(l.id)));
    this.showToast(`Cleared all ${this.telemetryLogs.length} telemetry log(s).`);
    await this.refreshMonitoring();
  }

  _syncMonitoringTimer() {
    if (this.monitoringTimer) {
      clearInterval(this.monitoringTimer);
      this.monitoringTimer = null;
    }
    if (this.monitoringAutoRefresh?.checked) {
      this.monitoringTimer = setInterval(() => this.refreshMonitoring(), 30000);
    }
  }

  renderAnalytics() {
    let totalPlays = 0;
    let totalViews = 0;
    let totalSearches = 0;
    let totalZeroSearches = 0;
    let totalRooms = 0;
    let totalJoins = 0;
    let totalReactions = 0;
    const searchMap = new Map();

    const ordered = [...this.dailyAnalytics].sort((a, b) => (a.date || a.id).localeCompare(b.date || b.id));
    for (const d of ordered) {
      totalPlays += Number(d.plays || 0);
      totalViews += Number(d.pageViews || 0);
      totalSearches += Number(d.searches || 0);
      totalZeroSearches += Number(d.zeroResultSearches ?? d.zeroSearches ?? 0);
      totalRooms += Number(d.roomsCreated || 0);
      totalJoins += Number(d.roomJoins ?? d.roomsJoined ?? 0);
      totalReactions += Number(d.reactions || 0);
      if (d.searchTerms && typeof d.searchTerms === 'object') {
        for (const [term, cnt] of Object.entries(d.searchTerms)) {
          searchMap.set(term, (searchMap.get(term) || 0) + Number(cnt || 0));
        }
      }
    }

    if (this.statPeriodPlays) this.statPeriodPlays.textContent = String(totalPlays);
    if (this.statPeriodViews) this.statPeriodViews.textContent = `${totalViews} page views`;
    if (this.statPeriodSearches) this.statPeriodSearches.textContent = String(totalSearches);
    if (this.statPeriodZeroSearch) this.statPeriodZeroSearch.textContent = `${totalZeroSearches} zero-result searches`;
    if (this.statPeriodRooms) this.statPeriodRooms.textContent = String(totalRooms);
    if (this.statPeriodJoins) this.statPeriodJoins.textContent = `${totalJoins} joins • ${totalReactions} reactions`;

    if (this.userSyncOverview) {
      if (this.statSyncedUsers) this.statSyncedUsers.textContent = String(this.userSyncOverview.totalUsers || 0);
      if (this.statSyncedItems) {
        this.statSyncedItems.textContent = `${this.userSyncOverview.totalFavorites || 0} favorites • ${this.userSyncOverview.totalPlaylists || 0} playlists`;
      }
    }

    if (this.analyticsDailyChart) {
      if (!ordered.length) {
        this.analyticsDailyChart.innerHTML = '<div class="data-sub">No analytics rollups recorded yet.</div>';
      } else {
        const maxPlay = Math.max(1, ...ordered.map((d) => Number(d.plays || 0)));
        this.analyticsDailyChart.innerHTML = ordered.map((d) => {
          const val = Number(d.plays || 0);
          const pct = Math.max(4, Math.round((val / maxPlay) * 100));
          const key = String(d.date || d.id || '');
          const label = key.slice(5);
          return `
            <div class="chart-bar-col" title="${escapeHtml(key)}: ${val} plays">
              <div class="chart-bar-fill" style="height:${pct}%;"></div>
              <div class="chart-bar-label">${escapeHtml(label)}</div>
            </div>
          `;
        }).join('');
      }
    }

    if (this.analyticsTopTracksList) {
      if (!this.topTracks.length) {
        this.analyticsTopTracksList.innerHTML = '<div class="data-sub">No track plays tracked yet.</div>';
      } else {
        this.analyticsTopTracksList.innerHTML = this.topTracks.slice(0, 12).map((t, i) => `
          <div class="data-row">
            <div class="data-row-main">
              <div class="data-title">#${i + 1} · ${escapeHtml(t.title || t.id)}</div>
              <div class="data-sub">${escapeHtml(t.artist || '')}</div>
            </div>
            <span class="status-pill ok">${Number(t.plays || 0)} plays</span>
          </div>
        `).join('');
      }
    }

    if (this.analyticsSearchAndThemeList) {
      const topQueries = Array.from(searchMap.entries()).sort((a, b) => b[1] - a[1]).slice(0, 8);
      const themes = Object.entries(this.userSyncOverview?.themeCounts || {}).sort((a, b) => b[1] - a[1]);
      const queryHtml = topQueries.length
        ? topQueries.map(([q, c]) => `<div class="data-row"><span class="data-title">Search: "${escapeHtml(q)}"</span><span class="status-pill warn">${c}</span></div>`).join('')
        : '<div class="data-sub">No search queries recorded yet.</div>';
      const themeHtml = themes.length
        ? themes.map(([th, c]) => `<div class="data-row"><span class="data-title">Theme: ${escapeHtml(th)}</span><span class="status-pill ok">${c} user(s)</span></div>`).join('')
        : '';
      this.analyticsSearchAndThemeList.innerHTML = queryHtml + themeHtml;
    }

    this.renderCatalogAnalytics();
  }

  renderCatalogAnalytics() {
    if (!this.analyticsCatalogBreakdown) return;
    const tracks = this.catalogIndex?.tracks || this.tracks || [];
    if (!tracks.length) {
      this.analyticsCatalogBreakdown.innerHTML = '<div class="data-sub">Loading catalog metrics...</div>';
      return;
    }
    const genreCounts = new Map();
    for (const t of tracks) {
      const g = t.hymnCategory || t.genre || 'Uncategorized';
      genreCounts.set(g, (genreCounts.get(g) || 0) + 1);
    }
    const sorted = Array.from(genreCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 8);
    this.analyticsCatalogBreakdown.innerHTML = sorted.map(([genre, cnt]) => {
      const pct = Math.round((cnt / tracks.length) * 100);
      return `
        <div style="display:flex; flex-direction:column; gap:0.25rem;">
          <div style="display:flex; justify-content:space-between; font-size:0.8rem;">
            <span>${escapeHtml(genre)}</span>
            <span style="color:var(--color-gold);">${cnt} (${pct}%)</span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%;"></div></div>
        </div>
      `;
    }).join('');
  }

  _getSubmissionMergeKey(s) {
    const kind = s.type || 'new_song';
    if (kind === 'artist_edit' && (s.targetArtistId || s.targetTrackId)) {
      return `artist:${s.targetArtistId || s.targetTrackId}`;
    }
    if (kind === 'album_edit' && (s.targetAlbumId || s.targetTrackId)) {
      return `album:${s.targetAlbumId || s.targetTrackId}`;
    }
    if (s.targetTrackId || s.originalTrackId) {
      return `track:${s.targetTrackId || s.originalTrackId}`;
    }
    const normTitle = String(s.title || s.name || '').trim().toLowerCase();
    const normArtist = String(s.artist || s.artistName || '').trim().toLowerCase();
    const matchingTrack = this.tracks.find((t) =>
      String(t.title || '').trim().toLowerCase() === normTitle &&
      String(t.artist || '').trim().toLowerCase() === normArtist
    );
    if (matchingTrack) return `track:${matchingTrack.id}`;
    return `new:${normTitle}::${normArtist || s.id}`;
  }

  _buildMergedSubmissions(rawList = []) {
    const groups = new Map();
    // Sort oldest -> newest so newer submissions cleanly override earlier values on merge
    const sorted = [...rawList].sort((a, b) => {
      const ta = a.submittedAt?.toMillis ? a.submittedAt.toMillis() : (Number(a.submittedAt) || 0);
      const tb = b.submittedAt?.toMillis ? b.submittedAt.toMillis() : (Number(b.submittedAt) || 0);
      return ta - tb;
    });

    for (const item of sorted) {
      const key = this._getSubmissionMergeKey(item);
      if (!groups.has(key)) {
        groups.set(key, []);
      }
      groups.get(key).push(item);
    }

    const mergedList = [];
    for (const items of groups.values()) {
      const merged = { ...items[0] };
      const submitters = new Set();
      const notes = [];
      for (const it of items) {
        if (it.submittedByEmail) submitters.add(it.submittedByEmail);
        if (it.submitterNote) notes.push(it.submitterNote);
        for (const [k, v] of Object.entries(it)) {
          if (v !== undefined && v !== null && v !== '') {
            if (Array.isArray(v) && v.length === 0 && Array.isArray(merged[k]) && merged[k].length > 0) continue;
            merged[k] = v;
          }
        }
      }
      merged._mergedItems = items;
      merged._mergedIds = items.map((x) => x.id);
      merged._mergedCount = items.length;
      merged._submitters = Array.from(submitters);
      merged._combinedNotes = Array.from(new Set(notes)).join(' | ');
      mergedList.push(merged);
    }
    return mergedList.reverse();
  }

  _computeLineDiff(oldText = '', newText = '') {
    const oldLines = String(oldText || '').replace(/\r\n/g, '\n').split('\n');
    const newLines = String(newText || '').replace(/\r\n/g, '\n').split('\n');
    const n = oldLines.length;
    const m = newLines.length;

    // Fallback for huge texts
    if (n * m > 120000) {
      return [
        { type: 'del', oldLn: 1, text: oldLines.slice(0, 20).join('\n') },
        { type: 'add', newLn: 1, text: newLines.slice(0, 20).join('\n') }
      ];
    }

    const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = oldLines[i] === newLines[j]
          ? 1 + dp[i + 1][j + 1]
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }

    const rawOps = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (oldLines[i] === newLines[j]) {
        rawOps.push({ type: 'eq', oldLn: i + 1, newLn: j + 1, text: oldLines[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        rawOps.push({ type: 'del', oldLn: i + 1, text: oldLines[i] });
        i++;
      } else {
        rawOps.push({ type: 'add', newLn: j + 1, text: newLines[j] });
        j++;
      }
    }
    while (i < n) rawOps.push({ type: 'del', oldLn: ++i, text: oldLines[i - 1] });
    while (j < m) rawOps.push({ type: 'add', newLn: ++j, text: newLines[j - 1] });
    return rawOps;
  }

  _renderInlineWordDiff(oldLine, newLine) {
    const a = String(oldLine || '').split(/(\s+)/);
    const b = String(newLine || '').split(/(\s+)/);
    const n = a.length;
    const m = b.length;
    if (n * m > 4000) {
      return `<del class="diff-word-del">${escapeHtml(oldLine)}</del> → <ins class="diff-word-add">${escapeHtml(newLine)}</ins>`;
    }
    const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let out = '';
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) {
        out += escapeHtml(a[i]);
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out += `<del class="diff-word-del">${escapeHtml(a[i])}</del>`;
        i++;
      } else {
        out += `<ins class="diff-word-add">${escapeHtml(b[j])}</ins>`;
        j++;
      }
    }
    while (i < n) out += `<del class="diff-word-del">${escapeHtml(a[i++])}</del>`;
    while (j < m) out += `<ins class="diff-word-add">${escapeHtml(b[j++])}</ins>`;
    return out;
  }

  _renderSubmissionDiff(sub) {
    const kind = sub.type || 'new_song';
    let baseline = null;
    if (kind === 'artist_edit') {
      baseline = this._getMergedArtists().find((a) => a.id === (sub.targetArtistId || sub.targetTrackId)) || null;
    } else if (kind === 'album_edit') {
      baseline = this._getMergedAlbums().find((a) => a.id === (sub.targetAlbumId || sub.targetTrackId)) || null;
    } else {
      const tid = sub.targetTrackId || sub.originalTrackId;
      baseline = tid ? this.tracks.find((t) => t.id === tid) : null;
    }

    const fieldDefs = [
      ['Title', 'title', baseline?.title || sub.originalTitle || ''],
      ['English Title', 'titleEn', baseline?.titleEn || ''],
      ['Zemari', 'artist', baseline?.artist || baseline?.name || sub.originalArtist || ''],
      ['Zemari (En)', 'artistEn', baseline?.artistEn || baseline?.nameEn || ''],
      ['Collection', 'album', baseline?.album || baseline?.title || ''],
      ['Category', 'hymnCategory', baseline?.hymnCategory || baseline?.genre || ''],
      ['Season', 'liturgicalSeason', baseline?.liturgicalSeason || ''],
      ['Zema Mode', 'zemaMode', baseline?.zemaMode || ''],
      ['Vocal Style', 'vocalStyle', baseline?.vocalStyle || ''],
      ['Language', 'language', baseline?.language || ''],
      ['Mood', 'devotionalMood', baseline?.devotionalMood || ''],
      ['Era', 'era', baseline?.era || ''],
      ['Feast', 'feastOrDedication', baseline?.feastOrDedication || ''],
      ['Lyrics (EN)', 'lrcEn', baseline?.lrcEn || ''],
      ['Composer', 'composer', baseline?.composer || ''],
      ['Scripture', 'scriptureReference', baseline?.scriptureReference || ''],
      ['Debir', 'churchDebir', baseline?.churchDebir || ''],
      ['Year', 'year', baseline?.year || ''],
      ['Track #', 'trackNumber', baseline?.trackNumber || ''],
      ['Bio', 'bio', baseline?.bio || ''],
      ['Cover', 'cover', baseline?.cover || sub.originalCover || ''],
      ['Audio URL', 'audioUrl', baseline?.audioUrl || baseline?.audio || '']
    ];

    const changedRows = [];
    for (const [label, key, oldValRaw] of fieldDefs) {
      let newValRaw = sub[key];
      if (key === 'hymnCategory' && !newValRaw) newValRaw = sub.genre;
      if (key === 'audioUrl' && !newValRaw) newValRaw = sub.audio;
      const oldVal = String(oldValRaw ?? '').trim();
      const newVal = String(newValRaw ?? '').trim();
      if (!newVal || newVal === oldVal) continue;
      changedRows.push(`
        <div class="sub-diff-row">
          <span class="sub-diff-field">${escapeHtml(label)}</span>
          <div>
            ${oldVal ? `<span class="sub-diff-old">${escapeHtml(oldVal)}</span>` : ''}
            <span class="sub-diff-new">${escapeHtml(newVal)}</span>
          </div>
        </div>
      `);
    }

    const oldLrc = baseline ? (baseline.lrc || baseline.lyrics || '') : (sub.originalLrc || '');
    const newLrc = sub.lrc || sub.lyrics || '';
    let lrcDiffHtml = '';
    if (newLrc && newLrc.trim() !== oldLrc.trim()) {
      const ops = this._computeLineDiff(oldLrc, newLrc);
      const renderedOps = [];
      let unchangedCount = 0;
      for (let k = 0; k < ops.length; k++) {
        const cur = ops[k];
        const next = ops[k + 1];
        if (cur.type === 'eq') {
          unchangedCount++;
        } else if (cur.type === 'del' && next && next.type === 'add') {
          renderedOps.push(`
            <div class="diff-line is-mod">
              <span class="diff-ln">L${cur.oldLn}</span>
              <span>${this._renderInlineWordDiff(cur.text, next.text)}</span>
            </div>
          `);
          k++;
        } else if (cur.type === 'del') {
          renderedOps.push(`<div class="diff-line is-del"><span class="diff-ln">-L${cur.oldLn}</span><span>${escapeHtml(cur.text)}</span></div>`);
        } else {
          renderedOps.push(`<div class="diff-line is-add"><span class="diff-ln">+L${cur.newLn}</span><span>${escapeHtml(cur.text)}</span></div>`);
        }
      }
      lrcDiffHtml = `
        <div class="sub-diff-heading" style="margin-top:0.35rem;">
          Lyrics Line-by-Line Diff (${renderedOps.length} changed • ${unchangedCount} unchanged)
        </div>
        <div class="sub-lrc-diff">
          ${renderedOps.length ? renderedOps.join('') : '<div class="data-sub">Whitespace only change.</div>'}
        </div>
      `;
    }

    if (!changedRows.length && !lrcDiffHtml) return '';
    return `
      <div class="sub-diff-box">
        ${changedRows.length ? `<div class="sub-diff-heading">${baseline ? 'Proposed Field Changes' : 'Submitted Fields'}</div>${changedRows.join('')}` : ''}
        ${lrcDiffHtml}
      </div>
    `;
  }

  renderSubmissions() {
    if (!this.adminSubmissionsList) return;
    const filter = this.submissionsFilterType?.value || 'all';
    const filteredRaw = this.submissions.filter((s) => filter === 'all' || (s.type || 'new_song') === filter);
    this.mergedSubmissions = this._buildMergedSubmissions(filteredRaw);

    if (!this.mergedSubmissions.length) {
      this.adminSubmissionsList.innerHTML = '<div class="data-sub">No community submissions pending review.</div>';
      return;
    }

    this.adminSubmissionsList.innerHTML = this.mergedSubmissions.map((s) => {
      const kind = s.type || 'new_song';
      const title = s.title || s.name || s.newTitle || 'Submission';
      const submitters = s._submitters?.length ? s._submitters.join(', ') : (s.submittedByEmail || 'Community');
      const subText = `${s.artist || s.artistName || ''} • By ${submitters}${s._combinedNotes ? ` • Note: ${s._combinedNotes}` : ''}`;
      const audio = s.audio || s.audioUrl || '';
      const diffHtml = this._renderSubmissionDiff(s);
      return `
        <div class="data-row" style="flex-direction:column; align-items:stretch;">
          <div style="display:flex; justify-content:space-between; gap:0.75rem; flex-wrap:wrap;">
            <div class="data-row-main">
              <div class="data-title">
                ${escapeHtml(title)}
                <span class="status-pill warn" style="margin-left:0.35rem;">${escapeHtml(kind)}</span>
                ${s._mergedCount > 1 ? `<span class="status-pill ok" style="margin-left:0.35rem;">Merged (${s._mergedCount} queued)</span>` : ''}
              </div>
              <div class="data-sub">${escapeHtml(subText)}</div>
            </div>
            <div class="data-row-actions">
              <button type="button" class="btn-primary" data-sub-action="approve" data-sub-id="${escapeHtml(s.id)}" style="padding:0.36rem 0.85rem; font-size:0.78rem;">Approve${s._mergedCount > 1 ? ' All' : ' &amp; Publish'}</button>
              <button type="button" class="btn-pill btn-danger-pill" data-sub-action="reject" data-sub-id="${escapeHtml(s.id)}" style="padding:0.36rem 0.78rem; font-size:0.78rem;">Reject${s._mergedCount > 1 ? ' All' : ''}</button>
            </div>
          </div>
          ${audio ? `<audio controls preload="none" src="${escapeHtml(sanitizeUrl(audio, ''))}" style="width:100%; height:34px; margin-top:0.45rem;"></audio>` : ''}
          ${diffHtml}
        </div>
      `;
    }).join('');
  }

  async handleSubmissionAction(subId, action) {
    const sub = this.mergedSubmissions.find((s) => s.id === subId) || this.submissions.find((s) => s.id === subId);
    if (!sub) return;
    const siblingIds = Array.isArray(sub._mergedIds) ? sub._mergedIds.filter((id) => id !== sub.id) : [];

    if (action === 'approve') {
      let customAudioUrl = null;
      if ((sub.type || 'new_song') === 'new_song' && !sub.audio && !sub.audioUrl) {
        customAudioUrl = await AppDialog.prompt({
          title: 'Optional Audio URL',
          message: 'This submission has no audio URL. Enter an R2 audio URL (or leave blank to publish without audio):',
          defaultValue: ''
        });
        if (customAudioUrl === null) return;
      }
      await FirebaseService.approveSubmission(sub, customAudioUrl || null);
      if (siblingIds.length > 0) {
        await Promise.all(siblingIds.map((id) => FirebaseService.deleteSubmissionDoc(id).catch(() => {})));
      }
      this.showToast(siblingIds.length > 0 ? `Approved & merged ${siblingIds.length + 1} queued submissions!` : 'Approved and published submission!');
    } else if (action === 'reject') {
      const count = (sub._mergedItems?.length || 1);
      const ok = await AppDialog.confirm({
        title: count > 1 ? `Reject ${count} Merged Submissions?` : 'Reject Submission?',
        message: `Reject "${sub.title || sub.name || sub.id}" and clean any pending R2 uploads?`,
        confirmText: 'Reject & Clean',
        danger: true
      });
      if (!ok) return;
      const itemsToReject = sub._mergedItems || [sub];
      await Promise.all(itemsToReject.map((item) => FirebaseService.rejectSubmission(item)));
      this.showToast(count > 1 ? `Rejected ${count} submissions.` : 'Submission rejected.');
    }
    await Promise.all([this.refreshSubmissions(), this.refreshCatalog()]);
  }

  renderCatalogList() {
    if (!this.adminCatalogList || !this.catalogIndex) return;
    const q = (this.catalogSearchInput?.value || '').trim().toLowerCase();
    const health = this.catalogFilterHealth?.value || 'all';

    if (this.catalogSubtab === 'tracks') {
      let list = this.catalogIndex.tracks || [];
      if (q) {
        list = list.filter((t) => `${t.title} ${t.titleEn} ${t.artist} ${t.album}`.toLowerCase().includes(q));
      }
      if (health === 'no-lrc') list = list.filter((t) => !(t.lrc || t.lyrics || '').trim());
      if (health === 'no-cover') list = list.filter((t) => !t.cover || t.cover === DEFAULT_COVER || t.cover.endsWith('elm-default-cover.svg'));
      if (health === 'broken-audio') {
        list = list.filter((t) => {
          const st = this.audioAuditByTrackId.get(t.id)?.status;
          return st ? (st === 'missing' || st === 'r2_missing' || st === 'broken') : !(t.audioUrl || t.audio);
        });
      }
      if (health === 'external-audio') {
        list = list.filter((t) => {
          const st = this.audioAuditByTrackId.get(t.id)?.status;
          if (st) return st === 'external_ok';
          const u = t.audioUrl || t.audio || '';
          return Boolean(u) && !FirebaseService.isR2Url(u);
        });
      }
      if (health === 'r2-ok') {
        list = list.filter((t) => {
          const st = this.audioAuditByTrackId.get(t.id)?.status;
          if (st) return st === 'r2_ok';
          return FirebaseService.isR2Url(t.audioUrl || t.audio || '');
        });
      }

      if (!list.length) {
        this.adminCatalogList.innerHTML = '<div class="data-sub">No Mezmurs matched filters.</div>';
        return;
      }
      this.adminCatalogList.innerHTML = list.slice(0, 120).map((t) => {
        const audit = this.audioAuditByTrackId.get(t.id);
        const audioUrl = t.audioUrl || t.audio || '';
        const defaultBadge = !audioUrl
          ? { label: 'No Audio', pillClass: 'error' }
          : (FirebaseService.isR2Url(audioUrl) ? { label: 'R2 Link', pillClass: 'ok' } : { label: 'External', pillClass: 'warn' });
        const badge = audit || defaultBadge;
        return `
          <div class="data-row">
            <div class="data-row-main">
              <div class="data-title">${escapeHtml(t.title)} <span class="status-pill ${badge.pillClass}" style="margin-left:0.35rem;">${escapeHtml(badge.label)}</span></div>
              <div class="data-sub">${escapeHtml(t.artist)} · ${escapeHtml(t.album || 'Single')} · ${(t.lrc || t.lyrics || '').trim() ? 'Synced LRC' : 'No LRC'}</div>
            </div>
            <div class="data-row-actions">
              <button type="button" class="btn-pill" data-cat-action="video" data-cat-kind="track" data-cat-id="${escapeHtml(t.id)}" style="font-size:0.74rem; padding:0.28rem 0.62rem;">Video</button>
              <button type="button" class="btn-pill" data-cat-action="edit" data-cat-kind="track" data-cat-id="${escapeHtml(t.id)}" style="font-size:0.74rem; padding:0.28rem 0.62rem;">Edit</button>
              <button type="button" class="btn-pill btn-danger-pill" data-cat-action="delete" data-cat-kind="track" data-cat-id="${escapeHtml(t.id)}" style="font-size:0.74rem; padding:0.28rem 0.62rem;">Delete</button>
            </div>
          </div>
        `;
      }).join('');
      return;
    }

    if (this.catalogSubtab === 'artists') {
      let list = this._getMergedArtists();
      if (q) list = list.filter((a) => `${a.name} ${a.nameEn} ${(a.prefixes || []).join(' ')}`.toLowerCase().includes(q));
      if (health === 'no-cover') list = list.filter((a) => !a.hasExplicitCover);
      this.adminCatalogList.innerHTML = list.map((a) => {
        const prefText = Array.isArray(a.prefixes) && a.prefixes.length ? `${a.prefixes.join(', ')} · ` : '';
        return `
          <div class="data-row">
            <div class="data-row-main">
              <div class="data-title">${escapeHtml(a.name)}</div>
              <div class="data-sub">${escapeHtml(prefText)}${a.trackCount || 0} Mezmurs · ${a.albumCount || 0} Collections</div>
            </div>
            <div class="data-row-actions">
              <button type="button" class="btn-pill" data-cat-action="edit" data-cat-kind="artist" data-cat-id="${escapeHtml(a.id)}" style="font-size:0.74rem; padding:0.28rem 0.62rem;">Edit</button>
              <button type="button" class="btn-pill btn-danger-pill" data-cat-action="delete" data-cat-kind="artist" data-cat-id="${escapeHtml(a.id)}" style="font-size:0.74rem; padding:0.28rem 0.62rem;">Delete</button>
            </div>
          </div>
        `;
      }).join('') || '<div class="data-sub">No Zemariyan matched.</div>';
      return;
    }

    let albums = this._getMergedAlbums();
    if (q) albums = albums.filter((a) => `${a.title} ${a.artistName}`.toLowerCase().includes(q));
    if (health === 'no-cover') albums = albums.filter((a) => !a.hasExplicitCover);
    this.adminCatalogList.innerHTML = albums.map((a) => `
      <div class="data-row">
        <div class="data-row-main">
          <div class="data-title">${escapeHtml(a.title)}</div>
          <div class="data-sub">${escapeHtml(a.artistName)} · ${a.trackCount || 0} Mezmurs ${a.year ? `· ${escapeHtml(a.year)}` : ''}</div>
        </div>
        <div class="data-row-actions">
          <button type="button" class="btn-pill" data-cat-action="edit" data-cat-kind="album" data-cat-id="${escapeHtml(a.id)}" style="font-size:0.74rem; padding:0.28rem 0.62rem;">Edit</button>
          <button type="button" class="btn-pill btn-danger-pill" data-cat-action="delete" data-cat-kind="album" data-cat-id="${escapeHtml(a.id)}" style="font-size:0.74rem; padding:0.28rem 0.62rem;">Delete</button>
        </div>
      </div>
    `).join('') || '<div class="data-sub">No Collections matched.</div>';
  }

  _getMergedArtists() {
    const map = new Map();
    for (const a of (this.catalogIndex?.artists || [])) {
      map.set(a.id, a);
    }
    for (const a of (this.artists || [])) {
      if (!a?.id || map.has(a.id)) continue;
      map.set(a.id, {
        id: a.id,
        name: a.name || a.nameEn || 'Unknown Zemari',
        nameEn: a.nameEn || a.name || '',
        bio: a.bio || '',
        cover: a.cover || DEFAULT_COVER,
        hasExplicitCover: Boolean(a.cover && a.cover !== DEFAULT_COVER),
        prefixes: normalizeTags(a.prefixes),
        trackCount: 0,
        albumCount: 0,
        albums: []
      });
    }
    return Array.from(map.values()).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  }

  _getMergedAlbums() {
    const map = new Map();
    for (const a of (this.catalogIndex?.albums || [])) {
      map.set(a.id, a);
    }
    for (const a of (this.albums || [])) {
      if (!a?.id || map.has(a.id)) continue;
      map.set(a.id, {
        id: a.id,
        title: a.title || 'Single',
        artistId: a.artistId || '',
        artistName: a.artistName || 'Unknown Zemari',
        year: a.year || '',
        genre: a.genre || '',
        cover: a.cover || DEFAULT_COVER,
        hasExplicitCover: Boolean(a.cover && a.cover !== DEFAULT_COVER),
        isSingle: Boolean(a.isSingle),
        trackCount: 0
      });
    }
    return Array.from(map.values()).sort((a, b) => (a.title || '').localeCompare(b.title || ''));
  }

  async handleCatalogAction(action, kind, id) {
    if (kind === 'track') {
      const track = this.catalogIndex?.tracks.find((t) => t.id === id);
      if (!track) return;
      if (action === 'video') {
        this.switchView('video');
        this.videoStudio.selectTrackById(track.id, { autoSuggestClip: true });
        return;
      }
      if (action === 'edit') {
        this.openTrackModal(track);
        return;
      }
      if (action === 'delete') {
        const ok = await AppDialog.confirm({
          title: 'Delete Mezmur?',
          message: `Permanently delete "${track.title}" from Firestore and Cloudflare R2?`,
          confirmText: 'Delete Mezmur',
          danger: true
        });
        if (!ok) return;
        await FirebaseService.deletePublicTrack(track);
        this.showToast(`Deleted "${track.title}"`);
        await this.refreshCatalog();
      }
      return;
    }

    if (kind === 'artist') {
      const artist = this._getMergedArtists().find((a) => a.id === id);
      if (!artist) return;
      if (action === 'edit') {
        this.openEntityModal('artist', artist);
      } else if (action === 'delete') {
        const ok = await AppDialog.confirm({
          title: 'Delete Zemari & Cascade Catalog?',
          message: `Permanently delete "${artist.name}", ${artist.trackCount || 0} Mezmurs, and all R2 audio/covers?`,
          confirmText: 'Delete All',
          danger: true
        });
        if (!ok) return;
        await FirebaseService.deleteArtistCatalog(artist);
        this.showToast(`Deleted Zemari "${artist.name}"`);
        await this.refreshCatalog();
      }
      return;
    }

    if (kind === 'album') {
      const album = this._getMergedAlbums().find((a) => a.id === id);
      if (!album) return;
      if (action === 'edit') {
        this.openEntityModal('album', album);
      } else if (action === 'delete') {
        const ok = await AppDialog.confirm({
          title: 'Delete Collection & Mezmurs?',
          message: `Permanently delete "${album.title}" (${album.trackCount || 0} Mezmurs)?`,
          confirmText: 'Delete Collection',
          danger: true
        });
        if (!ok) return;
        await FirebaseService.deleteAlbumCatalog(album);
        this.showToast(`Deleted Collection "${album.title}"`);
        await this.refreshCatalog();
      }
    }
  }

  _populateTrackArtistAndAlbumPickers(selectedArtistId = '', selectedAlbumTitle = '') {
    const artists = this._getMergedArtists();
    if (this.trkArtistSelect) {
      this.trkArtistSelect.innerHTML =
        artists.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)}${a.nameEn && a.nameEn !== a.name ? ` (${escapeHtml(a.nameEn)})` : ''}</option>`).join('') +
        '<option value="__new__">+ Add New Zemari / Choir...</option>';
      if (selectedArtistId && artists.some((a) => a.id === selectedArtistId)) {
        this.trkArtistSelect.value = selectedArtistId;
      } else if (artists.length > 0 && !this.editingTrack?.artist) {
        this.trkArtistSelect.value = artists[0].id;
      } else {
        this.trkArtistSelect.value = '__new__';
      }
    }
    this._onTrackArtistSelectChange(selectedAlbumTitle);
  }

  _onTrackArtistSelectChange(preferredAlbumTitle = null) {
    const val = this.trkArtistSelect?.value || '__new__';
    const isNew = val === '__new__';
    if (this.trkNewArtistFields) this.trkNewArtistFields.style.display = isNew ? 'grid' : 'none';
    const selectedArtist = !isNew ? this._getMergedArtists().find((a) => a.id === val) : null;
    if (selectedArtist) {
      if (this.trkArtist) this.trkArtist.value = selectedArtist.name || '';
      if (this.trkArtistEn) this.trkArtistEn.value = selectedArtist.nameEn || selectedArtist.name || '';
    }

    if (this.trkAlbumSelect) {
      const albums = selectedArtist
        ? this._getMergedAlbums().filter((alb) => alb.artistId === selectedArtist.id && !alb.isSingle)
        : [];
      this.trkAlbumSelect.innerHTML =
        '<option value="Single">Single (Standalone Mezmur)</option>' +
        albums.map((alb) => `<option value="${escapeHtml(alb.title)}">${escapeHtml(alb.title)}${alb.year ? ` (${escapeHtml(alb.year)})` : ''}</option>`).join('') +
        '<option value="__new__">+ Create New Collection...</option>';

      const targetAlb = preferredAlbumTitle !== null ? preferredAlbumTitle : (this.trkAlbum?.value || 'Single');
      if (!targetAlb || targetAlb.toLowerCase() === 'single') {
        this.trkAlbumSelect.value = 'Single';
      } else if (albums.some((a) => a.title === targetAlb)) {
        this.trkAlbumSelect.value = targetAlb;
      } else {
        this.trkAlbumSelect.value = '__new__';
        if (this.trkAlbum) this.trkAlbum.value = targetAlb;
      }
      this._onTrackAlbumSelectChange();
    }
    CustomDropdown.syncAll();
  }

  _onTrackAlbumSelectChange() {
    const val = this.trkAlbumSelect?.value || 'Single';
    const isNew = val === '__new__';
    if (this.trkNewAlbumField) this.trkNewAlbumField.style.display = isNew ? 'flex' : 'none';
    if (!isNew && this.trkAlbum) {
      this.trkAlbum.value = val;
    }
    CustomDropdown.syncAll();
  }

  _loadCustomFeasts() {
    try {
      const raw = localStorage.getItem('elm_custom_feasts_v1');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((v) => typeof v === 'string' && v.trim()) : [];
    } catch {
      return [];
    }
  }

  _saveCustomFeasts() {
    try {
      localStorage.setItem('elm_custom_feasts_v1', JSON.stringify(this._customFeasts || []));
    } catch {}
  }

  _getAllFeastOptions() {
    const seen = new Map();
    const add = (val) => {
      const clean = String(val || '').trim();
      if (!clean) return;
      const key = clean.toLowerCase();
      if (!seen.has(key)) seen.set(key, clean);
    };
    FEAST_DEDICATIONS.forEach(add);
    (this._customFeasts || []).forEach(add);
    (this.tracks || []).forEach((t) => {
      String(t.feastOrDedication || '')
        .split(',')
        .forEach(add);
    });
    this._selectedFeasts.forEach(add);
    return Array.from(seen.values());
  }

  _addCustomFeast(rawName) {
    const clean = String(rawName || '').trim().replace(/,/g, ' ');
    if (!clean) return;
    const all = this._getAllFeastOptions();
    const existing = all.find((f) => f.toLowerCase() === clean.toLowerCase());
    if (existing) {
      this._selectedFeasts.add(existing);
    } else {
      this._customFeasts = [...(this._customFeasts || []), clean];
      this._saveCustomFeasts();
      this._selectedFeasts.add(clean);
    }
    if (this.trkFeastSearch) this.trkFeastSearch.value = '';
    this._renderFeastMultiSelect();
  }

  _renderFeastMultiSelect() {
    const selectedArr = Array.from(this._selectedFeasts);
    if (this.trkFeast) this.trkFeast.value = selectedArr.join(', ');
    if (this.trkFeastSummary) {
      this.trkFeastSummary.textContent = selectedArr.length === 0
        ? '— Select Feasts / Dedications —'
        : (selectedArr.length === 1 ? selectedArr[0] : `${selectedArr.length} selected: ${selectedArr.join(', ')}`);
    }
    if (this.trkFeastSelectedChips) {
      this.trkFeastSelectedChips.innerHTML = selectedArr.map((f) => (
        `<span class="btn-pill video-studio-chip active">${escapeHtml(f)}<button type="button" class="multi-select-chip-remove" data-remove-feast="${escapeHtml(f)}" aria-label="Remove ${escapeHtml(f)}">×</button></span>`
      )).join('');
    }
    if (this.trkFeastOptionsList) {
      const query = (this.trkFeastSearch?.value || '').trim().toLowerCase();
      const options = this._getAllFeastOptions().filter((opt) => !query || opt.toLowerCase().includes(query));
      if (!options.length) {
        this.trkFeastOptionsList.innerHTML = `<div class="data-sub" style="padding:0.4rem 0.5rem;">No match. Click "+ Add" to create "${escapeHtml(this.trkFeastSearch?.value?.trim() || '')}".</div>`;
      } else {
        this.trkFeastOptionsList.innerHTML = options.map((opt) => {
          const checked = this._selectedFeasts.has(opt) ? 'checked' : '';
          return `
            <label class="multi-select-option">
              <input type="checkbox" data-feast-val="${escapeHtml(opt)}" ${checked}>
              <span>${escapeHtml(opt)}</span>
            </label>
          `;
        }).join('');
      }
    }
  }

  openTrackModal(track = null) {
    this.editingTrack = track;
    this._stagedTrackAudioFile = null;
    this._stagedTrackCoverFile = null;
    this._selectedFeasts = new Set();
    this._customFeasts = this._loadCustomFeasts();
    if (this.adminTrackModalTitle) {
      this.adminTrackModalTitle.textContent = track ? `Edit Mezmur: ${track.title}` : 'Publish New Mezmur';
    }
    if (this.trkTitle) this.trkTitle.value = track?.title || '';
    if (this.trkTitleEn) this.trkTitleEn.value = track?.titleEn || '';
    if (this.trkArtist) this.trkArtist.value = track?.artist || '';
    if (this.trkArtistEn) this.trkArtistEn.value = track?.artistEn || '';
    if (this.trkAlbum) this.trkAlbum.value = track?.album || 'Single';

    const resolvedArtistId = track?.artistId || (track?.artist ? makeArtistId(track.artist, track.artistEn || '') : '');
    this._populateTrackArtistAndAlbumPickers(resolvedArtistId, track?.album || 'Single');

    if (this.trkGenre) this.trkGenre.value = track?.hymnCategory || track?.genre || '';
    if (this.trkSeason) this.trkSeason.value = track?.liturgicalSeason || '';
    if (this.trkZema) this.trkZema.value = track?.zemaMode || '';
    if (this.trkVocalStyle) this.trkVocalStyle.value = track?.vocalStyle || '';
    if (this.trkLanguage) this.trkLanguage.value = track?.language || '';
    if (this.trkMood) this.trkMood.value = track?.devotionalMood || '';
    if (this.trkEra) this.trkEra.value = track?.era || '';
    if (this.trkTrackNumber) this.trkTrackNumber.value = track?.trackNumber ? String(track.trackNumber) : '';
    if (this.trkYear) this.trkYear.value = track?.year || '';
    const initialFeasts = String(track?.feastOrDedication || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    this._selectedFeasts = new Set(initialFeasts);
    if (this.trkFeastDropdown) this.trkFeastDropdown.style.display = 'none';
    this.trkFeastTrigger?.setAttribute('aria-expanded', 'false');
    if (this.trkFeastSearch) this.trkFeastSearch.value = '';
    this._renderFeastMultiSelect();
    if (this.trkComposer) this.trkComposer.value = track?.composer || '';
    if (this.trkScripture) this.trkScripture.value = track?.scriptureReference || '';
    if (this.trkDebir) this.trkDebir.value = track?.churchDebir || '';
    if (this.trkDuration) this.trkDuration.value = track?.duration ? String(Math.round(Number(track.duration))) : '';
    if (this.trkTags) this.trkTags.value = Array.isArray(track?.tags) ? track.tags.join(', ') : '';
    if (this.trkExternalUrl) this.trkExternalUrl.value = track?.externalUrl || '';
    if (this.trkAudioUrl) this.trkAudioUrl.value = track?.audioUrl || track?.audio || '';
    if (this.trkCoverUrl) this.trkCoverUrl.value = track?.cover || '';
    if (this.trkDiscCenterUrl) this.trkDiscCenterUrl.value = track?.discCenter || '';
    if (this.trkLrc) this.trkLrc.value = track?.lrc || track?.lyrics || '';
    if (this.trkLrcEn) this.trkLrcEn.value = track?.lrcEn || '';
    if (this.trkModalStatus) this.trkModalStatus.style.display = 'none';
    CustomDropdown.syncAll();
    this.adminTrackModal?.classList.add('open');
  }

  async _handleTrackAudioUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    this._stagedTrackAudioFile = file;
    this._setTrackModalStatus(`Staged audio "${file.name}" (${formatBytesCompact(file.size)}). Click Save to Catalog to upload in background!`);
    this.showToast(`Staged "${file.name}" for background upload`);
  }

  async _handleTrackCoverUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    this._stagedTrackCoverFile = file;
    this._setTrackModalStatus(`Staged cover "${file.name}" (${formatBytesCompact(file.size)}). Click Save to Catalog to upload in background!`);
    this.showToast(`Staged cover "${file.name}" for background upload`);
  }

  async _handleTrackLrcFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    const text = await file.text();
    if (this.trkLrc) this.trkLrc.value = text;
  }

  async _handleTrackLrcEnFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    const text = await file.text();
    if (this.trkLrcEn) this.trkLrcEn.value = text;
  }

  _setTrackModalStatus(msg) {
    if (!this.trkModalStatus) return;
    this.trkModalStatus.style.display = msg ? 'block' : 'none';
    this.trkModalStatus.textContent = msg;
  }

  async saveTrackModal() {
    const title = this.trkTitle?.value.trim() || '';
    const artistChoice = this.trkArtistSelect?.value || '__new__';
    const pickedArtist = artistChoice !== '__new__'
      ? this._getMergedArtists().find((a) => a.id === artistChoice)
      : null;

    const artist = pickedArtist ? pickedArtist.name : (this.trkArtist?.value.trim() || '');
    const artistEn = pickedArtist ? (pickedArtist.nameEn || artist) : (this.trkArtistEn?.value.trim() || artist);
    if (!title || !artist) {
      this._setTrackModalStatus('Title and Zemari are required.');
      return;
    }

    const albumChoice = this.trkAlbumSelect?.value || 'Single';
    const album = (albumChoice === '__new__' ? (this.trkAlbum?.value.trim() || 'Single') : albumChoice) || 'Single';
    const artistId = pickedArtist?.id || makeArtistId(artist, artistEn);
    const albumId = makeAlbumId(artistId, album);
    const lrcText = this.trkLrc?.value || '';
    const parsedDur = Number(this.trkDuration?.value || 0) || LyricsParser.estimateDurationFromLrc(lrcText) || 180;
    const coverVal = this.trkCoverUrl?.value.trim() || DEFAULT_COVER;
    const discVal = this.trkDiscCenterUrl?.value.trim() || coverVal;

    const payload = {
      title,
      titleEn: this.trkTitleEn?.value.trim() || title,
      artist,
      artistEn,
      artistId,
      album,
      albumId,
      genre: this.trkGenre?.value.trim() || '',
      hymnCategory: this.trkGenre?.value.trim() || '',
      liturgicalSeason: this.trkSeason?.value.trim() || '',
      zemaMode: this.trkZema?.value.trim() || '',
      vocalStyle: this.trkVocalStyle?.value.trim() || '',
      language: this.trkLanguage?.value.trim() || '',
      devotionalMood: this.trkMood?.value.trim() || '',
      era: this.trkEra?.value.trim() || '',
      trackNumber: this.trkTrackNumber?.value ? Number(this.trkTrackNumber.value) : null,
      year: this.trkYear?.value.trim() || '',
      feastOrDedication: this.trkFeast?.value.trim() || '',
      composer: this.trkComposer?.value.trim() || '',
      scriptureReference: this.trkScripture?.value.trim() || '',
      churchDebir: this.trkDebir?.value.trim() || '',
      externalUrl: this.trkExternalUrl?.value.trim() || '',
      tags: normalizeTags(this.trkTags?.value || ''),
      duration: parsedDur,
      audioUrl: this.trkAudioUrl?.value.trim() || '',
      cover: coverVal,
      discCenter: discVal,
      lrc: lrcText,
      lrcEn: this.trkLrcEn?.value.trim() || ''
    };
    if (pickedArtist?.prefixes?.length) {
      payload.artistPrefixes = pickedArtist.prefixes;
    }

    const stagedAudio = this._stagedTrackAudioFile;
    const stagedCover = this._stagedTrackCoverFile;
    const targetTrackId = this.editingTrack?.id || null;

    // Non-blocking background queue when uploading audio or cover files!
    if (stagedAudio || stagedCover) {
      this._stagedTrackAudioFile = null;
      this._stagedTrackCoverFile = null;
      this._closeModal('adminTrackModal');
      this._enqueueTrackPublishJob({
        targetTrackId,
        payload,
        audioFile: stagedAudio,
        coverFile: stagedCover
      });
      this.showToast(`Queued "${title}" for background upload & save!`);
      return;
    }

    if (this.btnSaveAdminTrack) this.btnSaveAdminTrack.disabled = true;
    try {
      if (targetTrackId) {
        await FirebaseService.updatePublicTrackMetadata(targetTrackId, payload);
        this.showToast(`Updated "${title}"`);
      } else {
        await FirebaseService.publishTrack(payload);
        this.showToast(`Published "${title}"`);
      }
      this._closeModal('adminTrackModal');
      await this.refreshCatalog();
    } catch (err) {
      this._setTrackModalStatus(`Save error: ${err.message}`);
    } finally {
      if (this.btnSaveAdminTrack) this.btnSaveAdminTrack.disabled = false;
    }
  }

  _openJobQueueDb() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open('elm_admin_job_queue_db', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('upload_jobs')) {
          db.createObjectStore('upload_jobs', { keyPath: 'jobId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Failed to open job queue DB'));
    });
  }

  async _saveUploadJobToIdb(record) {
    try {
      const db = await this._openJobQueueDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction('upload_jobs', 'readwrite');
        tx.objectStore('upload_jobs').put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // Non-fatal in private browsing / restricted storage
    }
  }

  async _removeUploadJobFromIdb(jobId) {
    try {
      const db = await this._openJobQueueDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction('upload_jobs', 'readwrite');
        tx.objectStore('upload_jobs').delete(jobId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {}
  }

  async _listUploadJobsFromIdb() {
    try {
      const db = await this._openJobQueueDb();
      const rows = await new Promise((resolve, reject) => {
        const tx = db.transaction('upload_jobs', 'readonly');
        const req = tx.objectStore('upload_jobs').getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return rows;
    } catch {
      return [];
    }
  }

  _persistJobsSummary() {
    try {
      const list = Array.from(this.jobsMap.values())
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        .slice(0, 40)
        .map((j) => ({
          id: j.id,
          category: j.category,
          title: j.title,
          status: j.status,
          progress: j.progress,
          detail: j.detail,
          steps: Array.isArray(j.steps) ? j.steps : [],
          actionLabel: j.actionLabel || '',
          actionUrl: j.actionUrl && !String(j.actionUrl).startsWith('blob:') ? j.actionUrl : '',
          actionDownload: j.actionDownload || '',
          updatedAt: j.updatedAt || Date.now()
        }));
      localStorage.setItem('elm_admin_jobs_v1', JSON.stringify(list));
    } catch {}
  }

  async _restoreJobsAndResume() {
    let restored = [];
    try {
      const raw = localStorage.getItem('elm_admin_jobs_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) restored = parsed;
      }
    } catch {}

    const idbUploads = await this._listUploadJobsFromIdb();
    const idbMap = new Map(idbUploads.map((r) => [r.jobId, r]));
    const failedJobIds = new Set();
    let hasActiveCloudVideo = false;

    for (const j of restored) {
      if (!j?.id) continue;
      if (j.category === 'Cloud Video' && (j.status === 'running' || j.status === 'queued')) {
        hasActiveCloudVideo = true;
      } else if (j.status === 'running' && j.category !== 'Mezmur Upload') {
        j.status = 'failed';
        j.detail = 'Interrupted by page refresh.';
        if (Array.isArray(j.steps)) {
          j.steps = j.steps.map((s) => (s.status === 'running' ? { ...s, status: 'failed', note: 'Interrupted' } : s));
        }
      } else if (j.status === 'running' && j.category === 'Mezmur Upload' && !idbMap.has(j.id)) {
        j.status = 'failed';
        j.detail = 'Upload payload unavailable after refresh.';
        if (Array.isArray(j.steps)) {
          j.steps = j.steps.map((s) => (s.status === 'running' ? { ...s, status: 'failed', note: 'Missing payload' } : s));
        }
      }
      if (j.status === 'failed') {
        failedJobIds.add(j.id);
        if (j.category === 'Mezmur Upload' && idbMap.has(j.id)) {
          j.canRetry = true;
        }
      }
      this.jobsMap.set(j.id, j);
    }

    this.renderJobs();

    const toResume = idbUploads.filter((rec) => !failedJobIds.has(rec.jobId) && rec.status !== 'failed');
    if (toResume.length > 0) {
      this.showToast(`Resuming ${toResume.length} pending catalog upload job(s)...`);
      for (const rec of toResume) {
        this._enqueueTrackPublishJob({
          targetTrackId: rec.targetTrackId || null,
          payload: rec.payload || {},
          audioFile: rec.audioFile || null,
          coverFile: rec.coverFile || null,
          existingJobId: rec.jobId
        });
      }
    }

    if (hasActiveCloudVideo && this.videoStudio?.loadCloudRenderJobs) {
      this.videoStudio.loadCloudRenderJobs({ silent: true });
    }
  }

  async retryJob(jobId) {
    const job = this.jobsMap.get(jobId);
    if (!job) return;
    if (job.category === 'Catalog Audit') {
      this.auditCatalogAudioAndR2();
      return;
    }
    if (job.category === 'Mezmur Upload') {
      const uploads = await this._listUploadJobsFromIdb();
      const rec = uploads.find((u) => u.jobId === jobId);
      if (!rec) {
        this.showToast('Original upload payload is no longer available to retry.');
        return;
      }
      this._enqueueTrackPublishJob({
        targetTrackId: rec.targetTrackId || null,
        payload: rec.payload || {},
        audioFile: rec.audioFile || null,
        coverFile: rec.coverFile || null,
        existingJobId: rec.jobId
      });
    }
  }

  _enqueueTrackPublishJob({ targetTrackId, payload, audioFile, coverFile, existingJobId = null }) {
    const jobId = existingJobId || `upload_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const title = payload.title || 'Mezmur';
    const jobTitle = `${targetTrackId ? 'Update' : 'Publish'} · ${title}`;
    const hasUploadedCover = Boolean(payload.cover && /^https?:\/\//i.test(payload.cover));
    const hasUploadedAudio = Boolean(payload.audioUrl && /^https?:\/\//i.test(payload.audioUrl));

    const steps = [
      { label: 'Cover Art', status: hasUploadedCover ? 'done' : (coverFile ? 'pending' : 'skipped'), note: hasUploadedCover ? 'Uploaded' : (coverFile ? '' : 'No new cover') },
      { label: 'Compress Audio', status: hasUploadedAudio ? 'done' : (audioFile ? 'pending' : 'skipped'), note: hasUploadedAudio ? 'Done' : (audioFile ? '' : 'No new audio') },
      { label: 'Upload Audio R2', status: hasUploadedAudio ? 'done' : (audioFile ? 'pending' : 'skipped'), note: hasUploadedAudio ? 'Uploaded' : (audioFile ? '' : 'Kept existing') },
      { label: 'Save to Firestore', status: 'pending', note: '' }
    ];
    const snapshotSteps = () => steps.map((s) => ({ ...s }));

    const run = async () => {
      await this._saveUploadJobToIdb({
        jobId,
        targetTrackId: targetTrackId || null,
        payload,
        audioFile: audioFile || null,
        coverFile: coverFile || null,
        status: 'running',
        createdAt: Date.now()
      });

      this.upsertJob({
        id: jobId,
        category: 'Mezmur Upload',
        title: jobTitle,
        status: 'running',
        progress: hasUploadedAudio ? 90 : 5,
        detail: hasUploadedAudio ? 'Resuming Firestore save...' : 'Preparing media files...',
        canRetry: false,
        steps: snapshotSteps()
      });

      try {
        if (coverFile && !hasUploadedCover) {
          steps[0].status = 'running';
          steps[0].note = coverFile.name || 'Optimizing';
          this.upsertJob({
            id: jobId,
            category: 'Mezmur Upload',
            title: jobTitle,
            status: 'running',
            progress: 12,
            detail: `Optimizing & uploading cover "${coverFile.name}"...`,
            steps: snapshotSteps()
          });
          const compCover = await compressCoverImage(coverFile, { fileName: coverFile.name, maxSize: 800, quality: 0.86 });
          const cRes = await FirebaseService.uploadMediaToR2(compCover.blob, {
            kind: 'cover',
            fileName: compCover.fileName,
            scope: 'live'
          });
          const coverUrl = typeof cRes === 'string' ? cRes : (cRes?.url || '');
          if (coverUrl) {
            payload.cover = coverUrl;
            payload.discCenter = coverUrl;
          }
          steps[0].status = 'done';
          steps[0].note = formatBytesCompact(compCover.compressedBytes || compCover.blob?.size || 0);
          await this._saveUploadJobToIdb({
            jobId,
            targetTrackId: targetTrackId || null,
            payload,
            audioFile: audioFile || null,
            coverFile: null,
            status: 'running',
            createdAt: Date.now()
          });
        }

        if (audioFile && !hasUploadedAudio) {
          steps[1].status = 'running';
          steps[1].note = formatBytesCompact(audioFile.size || 0);
          this.upsertJob({
            id: jobId,
            category: 'Mezmur Upload',
            title: jobTitle,
            status: 'running',
            progress: 24,
            detail: `Compressing "${audioFile.name}"...`,
            steps: snapshotSteps()
          });
          const compAudio = await compressAudioForUpload(audioFile, { fileName: audioFile.name });
          if (compAudio.durationSec) {
            payload.duration = Math.round(compAudio.durationSec);
          }
          if (compAudio.compressed) {
            steps[1].status = 'done';
            steps[1].note = `${formatBytesCompact(compAudio.originalBytes)} → ${formatBytesCompact(compAudio.compressedBytes)}`;
          } else {
            steps[1].status = 'skipped';
            steps[1].note = 'Already compact';
          }

          steps[2].status = 'running';
          steps[2].note = '0%';
          this.upsertJob({
            id: jobId,
            category: 'Mezmur Upload',
            title: jobTitle,
            status: 'running',
            progress: 35,
            detail: 'Uploading audio to R2: 0%',
            steps: snapshotSteps()
          });

          const aRes = await FirebaseService.uploadMediaToR2(compAudio.blob, {
            kind: 'audio',
            fileName: compAudio.fileName,
            scope: 'live',
            onProgress: (p) => {
              const pct = Math.round(Number(p) || 0);
              const overall = Math.min(92, 35 + Math.round(pct * 0.55));
              steps[2].note = `${pct}%`;
              this.upsertJob({
                id: jobId,
                category: 'Mezmur Upload',
                title: jobTitle,
                status: 'running',
                progress: overall,
                detail: `Uploading audio to R2: ${pct}%`,
                steps: snapshotSteps()
              });
            }
          });
          const audioUrl = typeof aRes === 'string' ? aRes : (aRes?.url || '');
          if (!audioUrl) throw new Error('Audio upload did not return an R2 URL');
          payload.audioUrl = audioUrl;
          steps[2].status = 'done';
          steps[2].note = formatBytesCompact(compAudio.compressedBytes || compAudio.blob?.size || 0);
          await this._saveUploadJobToIdb({
            jobId,
            targetTrackId: targetTrackId || null,
            payload,
            audioFile: null,
            coverFile: coverFile && !payload.cover ? coverFile : null,
            status: 'running',
            createdAt: Date.now()
          });
        }

        steps[3].status = 'running';
        steps[3].note = 'Syncing';
        this.upsertJob({
          id: jobId,
          category: 'Mezmur Upload',
          title: jobTitle,
          status: 'running',
          progress: 95,
          detail: 'Saving metadata to Firestore catalog...',
          steps: snapshotSteps()
        });

        if (targetTrackId) {
          await FirebaseService.updatePublicTrackMetadata(targetTrackId, payload);
        } else {
          await FirebaseService.publishTrack(payload);
        }

        steps[3].status = 'done';
        steps[3].note = 'Saved';
        await this._removeUploadJobFromIdb(jobId);
        await Promise.allSettled([this.refreshCatalog(), this.refreshR2Stats()]);
        this.upsertJob({
          id: jobId,
          category: 'Mezmur Upload',
          title: jobTitle,
          status: 'completed',
          progress: 100,
          detail: 'Uploaded to R2 & saved to Catalog!',
          steps: snapshotSteps()
        });
        this.showToast(`Finished uploading & saving "${title}"!`);
      } catch (err) {
        console.error('[Mezmur Upload] Job failed:', err, { targetTrackId, payload });
        for (const s of steps) {
          if (s.status === 'running') {
            s.status = 'failed';
            s.note = 'Error';
          }
        }
        await this._saveUploadJobToIdb({
          jobId,
          targetTrackId: targetTrackId || null,
          payload,
          audioFile: audioFile && !payload.audioUrl ? audioFile : null,
          coverFile: coverFile && !payload.cover ? coverFile : null,
          status: 'failed',
          createdAt: Date.now()
        });
        this.upsertJob({
          id: jobId,
          category: 'Mezmur Upload',
          title: jobTitle,
          status: 'failed',
          progress: 0,
          detail: err.message || 'Upload job failed',
          canRetry: true,
          steps: snapshotSteps()
        });
        this.showToast(`Upload failed for "${title}": ${err.message}`);
      }
    };

    run();
  }

  upsertJob(job) {
    if (!job?.id) return;
    const prev = this.jobsMap.get(job.id) || {};
    this.jobsMap.set(job.id, {
      ...prev,
      ...job,
      updatedAt: Date.now()
    });
    this._persistJobsSummary();
    this.renderJobs();
  }

  renderJobs() {
    const allJobs = Array.from(this.jobsMap.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const activeCount = allJobs.filter((j) => j.status === 'running' || j.status === 'queued').length;
    if (this.navJobsBadge) {
      this.navJobsBadge.textContent = String(activeCount);
      this.navJobsBadge.style.display = activeCount > 0 ? 'inline-block' : 'none';
    }
    if (!this.adminJobsList) return;
    const filter = this.jobsFilterStatus?.value || 'all';
    const filtered = allJobs.filter((j) => {
      if (filter === 'all') return true;
      if (filter === 'running') return j.status === 'running' || j.status === 'queued';
      return j.status === filter;
    });
    if (!filtered.length) {
      this.adminJobsList.innerHTML = '<div class="data-sub">No matching jobs in queue.</div>';
      return;
    }
    const stepIcon = { done: '✓', running: '●', skipped: '–', failed: '✕', pending: '○' };
    this.adminJobsList.innerHTML = filtered.map((j) => {
      const pct = Math.max(0, Math.min(100, Math.round(Number(j.progress || 0))));
      const pillCls = j.status === 'completed' ? 'ok' : (j.status === 'failed' ? 'error' : 'warn');
      const stepsHtml = Array.isArray(j.steps) && j.steps.length
        ? `<div class="job-steps-row">${j.steps.map((s) => {
            const st = ['done', 'running', 'skipped', 'failed', 'pending'].includes(s.status) ? s.status : 'pending';
            const note = s.note ? ` <span style="opacity:.8;">(${escapeHtml(String(s.note))})</span>` : '';
            return `<span class="job-step-chip is-${st}">${stepIcon[st] || '○'} ${escapeHtml(s.label || '')}${note}</span>`;
          }).join('')}</div>`
        : '';
      return `
        <div class="data-row" style="flex-direction:column; align-items:stretch;">
          <div style="display:flex; justify-content:space-between; gap:0.75rem; flex-wrap:wrap; align-items:center;">
            <div class="data-row-main">
              <div class="data-title">${escapeHtml(j.title)} <span class="status-pill ${pillCls}" style="margin-left:0.35rem;">${escapeHtml(j.category || j.status)}</span></div>
              <div class="data-sub">${escapeHtml(j.detail || '')}</div>
              ${stepsHtml}
            </div>
            <div class="data-row-actions">
              <span class="status-pill ${pillCls}">${escapeHtml(j.status)}${j.status === 'running' ? ` ${pct}%` : ''}</span>
              ${j.status === 'failed' && j.canRetry ? `<button type="button" class="btn-pill" data-job-retry="${escapeHtml(j.id)}" style="font-size:0.74rem; padding:0.25rem 0.65rem; border-color:var(--border-gold); color:var(--color-gold-soft);">Retry</button>` : ''}
              ${j.status === 'running' && j.onCancel ? `<button type="button" class="btn-pill btn-danger-pill" data-job-cancel="${escapeHtml(j.id)}" style="font-size:0.74rem; padding:0.25rem 0.6rem;">Cancel</button>` : ''}
              ${j.actionUrl ? `<a href="${escapeHtml(j.actionUrl)}" ${j.actionDownload ? `download="${escapeHtml(j.actionDownload)}"` : 'target="_blank" rel="noopener"'} class="btn-primary" style="font-size:0.74rem; padding:0.25rem 0.65rem; text-decoration:none;">${escapeHtml(j.actionLabel || 'Open')}</a>` : ''}
            </div>
          </div>
          ${(j.status === 'running' || j.status === 'queued') ? `<div class="progress-track" style="margin-top:0.45rem;"><div class="progress-fill" style="width:${pct}%;"></div></div>` : ''}
        </div>
      `;
    }).join('');
  }

  clearFinishedJobs() {
    for (const [id, job] of this.jobsMap.entries()) {
      if (job.status !== 'running' && job.status !== 'queued') {
        this.jobsMap.delete(id);
        this._removeUploadJobFromIdb(id);
      }
    }
    this._persistJobsSummary();
    this.renderJobs();
  }

  async auditCatalogAudioAndR2() {
    const tracks = this.catalogIndex?.tracks || this.tracks || [];
    if (!tracks.length) {
      this.showToast('No catalog tracks to audit.');
      return;
    }
    const jobId = 'catalog_audio_audit';
    if (this.btnAuditCatalogAudio) this.btnAuditCatalogAudio.disabled = true;
    const auditSteps = [
      { label: 'Scan R2 Bucket', status: 'running', note: 'Listing objects' },
      { label: 'Probe Track Streams', status: 'pending', note: `0/${tracks.length}` }
    ];
    const snapAuditSteps = () => auditSteps.map((s) => ({ ...s }));
    this.upsertJob({
      id: jobId,
      category: 'Catalog Audit',
      title: `Test Audio & R2 (${tracks.length} Mezmurs)`,
      status: 'running',
      progress: 5,
      detail: 'Scanning ethio-lyrics-media R2 bucket...',
      steps: snapAuditSteps()
    });

    try {
      if (!this.r2Data) {
        this.r2Data = await FirebaseService.listR2Media();
      }
      auditSteps[0].status = 'done';
      auditSteps[0].note = `${(this.r2Data?.objects || []).length} objects`;
      auditSteps[1].status = 'running';
      const r2Urls = new Set();
      const r2Keys = new Set();
      (this.r2Data?.objects || []).forEach((o) => {
        if (o.url) {
          r2Urls.add(o.url);
          try { r2Urls.add(decodeURI(o.url)); } catch {}
        }
        if (o.key) {
          r2Keys.add(o.key);
          try { r2Keys.add(decodeURIComponent(o.key)); } catch {}
        }
      });

      const extractKey = (val) => {
        const s = String(val || '').trim();
        if (!s) return '';
        if (/^(tracks|covers|pending)\//i.test(s)) return s;
        try { return new URL(s).pathname.replace(/^\/+/, ''); } catch { return ''; }
      };

      const checkStreamReachable = async (url) => {
        try {
          const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(4500) });
          if (res.ok || res.status === 206) return true;
          if (res.status === 405) {
            const gRes = await fetch(url, { headers: { Range: 'bytes=0-1' }, signal: AbortSignal.timeout(4500) });
            return gRes.ok || gRes.status === 206;
          }
          return false;
        } catch {
          try {
            await fetch(url, { mode: 'no-cors', signal: AbortSignal.timeout(4000) });
            return true;
          } catch {
            return false;
          }
        }
      };

      let done = 0;
      let r2Ok = 0;
      let extOk = 0;
      let broken = 0;
      const queue = [...tracks];

      const worker = async () => {
        while (queue.length > 0) {
          const t = queue.shift();
          const url = String(t.audioUrl || t.audio || '').trim();
          let result;
          if (!url) {
            result = { status: 'missing', label: 'No Audio', pillClass: 'error' };
            broken++;
          } else if (FirebaseService.isR2Url(url)) {
            const key = extractKey(url);
            let inBucket = r2Urls.has(url) || r2Keys.has(key);
            if (!inBucket) {
              try { inBucket = r2Urls.has(decodeURI(url)) || r2Keys.has(decodeURIComponent(key)); } catch {}
            }
            if (inBucket) {
              result = { status: 'r2_ok', label: 'In R2 Bucket', pillClass: 'ok' };
              r2Ok++;
            } else {
              result = { status: 'r2_missing', label: 'Missing from R2', pillClass: 'error' };
              broken++;
            }
          } else {
            const reachable = await checkStreamReachable(url);
            if (reachable) {
              result = { status: 'external_ok', label: 'Not in R2 (External)', pillClass: 'warn' };
              extOk++;
            } else {
              result = { status: 'broken', label: 'Broken Stream', pillClass: 'error' };
              broken++;
            }
          }
          this.audioAuditByTrackId.set(t.id, result);
          done++;
          if (done % 4 === 0 || done === tracks.length) {
            const isComplete = done === tracks.length;
            auditSteps[1].status = isComplete ? 'done' : 'running';
            auditSteps[1].note = isComplete ? `${r2Ok} R2 · ${extOk} Ext · ${broken} Broken` : `${done}/${tracks.length}`;
            this.upsertJob({
              id: jobId,
              category: 'Catalog Audit',
              title: `Test Audio & R2 (${tracks.length} Mezmurs)`,
              status: isComplete ? 'completed' : 'running',
              progress: Math.round((done / tracks.length) * 100),
              detail: `${done}/${tracks.length} checked · ${r2Ok} in R2 · ${extOk} External · ${broken} Broken/Missing`,
              steps: snapAuditSteps()
            });
          }
        }
      };

      await Promise.all([worker(), worker(), worker(), worker()]);

      if (this.catalogAudioAuditSummary) {
        this.catalogAudioAuditSummary.style.display = 'block';
        this.catalogAudioAuditSummary.innerHTML =
          `<strong>Audio Audit Complete:</strong> ` +
          `<span class="status-pill ok">${r2Ok} in R2</span> ` +
          `<span class="status-pill warn">${extOk} External (Not in R2)</span> ` +
          `<span class="status-pill error">${broken} Broken / Missing</span>`;
      }
      this.renderCatalogList();
      this.showToast(`Audit done: ${r2Ok} in R2, ${extOk} external, ${broken} broken`);
    } catch (err) {
      this.upsertJob({
        id: jobId,
        category: 'Catalog Audit',
        title: 'Test Audio & R2',
        status: 'failed',
        progress: 0,
        detail: err.message
      });
      this.showToast(`Audit error: ${err.message}`);
    } finally {
      if (this.btnAuditCatalogAudio) this.btnAuditCatalogAudio.disabled = false;
    }
  }

  _syncPrefixChips() {
    if (!this.entPrefixChips || !this.entPrefixes) return;
    const active = new Set(normalizeTags(this.entPrefixes.value));
    this.entPrefixChips.querySelectorAll('[data-prefix-chip]').forEach((btn) => {
      btn.classList.toggle('active', active.has(btn.dataset.prefixChip));
    });
  }

  openEntityModal(kind, entity = null) {
    this.editingEntity = { kind, entity };
    const isArtist = kind === 'artist';
    const isNew = !entity;

    if (this.adminEntityModalTitle) {
      if (isArtist) {
        this.adminEntityModalTitle.textContent = isNew ? 'Add New Zemari / Choir' : `Edit Zemari: ${entity.name}`;
      } else {
        this.adminEntityModalTitle.textContent = isNew ? 'Add New Collection' : `Edit Collection: ${entity.title}`;
      }
    }

    if (this.entArtistSelectField) {
      this.entArtistSelectField.style.display = (!isArtist && isNew) ? 'flex' : 'none';
      if (!isArtist && isNew && this.entArtistSelect) {
        const artists = this._getMergedArtists();
        this.entArtistSelect.innerHTML = artists.map((a) => (
          `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)}</option>`
        )).join('');
      }
    }

    if (this.entName) this.entName.value = isNew ? '' : (isArtist ? (entity.name || '') : (entity.title || ''));
    if (this.entNameEnField) this.entNameEnField.style.display = isArtist ? 'flex' : 'none';
    if (this.entNameEn) this.entNameEn.value = isNew ? '' : (isArtist ? (entity.nameEn || '') : '');
    if (this.entPrefixesField) this.entPrefixesField.style.display = isArtist ? 'flex' : 'none';
    if (this.entPrefixes) this.entPrefixes.value = isArtist && !isNew ? (normalizeTags(entity.prefixes).join(', ')) : '';
    this._syncPrefixChips();

    if (this.entBioField) this.entBioField.style.display = isArtist ? 'flex' : 'none';
    if (this.entBio) this.entBio.value = isArtist && !isNew ? (entity.bio || '') : '';
    if (this.entYearField) this.entYearField.style.display = isArtist ? 'none' : 'flex';
    if (this.entYear) this.entYear.value = !isArtist && !isNew ? (entity.year || '') : '';
    if (this.entGenreField) this.entGenreField.style.display = isArtist ? 'none' : 'flex';
    if (this.entGenre) this.entGenre.value = !isArtist && !isNew ? (entity.genre || '') : '';
    if (this.entCoverUrl) this.entCoverUrl.value = isNew ? DEFAULT_COVER : (entity.cover || DEFAULT_COVER);

    CustomDropdown.syncAll();
    this.adminEntityModal?.classList.add('open');
  }

  async _handleEntityCoverUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    try {
      const comp = await compressCoverImage(file, { fileName: file.name, maxSize: 800, quality: 0.86 });
      const res = await FirebaseService.uploadMediaToR2(comp.blob, {
        kind: 'cover',
        fileName: comp.fileName,
        scope: 'live'
      });
      const uploadedUrl = typeof res === 'string' ? res : (res?.url || '');
      if (this.entCoverUrl && uploadedUrl) this.entCoverUrl.value = uploadedUrl;
      this.showToast(uploadedUrl ? 'Photo uploaded to R2' : 'Photo upload returned no URL');
    } catch (err) {
      this.showToast(`Photo upload error: ${err.message}`);
    }
  }

  async saveEntityModal() {
    if (!this.editingEntity) return;
    const { kind, entity } = this.editingEntity;
    const isNew = !entity;
    if (this.btnSaveAdminEntity) this.btnSaveAdminEntity.disabled = true;
    try {
      if (kind === 'artist') {
        const name = this.entName?.value.trim() || '';
        if (!name) {
          this.showToast('Zemari name is required.');
          return;
        }
        const nameEn = this.entNameEn?.value.trim() || name;
        const bio = this.entBio?.value.trim() || '';
        const cover = this.entCoverUrl?.value.trim() || DEFAULT_COVER;
        const prefixes = normalizeTags(this.entPrefixes?.value || '');
        if (isNew) {
          await FirebaseService.saveArtist({ name, nameEn, bio, cover, prefixes }, { preserveExistingCover: false });
          this.showToast(`Created Zemari "${name}"`);
        } else {
          await FirebaseService.updateArtistCatalog(entity, { name, nameEn, bio, cover, prefixes });
          this.showToast(`Updated Zemari "${name}"`);
        }
      } else {
        const title = this.entName?.value.trim() || '';
        if (!title) {
          this.showToast('Collection title is required.');
          return;
        }
        const year = this.entYear?.value.trim() || '';
        const genre = this.entGenre?.value.trim() || '';
        const cover = this.entCoverUrl?.value.trim() || DEFAULT_COVER;
        if (isNew) {
          const pickedArtist = this._getMergedArtists().find((a) => a.id === (this.entArtistSelect?.value || ''));
          if (!pickedArtist) {
            this.showToast('Select a Zemari first.');
            return;
          }
          await FirebaseService.saveAlbum({
            title,
            artistId: pickedArtist.id,
            artistName: pickedArtist.name,
            year,
            genre,
            cover
          });
          this.showToast(`Created Collection "${title}"`);
        } else {
          await FirebaseService.updateAlbumCatalog(entity, { title, year, genre, cover });
          this.showToast(`Updated Collection "${title}"`);
        }
      }
      this._closeModal('adminEntityModal');
      await this.refreshCatalog();
    } catch (err) {
      this.showToast(`Save error: ${err.message}`);
    } finally {
      if (this.btnSaveAdminEntity) this.btnSaveAdminEntity.disabled = false;
    }
  }

  _computeR2Orphans() {
    if (!this.r2Data?.objects || !Array.isArray(this.tracks) || this.tracks.length === 0) {
      this.r2Orphans = [];
      return;
    }
    const referencedUrls = new Set();
    const referencedKeys = new Set();
    const trackIds = new Set();

    const extractR2Key = (val) => {
      const s = String(val || '').trim();
      if (!s) return '';
      if (/^(tracks|covers|pending|renders|render-jobs|render-bg|stems)\//i.test(s)) return s;
      try {
        const u = new URL(s);
        return u.pathname.replace(/^\/+/, '');
      } catch {
        return '';
      }
    };

    const pushRef = (u) => {
      if (!u || typeof u !== 'string') return;
      const trimmed = u.trim();
      if (!trimmed) return;
      referencedUrls.add(trimmed);
      try { referencedUrls.add(decodeURI(trimmed)); } catch {}
      const key = extractR2Key(trimmed);
      if (key) {
        referencedKeys.add(key);
        try { referencedKeys.add(decodeURIComponent(key)); } catch {}
      }
    };

    this.tracks.forEach((t) => {
      if (t.id) trackIds.add(String(t.id));
      pushRef(t.audioUrl);
      pushRef(t.audio);
      pushRef(t.cover);
      pushRef(t.coverUrl);
      pushRef(t.discCenter);
      pushRef(t.albumCover);
      pushRef(t.artistCover);
    });
    this.artists.forEach((a) => {
      pushRef(a.cover);
      pushRef(a.explicitCover);
    });
    this.albums.forEach((a) => pushRef(a.cover));
    this.submissions.forEach((s) => {
      pushRef(s.audio);
      pushRef(s.audioUrl);
      pushRef(s.cover);
      pushRef(s.coverUrl);
    });

    const oneHourMs = 60 * 60 * 1000;
    const nowMs = Date.now();
    this.r2Orphans = this.r2Data.objects.filter((obj) => {
      const key = String(obj.key || '');
      const url = String(obj.url || '');
      if (referencedUrls.has(url) || referencedKeys.has(key)) return false;
      try {
        if (referencedUrls.has(decodeURI(url)) || referencedKeys.has(decodeURIComponent(key))) return false;
      } catch {}
      if (key.startsWith('stems/')) {
        const parts = key.split('/');
        if (parts[1] && trackIds.has(parts[1])) return false;
      }
      // Protect freshly uploaded tracks/covers (< 1 hour old) so in-progress uploads aren't flagged
      if ((key.startsWith('tracks/') || key.startsWith('covers/')) && obj.uploaded) {
        const ageMs = nowMs - new Date(obj.uploaded).getTime();
        if (Number.isFinite(ageMs) && ageMs < oneHourMs) return false;
      }
      return true;
    });
  }

  _renderR2Summary() {
    if (!this.r2Data) return;
    const used = Number(this.r2Data.totalBytes || 0);
    const pct = Math.min(100, Math.round((used / R2_FREE_TIER_BYTES) * 100));
    if (this.r2StorageUsageText) {
      this.r2StorageUsageText.textContent = `${formatBytesCompact(used)} used across ${this.r2Data.totalCount || 0} objects • ${this.r2Orphans.length} unused orphan(s)`;
    }
    if (this.r2StorageProgressFill) this.r2StorageProgressFill.style.width = `${Math.max(2, pct)}%`;
    if (this.btnOpenR2Cleaner) this.btnOpenR2Cleaner.style.display = 'inline-flex';
    if (this.btnCleanR2Orphans) {
      this.btnCleanR2Orphans.style.display = this.r2Orphans.length > 0 ? 'inline-flex' : 'none';
    }
    if (this.r2PrefixBreakdownGrid && this.r2Data.byPrefix) {
      this.r2PrefixBreakdownGrid.innerHTML = Object.entries(this.r2Data.byPrefix).map(([group, stats]) => `
        <div class="kpi-card">
          <div class="kpi-label">${escapeHtml(group)}/</div>
          <div class="kpi-value" style="font-size:1.15rem;">${escapeHtml(formatBytesCompact(stats.bytes || 0))}</div>
          <div class="kpi-sub">${Number(stats.count || 0)} object(s)</div>
        </div>
      `).join('');
    }
  }

  _getFilteredR2Objects() {
    const objects = this.r2Data?.objects || [];
    const orphanKeys = new Set(this.r2Orphans.map((o) => o.key));
    const q = (this.r2CleanerSearch?.value || '').trim().toLowerCase();
    const sort = this.r2CleanerSort?.value || 'size-desc';

    let list = objects.filter((o) => {
      if (this.r2ActiveFilter === 'orphans' && !orphanKeys.has(o.key)) return false;
      if (this.r2ActiveFilter !== 'all' && this.r2ActiveFilter !== 'orphans' && o.group !== this.r2ActiveFilter) return false;
      if (q && !o.key.toLowerCase().includes(q)) return false;
      return true;
    });

    list = [...list].sort((a, b) => {
      if (sort === 'size-desc') return (b.size || 0) - (a.size || 0);
      if (sort === 'age-desc') return new Date(a.uploaded || 0) - new Date(b.uploaded || 0);
      if (sort === 'age-asc') return new Date(b.uploaded || 0) - new Date(a.uploaded || 0);
      return a.key.localeCompare(b.key);
    });
    return { list, orphanKeys };
  }

  renderR2Cleaner() {
    if (!this.r2Data) return;
    if (this.r2CleanerFilters) {
      const filters = [
        { id: 'orphans', label: `Orphans (${this.r2Orphans.length})` },
        { id: 'all', label: `All (${this.r2Data.totalCount || 0})` },
        { id: 'pending', label: 'pending/' },
        { id: 'renders', label: 'renders/' },
        { id: 'renderBg', label: 'render-bg/' },
        { id: 'tracks', label: 'tracks/' },
        { id: 'covers', label: 'covers/' }
      ];
      this.r2CleanerFilters.innerHTML = filters.map((f) => `
        <button type="button" class="btn-pill video-studio-chip ${this.r2ActiveFilter === f.id ? 'active' : ''}" data-r2-filter="${f.id}">${escapeHtml(f.label)}</button>
      `).join('');
    }

    const { list, orphanKeys } = this._getFilteredR2Objects();
    if (!this.r2CleanerList) return;
    if (!list.length) {
      this.r2CleanerList.innerHTML = '<div class="data-sub" style="padding:0.5rem;">No R2 objects match current filter.</div>';
    } else {
      this.r2CleanerList.innerHTML = list.map((o) => {
        const checked = this.r2SelectedKeys.has(o.key) ? 'checked' : '';
        const isOrphan = orphanKeys.has(o.key);
        return `
          <label class="data-row" style="cursor:pointer;">
            <div style="display:flex; align-items:center; gap:0.55rem; min-width:0; flex:1;">
              <input type="checkbox" data-r2-key="${escapeHtml(o.key)}" ${checked}>
              <div class="data-row-main">
                <div class="data-title">${escapeHtml(o.key)}</div>
                <div class="data-sub">${formatBytesCompact(o.size || 0)} • ${o.uploaded ? new Date(o.uploaded).toLocaleDateString() : ''}</div>
              </div>
            </div>
            <span class="status-pill ${isOrphan ? 'warn' : 'ok'}">${isOrphan ? 'Orphan' : 'Referenced'}</span>
          </label>
        `;
      }).join('');
    }
    this._updateR2SelectionSummary();
  }

  _updateR2SelectionSummary() {
    const selected = this.r2Data?.objects?.filter((o) => this.r2SelectedKeys.has(o.key)) || [];
    const bytes = selected.reduce((acc, o) => acc + (o.size || 0), 0);
    if (this.r2CleanerSelectionSummary) {
      this.r2CleanerSelectionSummary.textContent = `${selected.length} file(s) selected (${formatBytesCompact(bytes)})`;
    }
    if (this.btnR2DeleteSelected) {
      this.btnR2DeleteSelected.disabled = selected.length === 0;
    }
  }

  selectR2Preset(mode) {
    const { list, orphanKeys } = this._getFilteredR2Objects();
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    const now = Date.now();
    for (const o of list) {
      if (mode === 'visible') {
        this.r2SelectedKeys.add(o.key);
      } else if (mode === 'junk' && orphanKeys.has(o.key) && (o.group === 'pending' || o.group === 'renderBg' || o.group === 'renderJobs')) {
        this.r2SelectedKeys.add(o.key);
      } else if (mode === 'old7d' && orphanKeys.has(o.key) && o.uploaded && (now - new Date(o.uploaded).getTime() > sevenDaysMs)) {
        this.r2SelectedKeys.add(o.key);
      }
    }
    this.renderR2Cleaner();
  }

  async deleteSelectedR2Objects() {
    const keys = Array.from(this.r2SelectedKeys);
    if (!keys.length) return;
    const ok = await AppDialog.confirm({
      title: 'Delete R2 Files Permanently?',
      message: `Delete ${keys.length} object(s) from Cloudflare R2 bucket? This cannot be undone.`,
      confirmText: `Delete ${keys.length} File(s)`,
      danger: true
    });
    if (!ok) return;
    await FirebaseService.deleteMediaFromR2(keys, { rawKeys: true });
    this.r2SelectedKeys.clear();
    this.showToast(`Deleted ${keys.length} file(s) from R2.`);
    await this.refreshR2Stats();
  }

  async cleanAllR2Orphans() {
    // Only auto-clean safe temporary/stale prefixes; tracks/, covers/, and stems/ require manual selection in Inspect & Clean
    const safeOrphans = this.r2Orphans.filter((o) => {
      const k = String(o.key || '');
      return !k.startsWith('tracks/') && !k.startsWith('covers/') && !k.startsWith('stems/');
    });
    if (!safeOrphans.length) {
      await AppDialog.alert({
        title: 'No Safe Temp Orphans',
        message: 'Any remaining unreferenced files are in tracks/, covers/, or stems/. Open "Inspect & Clean" if you want to review and delete them manually.'
      });
      return;
    }
    const previewList = safeOrphans.slice(0, 8).map((o) => `• ${o.key}`).join('\n');
    const extra = safeOrphans.length > 8 ? `\n...and ${safeOrphans.length - 8} more` : '';
    const ok = await AppDialog.confirm({
      title: 'Clean Temporary R2 Orphans?',
      message: `Delete ${safeOrphans.length} unreferenced temp/render file(s) from Cloudflare R2?\n\n${previewList}${extra}`,
      confirmText: 'Clean Temp Orphans',
      danger: true
    });
    if (!ok) return;
    await FirebaseService.deleteMediaFromR2(safeOrphans.map((o) => o.key), { rawKeys: true });
    this.showToast(`Cleaned ${safeOrphans.length} R2 orphan(s).`);
    await this.refreshR2Stats();
  }

  _populateFeaturedTrackOptions() {
    const list = [...(this.catalogIndex?.tracks || this.tracks || [])].sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    if (this.ctrlFeaturedTrackId) {
      const prev = this.ctrlFeaturedTrackId.value || this.siteConfig?.featuredTrackId || '';
      this.ctrlFeaturedTrackId.innerHTML = '<option value="">Auto (Recommendation Engine)</option>' +
        list.map((t) => `<option value="${escapeHtml(t.id)}"${t.id === prev ? ' selected' : ''}>${escapeHtml(t.title)} — ${escapeHtml(t.artist)}</option>`).join('');
      CustomDropdown.syncAll();
    }
    if (this.ctrlSeasonOverride) {
      const prevSeason = this.ctrlSeasonOverride.value || this.siteConfig?.liturgicalSeasonOverride || '';
      this.ctrlSeasonOverride.innerHTML = '<option value="">Auto (Ethiopian Liturgical Calendar)</option>' +
        LITURGICAL_SEASONS.map((s) => `<option value="${escapeHtml(s)}"${s === prevSeason ? ' selected' : ''}>${escapeHtml(s)}</option>`).join('');
    }
    if (this.ctrlBoostedTrackIds) {
      const boostedSet = new Set(Array.isArray(this.siteConfig?.boostedTrackIds) ? this.siteConfig.boostedTrackIds : []);
      this.ctrlBoostedTrackIds.innerHTML = list.map((t) => `<option value="${escapeHtml(t.id)}"${boostedSet.has(t.id) ? ' selected' : ''}>${escapeHtml(t.title)} — ${escapeHtml(t.artist)}</option>`).join('');
    }
    if (this.ctrlPinnedSeasonalTrackIds) {
      const seasonalSet = new Set(Array.isArray(this.siteConfig?.pinnedSeasonalTrackIds) ? this.siteConfig.pinnedSeasonalTrackIds : []);
      this.ctrlPinnedSeasonalTrackIds.innerHTML = list.map((t) => `<option value="${escapeHtml(t.id)}"${seasonalSet.has(t.id) ? ' selected' : ''}>${escapeHtml(t.title)} — ${escapeHtml(t.artist)}</option>`).join('');
    }
    this._renderHeroSpotlightAdminPreview();
  }

  _renderHeroSpotlightAdminPreview() {
    if (!this.adminHeroSpotlightPreview) return;
    const allTracks = [...(this.catalogIndex?.tracks || this.tracks || [])];
    if (allTracks.length === 0) {
      if (this.adminHeroCurrentTitle) this.adminHeroCurrentTitle.textContent = 'No tracks loaded yet';
      if (this.adminHeroCurrentMeta) this.adminHeroCurrentMeta.textContent = '—';
      if (this.adminHeroTopRecsList) this.adminHeroTopRecsList.innerHTML = '';
      return;
    }

    const previewConfig = {
      ...(this.siteConfig || {}),
      featuredTrackId: this.ctrlFeaturedTrackId?.value || '',
      saintOverride: this.ctrlSaintOverride?.value.trim() || '',
      liturgicalSeasonOverride: this.ctrlSeasonOverride?.value || ''
    };
    const culturalCtx = EthiopianCalendar.getCulturalContext(new Date(), previewConfig);
    const spotlight = RecommendationEngine.getDayCommemorationSpotlight(allTracks, {
      context: culturalCtx,
      siteConfig: previewConfig,
      catalogIndex: this.catalogIndex
    });

    const isPinned = spotlight?.reason === 'pinned';
    if (this.btnClearHeroOverride) {
      this.btnClearHeroOverride.style.display = isPinned ? 'inline-flex' : 'none';
    }
    if (this.adminHeroCurrentTitle) {
      this.adminHeroCurrentTitle.textContent = spotlight?.track
        ? `${spotlight.track.title} — ${spotlight.track.artist}`
        : 'None';
    }
    if (this.adminHeroCurrentMeta) {
      const modeLabel = isPinned ? 'Pinned Override' : `Auto (${culturalCtx.primarySaint.am})`;
      this.adminHeroCurrentMeta.textContent = `${modeLabel} • ${culturalCtx.ethDate.formattedAm} • ${culturalCtx.season.nameAm}`;
    }

    if (this.adminHeroTopRecsList) {
      const commem = culturalCtx.commemorations || [];
      const seasonKws = culturalCtx.season?.keywords || [];
      const ranked = allTracks
        .map(track => {
          let score = 0;
          for (const c of commem) {
            const raw = RecommendationEngine._scoreKeywordMatch(track, c.keywords);
            score = Math.max(score, c.isAnnualFeast ? raw * 2.0 : raw);
          }
          score += RecommendationEngine._scoreKeywordMatch(track, seasonKws) * 0.6;
          if (track.lrc && track.lrc.length > 30) score += 18;
          return { track, score };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);

      this.adminHeroTopRecsList.innerHTML = ranked.map(({ track, score }) => {
        const isSelected = previewConfig.featuredTrackId === track.id || (!previewConfig.featuredTrackId && spotlight?.track?.id === track.id);
        return `
          <div class="admin-hero-rec-item">
            <div class="admin-hero-rec-info">
              <div class="admin-hero-rec-title">${escapeHtml(track.title)}</div>
              <div class="admin-hero-rec-meta">${escapeHtml(track.artist)} • Score ${Math.round(score)}${track.lrc ? ' • Synced LRC' : ''}</div>
            </div>
            <button type="button" class="btn-secondary btn-xs btn-pin-hero-rec admin-hero-rec-button" data-track-id="${escapeHtml(track.id)}" ${isSelected ? 'disabled' : ''}>
              ${isSelected ? 'Featured' : 'Feature'}
            </button>
          </div>
        `;
      }).join('');

      this.adminHeroTopRecsList.querySelectorAll('.btn-pin-hero-rec').forEach(btn => {
        btn.addEventListener('click', () => {
          const tid = btn.getAttribute('data-track-id') || '';
          if (this.ctrlFeaturedTrackId) {
            this.ctrlFeaturedTrackId.value = tid;
            CustomDropdown.syncAll();
            this._renderHeroSpotlightAdminPreview();
          }
        });
      });

      // Setup search functionality
      if (this.adminHeroSearchInput) {
        this.adminHeroSearchInput.addEventListener('input', (e) => {
          const query = e.target.value.trim().toLowerCase();
          this._filterHeroRecsList(query, ranked, previewConfig, spotlight);
        });
      }
    }
  }

  _filterHeroRecsList(query, ranked, previewConfig, spotlight) {
    if (!this.adminHeroTopRecsList) return;
    
    // If query is empty, show top 5 recommendations
    if (!query) {
      this.adminHeroTopRecsList.innerHTML = ranked.map(({ track, score }) => {
        const isSelected = previewConfig.featuredTrackId === track.id || (!previewConfig.featuredTrackId && spotlight?.track?.id === track.id);
        return `
          <div class="admin-hero-rec-item">
            <div class="admin-hero-rec-info">
              <div class="admin-hero-rec-title">${escapeHtml(track.title)}</div>
              <div class="admin-hero-rec-meta">${escapeHtml(track.artist)} • Score ${Math.round(ranked.find(r => r.track.id === track.id)?.score || 0)}${track.lrc ? ' • Synced LRC' : ''}</div>
            </div>
            <button type="button" class="btn-secondary btn-xs btn-pin-hero-rec admin-hero-rec-button" data-track-id="${escapeHtml(track.id)}" ${isSelected ? 'disabled' : ''}>
              ${isSelected ? 'Featured' : 'Feature'}
            </button>
          </div>
        `;
      }).join('');
      this._attachHeroRecListeners();
      return;
    }

    // Search catalog for matching mezmurs
    const allTracks = [...(this.catalogIndex?.tracks || this.tracks || [])];
    const filtered = allTracks
      .filter(track => {
        const titleMatch = (track.title || '').toLowerCase().includes(query);
        const artistMatch = (track.artist || '').toLowerCase().includes(query);
        return titleMatch || artistMatch;
      })
      .slice(0, 10);

    if (filtered.length === 0) {
      this.adminHeroTopRecsList.innerHTML = '<div style="padding: 1rem; text-align: center; opacity: 0.65; font-size: 0.84rem;">No mezmurs found matching your search.</div>';
      return;
    }

    this.adminHeroTopRecsList.innerHTML = filtered.map((track) => {
      const isSelected = previewConfig.featuredTrackId === track.id || (!previewConfig.featuredTrackId && spotlight?.track?.id === track.id);
      return `
        <div class="admin-hero-rec-item">
          <div class="admin-hero-rec-info">
            <div class="admin-hero-rec-title">${escapeHtml(track.title)}</div>
            <div class="admin-hero-rec-meta">${escapeHtml(track.artist)}${track.lrc ? ' • Synced LRC' : ''}</div>
          </div>
          <button type="button" class="btn-secondary btn-xs btn-pin-hero-rec admin-hero-rec-button" data-track-id="${escapeHtml(track.id)}" ${isSelected ? 'disabled' : ''}>
            ${isSelected ? 'Featured' : 'Feature'}
          </button>
        </div>
      `;
    }).join('');
    
    this._attachHeroRecListeners();
  }

  _attachHeroRecListeners() {
    if (!this.adminHeroTopRecsList) return;
    this.adminHeroTopRecsList.querySelectorAll('.btn-pin-hero-rec').forEach(btn => {
      btn.addEventListener('click', () => {
        const tid = btn.getAttribute('data-track-id') || '';
        if (this.ctrlFeaturedTrackId) {
          this.ctrlFeaturedTrackId.value = tid;
          CustomDropdown.syncAll();
          // Clear search after selection
          if (this.adminHeroSearchInput) this.adminHeroSearchInput.value = '';
          this._renderHeroSpotlightAdminPreview();
        }
      });
    });
  }

  async syncTrendingSnapshotFromAnalytics() {
    if (this.btnSyncTrendingSnapshot) this.btnSyncTrendingSnapshot.disabled = true;
    try {
      const rows = await FirebaseService.getTopTrackAnalytics(20);
      this._pendingTrendingSnapshot = rows
        .map(r => ({ id: r.id, plays: Number(r.plays) || 0 }))
        .filter(r => r.id && r.plays > 0);
      if (this.ctrlTrendingSnapshotStatus) {
        this.ctrlTrendingSnapshotStatus.textContent = `${this._pendingTrendingSnapshot.length} track(s) ready — click Save Settings`;
      }
      this.showToast(`Synced ${this._pendingTrendingSnapshot.length} top tracks from analytics.`);
    } catch (err) {
      await AppDialog.alert({ title: 'Analytics Sync Failed', message: err.message });
    } finally {
      if (this.btnSyncTrendingSnapshot) this.btnSyncTrendingSnapshot.disabled = false;
    }
  }

  async saveSiteControls() {
    if (this.btnSaveSiteControls) this.btnSaveSiteControls.disabled = true;
    try {
      const boostedTrackIds = this.ctrlBoostedTrackIds
        ? Array.from(this.ctrlBoostedTrackIds.selectedOptions).map(o => o.value).slice(0, 15)
        : [];
      const pinnedSeasonalTrackIds = this.ctrlPinnedSeasonalTrackIds
        ? Array.from(this.ctrlPinnedSeasonalTrackIds.selectedOptions).map(o => o.value).slice(0, 10)
        : [];

      const saved = await FirebaseService.saveSiteConfig({
        announcementEnabled: Boolean(this.ctrlAnnouncementEnabled?.checked),
        announcementType: this.ctrlAnnouncementType?.value || 'gold',
        announcementText: this.ctrlAnnouncementText?.value.trim() || '',
        announcementLink: this.ctrlAnnouncementLink?.value.trim() || '',
        maintenanceMode: Boolean(this.ctrlMaintenanceMode?.checked),
        maintenanceMessage: this.ctrlMaintenanceMessage?.value.trim() || '',
        enableSubmissions: Boolean(this.ctrlEnableSubmissions?.checked),
        enablePartyMode: Boolean(this.ctrlEnablePartyMode?.checked),
        enableStemSeparation: Boolean(this.ctrlEnableStemSeparation?.checked),
        featuredTrackId: this.ctrlFeaturedTrackId?.value || '',
        heroCustomBadge: this.ctrlHeroCustomBadge?.value.trim() || '',
        saintOverride: this.ctrlSaintOverride?.value.trim() || '',
        liturgicalSeasonOverride: this.ctrlSeasonOverride?.value || '',
        trendingCollection: this.ctrlTrendingCollection?.value.trim() || '',
        boostedTrackIds,
        pinnedSeasonalTrackIds,
        trendingSnapshot: Array.isArray(this._pendingTrendingSnapshot) ? this._pendingTrendingSnapshot : [],
        seasonalWeight: Number(this.ctrlSeasonalWeight?.value ?? 1),
        trendingWeight: Number(this.ctrlTrendingWeight?.value ?? 1),
        personalWeight: Number(this.ctrlPersonalWeight?.value ?? 1),
        diversityEnabled: Boolean(this.ctrlDiversityEnabled?.checked),
        showHeroSpotlight: Boolean(this.ctrlShowHeroSpotlight?.checked),
        showSeasonalShelf: Boolean(this.ctrlShowSeasonalShelf?.checked),
        showTrendingShelf: Boolean(this.ctrlShowTrendingShelf?.checked),
        showContinueListening: Boolean(this.ctrlShowContinueListening?.checked),
        showChosenForYou: Boolean(this.ctrlShowChosenForYou?.checked),
        showZemariyanRow: Boolean(this.ctrlShowZemariyanRow?.checked),
        showRecentlyAdded: Boolean(this.ctrlShowRecentlyAdded?.checked)
      });
      this.siteConfig = saved;
      this.showToast('Website controls saved & live!');
    } catch (err) {
      await AppDialog.alert({ title: 'Save Failed', message: err.message });
    } finally {
      if (this.btnSaveSiteControls) this.btnSaveSiteControls.disabled = false;
    }
  }

  _closeModal(id) {
    document.getElementById(id)?.classList.remove('open');
  }

  showToast(message) {
    let toast = document.getElementById('adminGlobalToast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'adminGlobalToast';
      toast.className = 'app-global-toast';
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.add('visible');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      toast.classList.remove('visible');
    }, 3200);
  }
}

const adminApp = new AdminDashboardApp();
adminApp.init();
