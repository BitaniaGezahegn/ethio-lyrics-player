/**
 * Shared 2D Canvas Video Scene Renderer (Browser Preview & Node @napi-rs/canvas)
 * Supports Kinetic Canvas (theme-apple-kinetic) and 1999 Classic (theme-ethio-classic)
 * across 9:16 Vertical (TikTok/Shorts) and 16:9 Landscape (YouTube).
 */

import { LyricsParser } from './lyrics-parser.js';

export const FONT_ETHIOPIC = '"Noto Sans Ethiopic", "Abyssinica SIL", "Inter", sans-serif';
export const FONT_UI = '"Inter", "Noto Sans Ethiopic", sans-serif';

export function filterLyricsForRange(parsedLyrics, startSec, endSec, onlyClipLyrics = true) {
  if (!Array.isArray(parsedLyrics) || parsedLyrics.length === 0) return [];
  if (!onlyClipLyrics) return parsedLyrics;

  const s = Math.max(0, Number(startSec) || 0);
  const e = Number(endSec);
  if (!isFinite(e) || e <= s) return parsedLyrics;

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

function drawCoverImageCropped(ctx, img, x, y, w, h) {
  if (!img || !(img.width > 0 || img.naturalWidth > 0)) {
    const grad = ctx.createLinearGradient(x, y, x + w, y + h);
    grad.addColorStop(0, '#2a1622');
    grad.addColorStop(1, '#110a12');
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, w, h);
    return;
  }
  const iw = img.naturalWidth || img.width || w;
  const ih = img.naturalHeight || img.height || h;
  if (Math.abs(iw / ih - w / h) < 0.01) {
    ctx.drawImage(img, x, y, w, h);
    return;
  }
  const scale = Math.max(w / iw, h / ih);
  const sw = w / scale;
  const sh = h / scale;
  const sx = (iw - sw) / 2;
  const sy = (ih - sh) / 2;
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
  const w = 360;
  const h = 58;
  const c = createCanvas(w, h);
  const ctx = c.getContext('2d');

  const pillW = 336;
  const pillH = 44;
  const px = (w - pillW) / 2;
  const py = (h - pillH) / 2;

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = 16;
  ctx.shadowOffsetY = 4;
  drawRoundedRect(ctx, px, py, pillW, pillH, pillH / 2);
  ctx.fillStyle = 'rgba(14, 8, 12, 0.76)';
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.26)';
  ctx.lineWidth = 1.5;
  drawRoundedRect(ctx, px, py, pillW, pillH, pillH / 2);
  ctx.stroke();

  let cursorX = px + 18;
  const midY = py + pillH / 2;

  if (elmIconImg && (elmIconImg.width > 0 || elmIconImg.naturalWidth > 0)) {
    ctx.drawImage(elmIconImg, cursorX, midY - 10, 20, 20);
  } else {
    ctx.fillStyle = '#e5b95a';
    ctx.beginPath();
    ctx.arc(cursorX + 10, midY, 5, 0, Math.PI * 2);
    ctx.fill();
  }
  cursorX += 29;

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = `800 17px ${FONT_UI}`;
  ctx.fillStyle = '#ffffff';
  ctx.fillText('ELM', cursorX, midY + 0.5);
  cursorX += ctx.measureText('ELM').width + 10;

  ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
  ctx.font = `600 15px ${FONT_UI}`;
  ctx.fillText('•', cursorX, midY + 0.5);
  cursorX += ctx.measureText('•').width + 10;

  ctx.fillStyle = '#93c5fd';
  ctx.font = `600 16px ${FONT_UI}`;
  ctx.fillText('@EthioLyricsMedia', cursorX, midY + 0.5);

  return c;
}

