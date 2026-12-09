/**
 * Bilingual First-Visit Flow for ELM (Ethio Lyrics Media):
 * 1. AuthPromptController: Compact Sign-In / Guest card shown FIRST if user is not signed in.
 * 2. SpotlightTourController: Game-like interactive tag cards that spotlight real buttons/tabs
 *    on the live interface and explain each main part of ELM after sign-in or Guest entry.
 */

export const AUTH_PROMPT_DONE_KEY = 'elm_auth_prompt_v1_done';
export const TOUR_DONE_KEY = 'elm_tour_v1_done';
export const ONBOARDING_LANG_KEY = 'elm_onboarding_lang';

export const ONBOARDING_COPY = {
  am: {
    closeLabel: 'ዝጋ',
    auth: {
      badge: 'ELM',
      title: 'ወደ ELM እንኳን ደህና መጡ',
      subtitle: 'የሚወዷቸውን መዝሙሮችና ፕሌይሊስቶች በሁሉም መሣሪያዎ ላይ ለማስቀመጥ በGoogle ይግቡ — ካልፈለጉም በእንግዳ ይጀምሩ።',
      googleCta: 'በGoogle ይግቡ',
      guestCta: 'በእንግዳ ይቀጥሉ',
      signingInGoogle: 'በGoogle በመግባት ላይ...',
      welcomeToastSignedIn: 'እንኳን በደህና መጡ! መለያዎ ተገናኝቷል።',
      welcomeToastGuest: 'በእንግዳ ጀምረዋል — እስቲ አጭር መመሪያ እንይ!'
    },
    tour: {
      next: 'ቀጥል',
      back: 'ተመለስ',
      finish: 'ጨርስ',
      stepTag: (idx, total) => `${idx} / ${total}`,
      stops: [
        {
          id: 'home',
          tag: 'መነሻ',
          title: 'መነሻ ገጽ (Home)',
          desc: 'የሚወዷቸውንና አዳዲስ መዝሙሮችን እዚህ ያገኛሉ፤ የጀመሩትንም ካቆሙበት መቀጠል ይችላሉ።'
        },
        {
          id: 'library',
          tag: 'ክምችት',
          title: 'ቤተ-መዝሙር (Library)',
          desc: 'መዝሙሮችን፣ ዘማሪያንንና አልበሞችን በቀላሉ ያስሱ፤ ያለ ኢንተርኔት ለማዳመጥም ያውርዱ።'
        },
        {
          id: 'lyrics',
          tag: 'ቀጥታ ግጥም',
          title: 'የግጥም መድረክ (Lyrics)',
          desc: 'ከመዝሙሩ ጋር አብሮ የሚሄድ ቀጥታ ግጥም እያነበቡ ገጽታውንም እንደ ምርጫዎ ይቀይሩ።'
        },
        {
          id: 'listen',
          tag: 'በአንድነት',
          title: 'አብረን እናድምጥ (Listen Together)',
          desc: 'ከቤተሰብና ከጓደኞች ጋር በአንድ ክፍል ተገናኝተው መዝሙር በአንድ ጊዜ አብረው ያድምጡ።'
        },
        {
          id: 'settings',
          tag: 'ማስተካከያ',
          title: 'ቅንብሮች (Settings)',
          desc: 'የገጽታ ውበት፣ የድምፅ ጥራት (Audio FX) እና የመለያ ቅንብሮችን እዚህ ያስተካክላሉ።'
        }
      ]
    }
  },
  en: {
    closeLabel: 'Close',
    auth: {
      badge: 'Welcome',
      title: 'Sign in to ELM',
      subtitle: 'Save your favorites and playlists across devices with one tap — or jump right in as a Guest.',
      googleCta: 'Continue with Google',
      guestCta: 'Continue as Guest',
      signingInGoogle: 'Connecting with Google...',
      welcomeToastSignedIn: 'Welcome to ELM! Your account is synced.',
      welcomeToastGuest: 'Continuing as Guest — here is a quick tour!'
    },
    tour: {
      next: 'Next',
      back: 'Back',
      finish: 'Done',
      stepTag: (idx, total) => `${idx} / ${total}`,
      stops: [
        {
          id: 'home',
          tag: 'Discover',
          title: 'Home',
          desc: 'Discover curated Mezmurs, resume recent tracks, and jump back into favorites.'
        },
        {
          id: 'library',
          tag: 'Archive',
          title: 'Library & Offline',
          desc: 'Browse Mezmurs, Zemariyan, Collections, Playlists, and download tracks offline.'
        },
        {
          id: 'lyrics',
          tag: 'Live Stage',
          title: 'Lyrics Stage',
          desc: 'Follow time-synced Amharic & Ge’ez lyrics with dynamic visual themes.'
        },
        {
          id: 'listen',
          tag: 'Fellowship',
          title: 'Listen Together',
          desc: 'Host or join real-time synced rooms with friends via Cloud or Local Wi-Fi.'
        },
        {
          id: 'settings',
          tag: 'Customize',
          title: 'Settings & Account',
          desc: 'Switch themes, tune Audio FX, manage offline storage, and sync your account.'
        }
      ]
    }
  }
};

