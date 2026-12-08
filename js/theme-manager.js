/**
 * Theme Manager: Unified Lyrics Stage Themes, Backdrop Atmospheres & Typography
 */
export const THEMES = [
  {
    id: 'theme-apple-kinetic',
    name: 'Kinetic Canvas',
    description: '3D tilted album sleeve, peeking vinyl disc, and dynamic artwork mesh.',
    badge: '3D Sleeve',
    layout: 'split',
    thumbClass: 'screen-thumb-kinetic',
    supportsBackdrop: false,
    previewGradient: 'linear-gradient(135deg, #ec4899, #8b5cf6, #1e1b4b)'
  },
  {
    id: 'theme-ethio-classic',
    name: '1999 Classic',
    description: 'Heritage Ethiopian TV broadcast frame with spinning vinyl and crimson-gold glow.',
    badge: 'Broadcast',
    layout: 'classic',
    thumbClass: 'screen-thumb-classic',
    supportsBackdrop: false,
    previewGradient: 'linear-gradient(135deg, #991b1b, #450a0a, #e5b95a)'
  },
  {
    id: 'theme-sacred-player',
    name: 'Sacred Player',
    description: 'Full-bleed devotional atmosphere with warm golden halo and centered spotlight lyrics.',
    badge: 'Spotlight',
    layout: 'spotlight',
    thumbClass: 'screen-thumb-sacred',
    supportsBackdrop: true,
    previewGradient: 'linear-gradient(180deg, #5e3819, #241409, #0a0604)'
  },
  {
    id: 'theme-minimal-devotion',
    name: 'Minimal Story',
    description: 'Distraction-free sanctuary backdrop with focused single-verse typography.',
    badge: 'Sanctuary',
    layout: 'spotlight',
    thumbClass: 'screen-thumb-minimal',
    supportsBackdrop: true,
    previewGradient: 'linear-gradient(160deg, #1b2848, #0c1220)'
  },
  {
    id: 'theme-live-stage',
    name: 'Live Stage',
    description: 'Clear upper stage lighting with lower-third frosted lyric backdrop.',
    badge: 'Stage',
    layout: 'spotlight',
    thumbClass: 'screen-thumb-stage',
    supportsBackdrop: true,
    previewGradient: 'linear-gradient(180deg, #64748b, #334155, #090b10)'
  },
  {
    id: 'theme-cinema-horizon',
    name: 'Cinema Horizon',
    description: '21:9 widescreen theatrical letterbox stage with overhead gold beam & centered subtitles.',
    badge: '21:9 Cinema',
    layout: 'cinema',
    thumbClass: 'screen-thumb-cinema',
    supportsBackdrop: true,
    previewGradient: 'linear-gradient(135deg, #ca8a04, #1c1917, #000000)'
  }
];

export const STAGE_BACKDROP_PRESETS = [
  { id: 'auto', label: 'Song Cover' },
  { id: 'candlelight', label: 'Warm Candle' },
  { id: 'midnight-cross', label: 'Midnight Cross' },
  { id: 'warm-gold', label: 'Golden Glow' }
];

export const LYRICS_FONT_STYLES = [
  { id: 'poster-black', label: 'Poster Black' },
  { id: 'sacred-serif', label: 'Sacred Serif' },
  { id: 'manuscript', label: 'Manuscript' },
  { id: 'modern', label: 'Modern Sans' }
];

export const STAGE_SCRIM_LEVELS = [
  { id: 'light', label: 'Light' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'moody', label: 'Moody' }
];

const LEGACY_THEME_MAP = {
  'theme-artwork-ambient': 'theme-apple-kinetic',
  'theme-karaoke-neon': 'theme-apple-kinetic',
  'theme-tiktok-reels': 'theme-apple-kinetic',
  'theme-spotify-modern': 'theme-apple-kinetic'
};

export function normalizeStageThemeId(themeId) {
  const mapped = LEGACY_THEME_MAP[themeId] || themeId;
  return THEMES.some((t) => t.id === mapped) ? mapped : 'theme-apple-kinetic';
}

export class ThemeManager {
  constructor(appElement) {
    this.appElement = appElement;
    const saved = (typeof localStorage !== 'undefined' && localStorage.getItem('lyrics_app_theme')) || 'theme-apple-kinetic';
    this.currentTheme = normalizeStageThemeId(saved);
    this.onThemeChangeCallbacks = [];

    if (this.appElement) {
      this.applyTheme(this.currentTheme);
    }
  }

  init() {
    this.applyTheme(this.currentTheme);
  }

  applyTheme(themeId) {
    const resolvedId = normalizeStageThemeId(themeId);
    const selected = THEMES.find((t) => t.id === resolvedId) || THEMES[0];
    this.currentTheme = selected.id;

    if (this.appElement) {
      // Remove all known + legacy theme and layout classes cleanly
      THEMES.forEach((t) => this.appElement.classList.remove(t.id));
      Object.keys(LEGACY_THEME_MAP).forEach((legacy) => this.appElement.classList.remove(legacy));
      this.appElement.classList.remove(
        'theme-layout-split',
        'theme-layout-classic',
        'theme-layout-spotlight',
        'theme-layout-cinema',
        'theme-layout-fullbleed'
      );

      this.appElement.classList.add(selected.id, `theme-layout-${selected.layout}`);
      if (selected.supportsBackdrop) {
        this.appElement.classList.add('theme-layout-fullbleed');
      }
    }

    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('lyrics_app_theme', selected.id);
      }
    } catch { }

    this.onThemeChangeCallbacks.forEach((cb) => cb(selected));
    return selected;
  }

  onThemeChange(cb) {
    this.onThemeChangeCallbacks.push(cb);
  }

  getThemes() {
    return THEMES;
  }
}
