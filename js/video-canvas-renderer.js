/**
 * Shared 2D Canvas Video Scene Renderer (Browser Preview & Node @napi-rs/canvas)
 * Supports Kinetic Canvas (theme-apple-kinetic) and 1999 Classic (theme-ethio-classic)
 * across 9:16 Vertical (TikTok/Shorts) and 16:9 Landscape (YouTube).
 */

import { LyricsParser } from './lyrics-parser.js';

export const FONT_ETHIOPIC = '"Noto Sans Ethiopic Black", "Noto Sans Ethiopic", "Abyssinica SIL", "Inter", "Noto Sans Symbols", "Noto Sans Symbols 2", "DejaVu Sans", sans-serif';
export const FONT_UI = '"Inter", "Noto Sans Ethiopic", "Noto Sans Symbols", "Noto Sans Symbols 2", "DejaVu Sans", sans-serif';

export const VIDEO_FONT_STYLES = ['poster-black', 'sacred-serif', 'manuscript', 'modern'];

export function resolveEthiopicFontSpec(fontStyle = 'poster-black') {
  switch (fontStyle) {
    case 'sacred-serif':
      return {
        id: 'sacred-serif',
        family: '"Noto Serif Ethiopic Black", "Noto Serif Ethiopic", "Abyssinica SIL", "Noto Sans Symbols", "Noto Sans Symbols 2", "DejaVu Sans", serif',
        weight: '900'
      };
    case 'manuscript':
      return {
        id: 'manuscript',
        family: '"Abyssinica SIL", "Noto Serif Ethiopic", "Noto Sans Ethiopic", "Noto Sans Symbols", "Noto Sans Symbols 2", "DejaVu Sans", serif',
        weight: '400'
      };
    case 'modern':
      return {
        id: 'modern',
        family: '"Noto Sans Ethiopic", "Abyssinica SIL", "Inter", "Noto Sans Symbols", "Noto Sans Symbols 2", "DejaVu Sans", sans-serif',
        weight: '700'
      };
    case 'poster-black':
    default:
      return {
        id: 'poster-black',
        family: '"Noto Sans Ethiopic Black", "Noto Sans Ethiopic", "Abyssinica SIL", "Inter", "Noto Sans Symbols", "Noto Sans Symbols 2", "DejaVu Sans", sans-serif',
        weight: '900'
      };
  }
}

const MUSIC_NOTE_RE = /([♪♫♬])/;

function getCtxFontPx(ctx) {
  const m = String(ctx?.font || '').match(/(\d+(?:\.\d+)?)px/i);
  return m ? Math.max(10, Number(m[1])) : 48;
}

function getMusicNoteWidth(glyph, fontPx) {
  return glyph === '♪' ? fontPx * 0.66 : fontPx * 0.94;
}

export function measureMusicTextWidth(ctx, text) {
  const s = String(text || '');
  if (!MUSIC_NOTE_RE.test(s)) {
    return ctx.measureText(s).width;
  }
  const fontPx = getCtxFontPx(ctx);
  const parts = s.split(/([♪♫♬])/g);
  let total = 0;
  for (const part of parts) {
    if (!part) continue;
    if (part === '♪' || part === '♫' || part === '♬') {
      total += getMusicNoteWidth(part, fontPx);
    } else {
      total += ctx.measureText(part).width;
    }
  }
  return total;
}

function drawVectorMusicNote(ctx, glyph, cx, cy, fontPx, strokePass = false) {
  const isDouble = glyph === '♫' || glyph === '♬';
  const isSixteenth = glyph === '♬';
  const rx = fontPx * (isDouble ? 0.125 : 0.145);
  const ry = fontPx * (isDouble ? 0.092 : 0.105);
  const stemW = Math.max(2, fontPx * 0.088);

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const emitSingle = () => {
    const nx = cx - fontPx * 0.07;
    const ny = cy + fontPx * 0.18;
    const sx = nx + rx * 0.72;
    const topY = cy - fontPx * 0.34;

    ctx.beginPath();
    ctx.ellipse(nx, ny, rx, ry, -0.44, 0, Math.PI * 2);
    if (strokePass) ctx.stroke();
    else ctx.fill();

    ctx.beginPath();
    ctx.moveTo(sx, ny - ry * 0.15);
    ctx.lineTo(sx, topY);
    if (strokePass) {
      const prevW = ctx.lineWidth;
      ctx.lineWidth = prevW + stemW;
      ctx.stroke();
      ctx.lineWidth = prevW;
    } else {
      const prevW = ctx.lineWidth;
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineWidth = stemW;
      ctx.stroke();
      ctx.lineWidth = prevW;
    }

    ctx.beginPath();
    ctx.moveTo(sx - stemW * 0.4, topY);
    ctx.quadraticCurveTo(sx + fontPx * 0.24, topY + fontPx * 0.08, sx + fontPx * 0.21, topY + fontPx * 0.30);
    ctx.quadraticCurveTo(sx + fontPx * 0.17, topY + fontPx * 0.16, sx - stemW * 0.2, topY + fontPx * 0.12);
    ctx.closePath();
    if (strokePass) ctx.stroke();
    else ctx.fill();
  };

  const emitDouble = () => {
    const nx1 = cx - fontPx * 0.23;
    const ny1 = cy + fontPx * 0.19;
    const nx2 = cx + fontPx * 0.16;
    const ny2 = cy + fontPx * 0.13;
    const sx1 = nx1 + rx * 0.75;
    const sx2 = nx2 + rx * 0.75;
    const topY1 = cy - fontPx * 0.28;
    const topY2 = cy - fontPx * 0.35;
    const beamH = Math.max(3, fontPx * 0.115);

    ctx.beginPath();
    ctx.ellipse(nx1, ny1, rx, ry, -0.42, 0, Math.PI * 2);
    if (strokePass) ctx.stroke();
    else ctx.fill();

    ctx.beginPath();
    ctx.ellipse(nx2, ny2, rx, ry, -0.42, 0, Math.PI * 2);
    if (strokePass) ctx.stroke();
    else ctx.fill();

    for (const [sx, ny, ty] of [[sx1, ny1, topY1], [sx2, ny2, topY2]]) {
      ctx.beginPath();
      ctx.moveTo(sx, ny - ry * 0.1);
      ctx.lineTo(sx, ty + beamH * 0.4);
      if (strokePass) {
        const prevW = ctx.lineWidth;
        ctx.lineWidth = prevW + stemW;
        ctx.stroke();
        ctx.lineWidth = prevW;
      } else {
        const prevW = ctx.lineWidth;
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = stemW;
        ctx.stroke();
        ctx.lineWidth = prevW;
      }
    }

    ctx.beginPath();
    ctx.moveTo(sx1 - stemW * 0.48, topY1);
    ctx.lineTo(sx2 + stemW * 0.48, topY2);
    ctx.lineTo(sx2 + stemW * 0.48, topY2 + beamH);
    ctx.lineTo(sx1 - stemW * 0.48, topY1 + beamH);
    ctx.closePath();
    if (strokePass) ctx.stroke();
    else ctx.fill();

    if (isSixteenth) {
      const gap = beamH * 1.45;
      ctx.beginPath();
      ctx.moveTo(sx1 - stemW * 0.48, topY1 + gap);
      ctx.lineTo(sx2 + stemW * 0.48, topY2 + gap);
      ctx.lineTo(sx2 + stemW * 0.48, topY2 + gap + beamH * 0.78);
      ctx.lineTo(sx1 - stemW * 0.48, topY1 + gap + beamH * 0.78);
      ctx.closePath();
      if (strokePass) ctx.stroke();
      else ctx.fill();
    }
  };

  if (isDouble) emitDouble();
  else emitSingle();
  ctx.restore();
}

function renderMusicText(ctx, text, x, y, maxWidth, strokePass = false) {
  const s = String(text || '');
  if (!MUSIC_NOTE_RE.test(s)) {
    if (strokePass) {
      if (maxWidth > 0) ctx.strokeText(s, x, y, maxWidth);
      else ctx.strokeText(s, x, y);
    } else {
      if (maxWidth > 0) ctx.fillText(s, x, y, maxWidth);
      else ctx.fillText(s, x, y);
    }
    return;
  }

  const fontPx = getCtxFontPx(ctx);
  const parts = s.split(/([♪♫♬])/g).filter(Boolean);
  const rawW = measureMusicTextWidth(ctx, s);
  const scaleX = (maxWidth > 0 && rawW > maxWidth) ? (maxWidth / rawW) : 1;

  ctx.save();
  let startOffset = 0;
  if (ctx.textAlign === 'center') startOffset = -rawW / 2;
  else if (ctx.textAlign === 'right' || ctx.textAlign === 'end') startOffset = -rawW;

  ctx.translate(x, y);
  if (scaleX < 1) ctx.scale(scaleX, 1);

  let noteCyOffset = 0;
  if (ctx.textBaseline === 'top' || ctx.textBaseline === 'hanging') noteCyOffset = fontPx * 0.5;
  else if (ctx.textBaseline === 'bottom' || ctx.textBaseline === 'alphabetic' || ctx.textBaseline === 'ideographic') noteCyOffset = -fontPx * 0.32;

  ctx.textAlign = 'left';
  let cursor = startOffset;
  for (const part of parts) {
    if (part === '♪' || part === '♫' || part === '♬') {
      const nw = getMusicNoteWidth(part, fontPx);
      drawVectorMusicNote(ctx, part, cursor + nw / 2, noteCyOffset, fontPx, strokePass);
      cursor += nw;
    } else {
      const pw = ctx.measureText(part).width;
      if (strokePass) ctx.strokeText(part, cursor, 0);
      else ctx.fillText(part, cursor, 0);
      cursor += pw;
    }
  }
  ctx.restore();
}

function drawVectorFourPointStar(ctx, cx, cy, r) {
  ctx.save();
  ctx.beginPath();
  const inner = r * 0.24;
  ctx.moveTo(cx, cy - r);
  ctx.quadraticCurveTo(cx + inner * 0.4, cy - inner * 0.4, cx + r, cy);
  ctx.quadraticCurveTo(cx + inner * 0.4, cy + inner * 0.4, cx, cy + r);
  ctx.quadraticCurveTo(cx - inner * 0.4, cy + inner * 0.4, cx - r, cy);
  ctx.quadraticCurveTo(cx - inner * 0.4, cy - inner * 0.4, cx, cy - r);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export const VIDEO_THEMES = [
  'theme-apple-kinetic',
  'theme-ethio-classic',
  'theme-sacred-player',
  'theme-minimal-devotion',
  'theme-live-stage'
];

export function normalizeVideoTheme(theme) {
  return VIDEO_THEMES.includes(theme) ? theme : 'theme-apple-kinetic';
}

export function isFullBleedVideoTheme(theme) {
  const t = normalizeVideoTheme(theme);
  return t === 'theme-sacred-player' || t === 'theme-minimal-devotion' || t === 'theme-live-stage';
}

export function filterLyricsForRange(parsedLyrics, startSec, endSec, onlyClipLyrics = true, lyricStartSec = null) {
  if (!Array.isArray(parsedLyrics) || parsedLyrics.length === 0) return [];
  if (!onlyClipLyrics) return parsedLyrics;

  const s = Math.max(0, Number(startSec) || 0);
  const e = Number(endSec);
  if (!isFinite(e) || e <= s) return parsedLyrics;

  // Strict lyric-line boundary mode: when a specific start line is picked
  // (optionally with an earlier audio pre-roll at `startSec`), never include
  // the preceding line or any line at/after `endSec`.
  if (typeof lyricStartSec === 'number' && isFinite(lyricStartSec)) {
    const ls = Math.max(0, lyricStartSec);
    const out = [];
    for (let i = 0; i < parsedLyrics.length; i++) {
      const line = parsedLyrics[i];
      if (line.time >= ls - 0.08 && line.time < e - 0.05) {
        if (out.length === 0 || out[out.length - 1] !== line) {
          out.push(line);
        }
      }
    }
    if (out.length > 0) return out;
  }

  const activeAtStart = LyricsParser.getActiveIndex(parsedLyrics, s);
  const out = [];

  if (activeAtStart >= 0) {
    const nextAfterStart = parsedLyrics[activeAtStart + 1];
    if (!nextAfterStart || nextAfterStart.time > s) {
      out.push(parsedLyrics[activeAtStart]);
    }
  }

  for (let i = 0; i < parsedLyrics.length; i++) {
    const line = parsedLyrics[i];
    if (line.time >= s && line.time < e) {
      if (out.length === 0 || out[out.length - 1] !== line) {
        out.push(line);
      }
    }
  }
  return out;
}

function clampColorChannel(v) {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d) + (g < b ? 6 : 0);
    else if (max === g) h = ((b - r) / d) + 2;
    else h = ((r - g) / d) + 4;
    h /= 6;
  }
  return { h, s, l };
}