export const TOUR_STOP_SELECTORS = {
  home: [
    '.desktop-nav-tabs .nav-tab-btn[data-tab="home"]',
    '.mobile-bottom-nav .bottom-nav-item[data-tab="home"]'
  ],
  library: [
    '.desktop-nav-tabs .nav-tab-btn[data-tab="library"]',
    '.mobile-bottom-nav .bottom-nav-item[data-tab="library"]'
  ],
  lyrics: [
    '.desktop-nav-tabs .nav-tab-btn[data-tab="lyrics"]',
    '.mobile-bottom-nav .bottom-nav-item[data-tab="lyrics"]'
  ],
  listen: ['#btnOpenListenTogether'],
  settings: [
    '.desktop-nav-tabs .nav-tab-btn[data-tab="settings"]',
    '.mobile-bottom-nav .bottom-nav-item[data-tab="settings"]'
  ]
};

function safeGetStorage(key) {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeSetStorage(key, val) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, String(val));
    }
  } catch { }
}

export function getSavedOnboardingLang() {
  return safeGetStorage(ONBOARDING_LANG_KEY) === 'am' ? 'am' : 'en';
}

export function setSavedOnboardingLang(lang) {
  safeSetStorage(ONBOARDING_LANG_KEY, lang === 'am' ? 'am' : 'en');
}

/**
 * Phase 1: Compact Sign-In / Guest card shown first when signed out.
 */
export class AuthPromptController {
  constructor({ onSignInGoogle = null, onContinueGuest = null, onLanguageChange = null } = {}) {
    this.onSignInGoogle = onSignInGoogle;
    this.onContinueGuest = onContinueGuest;
    this.onLanguageChange = onLanguageChange;
    this.lang = getSavedOnboardingLang();
    this._isBusy = false;
    this._bound = false;

    this._cacheElements();
    this._bindEvents();
    this._render();
  }

  _cacheElements() {
    if (typeof document === 'undefined') return;
    this.modal = document.getElementById('welcomeAuthModal');
    this.card = document.getElementById('welcomeAuthCard');
    this.btnLangAm = document.getElementById('btnAuthLangAm');
    this.btnLangEn = document.getElementById('btnAuthLangEn');
    this.btnSkip = document.getElementById('btnAuthSkip');
    this.badge = document.getElementById('welcomeAuthBadge');
    this.title = document.getElementById('welcomeAuthTitle');
    this.subtitle = document.getElementById('welcomeAuthSubtitle');
    this.btnGoogle = document.getElementById('btnAuthGoogle');
    this.btnGoogleText = document.getElementById('btnAuthGoogleText');
    this.btnGuest = document.getElementById('btnAuthGuest');
    this.btnGuestText = document.getElementById('btnAuthGuestText');
    this.statusMsg = document.getElementById('welcomeAuthStatusMsg');
  }

  _bindEvents() {
    if (this._bound || !this.modal) return;
    this._bound = true;

    if (this.btnLangAm) this.btnLangAm.addEventListener('click', () => this.setLanguage('am'));
    if (this.btnLangEn) this.btnLangEn.addEventListener('click', () => this.setLanguage('en'));
    if (this.btnSkip) this.btnSkip.addEventListener('click', () => this._handleGuest());
    if (this.btnGuest) this.btnGuest.addEventListener('click', () => this._handleGuest());
    if (this.btnGoogle) this.btnGoogle.addEventListener('click', () => this._handleGoogleSignIn());

    this.modal.addEventListener('click', (e) => {
      if (e.target === this.modal && !this._isBusy) {
        this._handleGuest();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen() && !this._isBusy) {
        e.preventDefault();
        this._handleGuest();
      }
    });
  }

  static shouldAutoShow({
    isRenderMode = false,
    hasActiveRoom = false,
    isRoomRoute = false,
    currentUser = null
  } = {}) {
    if (isRenderMode || hasActiveRoom || isRoomRoute || currentUser) return false;
    return true;
  }

  shouldAutoShow(opts = {}) {
    return AuthPromptController.shouldAutoShow(opts);
  }

