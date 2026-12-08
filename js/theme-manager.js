/**
 * Theme Manager: Unified Lyrics Stage Themes, Procedural Atmospheres & Ethiopic Typography
 */
export const THEMES = [
  {
    id: 'theme-apple-kinetic',
    name: 'Kinetic Canvas',
    description: '3D tilted album sleeve, peeking vinyl disc, and dynamic artwork mesh.',
    badge: '3D Sleeve',
    layout: 'split',
    thumbClass: 'screen-thumb-kinetic',
    previewGradient: 'linear-gradient(135deg, #ec4899, #8b5cf6, #1e1b4b)'
  },
  {
    id: 'theme-ethio-classic',
    name: '1999 Classic',
    description: 'Heritage Ethiopian TV broadcast frame with spinning vinyl and crimson-gold glow.',
    badge: 'Broadcast',
    layout: 'classic',
    thumbClass: 'screen-thumb-classic',
    previewGradient: 'linear-gradient(135deg, #991b1b, #450a0a, #e5b95a)'
  },
  {
    id: 'theme-cinema-horizon',
    name: 'Cinema Horizon',
    description: '21:9 widescreen theatrical letterbox stage with overhead gold beam & centered subtitles.',
    badge: '21:9 Cinema',
    layout: 'cinema',
    thumbClass: 'screen-thumb-cinema',
    previewGradient: 'linear-gradient(135deg, #ca8a04, #1c1917, #000000)'
  }
];

export const STAGE_BACKDROP_PRESETS = [
  { id: 'default', label: 'Theme Default', swatch: 'linear-gradient(135deg, #e11d48, #3b82f6)' },
  { id: 'candlelight', label: 'Warm Candle', swatch: 'radial-gradient(circle, #fbbf24 0%, #7c2d12 70%)' },
  { id: 'midnight-cross', label: 'Midnight Cross', swatch: 'radial-gradient(circle, #fde68a 0%, #1e3a8a 75%)' },
  { id: 'warm-gold', label: 'Golden Glow', swatch: 'radial-gradient(circle, #f59e0b 0%, #451a03 75%)' }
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
  'theme-spotify-modern': 'theme-apple-kinetic',
  'theme-sacred-player': 'theme-apple-kinetic',
  'theme-minimal-devotion': 'theme-apple-kinetic',
  'theme-live-stage': 'theme-apple-kinetic'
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