function hslToRgb(h, s, l) {
  if (s === 0) {
    const v = clampColorChannel(l * 255);
    return { r: v, g: v, b: v };
  }
  const hue2rgb = (p, q, t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return {
    r: clampColorChannel(hue2rgb(p, q, h + 1 / 3) * 255),
    g: clampColorChannel(hue2rgb(p, q, h) * 255),
    b: clampColorChannel(hue2rgb(p, q, h - 1 / 3) * 255)
  };
}

export function extractCoverPalette(createCanvas, coverImg) {
  const fallback = {
    primary: { r: 225, g: 29, b: 72 },
    secondary: { r: 59, g: 130, b: 246 },
    dark: { r: 15, g: 23, b: 42 }
  };
  if (!coverImg) return fallback;

  try {
    const size = 24;
    const c = createCanvas(size, size);
    const ctx = c.getContext('2d');
    ctx.drawImage(coverImg, 0, 0, size, size);
    const data = ctx.getImageData(0, 0, size, size).data;

    let best = null;
    let bestScore = -1;
    let secondary = null;
    let bestSecScore = -1;

    for (let i = 0; i < data.length; i += 8) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];
      if (a < 128) continue;

      const { h, s, l } = rgbToHsl(r, g, b);
      if (l < 0.1 || l > 0.88) continue;
      const score = s * 1.4 + (1 - Math.abs(l - 0.5)) * 0.6;
      if (score > bestScore) {
        bestScore = score;
        best = { r, g, b, h, s, l };
      }
    }

    if (!best) return fallback;

    for (let i = 0; i < data.length; i += 8) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];
      if (a < 128) continue;

      const { h, s, l } = rgbToHsl(r, g, b);
      if (l < 0.12 || l > 0.86) continue;
      const hueDiff = Math.min(Math.abs(h - best.h), 1 - Math.abs(h - best.h));
      const secScore = s * 1.1 + hueDiff * 1.8;
      if (secScore > bestSecScore) {
        bestSecScore = secScore;
        secondary = { r, g, b, h, s, l };
      }
    }

    const clampedPrimary = hslToRgb(
      best.h,
      Math.max(0.45, Math.min(0.85, best.s)),
      Math.max(0.40, Math.min(0.62, best.l))
    );
    const secBase = secondary || best;
    const clampedSecondary = hslToRgb(
      secBase.h,
      Math.max(0.42, Math.min(0.85, secBase.s)),
      Math.max(0.38, Math.min(0.60, secBase.l))
    );
    const darkRgb = hslToRgb(best.h, Math.min(0.45, best.s), 0.08);

    return { primary: clampedPrimary, secondary: clampedSecondary, dark: darkRgb };
  } catch {
    return fallback;
  }
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function getMediaDimensions(media, fallbackW, fallbackH) {
  if (!media) return null;
  const w = media.videoWidth || media.naturalWidth || media.width || 0;
  const h = media.videoHeight || media.naturalHeight || media.height || 0;
  if (w <= 0 || h <= 0) return null;
  return { w: w || fallbackW, h: h || fallbackH };
}

function drawCoverImageCropped(ctx, img, x, y, w, h, zoom = 1, panX = 0, panY = 0) {
  const dims = getMediaDimensions(img, w, h);
  if (!dims) {
    const grad = ctx.createLinearGradient(x, y, x + w, y + h);
    grad.addColorStop(0, '#2a1622');
    grad.addColorStop(1, '#110a12');
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, w, h);
    return;
  }
  const iw = dims.w;
  const ih = dims.h;
  if (zoom === 1 && panX === 0 && panY === 0 && Math.abs(iw / ih - w / h) < 0.01) {
    ctx.drawImage(img, x, y, w, h);
    return;
  }
  const baseScale = Math.max(w / iw, h / ih);
  const effectiveScale = baseScale * Math.max(1, zoom);
  const sw = Math.min(iw, w / effectiveScale);
  const sh = Math.min(ih, h / effectiveScale);
  const maxShiftX = Math.max(0, (iw - sw) / 2);
  const maxShiftY = Math.max(0, (ih - sh) / 2);
  const sx = Math.max(0, Math.min(iw - sw, (iw - sw) / 2 + panX * maxShiftX));
  const sy = Math.max(0, Math.min(ih - sh, (ih - sh) / 2 + panY * maxShiftY));
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

function createGrainTileSprite(createCanvas) {
  const size = 256;
  const c = createCanvas(size, size);
  const ctx = c.getContext('2d');
  const imgData = ctx.createImageData(size, size);
  const data = imgData.data;
  const rand = mulberry32(991177);

  for (let i = 0; i < data.length; i += 4) {
    const v = Math.floor(rand() * 255);
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 11; // subtle ~4.3% alpha prevents H.264 banding cleanly
  }
  ctx.putImageData(imgData, 0, 0);
  return c;
}

function createVinylSprite(createCanvas, diameter, coverImg, isClassic) {
  const pad = 48;
  const size = diameter + pad * 2;
  const c = createCanvas(size, size);
  const ctx = c.getContext('2d');
  const cx = size / 2;
  const cy = size / 2;
  const r = diameter / 2;

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.78)';
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 12;
  ctx.fillStyle = '#09090b';
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  if (isClassic) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r - 4, 0, Math.PI * 2);
    ctx.clip();
    drawCoverImageCropped(ctx, coverImg, cx - r, cy - r, diameter, diameter);
    ctx.restore();

    const sheen = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
    sheen.addColorStop(0, 'rgba(255,255,255,0.16)');
    sheen.addColorStop(0.5, 'rgba(255,255,255,0.0)');
    sheen.addColorStop(1, 'rgba(0,0,0,0.22)');
    ctx.fillStyle = sheen;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 4, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 2, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = '#180608';
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(10, diameter * 0.055), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.lineWidth = 2;
    ctx.stroke();
  } else {
    const discGrad = ctx.createRadialGradient(cx, cy, r * 0.25, cx, cy, r);
    discGrad.addColorStop(0, '#18181b');
    discGrad.addColorStop(0.6, '#0d0d10');
    discGrad.addColorStop(1, '#1f1f25');
    ctx.fillStyle = discGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    for (let gr = r * 0.44; gr < r - 6; gr += 6) {
      ctx.beginPath();
      ctx.arc(cx, cy, gr, 0, Math.PI * 2);
      ctx.stroke();
    }

    if (typeof ctx.createConicGradient === 'function') {
      const sheen = ctx.createConicGradient(0, cx, cy);
      sheen.addColorStop(0, 'rgba(255,255,255,0.12)');
      sheen.addColorStop(0.25, 'rgba(255,255,255,0.0)');
      sheen.addColorStop(0.5, 'rgba(255,255,255,0.10)');
      sheen.addColorStop(0.75, 'rgba(255,255,255,0.0)');
      sheen.addColorStop(1, 'rgba(255,255,255,0.12)');
      ctx.fillStyle = sheen;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 1, 0, Math.PI * 2);
    ctx.stroke();

    const labelR = r * 0.42;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, labelR, 0, Math.PI * 2);
    ctx.clip();
    drawCoverImageCropped(ctx, coverImg, cx - labelR, cy - labelR, labelR * 2, labelR * 2);
    ctx.restore();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, labelR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = '#070709';
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(8, diameter * 0.045), 0, Math.PI * 2);
    ctx.fill();
  }

  return c;
}

function createSleeveSprite(createCanvas, size, radius, coverImg, palette) {
  const pad = 48;
  const c = createCanvas(size + pad * 2, size + pad * 2);
  const ctx = c.getContext('2d');

  ctx.save();
  ctx.shadowColor = `rgba(${palette.primary.r}, ${palette.primary.g}, ${palette.primary.b}, 0.36)`;
  ctx.shadowBlur = 46;
  ctx.shadowOffsetY = 14;
  drawRoundedRect(ctx, pad, pad, size, size, radius);
  ctx.fillStyle = '#09090b';
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.78)';
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 18;
  drawRoundedRect(ctx, pad, pad, size, size, radius);
  ctx.fillStyle = '#09090b';
  ctx.fill();
  ctx.restore();

  ctx.save();
  drawRoundedRect(ctx, pad, pad, size, size, radius);
  ctx.clip();
  drawCoverImageCropped(ctx, coverImg, pad, pad, size, size);
  ctx.restore();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
  ctx.lineWidth = 2;
  drawRoundedRect(ctx, pad, pad, size, size, radius);
  ctx.stroke();

  return c;
}

function createWatermarkSprite(createCanvas, elmIconImg) {
  const w = 340;
  const h = 38;
  const c = createCanvas(w, h);
  const ctx = c.getContext('2d');
  const midY = h / 2;

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetY = 2;

  // Center an engraved, non-boxy translucent brand signature inside safe area
  ctx.font = `700 15px ${FONT_UI}`;
  const elmW = ctx.measureText('ELM').width;
  ctx.font = `600 14px ${FONT_UI}`;
  const handleW = ctx.measureText('@EthioLyricsMedia').width;
  const totalW = 24 + elmW + 18 + handleW;
  let cursorX = (w - totalW) / 2;

  if (elmIconImg && (elmIconImg.width > 0 || elmIconImg.naturalWidth > 0)) {
    ctx.globalAlpha = 0.88;
    ctx.drawImage(elmIconImg, cursorX, midY - 8, 16, 16);
    ctx.globalAlpha = 1;
  } else {
    ctx.fillStyle = 'rgba(255, 210, 63, 0.85)';
    ctx.beginPath();
    ctx.arc(cursorX + 8, midY, 4, 0, Math.PI * 2);
    ctx.fill();
  }
  cursorX += 24;

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = `800 15px ${FONT_UI}`;
  ctx.fillStyle = 'rgba(255, 224, 130, 0.88)';
  ctx.fillText('ELM', cursorX, midY + 0.5);
  cursorX += elmW + 7;

  ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
  ctx.font = `600 13px ${FONT_UI}`;
  ctx.fillText('•', cursorX, midY + 0.5);
  cursorX += 11;

  ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
  ctx.font = `600 14px ${FONT_UI}`;
  ctx.fillText('@EthioLyricsMedia', cursorX, midY + 0.5);
  ctx.restore();

  return c;
}

/**
 * Splits a lyric phrase into balanced stacked lines for two-tone Gold + White TikTok styling.
 */
export function splitTwoToneLyricLines(ctx, text, maxWidth) {
  const clean = String(text || '').trim();
  if (!clean) return [''];
  const wrapped = wrapTextLines(ctx, clean, maxWidth);
  if (wrapped.length >= 2) {
    return wrapped.slice(0, 3);
  }
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2 && clean.length >= 8) {
    const splitAt = Math.max(1, Math.floor(words.length / 2));
    return [
      words.slice(0, splitAt).join(' '),
      words.slice(splitAt).join(' ')
    ];
  }
  return [clean];
}