  markCompleted(mode = 'guest') {
    safeSetStorage(AUTH_PROMPT_DONE_KEY, mode || 'done');
  }

  isOpen() {
    return Boolean(this.modal && this.modal.classList.contains('active'));
  }

  setLanguage(lang, notify = true) {
    this.lang = lang === 'en' ? 'en' : 'am';
    setSavedOnboardingLang(this.lang);
    this._render();
    if (notify && typeof this.onLanguageChange === 'function') {
      this.onLanguageChange(this.lang);
    }
  }

  open() {
    this.lang = getSavedOnboardingLang();
    this._isBusy = false;
    this._clearStatus();
    this._setButtonsDisabled(false);
    this._render();
    if (this.modal) this.modal.classList.add('active');
  }

  close() {
    if (this.modal) this.modal.classList.remove('active');
    this._isBusy = false;
    this._setButtonsDisabled(false);
  }

  getCopy() {
    return (ONBOARDING_COPY[this.lang] || ONBOARDING_COPY.am).auth;
  }

  _clearStatus() {
    if (!this.statusMsg) return;
    this.statusMsg.textContent = '';
    this.statusMsg.classList.remove('is-error', 'is-info');
    this.statusMsg.style.display = 'none';
  }

  _showStatus(msg, kind = 'info') {
    if (!this.statusMsg) return;
    this.statusMsg.textContent = msg;
    this.statusMsg.classList.toggle('is-error', kind === 'error');
    this.statusMsg.classList.toggle('is-info', kind !== 'error');
    this.statusMsg.style.display = 'block';
  }

  _setButtonsDisabled(disabled) {
    [this.btnGoogle, this.btnGuest, this.btnSkip].forEach((btn) => {
      if (btn) btn.disabled = Boolean(disabled);
    });
  }

  _handleGuest() {
    if (this._isBusy) return;
    this.markCompleted('guest');
    this.close();
    if (typeof this.onContinueGuest === 'function') {
      this.onContinueGuest(this.getCopy().welcomeToastGuest);
    }
  }

  async _handleGoogleSignIn() {
    if (this._isBusy) return;
    const copy = this.getCopy();
    if (typeof this.onSignInGoogle !== 'function') return;

    this._isBusy = true;
    this._setButtonsDisabled(true);
    this._showStatus(copy.signingInGoogle, 'info');

    try {
      const user = await this.onSignInGoogle();
      if (user) {
        this.markCompleted('google');
        this.close();
      } else {
        this.markCompleted('google');
      }
    } catch (err) {
      this._isBusy = false;
      this._setButtonsDisabled(false);
      const code = err?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        this._clearStatus();
        return;
      }
      this._showStatus(err?.message || 'Sign-in could not be completed. Please try again or continue as Guest.', 'error');
    }
  }

  _render() {
    const rootCopy = ONBOARDING_COPY[this.lang] || ONBOARDING_COPY.am;
    const copy = rootCopy.auth;
    if (this.card) this.card.setAttribute('data-lang', this.lang);

    if (this.btnLangAm) {
      this.btnLangAm.classList.toggle('active', this.lang === 'am');
      this.btnLangAm.setAttribute('aria-pressed', this.lang === 'am' ? 'true' : 'false');
    }
    if (this.btnLangEn) {
      this.btnLangEn.classList.toggle('active', this.lang === 'en');
      this.btnLangEn.setAttribute('aria-pressed', this.lang === 'en' ? 'true' : 'false');
    }
    if (this.btnSkip) {
      this.btnSkip.setAttribute('aria-label', rootCopy.closeLabel);
      this.btnSkip.setAttribute('title', rootCopy.closeLabel);
    }
    if (this.badge) this.badge.textContent = copy.badge;
    if (this.title) this.title.textContent = copy.title;
    if (this.subtitle) this.subtitle.textContent = copy.subtitle;
    if (this.btnGoogleText) this.btnGoogleText.textContent = copy.googleCta;
    if (this.btnGuestText) this.btnGuestText.textContent = copy.guestCta;
  }
}

/**
 * Phase 2: Game-like interactive spotlight coachmark tour pointing to live buttons/pages.
 */
export class SpotlightTourController {
  constructor({ onComplete = null, onSkip = null, onLanguageChange = null } = {}) {
    this.onComplete = onComplete;
    this.onSkip = onSkip;
    this.onLanguageChange = onLanguageChange;
    this.lang = getSavedOnboardingLang();
    this.activeIndex = 0;
    this._isActive = false;
    this._bound = false;
    this._resizeHandler = () => {
      if (this._isActive) this._positionCurrentStop();
    };

    this._cacheElements();
    this._bindEvents();
  }