function wrapTextLines(ctx, text, maxWidth) {
  const clean = String(text || '').trim();
  if (!clean) return [''];
  const words = clean.split(/\s+/);
  const lines = [];
  let current = '';

  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width <= maxWidth) {
      current = test;
    } else {
      if (current) lines.push(current);
      if (ctx.measureText(word).width <= maxWidth) {
        current = word;
      } else {
        let chunk = '';
        for (const ch of word) {
          if (ctx.measureText(chunk + ch).width <= maxWidth) {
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

function drawInstrumentalCue(ctx, cx, y, countdownSec) {
  const label = countdownSec > 0 ? `Instrumental • Next in ${countdownSec}s` : 'Instrumental';
  ctx.save();
  ctx.font = `600 22px ${FONT_UI}`;
  const textW = ctx.measureText(label).width;
  const pillW = textW + 84;
  const pillH = 44;
  const x = cx - pillW / 2;

  drawRoundedRect(ctx, x, y, pillW, pillH, pillH / 2);
  ctx.fillStyle = 'rgba(20, 12, 18, 0.72)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(229, 185, 90, 0.42)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const dotStartX = x + 22;
  const midY = y + pillH / 2;
  ctx.fillStyle = '#e5b95a';
  for (let d = 0; d < 3; d++) {
    ctx.beginPath();
    ctx.arc(dotStartX + d * 10, midY, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.fillText(label, dotStartX + 34, midY + 1);
  ctx.restore();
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

function drawSongProgressBar(ctx, x, y, width, timeSec, startSec, endSec, totalDuration, isClassic, palette) {
  const clipSpan = Math.max(0.5, endSec - startSec);
  const progress = Math.max(0, Math.min(1, (timeSec - startSec) / clipSpan));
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

  // Timestamps
  ctx.shadowBlur = 0;
  ctx.font = `600 17px ${FONT_UI}`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText(formatTs(timeSec), x, y + 14);

  const displayEnd = endSec > 0 ? endSec : totalDuration;
  ctx.textAlign = 'right';
  ctx.fillText(formatTs(displayEnd), x + width, y + 14);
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

function drawBannerPill(ctx, cx, y, text, alpha = 1, accentGold = true) {
  if (!text || alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  ctx.font = `600 20px ${FONT_ETHIOPIC}`;
  const textW = ctx.measureText(text).width;
  const pillW = Math.min(920, textW + 52);
  const pillH = 42;
  const x = cx - pillW / 2;

  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 4;
  drawRoundedRect(ctx, x, y, pillW, pillH, pillH / 2);
  ctx.fillStyle = 'rgba(14, 10, 16, 0.78)';
  ctx.fill();

  ctx.shadowBlur = 0;
  ctx.strokeStyle = accentGold ? 'rgba(229, 185, 90, 0.45)' : 'rgba(255, 255, 255, 0.28)';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  ctx.fillStyle = accentGold ? '#fce7b2' : '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(text, cx, y + pillH / 2 + 1, pillW - 28);
  ctx.restore();
}

export function createVideoScene({
  createCanvas,
  targetCanvas = null,
  track,
  coverImg = null,
  elmIconImg = null,
  palette = null,
  format = '9x16',
  theme = 'theme-apple-kinetic',
  startSec = 0,
  endSec = 0,
  onlyClipLyrics = true,
  renderOptions = null
}) {
  const isVertical = format !== '16x9';
  const resolvedTheme = theme === 'theme-ethio-classic' ? 'theme-ethio-classic' : 'theme-apple-kinetic';
  const isClassic = resolvedTheme === 'theme-ethio-classic';
  const W = isVertical ? 1080 : 1920;
  const H = isVertical ? 1920 : 1080;

  const opts = renderOptions && typeof renderOptions === 'object' ? renderOptions : {};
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
  const hookText = String(opts.hookText || '').trim().slice(0, 90);
  const pbMode = opts.progressBarMode || 'auto';
  const showProgressBar = pbMode === 'on' || (pbMode === 'auto' && !isVertical);

  const canvas = targetCanvas || createCanvas(W, H);
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
  const ctx = canvas.getContext('2d');

  const resolvedPalette = palette || extractCoverPalette(createCanvas, coverImg);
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

  const extraHookY = hookText ? 46 : 0;
  const extraSubY = artistSub ? 28 : 0;
  const headerStartY = 380 + extraHookY;
  const progressBarY = 484 + extraHookY + extraSubY;
  const verticalLyricsTop = showProgressBar ? (progressBarY + 56) : (508 + extraHookY + extraSubY);

  const lyricsBox = isVertical
    ? {
        x: 44,
        y: verticalLyricsTop,
        w: W - 140,
        h: H - verticalLyricsTop - 264
      }
    : { x: 88, y: 235, w: 1030, h: H - 235 - 110 };

  const lyricsCanvas = createCanvas(lyricsBox.w, lyricsBox.h);
  const lctx = lyricsCanvas.getContext('2d');

  const fadeMask = lctx.createLinearGradient(0, 0, 0, lyricsBox.h);
  fadeMask.addColorStop(0, 'rgba(0, 0, 0, 0)');
  fadeMask.addColorStop(0.13, 'rgba(0, 0, 0, 1)');
  fadeMask.addColorStop(0.87, 'rgba(0, 0, 0, 1)');
  fadeMask.addColorStop(1, 'rgba(0, 0, 0, 0)');

  const fullParsed = LyricsParser.parse(track.lrc || '');
  const parsedLyrics = filterLyricsForRange(fullParsed, startSec, endSec, onlyClipLyrics);

  const baseFontPx = Math.round((isVertical ? 40 : 42) * fontScale);
  const activeScale = isVertical ? 1.15 : 1.18;
  const lineHeight = Math.round(baseFontPx * 1.42);
  const blockGap = Math.round((isVertical ? 32 : 34) * fontScale);

  const measureCtx = createCanvas(10, 10).getContext('2d');
  measureCtx.font = `700 ${Math.round(baseFontPx * activeScale)}px ${FONT_ETHIOPIC}`;
  const maxTextWidth = isVertical ? (lyricsBox.w - 84) : (lyricsBox.w - 110);

  const lyricBlocks = [];
  let cursorY = 0;
  for (let i = 0; i < parsedLyrics.length; i++) {
    const item = parsedLyrics[i];
    const displayText = showTimestamps ? `[${formatTs(item.time)}] ${item.text}` : item.text;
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
  const vinylSize = isVertical ? (isClassic ? 182 : 164) : (isClassic ? 450 : 380);
  const vinylSprite = createVinylSprite(createCanvas, vinylSize, coverImg, isClassic);
  const sleeveSize = isVertical ? 182 : 410;
  const sleeveSprite = !isClassic ? createSleeveSprite(createCanvas, sleeveSize, isVertical ? 26 : 30, coverImg, resolvedPalette) : null;
  const particles = particlesEnabled ? createParticles(W, H, 82) : [];
  const grainTile = filmGrainEnabled ? createGrainTileSprite(createCanvas) : null;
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

  function renderFrame(timeSec, deltaMs = 16.67, snap = false, energyInput = null) {
    if (snap) snapToTime(timeSec);

    const clipElapsed = Math.max(0, timeSec - startSec);
    const clipSpan = Math.max(0.5, effectiveEndSec - startSec);
    const clipRemaining = Math.max(0, effectiveEndSec - timeSec);

    // Smooth intro fade/settle (0..1.1s) and optional outro CTA fade-in (last 2.8s)
    const introProgress = Math.min(1, clipElapsed / 1.0);
    const introAlpha = 0.25 + 0.75 * (1 - Math.pow(1 - introProgress, 3));
    const introShiftY = (1 - introProgress) * 14;
    const outroAlpha = (endCardEnabled && clipSpan >= 6 && clipRemaining < 2.8)
      ? Math.max(0, Math.min(1, (2.8 - clipRemaining) / 1.1))
      : 0;

    // Audio-reactive energy (real PCM energy in cloud render, or subtle synthetic musical swell in preview)
    const rawEnergy = typeof energyInput === 'number' && isFinite(energyInput)
      ? Math.max(0, Math.min(1, energyInput))
      : (0.28 + 0.22 * Math.sin(timeSec * 2.6) + 0.12 * Math.sin(timeSec * 5.1));
    const energy = audioReactive ? rawEnergy : 0;

    drawBackdrop(ctx, W, H, resolvedTheme, resolvedPalette, timeSec, classicBroadcast, energy);
    if (particlesEnabled) {
      stepAndDrawParticles(ctx, particles, W, H, snap ? 0 : deltaMs, energy);
    }

    const spinAngle = (timeSec / 22) * Math.PI * 2;
    const artPulseScale = 1 + energy * 0.024;
    const sleeveBobY = isClassic ? 0 : Math.sin(timeSec * 1.15) * 3.5;

    ctx.save();
    ctx.globalAlpha = introAlpha;
    if (isVertical) {
      if (watermarkSprite) {
        ctx.drawImage(watermarkSprite, (W - watermarkSprite.width) / 2, hookText ? 54 : 64);
      }

      if (hookText) {
        const hookAlpha = clipSpan > 16 && clipElapsed > 6.5
          ? Math.max(0, 1 - (clipElapsed - 6.5) / 1.0)
          : 1;
        drawBannerPill(ctx, W / 2, 114, hookText, hookAlpha, true);
      }

      const artCenterX = W / 2;
      const artCenterY = (hookText ? 294 : 246) + introShiftY + sleeveBobY;
      const discCenterX = isClassic ? artCenterX : (artCenterX + 46);
      if (audioReactive || spectrumRing) {
        drawAudioReactiveDiscHalo(ctx, discCenterX, artCenterY, vinylSize / 2, timeSec, energy, isClassic, resolvedPalette, spectrumRing);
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
        drawSleeveSheen(ctx, -sleeveSize / 2, -sleeveSize / 2, sleeveSize, 26, timeSec);
        ctx.restore();
      }

      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.82)';
      ctx.shadowBlur = 16;
      let headerY = headerStartY + introShiftY;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.font = `600 28px ${FONT_ETHIOPIC}`;
      ctx.fillText(artistMain, W / 2, headerY, W - 120);
      headerY += 36;
      if (artistSub) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.68)';
        ctx.font = `600 18px ${FONT_UI}`;
        ctx.fillText(artistSub.toUpperCase(), W / 2, headerY, W - 120);
        headerY += 28;
      }
      ctx.fillStyle = '#ffffff';
      ctx.font = `700 38px ${FONT_ETHIOPIC}`;
      ctx.fillText(songTitle, W / 2, headerY + 2, W - 110);
      ctx.restore();

      if (showProgressBar) {
        drawSongProgressBar(
          ctx,
          (W - 460) / 2,
          progressBarY + introShiftY,
          460,
          timeSec,
          startSec,
          effectiveEndSec,
          track.duration || effectiveEndSec,
          isClassic,
          resolvedPalette
        );
      }
    } else {
      ctx.save();
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.82)';
      ctx.shadowBlur = 16;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
      ctx.font = `600 32px ${FONT_ETHIOPIC}`;
      ctx.fillText(artistMain, 96, 56 + introShiftY, 1020);
      let titleY = 98 + introShiftY;
      if (artistSub) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.68)';
        ctx.font = `600 20px ${FONT_UI}`;
        ctx.fillText(artistSub.toUpperCase(), 96, titleY, 1020);
        titleY += 30;
      }
      ctx.fillStyle = '#ffffff';
      ctx.font = `800 48px ${FONT_ETHIOPIC}`;
      ctx.fillText(songTitle, 96, titleY, 1020);
      ctx.restore();

      if (isClassic && classicBroadcast) {
        drawStudioBeacon(ctx, 1396, 62, timeSec);
      }
      if (hookText) {
        const hookAlpha = clipSpan > 16 && clipElapsed > 6.5
          ? Math.max(0, 1 - (clipElapsed - 6.5) / 1.0)
          : 1;
        drawBannerPill(ctx, 1500, 118, hookText, hookAlpha, true);
      }

      const rightCenterX = isClassic ? 1500 : 1470;
      const rightCenterY = 460 + introShiftY + sleeveBobY;
      const discCenterX = isClassic ? rightCenterX : (rightCenterX + 125);
      if (audioReactive || spectrumRing) {
        drawAudioReactiveDiscHalo(ctx, discCenterX, rightCenterY, vinylSize / 2, timeSec, energy, isClassic, resolvedPalette, spectrumRing);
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
        drawSleeveSheen(ctx, -sleeveSize / 2, -sleeveSize / 2, sleeveSize, 30, timeSec);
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
          timeSec,
          startSec,
          effectiveEndSec,
          track.duration || effectiveEndSec,
          isClassic,
          resolvedPalette
        );
      }

      if (watermarkSprite) {
        ctx.drawImage(watermarkSprite, 64, H - watermarkSprite.height - 32);
      }
    }
    ctx.restore();

    if (lyricBlocks.length > 0) {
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
        const weight = a > 0.35 ? '700' : '600';
        lctx.font = `${weight} ${baseFontPx}px ${FONT_ETHIOPIC}`;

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
          const lw = lctx.measureText(block.lines[li]).width;
          if (lw > maxLineW) maxLineW = lw;
          lctx.fillText(block.lines[li], 0, firstLineY + li * lineHeight);
          if (highContrastEnabled && a > 0.12) {
            lctx.save();
            lctx.shadowOffsetY = 0;
            lctx.shadowColor = isClassic
              ? (classicBroadcast ? `rgba(229, 185, 90, ${(0.42 * a).toFixed(2)})` : `rgba(220, 50, 60, ${(0.45 * a).toFixed(2)})`)
              : `rgba(255, 255, 255, ${(0.36 * a).toFixed(2)})`;
            lctx.shadowBlur = 20 * a;
            lctx.fillText(block.lines[li], 0, firstLineY + li * lineHeight);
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
          const firstW = lctx.measureText(block.lines[0]).width;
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

      const nextLyric = activeIdx + 1 < parsedLyrics.length ? parsedLyrics[activeIdx + 1] : null;
      const gapStart = activeIdx >= 0 ? parsedLyrics[activeIdx].time : 0;
      if (nextLyric && nextLyric.time - gapStart >= 6 && nextLyric.time - timeSec > 3.2 && (activeIdx === -1 || timeSec - gapStart > 3.5)) {
        const rem = Math.ceil(nextLyric.time - timeSec);
        const cueX = isVertical ? W / 2 : (lyricsBox.x + lyricsBox.w / 2);
        const cueY = isVertical ? (lyricsBox.y - 4) : (lyricsBox.y + 8);
        drawInstrumentalCue(ctx, cueX, cueY, rem);
      }
    }

    if (outroAlpha > 0.01) {
      if (isVertical) {
        drawBannerPill(ctx, W / 2, H - 256, 'Full Mezmur on YouTube & ELM • @EthioLyricsMedia', outroAlpha, true);
      } else {
        drawBannerPill(ctx, 590, H - 110, 'Ethio Lyrics Media • Subscribe for more Mezmur', outroAlpha, true);
      }
    }

    if (grainPattern) {
      const ox = Math.floor((timeSec * 37) % 256);
      const oy = Math.floor((timeSec * 53) % 256);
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