function drawProceduralAtmosphere(ctx, W, H, bgPreset, palette, timeSec, energy = 0) {
  const pulse = 0.5 + 0.5 * Math.sin(timeSec * 2.4);
  if (bgPreset === 'candlelight') {
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#140b06');
    bg.addColorStop(0.45, '#2b1509');
    bg.addColorStop(1, '#090503');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Warm sanctuary candle halo rays
    const cx = W * (0.44 + Math.sin(timeSec * 0.4) * 0.02);
    const cy = H * (0.38 + Math.cos(timeSec * 0.6) * 0.015);
    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(W, H) * (0.58 + energy * 0.08 + pulse * 0.03));
    glow.addColorStop(0, `rgba(255, 198, 92, ${(0.52 + energy * 0.14).toFixed(3)})`);
    glow.addColorStop(0.28, 'rgba(205, 118, 38, 0.28)');
    glow.addColorStop(0.65, 'rgba(72, 30, 12, 0.12)');
    glow.addColorStop(1, 'rgba(9, 5, 3, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);
    return;
  }

  if (bgPreset === 'midnight-cross') {
    const bg = ctx.createLinearGradient(0, 0, W * 0.4, H);
    bg.addColorStop(0, '#090d1e');
    bg.addColorStop(0.55, '#131d3b');
    bg.addColorStop(1, '#050711');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Subtle sacred cross light shafts
    const shaft = ctx.createRadialGradient(W * 0.5, H * 0.30, 0, W * 0.5, H * 0.30, Math.max(W, H) * (0.62 + energy * 0.06));
    shaft.addColorStop(0, `rgba(245, 200, 115, ${(0.28 + energy * 0.12).toFixed(3)})`);
    shaft.addColorStop(0.35, 'rgba(79, 122, 214, 0.22)');
    shaft.addColorStop(1, 'rgba(5, 7, 17, 0)');
    ctx.fillStyle = shaft;
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    ctx.globalAlpha = 0.08 + energy * 0.04;
    ctx.fillStyle = '#fce7b2';
    ctx.fillRect(W * 0.5 - 3, H * 0.14, 6, H * 0.32);
    ctx.fillRect(W * 0.5 - H * 0.08, H * 0.24, H * 0.16, 6);
    ctx.restore();
    return;
  }

  if (bgPreset === 'warm-gold') {
    const bg = ctx.createRadialGradient(W * 0.5, H * 0.36, 0, W * 0.5, H * 0.5, Math.max(W, H) * 0.8);
    bg.addColorStop(0, '#462c11');
    bg.addColorStop(0.45, '#271709');
    bg.addColorStop(1, '#0c0704');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const sheen = ctx.createRadialGradient(
      W * (0.35 + Math.sin(timeSec * 0.35) * 0.12),
      H * 0.32,
      0,
      W * 0.5,
      H * 0.42,
      Math.max(W, H) * 0.56
    );
    sheen.addColorStop(0, `rgba(235, 185, 82, ${(0.34 + energy * 0.14).toFixed(3)})`);
    sheen.addColorStop(1, 'rgba(12, 7, 4, 0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, W, H);
    return;
  }

  // Fallback dark palette backdrop
  const baseGrad = ctx.createRadialGradient(W * 0.5, H * 0.5, 0, W * 0.5, H * 0.5, Math.max(W, H) * 0.78);
  baseGrad.addColorStop(0, `rgb(${palette.dark.r}, ${palette.dark.g}, ${palette.dark.b})`);
  baseGrad.addColorStop(1, '#030712');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, W, H);
}

function drawFullBleedBackdropAndScrim(
  ctx,
  W,
  H,
  theme,
  bgMedia,
  bgPreset,
  palette,
  timeSec,
  energy,
  kenBurns,
  scrimLevel,
  transparentBg,
  isVertical
) {
  if (transparentBg) {
    ctx.clearRect(0, 0, W, H);
  } else if (bgPreset === 'candlelight' || bgPreset === 'midnight-cross' || bgPreset === 'warm-gold') {
    drawProceduralAtmosphere(ctx, W, H, bgPreset, palette, timeSec, energy);
  } else if (getMediaDimensions(bgMedia, W, H)) {
    ctx.fillStyle = '#070608';
    ctx.fillRect(0, 0, W, H);
    const isLiveVideo = typeof bgMedia?.videoWidth === 'number' && bgMedia.videoWidth > 0;
    const useKen = kenBurns && !isLiveVideo;
    const zoom = useKen ? (1.0 + 0.08 * (0.5 - 0.5 * Math.cos(timeSec * 0.22))) : 1.0;
    const panX = useKen ? Math.sin(timeSec * 0.19) * 0.45 : 0;
    const panY = useKen ? Math.cos(timeSec * 0.15) * 0.35 : 0;
    drawCoverImageCropped(ctx, bgMedia, 0, 0, W, H, zoom, panX, panY);
  } else {
    drawProceduralAtmosphere(ctx, W, H, 'candlelight', palette, timeSec, energy);
  }

  const dimFactor = scrimLevel === 'light' ? 0.65 : (scrimLevel === 'moody' ? 1.32 : 1.0);
  const clampA = (a) => Math.max(0, Math.min(0.92, a * dimFactor)).toFixed(3);

  if (theme === 'theme-sacred-player') {
    const scrim = ctx.createLinearGradient(0, 0, 0, H);
    scrim.addColorStop(0, `rgba(10, 6, 4, ${clampA(0.16)})`);
    scrim.addColorStop(0.38, `rgba(12, 8, 5, ${clampA(0.28)})`);
    scrim.addColorStop(0.62, `rgba(12, 8, 5, ${clampA(0.62)})`);
    scrim.addColorStop(1, `rgba(6, 4, 3, ${clampA(0.86)})`);
    ctx.fillStyle = scrim;
    ctx.fillRect(0, 0, W, H);

    // Subtle warm reactive glow behind the player/lyrics region
    const gCy = isVertical ? H * 0.62 : H * 0.60;
    const halo = ctx.createRadialGradient(W * 0.5, gCy, 0, W * 0.5, gCy, Math.max(W, H) * 0.46);
    halo.addColorStop(0, `rgba(229, 175, 78, ${(0.08 + energy * 0.14).toFixed(3)})`);
    halo.addColorStop(1, 'rgba(229, 175, 78, 0)');
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, W, H);
  } else if (theme === 'theme-minimal-devotion') {
    const vig = ctx.createRadialGradient(W * 0.5, H * 0.45, Math.min(W, H) * 0.2, W * 0.5, H * 0.48, Math.max(W, H) * 0.78);
    vig.addColorStop(0, `rgba(8, 6, 8, ${clampA(0.14)})`);
    vig.addColorStop(0.6, `rgba(8, 6, 8, ${clampA(0.30)})`);
    vig.addColorStop(1, `rgba(5, 4, 6, ${clampA(0.66)})`);
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, W, H);
  } else {
    // theme-live-stage: keep top 45% clear for singer/church footage, soft frosted shadow gradient below
    const stageScrim = ctx.createLinearGradient(0, 0, 0, H);
    stageScrim.addColorStop(0, `rgba(8, 8, 12, ${clampA(0.10)})`);
    stageScrim.addColorStop(0.44, `rgba(10, 10, 14, ${clampA(0.16)})`);
    stageScrim.addColorStop(0.66, `rgba(14, 14, 18, ${clampA(0.68)})`);
    stageScrim.addColorStop(1, `rgba(8, 8, 12, ${clampA(0.88)})`);
    ctx.fillStyle = stageScrim;
    ctx.fillRect(0, 0, W, H);
  }
}

function drawSpotlightTwoToneLyrics(ctx, options) {
  const {
    cx,
    cy,
    maxWidth,
    parsedLyrics,
    lyricBlocks,
    activeness,
    activeIdx,
    timeSec,
    effectiveEndSec,
    isVertical,
    fontScale,
    twoToneLyrics,
    lineSweep,
    showTimestamps,
    bulletEnabled,
    outroAlpha,
    accentPalette,
    fontSpec,
    effectiveStartSec,
    preRollProgress = -1,
    preRollSpan = 0,
    preRollStar = true
  } = options;

  if (!parsedLyrics.length) return { bottomY: cy, rendered: false };
  const leadTimeSec = timeSec + 0.12;
  const handoffStartSec = typeof effectiveStartSec === 'number' && isFinite(effectiveStartSec)
    ? effectiveStartSec
    : parsedLyrics[0].time;
  const hasPreRollStar = preRollStar && preRollSpan >= 0.25;
  const postStarElapsed = leadTimeSec - handoffStartSec;
  const STAR_EXIT_DUR = 0.38;
  const inStarPreRoll = activeIdx < 0 && preRollProgress >= 0 && preRollProgress < 1;
  const inStarCrossFade = hasPreRollStar && postStarElapsed >= 0 && postStarElapsed < STAR_EXIT_DUR;

  if (inStarPreRoll || inStarCrossFade) {
    if (preRollStar) {
      const fadeWindow = Math.min(0.55, Math.max(0.2, preRollSpan * 0.45));
      const remainingPreRoll = Math.max(0, handoffStartSec - leadTimeSec);
      const approachT = inStarPreRoll
        ? Math.max(0, Math.min(1, (fadeWindow - remainingPreRoll) / Math.max(0.05, fadeWindow)))
        : 1;
      const exitT = inStarCrossFade
        ? Math.max(0, Math.min(1, postStarElapsed / STAR_EXIT_DUR))
        : 0;
      const exitEase = 1 - Math.pow(1 - exitT, 2);

      const pulse = inStarPreRoll ? Math.sin(preRollProgress * Math.PI) : 0.5;
      const baseAlpha = Math.max(0.18, Math.min(0.95, 0.35 + 0.65 * pulse));
      // Blend toward a calm 0.52 alpha at handoff, then dissolve smoothly to 0 during lyric entrance
      const preHandoffAlpha = baseAlpha * (1 - approachT) + 0.52 * approachT;
      const starAlpha = preHandoffAlpha * (1 - exitEase) * (1 - outroAlpha * 0.72);

      const baseScale = inStarPreRoll ? (0.72 + 0.42 * preRollProgress) : 1.08;
      const orbScale = (baseScale * (1 - approachT) + 1.08 * approachT) + 0.34 * exitEase;

      if (starAlpha > 0.01) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(orbScale, orbScale);
        ctx.globalAlpha = Math.max(0, Math.min(0.95, starAlpha));
        const glowRadius = 52 + 18 * exitEase;
        const glow = ctx.createRadialGradient(0, 0, 2, 0, 0, glowRadius);
        glow.addColorStop(0, `rgba(255, 220, 120, ${(0.42 * (1 - exitEase * 0.35)).toFixed(3)})`);
        glow.addColorStop(1, 'rgba(255, 210, 80, 0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(0, 0, glowRadius, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#ffd23f';
        ctx.shadowColor = 'rgba(255, 210, 63, 0.75)';
        ctx.shadowBlur = 18 * (1 - exitEase * 0.5);
        drawVectorFourPointStar(ctx, 0, 0, (isVertical ? 18 : 20) * (1 - exitEase * 0.28));
        ctx.restore();
      }
    }
    if (inStarPreRoll) {
      return { bottomY: cy + 36, rendered: false };
    }
  }
  const idx = activeIdx >= 0 ? activeIdx : 0;
  const item = parsedLyrics[idx];
  if (!item) return { bottomY: cy, rendered: false };

  const rawAct = typeof activeness[idx] === 'number' ? activeness[idx] : 1;
  const a = activeIdx >= 0 ? Math.max(0.2, rawAct) : 0.72;
  // Smooth organic entrance for the first lyric line (cross-fades seamlessly from the pre-roll star)
  const FIRST_LINE_ENTER_DUR = 0.48;
  const firstLineElapsed = (idx === 0 && activeIdx === 0) ? (leadTimeSec - item.time) : 999;
  const enterT = firstLineElapsed >= 0 && firstLineElapsed < FIRST_LINE_ENTER_DUR
    ? Math.max(0, Math.min(1, firstLineElapsed / FIRST_LINE_ENTER_DUR))
    : 1;
  const enterEase = 1 - Math.pow(1 - enterT, 3);

  const fontPx = Math.round((isVertical ? 54 : 60) * Math.max(0.82, fontScale * 0.92));
  const lineH = Math.round(fontPx * 1.24);
  const ethFont = (fontSpec && fontSpec.family) || FONT_ETHIOPIC;
  const ethWeight = (fontSpec && fontSpec.weight) || '900';
  const displayText = showTimestamps ? `[${formatTs(Math.max(0, item.time - (effectiveStartSec || 0)))}] ${item.text}` : item.text;

  ctx.save();
  ctx.font = `${ethWeight} ${fontPx}px ${ethFont}`;
  const lines = twoToneLyrics
    ? splitTwoToneLyricLines(ctx, displayText, maxWidth)
    : wrapTextLines(ctx, displayText, maxWidth).slice(0, 3);

  const scale = (0.95 + 0.05 * a) * (0.94 + 0.06 * enterEase);
  const slideY = (1 - a) * 10 + (1 - enterEase) * 16;
  const totalH = lines.length * lineH;
  const startY = -((lines.length - 1) * lineH) / 2;

  ctx.translate(cx, cy + slideY);
  ctx.scale(scale, scale);
  ctx.globalAlpha = Math.max(0, Math.min(1, (0.35 + 0.65 * a) * enterEase * (1 - outroAlpha * 0.72)));
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  let maxLineW = 0;
  for (let li = 0; li < lines.length; li++) {
    const txt = lines[li];
    const lw = measureMusicTextWidth(ctx, txt);
    if (lw > maxLineW) maxLineW = lw;
    const ly = startY + li * lineH;

    // Thick dark TikTok outline for crisp legibility over bright backgrounds
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 4;
    ctx.strokeStyle = 'rgba(10, 6, 4, 0.92)';
    ctx.lineWidth = Math.max(5, Math.round(fontPx * 0.145));
    renderMusicText(ctx, txt, 0, ly, maxWidth, true);
    ctx.restore();

    ctx.fillStyle = (twoToneLyrics && li === 0) ? '#ffd23f' : '#ffffff';
    renderMusicText(ctx, txt, 0, ly, maxWidth, false);
  }

  if (bulletEnabled && activeIdx >= 0 && lines.length > 0) {
    const firstW = measureMusicTextWidth(ctx, lines[0]);
    ctx.fillStyle = '#ffd23f';
    ctx.beginPath();
    ctx.arc(-firstW / 2 - 22, startY, 6 * a, 0, Math.PI * 2);
    ctx.fill();
  }

  if (lineSweep && activeIdx >= 0 && maxLineW > 12) {
    const nextTime = (idx + 1 < lyricBlocks.length) ? lyricBlocks[idx + 1].time : effectiveEndSec;
    const lineDur = Math.max(0.8, nextTime - item.time);
    const sweepProg = Math.max(0.05, Math.min(1, (timeSec + 0.12 - item.time) / lineDur));
    const underY = startY + (lines.length - 1) * lineH + lineH * 0.50;
    const fullW = Math.min(maxWidth, maxLineW);
    ctx.save();
    ctx.shadowColor = 'rgba(255, 210, 63, 0.65)';
    ctx.shadowBlur = 8;
    ctx.fillStyle = twoToneLyrics
      ? 'rgba(255, 210, 63, 0.86)'
      : `rgba(${accentPalette.primary.r}, ${accentPalette.primary.g}, ${accentPalette.primary.b}, 0.86)`;
    drawRoundedRect(ctx, -fullW / 2, underY, Math.max(8, fullW * sweepProg), 3.5, 1.75);
    ctx.fill();
    ctx.restore();
  }

  ctx.restore();
  return {
    bottomY: cy + totalH / 2 + 12,
    topY: cy - totalH / 2 - 12,
    rendered: true
  };
}