  _cacheElements() {
    if (typeof document === 'undefined') return;
    this.root = document.getElementById('elmSpotlightTour');
    this.spotlightBox = document.getElementById('elmTourSpotlightBox');
    this.card = document.getElementById('elmTourCard');
    this.arrow = document.getElementById('elmTourArrow');
    this.stepTag = document.getElementById('elmTourStepTag');
    this.stopBadge = document.getElementById('elmTourStopBadge');
    this.btnLangAm = document.getElementById('btnTourLangAm');
    this.btnLangEn = document.getElementById('btnTourLangEn');
    this.btnSkip = document.getElementById('btnTourSkip');
    this.title = document.getElementById('elmTourTitle');
    this.desc = document.getElementById('elmTourDesc');
    this.dotsWrap = document.getElementById('elmTourDots');
    this.btnBack = document.getElementById('btnTourBack');
    this.btnNext = document.getElementById('btnTourNext');
    this.btnNextText = document.getElementById('btnTourNextText');
  }

  _bindEvents() {
    if (this._bound || !this.root) return;
    this._bound = true;

    if (this.btnLangAm) this.btnLangAm.addEventListener('click', () => this.setLanguage('am'));
    if (this.btnLangEn) this.btnLangEn.addEventListener('click', () => this.setLanguage('en'));
    if (this.btnSkip) this.btnSkip.addEventListener('click', () => this.finish(true));
    if (this.btnBack) this.btnBack.addEventListener('click', () => this.prev());
    if (this.btnNext) this.btnNext.addEventListener('click', () => this.next());

    this.root.addEventListener('click', (e) => {
      if (e.target === this.root) {
        this.finish(true);
      }
    });

    document.addEventListener('keydown', (e) => {
      if (!this._isActive) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        this.finish(true);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        this.next();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.prev();
      }
    });