function drawPlayerTransportIcon(ctx, type, x, y, r) {
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (type === 'heart') {
    ctx.beginPath();
    ctx.moveTo(x, y + r * 0.65);
    ctx.bezierCurveTo(x - r * 1.15, y - r * 0.15, x - r * 0.65, y - r * 0.95, x, y - r * 0.35);
    ctx.bezierCurveTo(x + r * 0.65, y - r * 0.95, x + r * 1.15, y - r * 0.15, x, y + r * 0.65);
    ctx.stroke();
  } else if (type === 'prev' || type === 'next') {
    const dir = type === 'prev' ? -1 : 1;
    ctx.beginPath();
    ctx.moveTo(x + dir * r * 0.45, y);
    ctx.lineTo(x - dir * r * 0.45, y - r * 0.58);
    ctx.lineTo(x - dir * r * 0.45, y + r * 0.58);
    ctx.closePath();
    ctx.fill();
    ctx.fillRect(x + dir * r * 0.45, y - r * 0.58, dir * 3, r * 1.16);
  } else if (type === 'queue') {
    for (let i = -1; i <= 1; i++) {
      ctx.beginPath();
      ctx.moveTo(x - r * 0.65, y + i * r * 0.45);
      ctx.lineTo(x + r * 0.65, y + i * r * 0.45);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawSacredPlayerWidget(ctx, W, H, isVertical, opts) {
  const {
    elapsedOutputSec,
    totalOutputSec,
    songTitle,
    artistMain,
    artistSub,
    elmIconImg,
    showWatermark,
    fontSpec,
    outroAlpha = 0
  } = opts;

  const ethFont = (fontSpec && fontSpec.family) || FONT_ETHIOPIC;
  const ethWeight = (fontSpec && fontSpec.weight) || '900';
  const totalSec = Math.max(0.5, Number(totalOutputSec) || 1);
  const curSec = Math.max(0, Math.min(totalSec, Number(elapsedOutputSec) || 0));
  const progress = Math.max(0, Math.min(1, curSec / totalSec));

  if (isVertical) {
    const cardW = 660;
    const barW = 540;
    const barX = (W - barW) / 2;
    const barY = H * 0.578; // 1110px: cleanly inside TikTok safe zone

    ctx.save();
    ctx.globalAlpha *= Math.max(0.18, 1 - outroAlpha * 0.72);
    // Thin glassy white scrubber bar
    drawRoundedRect(ctx, barX, barY, barW, 5, 2.5);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.fill();

    const fillW = Math.max(5, barW * progress);
    drawRoundedRect(ctx, barX, barY, fillW, 5, 2.5);
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    ctx.shadowColor = 'rgba(255, 255, 255, 0.8)';
    ctx.shadowBlur = 10;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(barX + barW * progress, barY + 2.5, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;

    // Elapsed & total video duration (00:00 -> clip length)
    ctx.font = `600 18px ${FONT_UI}`;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.84)';
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.fillText(formatTs(curSec), barX, barY + 14);
    ctx.textAlign = 'right';
    ctx.fillText(formatTs(totalSec), barX + barW, barY + 14);

    // Transport icons row
    const ctrlY = barY + 58;
    drawPlayerTransportIcon(ctx, 'heart', W / 2 - 224, ctrlY, 13);
    drawPlayerTransportIcon(ctx, 'prev', W / 2 - 114, ctrlY, 13);
    drawPlayerTransportIcon(ctx, 'next', W / 2 + 114, ctrlY, 13);
    drawPlayerTransportIcon(ctx, 'queue', W / 2 + 224, ctrlY, 13);

    // Center white Pause circle button
    ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
    ctx.shadowBlur = 14;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(W / 2, ctrlY, 30, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#18110c';
    ctx.fillRect(W / 2 - 7, ctrlY - 10, 4.8, 20);
    ctx.fillRect(W / 2 + 2.5, ctrlY - 10, 4.8, 20);

    // Circular ELM brand avatar below transport (built cleanly into core composition)
    const avatarY = ctrlY + 68;
    const avatarR = 30;
    ctx.save();
    ctx.fillStyle = '#0d0907';
    ctx.beginPath();
    ctx.arc(W / 2, avatarY, avatarR, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 210, 63, 0.72)';
    ctx.lineWidth = 2;
    ctx.stroke();
    if (getMediaDimensions(elmIconImg, 32, 32)) {
      ctx.drawImage(elmIconImg, W / 2 - 16, avatarY - 16, 32, 32);
    } else {
      ctx.fillStyle = '#ffd23f';
      ctx.font = `800 15px ${FONT_UI}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('ELM', W / 2, avatarY);
    }
    ctx.restore();

    // Gold song title + Zemari subtitle
    const titleY = avatarY + 50;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.88)';
    ctx.shadowBlur = 14;
    ctx.fillStyle = '#ffd23f';
    ctx.font = `${ethWeight} 36px ${ethFont}`;
    renderMusicText(ctx, songTitle, W / 2, titleY, cardW, false);

    const creditText = artistSub ? `${artistMain} • ${artistSub}` : artistMain;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
    ctx.font = `600 20px ${ethFont}`;
    ctx.fillText(creditText, W / 2, titleY + 46, cardW);

    if (showWatermark) {
      ctx.shadowBlur = 8;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
      ctx.font = `600 15px ${FONT_UI}`;
      ctx.fillText('ELM  •  @EthioLyricsMedia', W / 2, titleY + 80, cardW);
    }
    ctx.restore();
    return;
  }

  // 16:9 Landscape sleek translucent player dock along bottom
  const dockW = 1220;
  const dockH = 152;
  const dockX = (W - dockW) / 2;
  const dockY = H - dockH - 54;
  ctx.save();
  ctx.globalAlpha *= Math.max(0.18, 1 - outroAlpha * 0.72);
  drawRoundedRect(ctx, dockX, dockY, dockW, dockH, 24);
  ctx.fillStyle = 'rgba(12, 8, 6, 0.64)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 210, 63, 0.30)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Left ELM circle + Song title/artist
  const avX = dockX + 56;
  const avY = dockY + dockH / 2;
  ctx.fillStyle = '#0d0907';
  ctx.beginPath();
  ctx.arc(avX, avY, 32, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 210, 63, 0.72)';
  ctx.lineWidth = 2;
  ctx.stroke();
  if (getMediaDimensions(elmIconImg, 32, 32)) {
    ctx.drawImage(elmIconImg, avX - 16, avY - 16, 32, 32);
  }

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#ffd23f';
  ctx.font = `${ethWeight} 30px ${ethFont}`;
  renderMusicText(ctx, songTitle, dockX + 108, dockY + 34, 420, false);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.font = `600 19px ${ethFont}`;
  ctx.fillText(artistMain, dockX + 108, dockY + 76, 420);
  if (showWatermark) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.56)';
    ctx.font = `600 14px ${FONT_UI}`;
    ctx.fillText('@EthioLyricsMedia', dockX + 108, dockY + 106, 420);
  }

  // Right side scrubber + transport controls
  const barX = dockX + 560;
  const barW = 600;
  const barY = dockY + 46;
  drawRoundedRect(ctx, barX, barY, barW, 5, 2.5);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.26)';
  ctx.fill();
  drawRoundedRect(ctx, barX, barY, Math.max(5, barW * progress), 5, 2.5);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(barX + barW * progress, barY + 2.5, 6.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.font = `600 16px ${FONT_UI}`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.76)';
  ctx.textAlign = 'left';
  ctx.fillText(formatTs(curSec), barX, barY + 12);
  ctx.textAlign = 'right';
  ctx.fillText(formatTs(totalSec), barX + barW, barY + 12);

  const ctrlY = dockY + 104;
  const ctrlCx = barX + barW / 2;
  drawPlayerTransportIcon(ctx, 'heart', ctrlCx - 160, ctrlY, 11);
  drawPlayerTransportIcon(ctx, 'prev', ctrlCx - 80, ctrlY, 11);
  drawPlayerTransportIcon(ctx, 'next', ctrlCx + 80, ctrlY, 11);
  drawPlayerTransportIcon(ctx, 'queue', ctrlCx + 160, ctrlY, 11);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(ctrlCx, ctrlY, 22, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#18110c';
  ctx.fillRect(ctrlCx - 5.5, ctrlY - 8, 3.8, 16);
  ctx.fillRect(ctrlCx + 1.8, ctrlY - 8, 3.8, 16);
  ctx.restore();
}

function drawEqualizerWaveform(ctx, cx, y, width, maxH, timeSec, energy) {
  const barCount = 34;
  const gap = width / barCount;
  const barW = Math.max(2.5, gap * 0.44);
  ctx.save();
  ctx.shadowColor = 'rgba(255, 255, 255, 0.55)';
  ctx.shadowBlur = 10;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';

  for (let i = 0; i < barCount; i++) {
    const centerDist = Math.abs(i - (barCount - 1) / 2) / (barCount / 2);
    const envelope = Math.max(0.18, 1 - centerDist * 0.72);
    const wave = Math.abs(Math.sin(i * 0.72 + timeSec * 5.2) * Math.cos(i * 0.37 - timeSec * 3.1));
    const h = Math.max(5, maxH * envelope * (0.24 + 0.76 * (energy * 0.7 + 0.3) * wave));
    const bx = cx - width / 2 + i * gap + (gap - barW) / 2;
    drawRoundedRect(ctx, bx, y - h / 2, barW, h, barW / 2);
    ctx.fill();
  }
  ctx.restore();
}

function getLyricsFontScale(fontSizePref, isVertical) {
  switch (fontSizePref) {
    case 'compact': return 0.86;
    case 'standard': return 1.0;
    case 'large': return 1.18;
    case 'xlarge': return 1.32;
    case 'auto':
    default:
      return isVertical ? 1.18 : 1.04;
  }
}

function formatTs(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function wrapTextLines(ctx, text, maxWidth) {
  const clean = String(text || '').trim();
  if (!clean) return [''];
  const words = clean.split(/\s+/);
  const lines = [];
  let current = '';

  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (measureMusicTextWidth(ctx, test) <= maxWidth) {
      current = test;
    } else {
      if (current) lines.push(current);
      if (measureMusicTextWidth(ctx, word) <= maxWidth) {
        current = word;
      } else {
        let chunk = '';
        for (const ch of word) {
          if (measureMusicTextWidth(ctx, chunk + ch) <= maxWidth) {
            chunk += ch;
          } else {
            if (chunk) lines.push(chunk);
            chunk = ch;
          }
        }
        current = chunk;
      }
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [''];
}

function drawBackdrop(ctx, W, H, theme, palette, timeSec, classicBroadcast, energy = 0) {
  if (theme === 'theme-ethio-classic') {
    const grad = ctx.createRadialGradient(
      W * 0.48, H * 0.45, 0,
      W * 0.48, H * 0.45, Math.max(W, H) * 0.72
    );
    grad.addColorStop(0, '#7a1d26');
    grad.addColorStop(0.35, '#53131a');
    grad.addColorStop(0.70, '#2c070c');
    grad.addColorStop(1, '#0c0204');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    if (energy > 0.02) {
      const pulseGlow = ctx.createRadialGradient(
        W * 0.5, H * 0.45, 0,
        W * 0.5, H * 0.45, Math.max(W, H) * 0.55
      );
      pulseGlow.addColorStop(0, `rgba(229, 185, 90, ${(0.09 * energy).toFixed(3)})`);
      pulseGlow.addColorStop(1, 'rgba(229, 185, 90, 0)');
      ctx.fillStyle = pulseGlow;
      ctx.fillRect(0, 0, W, H);
    }

    if (classicBroadcast) {
      // Subtle 1999 broadcast edge vignette & warm gold center shimmer
      const vig = ctx.createRadialGradient(
        W * 0.5, H * 0.5, Math.min(W, H) * 0.25,
        W * 0.5, H * 0.5, Math.max(W, H) * 0.76
      );
      vig.addColorStop(0, 'rgba(229, 185, 90, 0.05)');
      vig.addColorStop(0.65, 'rgba(0, 0, 0, 0)');
      vig.addColorStop(1, 'rgba(0, 0, 0, 0.46)');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, W, H);
    }
    return;
  }

  const baseGrad = ctx.createRadialGradient(
    W * 0.5, H * 0.5, 0,
    W * 0.5, H * 0.5, Math.max(W, H) * 0.78
  );
  baseGrad.addColorStop(0, `rgb(${palette.dark.r}, ${palette.dark.g}, ${palette.dark.b})`);
  baseGrad.addColorStop(1, '#030712');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, W, H);

  const phase = (timeSec / 24) * Math.PI * 2;
  const orb1Alpha = Math.min(0.68, 0.48 + energy * 0.16);
  const orb2Alpha = Math.min(0.62, 0.42 + energy * 0.15);
  const dx1 = Math.sin(phase) * (W * 0.06);
  const dy1 = Math.cos(phase * 0.8) * (H * 0.05);
  const orb1 = ctx.createRadialGradient(
    W * 0.20 + dx1, H * 0.26 + dy1, 0,
    W * 0.20 + dx1, H * 0.26 + dy1, Math.max(W, H) * (0.54 + energy * 0.04)
  );
  orb1.addColorStop(0, `rgba(${palette.primary.r}, ${palette.primary.g}, ${palette.primary.b}, ${orb1Alpha.toFixed(3)})`);
  orb1.addColorStop(1, `rgba(${palette.primary.r}, ${palette.primary.g}, ${palette.primary.b}, 0)`);
  ctx.fillStyle = orb1;
  ctx.fillRect(0, 0, W, H);

  const dx2 = Math.cos(phase * 0.9) * (W * 0.06);
  const dy2 = Math.sin(phase * 0.7) * (H * 0.05);
  const orb2 = ctx.createRadialGradient(
    W * 0.80 + dx2, H * 0.74 + dy2, 0,
    W * 0.80 + dx2, H * 0.74 + dy2, Math.max(W, H) * (0.56 + energy * 0.04)
  );
  orb2.addColorStop(0, `rgba(${palette.secondary.r}, ${palette.secondary.g}, ${palette.secondary.b}, ${orb2Alpha.toFixed(3)})`);
  orb2.addColorStop(1, `rgba(${palette.secondary.r}, ${palette.secondary.g}, ${palette.secondary.b}, 0)`);
  ctx.fillStyle = orb2;
  ctx.fillRect(0, 0, W, H);
}

function createParticles(W, H, count = 82) {
  const rand = mulberry32(20261202);
  const list = [];
  for (let i = 0; i < count; i++) {
    const isBokeh = rand() < 0.18;
    list.push({
      x: rand() * W,
      y: rand() * H,
      radius: isBokeh ? (rand() * 3.0 + 3.6) : (rand() * 1.9 + 1.4),
      bucket: isBokeh ? 2 : (rand() < 0.5 ? 0 : 1),
      vy: (rand() * 0.9 + 0.45) * (H / 1080),
      vx: (rand() - 0.5) * 0.45 * (W / 1080),
      sway: rand() * Math.PI * 2,
      swaySpeed: rand() * 0.025 + 0.012
    });
  }
  return list;
}

function stepAndDrawParticles(ctx, particles, W, H, deltaMs, energy = 0) {
  const stepScale = Math.max(0, deltaMs / 42) * (1 + energy * 0.45);
  if (stepScale > 0) {
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      p.sway += p.swaySpeed * stepScale;
      p.y += p.vy * stepScale;
      p.x += (p.vx + Math.sin(p.sway) * 0.55) * stepScale;
      if (p.y > H + 20) {
        p.y = -14;
        p.x = ((p.x + W * 0.37) % W + W) % W;
      }
      if (p.x < -20) p.x = W + 14;
      else if (p.x > W + 20) p.x = -14;
    }
  }

  const styles = [
    'rgba(255, 255, 255, 0.20)',
    'rgba(255, 255, 255, 0.36)',
    'rgba(255, 255, 255, 0.13)'
  ];
  for (let b = 0; b < 3; b++) {
    ctx.fillStyle = styles[b];
    ctx.beginPath();
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      if (p.bucket !== b) continue;
      ctx.moveTo(p.x + p.radius, p.y);
      ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
    }
    ctx.fill();
  }
}

function drawStudioBeacon(ctx, x, y, timeSec) {
  const pulse = 0.55 + 0.45 * Math.sin(timeSec * 3.2);
  ctx.save();
  ctx.font = `700 15px ${FONT_UI}`;
  const label = 'LIVE STUDIO • 1999';
  const textW = ctx.measureText(label).width;
  const pillW = textW + 46;
  const pillH = 30;

  drawRoundedRect(ctx, x, y, pillW, pillH, pillH / 2);
  ctx.fillStyle = 'rgba(28, 6, 10, 0.72)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(229, 185, 90, 0.35)';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  ctx.shadowColor = `rgba(239, 68, 68, ${pulse.toFixed(2)})`;
  ctx.shadowBlur = 12 * pulse;
  ctx.fillStyle = `rgba(239, 68, 68, ${(0.65 + 0.35 * pulse).toFixed(2)})`;
  ctx.beginPath();
  ctx.arc(x + 17, y + pillH / 2, 4.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.shadowBlur = 0;
  ctx.fillStyle = '#fce7b2';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(label, x + 30, y + pillH / 2 + 0.5);
  ctx.restore();
}

function drawSongProgressBar(ctx, x, y, width, elapsedOutputSec, totalOutputSec, isClassic, palette) {
  const totalSec = Math.max(0.5, Number(totalOutputSec) || 1);
  const curSec = Math.max(0, Math.min(totalSec, Number(elapsedOutputSec) || 0));
  const progress = Math.max(0, Math.min(1, curSec / totalSec));
  const barH = 6;

  ctx.save();
  drawRoundedRect(ctx, x, y, width, barH, barH / 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.fill();

  const fillW = Math.max(barH, width * progress);
  const grad = ctx.createLinearGradient(x, y, x + width, y);
  if (isClassic) {
    grad.addColorStop(0, '#dc2626');
    grad.addColorStop(1, '#e5b95a');
  } else {
    grad.addColorStop(0, `rgb(${palette.primary.r}, ${palette.primary.g}, ${palette.primary.b})`);
    grad.addColorStop(1, '#ffffff');
  }
  drawRoundedRect(ctx, x, y, fillW, barH, barH / 2);
  ctx.fillStyle = grad;
  ctx.fill();

  // Playhead glow dot
  const dotX = x + width * progress;
  const dotY = y + barH / 2;
  ctx.shadowColor = isClassic ? 'rgba(229, 185, 90, 0.85)' : 'rgba(255, 255, 255, 0.85)';
  ctx.shadowBlur = 10;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(dotX, dotY, 5.5, 0, Math.PI * 2);
  ctx.fill();

  // Timestamps (always 00:00 -> exported video duration)
  ctx.shadowBlur = 0;
  ctx.font = `600 17px ${FONT_UI}`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText(formatTs(curSec), x, y + 14);

  ctx.textAlign = 'right';
  ctx.fillText(formatTs(totalSec), x + width, y + 14);
  ctx.restore();
}

function drawAudioReactiveDiscHalo(ctx, cx, cy, discRadius, timeSec, energy, isClassic, palette, drawRing) {
  ctx.save();
  // Soft breathing glow halo behind the vinyl/sleeve
  const haloR = discRadius * (1.28 + energy * 0.24);
  const halo = ctx.createRadialGradient(cx, cy, discRadius * 0.55, cx, cy, haloR);
  if (isClassic) {
    halo.addColorStop(0, `rgba(229, 185, 90, ${(0.14 + energy * 0.22).toFixed(3)})`);
    halo.addColorStop(1, 'rgba(229, 185, 90, 0)');
  } else {
    halo.addColorStop(0, `rgba(${palette.primary.r}, ${palette.primary.g}, ${palette.primary.b}, ${(0.18 + energy * 0.28).toFixed(3)})`);
    halo.addColorStop(1, `rgba(${palette.primary.r}, ${palette.primary.g}, ${palette.primary.b}, 0)`);
  }
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, haloR, 0, Math.PI * 2);
  ctx.fill();

  if (drawRing) {
    const barCount = 56;
    const baseR = discRadius + 10;
    const maxLen = Math.max(10, discRadius * 0.14);
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(2, discRadius * 0.016);
    for (let i = 0; i < barCount; i++) {
      const a = (i / barCount) * Math.PI * 2 + timeSec * 0.25;
      const harmonic = 0.35 + 0.65 * Math.abs(Math.sin(i * 0.65 + timeSec * 4.5) * Math.cos(i * 0.3 - timeSec * 2.7));
      const amp = (0.18 + energy * 0.82) * harmonic;
      const len = 3 + maxLen * amp;
      const x1 = cx + Math.cos(a) * baseR;
      const y1 = cy + Math.sin(a) * baseR;
      const x2 = cx + Math.cos(a) * (baseR + len);
      const y2 = cy + Math.sin(a) * (baseR + len);
      const alpha = (0.22 + 0.52 * amp).toFixed(3);
      ctx.strokeStyle = isClassic
        ? `rgba(229, 185, 90, ${alpha})`
        : `rgba(255, 255, 255, ${alpha})`;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawSleeveSheen(ctx, x, y, size, radius, timeSec) {
  // Diagonal specular glass sheen gliding smoothly across the sleeve
  const cycle = (timeSec % 7.5) / 7.5;
  if (cycle > 0.38) return;
  const t = cycle / 0.38;
  const pos = -size * 0.7 + t * (size * 2.4);
  ctx.save();
  drawRoundedRect(ctx, x, y, size, size, radius);
  ctx.clip();
  ctx.translate(x + pos, y);
  ctx.rotate(Math.PI / 4);
  const sheenGrad = ctx.createLinearGradient(-45, 0, 45, 0);
  sheenGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
  sheenGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.14)');
  sheenGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = sheenGrad;
  ctx.fillRect(-45, -size, 90, size * 3);
  ctx.restore();
}

function drawBilingualIntroBanner(ctx, cx, y, text, alpha = 1, fontSpec = null, showStars = true) {
  if (!text || alpha <= 0.01) return;
  const ethFont = (fontSpec && fontSpec.family) || FONT_ETHIOPIC;
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  ctx.font = `700 22px ${ethFont}`;
  const textW = Math.min(720, measureMusicTextWidth(ctx, text));
  const pillW = Math.min(820, textW + 76);
  const pillH = 44;
  const x = cx - pillW / 2;

  ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
  ctx.shadowBlur = 16;
  ctx.shadowOffsetY = 4;
  drawRoundedRect(ctx, x, y, pillW, pillH, 14);
  ctx.fillStyle = 'rgba(12, 9, 14, 0.66)';
  ctx.fill();

  ctx.shadowBlur = 0;
  ctx.strokeStyle = 'rgba(255, 210, 63, 0.42)';
  ctx.lineWidth = 1.25;
  ctx.stroke();

  if (showStars) {
    ctx.fillStyle = 'rgba(255, 210, 63, 0.85)';
    drawVectorFourPointStar(ctx, x + 22, y + pillH / 2, 7);
    drawVectorFourPointStar(ctx, x + pillW - 22, y + pillH / 2, 7);
  }

  ctx.font = `700 21px ${ethFont}`;
  ctx.fillStyle = '#fef3c7';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  renderMusicText(ctx, text, cx, y + pillH / 2 + 1, pillW - 72, false);
  ctx.restore();
}

function drawBilingualOutroCard(ctx, cx, y, maxW, alpha = 1, fontSpec = null, elmIconImg = null) {
  if (alpha <= 0.01) return;
  const ethFont = (fontSpec && fontSpec.family) || FONT_ETHIOPIC;
  const cardW = Math.min(760, maxW);
  const cardH = 168;
  const x = cx - cardW / 2;

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 8;

  drawRoundedRect(ctx, x, y, cardW, cardH, 20);
  ctx.fillStyle = 'rgba(10, 8, 12, 0.82)';
  ctx.fill();

  ctx.shadowBlur = 0;
  ctx.strokeStyle = 'rgba(255, 210, 63, 0.46)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Subtle inner gold accent line across top center
  const barW = Math.min(180, cardW * 0.28);
  const grad = ctx.createLinearGradient(cx - barW / 2, y, cx + barW / 2, y);
  grad.addColorStop(0, 'rgba(255, 210, 63, 0)');
  grad.addColorStop(0.5, 'rgba(255, 210, 63, 0.85)');
  grad.addColorStop(1, 'rgba(255, 210, 63, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(cx - barW / 2, y + 18, barW, 2);

  // Small emblem + Bilingual Amharic & English invitation
  if (getMediaDimensions(elmIconImg, 22, 22)) {
    ctx.drawImage(elmIconImg, cx - 11, y + 8, 22, 22);
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
  ctx.shadowBlur = 10;

  ctx.font = `800 26px ${ethFont}`;
  ctx.fillStyle = '#ffd23f';
  ctx.fillText('ሙሉውን መዝሙር በዩቲዩብ እና በELM ያድምጡ', cx, y + 40, cardW - 44);

  ctx.font = `600 18px ${FONT_UI}`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.fillText('Full Mezmur on YouTube & Ethio Lyrics Media', cx, y + 86, cardW - 44);

  ctx.font = `700 16px ${FONT_UI}`;
  ctx.fillStyle = '#93c5fd';
  ctx.fillText('@EthioLyricsMedia', cx, y + 122, cardW - 44);
  ctx.restore();
}

export function createVideoScene({
  createCanvas,
  targetCanvas = null,
  track,
  coverImg = null,
  bgMedia = null,
  elmIconImg = null,
  palette = null,
  format = '9x16',
  theme = 'theme-apple-kinetic',
  startSec = 0,
  endSec = 0,
  lyricStartSec = null,
  outputDurationSec = null,
  playbackSpeed = null,
  onlyClipLyrics = true,
  transparentBg = false,
  renderOptions = null
}) {
  const isVertical = format !== '16x9';
  const resolvedTheme = normalizeVideoTheme(theme);
  const isClassic = resolvedTheme === 'theme-ethio-classic';
  const isFullBleed = isFullBleedVideoTheme(resolvedTheme);
  const W = isVertical ? 1080 : 1920;
  const H = isVertical ? 1920 : 1080;

  const opts = renderOptions && typeof renderOptions === 'object' ? renderOptions : {};
  const rawPlaybackSpeed = Number(playbackSpeed ?? opts.playbackSpeed ?? 1);
  const resolvedPlaybackSpeed = isFinite(rawPlaybackSpeed)
    ? Math.max(0.25, Math.min(4.0, rawPlaybackSpeed))
    : 1.0;
  const fontSpec = resolveEthiopicFontSpec(opts.fontStyle);
  const filmGrainEnabled = opts.filmGrain !== false;
  const highContrastEnabled = opts.highContrastLyrics !== false;
  const particlesEnabled = opts.particlesEnabled !== false;
  const classicBroadcast = opts.classicBroadcast !== false;
  const showWatermark = opts.showWatermark !== false;
  const showAlbumPill = opts.showAlbumPill !== false;
  const audioReactive = opts.audioReactive !== false;
  const spectrumRing = opts.spectrumRing !== false;
  const lineSweep = opts.lineSweep !== false;
  const endCardEnabled = opts.endCard !== false;
  const twoToneLyrics = opts.twoToneLyrics !== false;
  const kenBurns = opts.kenBurns !== false;
  const preRollStar = opts.preRollStar !== false;
  const showLyrics = opts.showLyrics !== false;
  const textPosition = ['auto', 'upper', 'middle', 'lower'].includes(opts.textPosition) ? opts.textPosition : 'auto';
  const scrimLevel = ['light', 'balanced', 'moody'].includes(opts.scrimLevel) ? opts.scrimLevel : 'balanced';
  const bgPreset = ['auto', 'candlelight', 'midnight-cross', 'warm-gold', 'custom'].includes(opts.bgPreset)
    ? opts.bgPreset
    : 'auto';
  const hookText = String(opts.hookText || '').trim().slice(0, 90);
  const pbMode = opts.progressBarMode || 'auto';
  const showProgressBar = pbMode === 'on' || (pbMode === 'auto' && !isVertical);

  const canvas = targetCanvas || createCanvas(W, H);
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
  const ctx = canvas.getContext('2d');

  const resolvedPalette = palette || extractCoverPalette(createCanvas, bgMedia || coverImg);
  const prefs = track.lyricsPrefs || {};
  const bulletEnabled = Boolean(prefs.bulletEnabled);
  const showTimestamps = Boolean(prefs.showTimestamps);
  const sizeChoice = opts.lyricSize || prefs.fontSize || 'auto';
  const fontScale = getLyricsFontScale(sizeChoice, isVertical);

  const artistMain = track.artist || 'Unknown Zemari';
  const hasDistinctEn = track.artistEn && track.artistEn.trim().toLowerCase() !== artistMain.trim().toLowerCase();
  const artistSub = hasDistinctEn ? track.artistEn.trim() : '';
  const songTitle = track.title || 'Untitled Mezmur';
  const albumTag = `${track.album || 'Single'}  |  ${track.year || '2024'}`;
  const effectiveEndSec = endSec > startSec ? endSec : (Number(track.duration) || 180);
  const sourceClipSpan = Math.max(0.5, effectiveEndSec - startSec);
  const timelineTotalSec = Math.max(0.5, Number(outputDurationSec) || sourceClipSpan);

  const extraHookY = hookText ? 58 : 0;
  const extraSubY = artistSub ? 28 : 0;
  const artCenterBaseY = hookText ? 352 : 294;
  const headerStartY = 432 + extraHookY;
  const progressBarY = 536 + extraHookY + extraSubY;
  const verticalLyricsTop = showProgressBar ? (progressBarY + 56) : (headerStartY + 120 + extraSubY);

  const lyricsBox = isVertical
    ? {
        x: 64,
        y: verticalLyricsTop,
        w: W - 160,
        h: Math.max(360, 1442 - verticalLyricsTop)
      }
    : { x: 88, y: 235, w: 1030, h: H - 235 - 110 };

  const lyricsCanvas = createCanvas(lyricsBox.w, lyricsBox.h);
  const lctx = lyricsCanvas.getContext('2d');

  const fadeMask = lctx.createLinearGradient(0, 0, 0, lyricsBox.h);
  fadeMask.addColorStop(0, 'rgba(0, 0, 0, 0)');
  fadeMask.addColorStop(0.13, 'rgba(0, 0, 0, 1)');
  fadeMask.addColorStop(0.87, 'rgba(0, 0, 0, 1)');
  fadeMask.addColorStop(1, 'rgba(0, 0, 0, 0)');

  const effectiveLyricStartSec = (typeof lyricStartSec === 'number' && isFinite(lyricStartSec) && lyricStartSec >= startSec)
    ? lyricStartSec
    : null;
  const fullParsed = LyricsParser.parse(track.lrc || '');
  const parsedLyrics = filterLyricsForRange(fullParsed, startSec, endSec, onlyClipLyrics, effectiveLyricStartSec);

  const baseFontPx = Math.round((isVertical ? 40 : 42) * fontScale);
  const activeScale = isVertical ? 1.15 : 1.18;
  const lineHeight = Math.round(baseFontPx * 1.42);
  const blockGap = Math.round((isVertical ? 32 : 34) * fontScale);

  const measureCtx = createCanvas(10, 10).getContext('2d');
  measureCtx.font = `${fontSpec.weight} ${Math.round(baseFontPx * activeScale)}px ${fontSpec.family}`;
  const maxTextWidth = isVertical ? (lyricsBox.w - 72) : (lyricsBox.w - 110);

  const lyricBlocks = [];
  let cursorY = 0;
  for (let i = 0; i < parsedLyrics.length; i++) {
    const item = parsedLyrics[i];
    const displayText = showTimestamps ? `[${formatTs(Math.max(0, item.time - startSec))}] ${item.text}` : item.text;
    const wrapped = wrapTextLines(measureCtx, displayText, maxTextWidth);
    const blockH = wrapped.length * lineHeight;
    lyricBlocks.push({
      time: item.time,
      lines: wrapped,
      top: cursorY,
      height: blockH,
      centerY: cursorY + blockH / 2
    });
    cursorY += blockH + blockGap;
  }

  const watermarkSprite = showWatermark ? createWatermarkSprite(createCanvas, elmIconImg) : null;
  const needDiscAssets = !isFullBleed;
  const vinylSize = isVertical ? (isClassic ? 182 : 164) : (isClassic ? 450 : 380);
  const vinylSprite = needDiscAssets ? createVinylSprite(createCanvas, vinylSize, coverImg, isClassic) : null;
  const sleeveSize = isVertical ? 182 : 410;
  const sleeveSprite = (needDiscAssets && !isClassic) ? createSleeveSprite(createCanvas, sleeveSize, isVertical ? 26 : 30, coverImg, resolvedPalette) : null;
  const particles = particlesEnabled ? createParticles(W, H, 82) : [];
  const grainTile = (filmGrainEnabled && !transparentBg) ? createGrainTileSprite(createCanvas) : null;
  const grainPattern = grainTile ? ctx.createPattern(grainTile, 'repeat') : null;

  const activeness = new Float32Array(lyricBlocks.length);
  const nearness = new Float32Array(lyricBlocks.length);
  let scrollY = 0;

  function snapToTime(timeSec) {
    const activeIdx = LyricsParser.getActiveIndex(parsedLyrics, timeSec + 0.12);
    for (let i = 0; i < lyricBlocks.length; i++) {
      activeness[i] = i === activeIdx ? 1 : 0;
      nearness[i] = (activeIdx === -1 && i === 0) || (activeIdx >= 0 && Math.abs(i - activeIdx) === 1) ? 1 : 0;
    }
    scrollY = lyricBlocks.length > 0
      ? lyricBlocks[Math.max(0, activeIdx)].centerY - lyricsBox.h / 2
      : 0;
  }

  snapToTime(startSec);

  function renderFrame(timeSec, deltaMs = 16.67, snap = false, energyInput = null, outTimeSec = null) {
    // Unconditionally reset context state and wipe previous frame pixels so
    // font/preset rebuilds and previous lines never ghost across frames.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    ctx.clearRect(0, 0, W, H);

    if (snap) snapToTime(timeSec);

    const clipElapsedSource = Math.max(0, timeSec - startSec);
    const clipSpan = Math.max(0.5, effectiveEndSec - startSec);
    const speedRatio = clipSpan / timelineTotalSec;
    const timelineElapsedSec = (typeof outTimeSec === 'number' && isFinite(outTimeSec))
      ? Math.max(0, Math.min(timelineTotalSec, outTimeSec))
      : Math.max(0, Math.min(timelineTotalSec, clipElapsedSource / Math.max(0.25, speedRatio)));
    const timelineRemaining = Math.max(0, timelineTotalSec - timelineElapsedSec);
    const animSec = (typeof outTimeSec === 'number' && isFinite(outTimeSec)) ? outTimeSec : timeSec;
    const visualAnimSec = animSec * resolvedPlaybackSpeed;
    const visualDeltaMs = deltaMs * resolvedPlaybackSpeed;

    // Smooth intro fade/settle (0..1.0s) and bilingual outro sanctuary card (last 3.0s)
    const introProgress = Math.min(1, timelineElapsedSec / 1.0);
    const introAlpha = 0.25 + 0.75 * (1 - Math.pow(1 - introProgress, 3));
    const introShiftY = (1 - introProgress) * 14;
    const outroAlpha = (endCardEnabled && timelineTotalSec >= 6 && timelineRemaining < 3.0)
      ? Math.max(0, Math.min(1, (3.0 - timelineRemaining) / 1.1))
      : 0;

    // Audio-reactive energy (real PCM energy in cloud render, or subtle synthetic musical swell in preview)
    const preRollSpan = effectiveLyricStartSec !== null ? (effectiveLyricStartSec - startSec) : 0;
    const inPreRoll = preRollSpan >= 0.25 && (timeSec + 0.12) < effectiveLyricStartSec;
    const preRollProgress = inPreRoll
      ? (preRollSpan > 2.5
        ? (0.28 + 0.62 * (0.5 + 0.5 * Math.sin(visualAnimSec * 2.1)))
        : Math.max(0, Math.min(0.999, (timeSec - startSec) / Math.max(0.25, preRollSpan - 0.12))))
      : -1;
    const rawEnergy = typeof energyInput === 'number' && isFinite(energyInput)
      ? Math.max(0, Math.min(1, energyInput))
      : (inPreRoll
        ? (preRollSpan > 2.5
          ? (0.24 + 0.22 * Math.sin(visualAnimSec * 2.4) + 0.10 * Math.sin(visualAnimSec * 4.8))
          : (0.18 + 0.52 * Math.pow(preRollProgress, 1.6)))
        : (0.28 + 0.22 * Math.sin(visualAnimSec * 2.6) + 0.12 * Math.sin(visualAnimSec * 5.1)));
    const energy = audioReactive ? rawEnergy : 0;

    if (isFullBleed) {
      drawFullBleedBackdropAndScrim(
        ctx,
        W,
        H,
        resolvedTheme,
        bgMedia || coverImg,
        bgPreset,
        resolvedPalette,
        visualAnimSec,
        energy,
        kenBurns,
        scrimLevel,
        transparentBg,
        isVertical
      );
      if (particlesEnabled) {
        stepAndDrawParticles(ctx, particles, W, H, snap ? 0 : visualDeltaMs, energy);
      }

      const activeIdx = LyricsParser.getActiveIndex(parsedLyrics, timeSec + 0.12);
      const activeEase = snap ? 1 : (1 - Math.exp(-Math.max(1, deltaMs) / 130));
      for (let i = 0; i < lyricBlocks.length; i++) {
        const isAct = i === activeIdx ? 1 : 0;
        activeness[i] += (isAct - activeness[i]) * activeEase;
      }

      ctx.save();
      ctx.globalAlpha = introAlpha;

      if (hookText) {
        const hookAlpha = timelineTotalSec > 14 && timelineElapsedSec > 5.5
          ? Math.max(0, 1 - (timelineElapsedSec - 5.5) / 1.0)
          : 1;
        drawBilingualIntroBanner(ctx, W / 2, isVertical ? 182 : 44, hookText, hookAlpha, fontSpec, preRollStar);
      }

      let lyricCy;
      if (textPosition === 'upper') {
        lyricCy = isVertical ? H * 0.27 : H * 0.28;
      } else if (textPosition === 'middle') {
        lyricCy = isVertical ? H * 0.42 : H * 0.44;
      } else if (textPosition === 'lower') {
        lyricCy = isVertical ? H * 0.56 : H * 0.57;
      } else if (resolvedTheme === 'theme-sacred-player') {
        lyricCy = isVertical ? H * 0.48 : H * 0.43;
      } else if (resolvedTheme === 'theme-live-stage') {
        lyricCy = isVertical ? H * 0.555 : H * 0.56;
      } else {
        // theme-minimal-devotion
        lyricCy = isVertical ? H * 0.39 : H * 0.44;
      }
      lyricCy += introShiftY;

      const lyricMaxW = isVertical ? W - 210 : W - 280;
      const lyricRes = showLyrics
        ? drawSpotlightTwoToneLyrics(ctx, {
            cx: W / 2,
            cy: lyricCy,
            maxWidth: lyricMaxW,
            parsedLyrics,
            lyricBlocks,
            activeness,
            activeIdx,
            timeSec,
            effectiveEndSec,
            isVertical,
            fontScale,
            twoToneLyrics,
            lineSweep,
            showTimestamps,
            bulletEnabled,
            outroAlpha,
            accentPalette: resolvedPalette,
            fontSpec,
            effectiveStartSec: effectiveLyricStartSec !== null ? effectiveLyricStartSec : startSec,
            preRollProgress,
            preRollSpan,
            preRollStar
          })
        : { bottomY: lyricCy, rendered: false };

      if (resolvedTheme === 'theme-sacred-player') {
        drawSacredPlayerWidget(ctx, W, H, isVertical, {
          elapsedOutputSec: timelineElapsedSec,
          totalOutputSec: timelineTotalSec,
          songTitle,
          artistMain,
          artistSub,
          elmIconImg,
          showWatermark,
          fontSpec,
          outroAlpha
        });
      } else if (resolvedTheme === 'theme-minimal-devotion') {
        const sigY = isVertical ? H * 0.695 : H - 220;
        ctx.save();
        ctx.globalAlpha *= Math.max(0.18, 1 - outroAlpha * 0.75);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.lineJoin = 'round';
        ctx.miterLimit = 2;
        ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
        ctx.shadowBlur = 16;

        ctx.font = `${fontSpec.weight} ${isVertical ? 36 : 40}px ${fontSpec.family}`;
        ctx.strokeStyle = 'rgba(8, 5, 6, 0.9)';
        ctx.lineWidth = 6;
        renderMusicText(ctx, songTitle, W / 2, sigY, lyricMaxW, true);
        ctx.fillStyle = twoToneLyrics ? '#ffd23f' : '#ffffff';
        renderMusicText(ctx, songTitle, W / 2, sigY, lyricMaxW, false);

        const creditText = artistSub ? `${artistMain} • ${artistSub}` : artistMain;
        ctx.font = `600 ${isVertical ? 21 : 22}px ${fontSpec.family}`;
        ctx.lineWidth = 4;
        ctx.strokeText(creditText, W / 2, sigY + (isVertical ? 48 : 52), lyricMaxW);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
        ctx.fillText(creditText, W / 2, sigY + (isVertical ? 48 : 52), lyricMaxW);
        ctx.restore();
      } else {
        // theme-live-stage
        const waveY = Math.min(isVertical ? H * 0.665 : H * 0.71, lyricRes.bottomY + 34);
        ctx.save();
        ctx.globalAlpha *= Math.max(0.18, 1 - outroAlpha * 0.75);
        drawEqualizerWaveform(ctx, W / 2, waveY, isVertical ? 440 : 620, isVertical ? 46 : 52, visualAnimSec, Math.max(0.2, energy));

        const sigY = waveY + 46;
        const creditText = artistSub ? `${artistMain} • ${artistSub}` : artistMain;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.lineJoin = 'round';
        ctx.miterLimit = 2;
        ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
        ctx.shadowBlur = 14;

        ctx.font = `${fontSpec.weight} ${isVertical ? 32 : 36}px ${fontSpec.family}`;
        ctx.strokeStyle = 'rgba(8, 5, 6, 0.9)';
        ctx.lineWidth = 5;
        renderMusicText(ctx, songTitle, W / 2, sigY, lyricMaxW, true);
        ctx.fillStyle = '#ffd23f';
        renderMusicText(ctx, songTitle, W / 2, sigY, lyricMaxW, false);

        ctx.font = `600 ${isVertical ? 19 : 21}px ${fontSpec.family}`;
        ctx.lineWidth = 3.5;
        ctx.strokeText(creditText, W / 2, sigY + 42, lyricMaxW);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.fillText(creditText, W / 2, sigY + 42, lyricMaxW);
        ctx.restore();
      }

      if (watermarkSprite && resolvedTheme !== 'theme-sacred-player') {
        ctx.save();
        ctx.globalAlpha *= Math.max(0.18, 1 - outroAlpha * 0.75);
        if (isVertical) {
          ctx.drawImage(watermarkSprite, (W - watermarkSprite.width) / 2, 1456);
        } else {
          ctx.drawImage(watermarkSprite, 48, H - watermarkSprite.height - 28);
        }
        ctx.restore();
      }

      ctx.restore();

      if (outroAlpha > 0.01) {
        if (isVertical) {
          drawBilingualOutroCard(ctx, W / 2, 1272, 740, outroAlpha, fontSpec, elmIconImg);
        } else {
          const outroY = resolvedTheme === 'theme-sacred-player' ? (H - 392) : (H - 224);
          drawBilingualOutroCard(ctx, W / 2, outroY, 820, outroAlpha, fontSpec, elmIconImg);
        }
      }

      if (grainPattern) {
        const ox = Math.floor((visualAnimSec * 37) % 256);
        const oy = Math.floor((visualAnimSec * 53) % 256);
        ctx.save();
        ctx.translate(-ox, -oy);
        ctx.fillStyle = grainPattern;
        ctx.fillRect(ox, oy, W, H);
        ctx.restore();
      }
      return canvas;
    }

    drawBackdrop(ctx, W, H, resolvedTheme, resolvedPalette, visualAnimSec, classicBroadcast, energy);
    if (particlesEnabled) {
      stepAndDrawParticles(ctx, particles, W, H, snap ? 0 : visualDeltaMs, energy);
    }

    const spinAngle = (visualAnimSec / 22) * Math.PI * 2;
    const artPulseScale = 1 + energy * 0.024;
    const sleeveBobY = isClassic ? 0 : Math.sin(visualAnimSec * 1.15) * 3.5;

    ctx.save();
    ctx.globalAlpha = introAlpha;
    if (isVertical) {
      if (hookText) {
        const hookAlpha = timelineTotalSec > 14 && timelineElapsedSec > 5.5
          ? Math.max(0, 1 - (timelineElapsedSec - 5.5) / 1.0)
          : 1;
        drawBilingualIntroBanner(ctx, W / 2, 182, hookText, hookAlpha, fontSpec);
      }

      const artCenterX = W / 2;
      const artCenterY = artCenterBaseY + introShiftY + sleeveBobY;
      const discCenterX = isClassic ? artCenterX : (artCenterX + 46);
      if (audioReactive || spectrumRing) {
        drawAudioReactiveDiscHalo(ctx, discCenterX, artCenterY, vinylSize / 2, visualAnimSec, energy, isClassic, resolvedPalette, spectrumRing);
      }

      if (isClassic) {
        ctx.save();
        ctx.translate(artCenterX, artCenterY);
        ctx.scale(artPulseScale, artPulseScale);
        ctx.rotate(spinAngle);
        ctx.drawImage(vinylSprite, -vinylSprite.width / 2, -vinylSprite.height / 2);
        ctx.restore();
      } else {
        ctx.save();
        ctx.translate(artCenterX + 46, artCenterY);
        ctx.scale(artPulseScale, artPulseScale);
        ctx.rotate(spinAngle);
        ctx.drawImage(vinylSprite, -vinylSprite.width / 2, -vinylSprite.height / 2);
        ctx.restore();
        ctx.save();
        ctx.translate(artCenterX - 12, artCenterY);
        ctx.scale(artPulseScale, artPulseScale);
        ctx.drawImage(sleeveSprite, -sleeveSprite.width / 2, -sleeveSprite.height / 2);
        drawSleeveSheen(ctx, -sleeveSize / 2, -sleeveSize / 2, sleeveSize, 26, visualAnimSec);
        ctx.restore();
      }

      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.82)';
      ctx.shadowBlur = 16;
      let headerY = headerStartY + introShiftY;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.font = `600 28px ${fontSpec.family}`;
      ctx.fillText(artistMain, W / 2, headerY, W - 160);
      headerY += 36;
      if (artistSub) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.68)';
        ctx.font = `600 18px ${FONT_UI}`;
        ctx.fillText(artistSub.toUpperCase(), W / 2, headerY, W - 160);
        headerY += 28;
      }
      ctx.fillStyle = '#ffffff';
      ctx.font = `${fontSpec.weight} 38px ${fontSpec.family}`;
      renderMusicText(ctx, songTitle, W / 2, headerY + 2, W - 150, false);
      ctx.restore();

      if (showProgressBar) {
        drawSongProgressBar(
          ctx,
          (W - 460) / 2,
          progressBarY + introShiftY,
          460,
          timelineElapsedSec,
          timelineTotalSec,
          isClassic,
          resolvedPalette
        );
      }
      if (watermarkSprite) {
        ctx.save();
        ctx.globalAlpha *= Math.max(0.18, 1 - outroAlpha * 0.75);
        ctx.drawImage(watermarkSprite, (W - watermarkSprite.width) / 2, 1456);
        ctx.restore();
      }
    } else {
      ctx.save();
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.82)';
      ctx.shadowBlur = 16;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
      ctx.font = `600 32px ${fontSpec.family}`;
      ctx.fillText(artistMain, 96, 56 + introShiftY, 1020);
      let titleY = 98 + introShiftY;
      if (artistSub) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.68)';
        ctx.font = `600 20px ${FONT_UI}`;
        ctx.fillText(artistSub.toUpperCase(), 96, titleY, 1020);
        titleY += 30;
      }
      ctx.fillStyle = '#ffffff';
      ctx.font = `${fontSpec.weight} 48px ${fontSpec.family}`;
      renderMusicText(ctx, songTitle, 96, titleY, 1020, false);
      ctx.restore();

      if (isClassic && classicBroadcast) {
        drawStudioBeacon(ctx, 1396, 62, visualAnimSec);
      }
      if (hookText) {
        const hookAlpha = timelineTotalSec > 14 && timelineElapsedSec > 5.5
          ? Math.max(0, 1 - (timelineElapsedSec - 5.5) / 1.0)
          : 1;
        drawBilingualIntroBanner(ctx, 1500, 118, hookText, hookAlpha, fontSpec);
      }

      const rightCenterX = isClassic ? 1500 : 1470;
      const rightCenterY = 460 + introShiftY + sleeveBobY;
      const discCenterX = isClassic ? rightCenterX : (rightCenterX + 125);
      if (audioReactive || spectrumRing) {
        drawAudioReactiveDiscHalo(ctx, discCenterX, rightCenterY, vinylSize / 2, visualAnimSec, energy, isClassic, resolvedPalette, spectrumRing);
      }

      if (isClassic) {
        ctx.save();
        ctx.translate(rightCenterX, rightCenterY);
        ctx.scale(artPulseScale, artPulseScale);
        ctx.rotate(spinAngle);
        ctx.drawImage(vinylSprite, -vinylSprite.width / 2, -vinylSprite.height / 2);
        ctx.restore();
      } else {
        ctx.save();
        ctx.translate(rightCenterX + 125, rightCenterY);
        ctx.scale(artPulseScale, artPulseScale);
        ctx.rotate(spinAngle);
        ctx.drawImage(vinylSprite, -vinylSprite.width / 2, -vinylSprite.height / 2);
        ctx.restore();
        ctx.save();
        ctx.translate(rightCenterX - 42, rightCenterY);
        ctx.scale(artPulseScale, artPulseScale);
        ctx.drawImage(sleeveSprite, -sleeveSprite.width / 2, -sleeveSprite.height / 2);
        drawSleeveSheen(ctx, -sleeveSize / 2, -sleeveSize / 2, sleeveSize, 30, visualAnimSec);
        ctx.restore();
      }

      if (showAlbumPill) {
        ctx.save();
        ctx.font = `600 24px ${FONT_ETHIOPIC}`;
        const tagW = Math.min(540, ctx.measureText(albumTag).width + 64);
        const tagH = 50;
        const tagX = rightCenterX - tagW / 2;
        const tagY = 732;
        if (!isClassic) {
          drawRoundedRect(ctx, tagX, tagY, tagW, tagH, tagH / 2);
          ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.shadowColor = 'rgba(0, 0, 0, 0.7)';
        ctx.shadowBlur = 10;
        ctx.fillText(albumTag, rightCenterX, tagY + tagH / 2 + 1, tagW - 24);
        ctx.restore();
      }

      if (showProgressBar) {
        drawSongProgressBar(
          ctx,
          rightCenterX - 210,
          showAlbumPill ? 808 : 750,
          420,
          timelineElapsedSec,
          timelineTotalSec,
          isClassic,
          resolvedPalette
        );
      }

      if (watermarkSprite) {
        ctx.drawImage(watermarkSprite, 52, H - watermarkSprite.height - 28);
      }
    }
    ctx.restore();

    if (showLyrics && lyricBlocks.length > 0) {
      const activeEase = snap ? 1 : (1 - Math.exp(-Math.max(1, deltaMs) / 130));
      const scrollEase = snap ? 1 : (1 - Math.exp(-Math.max(1, deltaMs) / 165));
      const activeIdx = LyricsParser.getActiveIndex(parsedLyrics, timeSec + 0.12);
      const targetIdx = activeIdx >= 0 ? activeIdx : 0;
      const targetScrollY = lyricBlocks[targetIdx].centerY - lyricsBox.h / 2;
      scrollY += (targetScrollY - scrollY) * scrollEase;

      lctx.clearRect(0, 0, lyricsBox.w, lyricsBox.h);

      for (let i = 0; i < lyricBlocks.length; i++) {
        const isAct = i === activeIdx ? 1 : 0;
        const isNear = (activeIdx === -1 && i === 0) || (activeIdx >= 0 && Math.abs(i - activeIdx) === 1) ? 1 : 0;
        activeness[i] += (isAct - activeness[i]) * activeEase;
        nearness[i] += (isNear - nearness[i]) * activeEase;

        const block = lyricBlocks[i];
        const drawCenterY = block.centerY - scrollY;
        if (drawCenterY + block.height < -80 || drawCenterY - block.height > lyricsBox.h + 80) {
          continue;
        }

        const a = activeness[i];
        const n = nearness[i];
        const clampedAlpha = Math.min(1, (0.30 + n * 0.44 + a * 0.70) * (1 - outroAlpha * 0.45));
        const scale = 0.94 + n * 0.03 + a * (activeScale - 0.94);

        lctx.save();
        const anchorX = isVertical ? lyricsBox.w / 2 : 38;
        lctx.translate(anchorX, drawCenterY);
        lctx.scale(scale, scale);

        lctx.textAlign = isVertical ? 'center' : 'left';
        lctx.textBaseline = 'middle';
        const weight = a > 0.35 ? fontSpec.weight : '600';
        lctx.font = `${weight} ${baseFontPx}px ${fontSpec.family}`;

        if (highContrastEnabled) {
          lctx.shadowColor = 'rgba(0, 0, 0, 0.88)';
          lctx.shadowBlur = a > 0.08 ? 16 : 10;
          lctx.shadowOffsetY = 3;
        } else if (a > 0.08) {
          lctx.shadowColor = isClassic
            ? `rgba(220, 50, 60, ${(0.45 * a).toFixed(2)})`
            : `rgba(255, 255, 255, ${(0.34 * a).toFixed(2)})`;
          lctx.shadowBlur = 18 * a;
        }

        if (isClassic) {
          const gb = Math.round(235 + 20 * a);
          lctx.fillStyle = `rgba(255, ${gb}, ${gb}, ${clampedAlpha.toFixed(3)})`;
        } else {
          lctx.fillStyle = `rgba(255, 255, 255, ${clampedAlpha.toFixed(3)})`;
        }

        const firstLineY = -((block.lines.length - 1) * lineHeight) / 2;
        let maxLineW = 0;
        for (let li = 0; li < block.lines.length; li++) {
          const lw = measureMusicTextWidth(lctx, block.lines[li]);
          if (lw > maxLineW) maxLineW = lw;
          renderMusicText(lctx, block.lines[li], 0, firstLineY + li * lineHeight, 0, false);
          if (highContrastEnabled && a > 0.12) {
            lctx.save();
            lctx.shadowOffsetY = 0;
            lctx.shadowColor = isClassic
              ? (classicBroadcast ? `rgba(229, 185, 90, ${(0.42 * a).toFixed(2)})` : `rgba(220, 50, 60, ${(0.45 * a).toFixed(2)})`)
              : `rgba(255, 255, 255, ${(0.36 * a).toFixed(2)})`;
            lctx.shadowBlur = 20 * a;
            renderMusicText(lctx, block.lines[li], 0, firstLineY + li * lineHeight, 0, false);
            lctx.restore();
          }
        }

        // Progressive line duration underline glow on active line
        if (lineSweep && i === activeIdx && a > 0.45 && maxLineW > 12) {
          const nextTime = (i + 1 < lyricBlocks.length) ? lyricBlocks[i + 1].time : effectiveEndSec;
          const lineDur = Math.max(0.8, nextTime - block.time);
          const sweepProg = Math.max(0.04, Math.min(1, (timeSec + 0.12 - block.time) / lineDur));
          const underY = firstLineY + (block.lines.length - 1) * lineHeight + lineHeight * 0.46;
          const fullW = maxLineW;
          const startX = isVertical ? -fullW / 2 : 0;
          const sweepW = fullW * sweepProg;
          lctx.save();
          lctx.shadowOffsetY = 0;
          lctx.shadowColor = isClassic ? 'rgba(229, 185, 90, 0.7)' : 'rgba(255, 255, 255, 0.65)';
          lctx.shadowBlur = 8;
          lctx.fillStyle = isClassic
            ? `rgba(229, 185, 90, ${(0.72 * a).toFixed(2)})`
            : `rgba(${resolvedPalette.primary.r}, ${resolvedPalette.primary.g}, ${resolvedPalette.primary.b}, ${(0.78 * a).toFixed(2)})`;
          drawRoundedRect(lctx, startX, underY, Math.max(6, sweepW), 3, 1.5);
          lctx.fill();
          lctx.restore();
        }

        if (bulletEnabled && a > 0.05) {
          const firstW = measureMusicTextWidth(lctx, block.lines[0]);
          const dotX = isVertical ? -(firstW / 2) - 22 : -22;
          lctx.fillStyle = `rgba(255, 255, 255, ${a.toFixed(3)})`;
          lctx.beginPath();
          lctx.arc(dotX, firstLineY, 6 * a, 0, Math.PI * 2);
          lctx.fill();
        }

        lctx.restore();
      }

      lctx.save();
      lctx.globalCompositeOperation = 'destination-in';
      lctx.fillStyle = fadeMask;
      lctx.fillRect(0, 0, lyricsBox.w, lyricsBox.h);
      lctx.restore();

      ctx.drawImage(lyricsCanvas, lyricsBox.x, lyricsBox.y);
    }

    if (outroAlpha > 0.01) {
      if (isVertical) {
        drawBilingualOutroCard(ctx, W / 2, 1272, 740, outroAlpha, fontSpec, elmIconImg);
      } else {
        drawBilingualOutroCard(ctx, 590, H - 224, 780, outroAlpha, fontSpec, elmIconImg);
      }
    }

    if (grainPattern) {
      const ox = Math.floor((visualAnimSec * 37) % 256);
      const oy = Math.floor((visualAnimSec * 53) % 256);
      ctx.save();
      ctx.translate(-ox, -oy);
      ctx.fillStyle = grainPattern;
      ctx.fillRect(ox, oy, W, H);
      ctx.restore();
    }

    return canvas;
  }

  return {
    width: W,
    height: H,
    canvas,
    lyricCount: parsedLyrics.length,
    renderFrame,
    snapToTime
  };
}