    window.addEventListener('resize', this._resizeHandler, { passive: true });
  }

  static shouldAutoShow({
    isRenderMode = false,
    hasActiveRoom = false,
    isRoomRoute = false,
    hasCompletedOverride = null
  } = {}) {
    if (isRenderMode || hasActiveRoom || isRoomRoute) return false;
    const done = hasCompletedOverride !== null ? Boolean(hasCompletedOverride) : Boolean(safeGetStorage(TOUR_DONE_KEY));
    return !done;
  }

  shouldAutoShow(opts = {}) {
    return SpotlightTourController.shouldAutoShow(opts);
  }

  markCompleted(mode = 'done') {
    safeSetStorage(TOUR_DONE_KEY, mode || 'done');
  }

  isOpen() {
    return this._isActive;
  }

  setLanguage(lang, notify = true) {
    this.lang = lang === 'en' ? 'en' : 'am';
    setSavedOnboardingLang(this.lang);
    this._render();
    if (this._isActive) this._positionCurrentStop();
    if (notify && typeof this.onLanguageChange === 'function') {
      this.onLanguageChange(this.lang);
    }
  }

  start({ index = 0 } = {}) {
    if (!this.root) return;
    this.lang = getSavedOnboardingLang();
    const stops = this._getStops();
    this.activeIndex = Math.max(0, Math.min(index, stops.length - 1));
    this._isActive = true;
    this.root.classList.add('active');
    this._render();
    requestAnimationFrame(() => this._positionCurrentStop());
  }

  next() {
    const stops = this._getStops();
    if (this.activeIndex >= stops.length - 1) {
      this.finish(false);
      return;
    }
    this.activeIndex += 1;
    this._render();
    requestAnimationFrame(() => this._positionCurrentStop());
  }

  prev() {
    if (this.activeIndex <= 0) return;
    this.activeIndex -= 1;
    this._render();
    requestAnimationFrame(() => this._positionCurrentStop());
  }

  finish(skipped = false) {
    this._isActive = false;
    this.markCompleted(skipped ? 'skipped' : 'completed');
    if (this.root) this.root.classList.remove('active');
    if (skipped && typeof this.onSkip === 'function') {
      this.onSkip();
    } else if (!skipped && typeof this.onComplete === 'function') {
      this.onComplete();
    }
  }

  _getCopy() {
    return (ONBOARDING_COPY[this.lang] || ONBOARDING_COPY.am).tour;
  }

  _getStops() {
    return this._getCopy().stops || [];
  }

  _findVisibleTarget(stopId) {
    if (typeof document === 'undefined') return null;
    const selectors = TOUR_STOP_SELECTORS[stopId] || [];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        return el;
      }
    }
    return null;
  }

  _render() {
    const rootCopy = ONBOARDING_COPY[this.lang] || ONBOARDING_COPY.en;
    const copy = rootCopy.tour;
    const stops = copy.stops || [];
    const stop = stops[this.activeIndex] || stops[0];
    if (!stop) return;

    if (this.card) {
      this.card.setAttribute('data-lang', this.lang);
      this.card.setAttribute('data-stop', stop.id);
    }

    if (this.btnLangAm) {
      this.btnLangAm.classList.toggle('active', this.lang === 'am');
      this.btnLangAm.setAttribute('aria-pressed', this.lang === 'am' ? 'true' : 'false');
    }
    if (this.btnLangEn) {
      this.btnLangEn.classList.toggle('active', this.lang === 'en');
      this.btnLangEn.setAttribute('aria-pressed', this.lang === 'en' ? 'true' : 'false');
    }

    if (this.btnSkip) {
      this.btnSkip.setAttribute('aria-label', rootCopy.closeLabel);
      this.btnSkip.setAttribute('title', rootCopy.closeLabel);
    }
    if (this.stepTag) this.stepTag.textContent = copy.stepTag(this.activeIndex + 1, stops.length);
    if (this.stopBadge) this.stopBadge.textContent = stop.tag;
    if (this.title) this.title.textContent = stop.title;
    if (this.desc) this.desc.textContent = stop.desc;

    if (this.btnBack) {
      this.btnBack.style.display = this.activeIndex > 0 ? 'inline-flex' : 'none';
      this.btnBack.textContent = `← ${copy.back}`;
    }
    if (this.btnNextText) {
      this.btnNextText.textContent = this.activeIndex >= stops.length - 1 ? copy.finish : `${copy.next} →`;
    }

    if (this.dotsWrap) {
      this.dotsWrap.innerHTML = stops
        .map((s, idx) => `<span class="tour-dot ${idx === this.activeIndex ? 'active' : (idx < this.activeIndex ? 'done' : '')}" aria-hidden="true"></span>`)
        .join('');
    }
  }

  _positionCurrentStop() {
    if (!this._isActive || !this.card || !this.spotlightBox) return;
    const stops = this._getStops();
    const stop = stops[this.activeIndex];
    if (!stop) return;

    const target = this._findVisibleTarget(stop.id);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 12;

    if (!target) {
      // Fallback: center card cleanly if target isn't currently visible
      this.spotlightBox.style.opacity = '0';
      const cw = Math.min(310, vw - margin * 2);
      this.card.style.width = `${cw}px`;
      this.card.style.left = `${Math.round((vw - cw) / 2)}px`;
      this.card.style.top = `${Math.round(Math.max(margin, (vh - this.card.offsetHeight) / 2))}px`;
      if (this.arrow) this.arrow.style.display = 'none';
      return;
    }

    const r = target.getBoundingClientRect();
    const pad = 6;
    const sx = Math.max(4, r.left - pad);
    const sy = Math.max(4, r.top - pad);
    const sw = Math.min(vw - sx - 4, r.width + pad * 2);
    const sh = Math.min(vh - sy - 4, r.height + pad * 2);

    this.spotlightBox.style.opacity = '1';
    this.spotlightBox.style.left = `${Math.round(sx)}px`;
    this.spotlightBox.style.top = `${Math.round(sy)}px`;
    this.spotlightBox.style.width = `${Math.round(sw)}px`;
    this.spotlightBox.style.height = `${Math.round(sh)}px`;

    // Measure card and place cleanly below or above the target
    const cardW = Math.min(315, vw - margin * 2);
    this.card.style.width = `${cardW}px`;
    const cardH = this.card.offsetHeight || 170;

    const spaceBelow = vh - (sy + sh);
    const spaceAbove = sy;
    const placeAbove = spaceBelow < cardH + 20 && spaceAbove > spaceBelow;

    const targetCenterX = sx + sw / 2;
    const cardLeft = Math.max(margin, Math.min(vw - cardW - margin, targetCenterX - cardW / 2));
    const cardTop = placeAbove
      ? Math.max(margin, sy - cardH - 14)
      : Math.min(vh - cardH - margin, sy + sh + 14);

    this.card.style.left = `${Math.round(cardLeft)}px`;
    this.card.style.top = `${Math.round(cardTop)}px`;
    this.card.setAttribute('data-placement', placeAbove ? 'above' : 'below');

    if (this.arrow) {
      this.arrow.style.display = 'block';
      const arrowLeft = Math.max(18, Math.min(cardW - 28, targetCenterX - cardLeft - 6));
      this.arrow.style.left = `${Math.round(arrowLeft)}px`;
    }
  }
}
