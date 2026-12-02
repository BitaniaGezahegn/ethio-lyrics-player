#!/usr/bin/env node
/**
 * High-Speed Native Skia Canvas + FFmpeg Video Renderer
 * Renders Kinetic Canvas (default) and 1999 Classic themes directly via @napi-rs/canvas
 * and pipes raw RGBA frames into FFmpeg (no headless browser overhead).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas';
import { LyricsParser } from '../js/lyrics-parser.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const FIREBASE_PROJECT_ID = 'ethio-lyrics-player';

const FONT_ETHIOPIC = '"Noto Sans Ethiopic", "Abyssinica SIL", "Inter", sans-serif';
const FONT_UI = '"Inter", "Noto Sans Ethiopic", sans-serif';

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (!key.startsWith('--')) continue;
    const name = key.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      args[name] = next;
      i++;
    } else {
      args[name] = 'true';
    }
  }
  return args;
}

function sanitizeFileSlug(value, fallback = 'mezmur') {
  const clean = String(value || fallback)
    .normalize('NFKD')
    .replace(/[^\w.-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return clean || fallback;
}

function decodeFirestoreField(field) {
  if (!field || typeof field !== 'object') return '';
  if ('stringValue' in field) return field.stringValue;
  if ('integerValue' in field) return Number(field.integerValue);
  if ('doubleValue' in field) return Number(field.doubleValue);
  if ('booleanValue' in field) return Boolean(field.booleanValue);
  if ('arrayValue' in field) {
    return (field.arrayValue.values || []).map(decodeFirestoreField);
  }
  return '';
}

async function fetchTrackFromFirestore(trackId) {
  const url = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/tracks/${encodeURIComponent(trackId)}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Firestore track lookup failed (${res.status}) for trackId=${trackId}`);
  }
  const doc = await res.json();
  const fields = doc.fields || {};
  const out = { id: trackId };
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeFirestoreField(v);
  }
  return out;
}

async function downloadFile(url, destPath) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to download ${url}: ${res.status} ${res.statusText}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(destPath, buf);
  return destPath;
}

function probeAudioDuration(filePath) {
  try {
    const out = execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
      { encoding: 'utf8' }
    ).trim();
    const sec = Number(out);
    return isFinite(sec) && sec > 0 ? sec : 0;
  } catch {
    return 0;
  }
}

function registerFonts() {
  const homeFonts = path.join(os.homedir(), '.local', 'share', 'fonts');
  const fontDirs = [
    homeFonts,
    path.join(ROOT, 'fonts'),
    '/usr/share/fonts/truetype/noto',
    '/usr/share/fonts/truetype',
    'C:\\Windows\\Fonts'
  ];

  const candidates = [
    { file: 'NotoSansEthiopic-Regular.ttf', family: 'Noto Sans Ethiopic' },
    { file: 'NotoSansEthiopic-Bold.ttf', family: 'Noto Sans Ethiopic' },
    { file: 'NotoSansEthiopic.ttf', family: 'Noto Sans Ethiopic' },
    { file: 'AbyssinicaSIL-Regular.ttf', family: 'Abyssinica SIL' },
    { file: 'Inter-Regular.ttf', family: 'Inter' },
    { file: 'Inter-Bold.ttf', family: 'Inter' },
    { file: 'ebrima.ttf', family: 'Noto Sans Ethiopic' },
    { file: 'ebrimabd.ttf', family: 'Noto Sans Ethiopic' },
    { file: 'arial.ttf', family: 'Inter' },
    { file: 'arialbd.ttf', family: 'Inter' }
  ];

  let registered = 0;
  for (const dir of fontDirs) {
    if (!fs.existsSync(dir)) continue;
    for (const c of candidates) {
      const fullPath = path.join(dir, c.file);
      if (fs.existsSync(fullPath)) {
        try {
          GlobalFonts.registerFromPath(fullPath, c.family);
          registered++;
        } catch { }
      }
    }
  }
  console.log(`Registered ${registered} font file(s). Available families: ${GlobalFonts.families.length}`);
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

function extractCoverPalette(coverImg) {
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
  if (!img) {
    const grad = ctx.createLinearGradient(x, y, x + w, y + h);
    grad.addColorStop(0, '#2a1622');
    grad.addColorStop(1, '#110a12');
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, w, h);
    return;
  }
  const iw = img.width || w;
  const ih = img.height || h;
  const scale = Math.max(w / iw, h / ih);
  const sw = w / scale;
  const sh = h / scale;
  const sx = (iw - sw) / 2;
  const sy = (ih - sh) / 2;
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

function createVinylSprite(diameter, coverImg, isClassic) {
  const pad = 48;
  const size = diameter + pad * 2;
  const c = createCanvas(size, size);
  const ctx = c.getContext('2d');
  const cx = size / 2;
  const cy = size / 2;
  const r = diameter / 2;

  // Drop shadow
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
    // 1999 Classic: Full-bleed circular cover artwork inside white ring
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r - 4, 0, Math.PI * 2);
    ctx.clip();
    drawCoverImageCropped(ctx, coverImg, cx - r, cy - r, diameter, diameter);
    ctx.restore();

    // Subtle vinyl sheen + concentric rings
    const sheen = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
    sheen.addColorStop(0, 'rgba(255,255,255,0.16)');
    sheen.addColorStop(0.5, 'rgba(255,255,255,0.0)');
    sheen.addColorStop(1, 'rgba(0,0,0,0.22)');
    ctx.fillStyle = sheen;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 4, 0, Math.PI * 2);
    ctx.fill();

    // Crisp outer rim
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 2, 0, Math.PI * 2);
    ctx.stroke();

    // Center spindle hole
    ctx.fillStyle = '#180608';
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(10, diameter * 0.055), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.lineWidth = 2;
    ctx.stroke();
  } else {
    // Kinetic Canvas: Dark grooved vinyl disc with circular center label
    const discGrad = ctx.createRadialGradient(cx, cy, r * 0.25, cx, cy, r);
    discGrad.addColorStop(0, '#18181b');
    discGrad.addColorStop(0.6, '#0d0d10');
    discGrad.addColorStop(1, '#1f1f25');
    ctx.fillStyle = discGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    // Vinyl grooves
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    for (let gr = r * 0.44; gr < r - 6; gr += 6) {
      ctx.beginPath();
      ctx.arc(cx, cy, gr, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Metallic sheen highlights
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

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 1, 0, Math.PI * 2);
    ctx.stroke();

    // Center artwork label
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

    // Center spindle hole
    ctx.fillStyle = '#070709';
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(8, diameter * 0.045), 0, Math.PI * 2);
    ctx.fill();
  }

  return c;
}

function createSleeveSprite(size, radius, coverImg, palette) {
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

function createWatermarkSprite(elmIconImg) {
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

  if (elmIconImg) {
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
        // Break oversized single token gracefully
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

function getLyricsFontScale(fontSizePref) {
  switch (fontSizePref) {
    case 'compact': return 0.84;
    case 'large': return 1.14;
    case 'xlarge': return 1.28;
    default: return 1.0;
  }
}

function formatTs(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function drawBackdrop(ctx, W, H, theme, palette, timeSec) {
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
    return;
  }

  // Kinetic Canvas: Dark base + smoothly breathing radial color orbs
  const baseGrad = ctx.createRadialGradient(
    W * 0.5, H * 0.5, 0,
    W * 0.5, H * 0.5, Math.max(W, H) * 0.78
  );
  baseGrad.addColorStop(0, `rgb(${palette.dark.r}, ${palette.dark.g}, ${palette.dark.b})`);
  baseGrad.addColorStop(1, '#030712');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, W, H);

  const phase = (timeSec / 24) * Math.PI * 2;
  const dx1 = Math.sin(phase) * (W * 0.06);
  const dy1 = Math.cos(phase * 0.8) * (H * 0.05);
  const orb1 = ctx.createRadialGradient(
    W * 0.20 + dx1, H * 0.26 + dy1, 0,
    W * 0.20 + dx1, H * 0.26 + dy1, Math.max(W, H) * 0.54
  );
  orb1.addColorStop(0, `rgba(${palette.primary.r}, ${palette.primary.g}, ${palette.primary.b}, 0.50)`);
  orb1.addColorStop(1, `rgba(${palette.primary.r}, ${palette.primary.g}, ${palette.primary.b}, 0)`);
  ctx.fillStyle = orb1;
  ctx.fillRect(0, 0, W, H);

  const dx2 = Math.cos(phase * 0.9) * (W * 0.06);
  const dy2 = Math.sin(phase * 0.7) * (H * 0.05);
  const orb2 = ctx.createRadialGradient(
    W * 0.80 + dx2, H * 0.74 + dy2, 0,
    W * 0.80 + dx2, H * 0.74 + dy2, Math.max(W, H) * 0.56
  );
  orb2.addColorStop(0, `rgba(${palette.secondary.r}, ${palette.secondary.g}, ${palette.secondary.b}, 0.44)`);
  orb2.addColorStop(1, `rgba(${palette.secondary.r}, ${palette.secondary.g}, ${palette.secondary.b}, 0)`);
  ctx.fillStyle = orb2;
  ctx.fillRect(0, 0, W, H);
}

function createParticles(W, H, count = 80) {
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

function stepAndDrawParticles(ctx, particles, W, H, deltaMs) {
  const stepScale = Math.max(0.05, deltaMs / 42);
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

async function renderFormat({
  track,
  coverImg,
  elmIconImg,
  palette,
  audioPath,
  format,
  theme,
  fps,
  startSec,
  endSec,
  outputMp4Path
}) {
  const isVertical = format === '9x16';
  const isClassic = theme === 'theme-ethio-classic';
  const W = isVertical ? 1080 : 1920;
  const H = isVertical ? 1920 : 1080;

  const clipDurationSec = Math.max(0.5, endSec - startSec);
  const totalFrames = Math.max(1, Math.ceil(clipDurationSec * fps));
  const deltaMs = 1000 / fps;

  console.log(`\n=== Native Skia Canvas Render: ${format} (${W}x${H}) | ${theme} | ${totalFrames} frames @ ${fps} FPS | ${startSec.toFixed(1)}s -> ${endSec.toFixed(1)}s ===`);

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');

  // Lyrics layout metrics
  const prefs = track.lyricsPrefs || {};
  const bulletEnabled = Boolean(prefs.bulletEnabled);
  const showTimestamps = Boolean(prefs.showTimestamps);
  const fontScale = getLyricsFontScale(prefs.fontSize);

  const lyricsBox = isVertical
    ? { x: 44, y: 515, w: W - 140, h: H - 515 - 264 } // TikTok/Shorts safe zone: clears top header & bottom 264px + right 96px
    : { x: 88, y: 235, w: 1030, h: H - 235 - 110 };

  const lyricsCanvas = createCanvas(lyricsBox.w, lyricsBox.h);
  const lctx = lyricsCanvas.getContext('2d');

  const fadeMask = lctx.createLinearGradient(0, 0, 0, lyricsBox.h);
  fadeMask.addColorStop(0, 'rgba(0, 0, 0, 0)');
  fadeMask.addColorStop(0.13, 'rgba(0, 0, 0, 1)');
  fadeMask.addColorStop(0.87, 'rgba(0, 0, 0, 1)');
  fadeMask.addColorStop(1, 'rgba(0, 0, 0, 0)');

  // Parse & measure lyrics blocks
  const parsedLyrics = LyricsParser.parse(track.lrc || '');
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

  // Sprites
  const watermarkSprite = createWatermarkSprite(elmIconImg);
  const vinylSize = isVertical ? (isClassic ? 182 : 164) : (isClassic ? 450 : 380);
  const vinylSprite = createVinylSprite(vinylSize, coverImg, isClassic);
  const sleeveSize = isVertical ? 182 : 410;
  const sleeveSprite = !isClassic ? createSleeveSprite(sleeveSize, isVertical ? 26 : 30, coverImg, palette) : null;
  const particles = createParticles(W, H, 82);

  // Header metadata values
  const artistMain = track.artist || 'Unknown Zemari';
  const hasDistinctEn = track.artistEn && track.artistEn.trim().toLowerCase() !== artistMain.trim().toLowerCase();
  const artistSub = hasDistinctEn ? track.artistEn.trim() : '';
  const songTitle = track.title || 'Untitled Mezmur';
  const albumTag = `${track.album || 'Single'}  |  ${track.year || '2024'}`;

  // Pre-warm particle & scroll/animation state to startSec
  const activeness = new Float32Array(lyricBlocks.length);
  const nearness = new Float32Array(lyricBlocks.length);
  const initialIdx = LyricsParser.getActiveIndex(parsedLyrics, startSec);
  if (initialIdx >= 0) {
    activeness[initialIdx] = 1;
    if (initialIdx - 1 >= 0) nearness[initialIdx - 1] = 1;
    if (initialIdx + 1 < lyricBlocks.length) nearness[initialIdx + 1] = 1;
  } else if (lyricBlocks.length > 0) {
    nearness[0] = 1;
  }
  let scrollY = lyricBlocks.length > 0
    ? lyricBlocks[Math.max(0, initialIdx)].centerY - lyricsBox.h / 2
    : 0;

  // FFmpeg setup with smooth raised-sine audio fade-in & fade-out
  const fadeInSec = startSec > 0.5
    ? Math.min(1.5, clipDurationSec * 0.15)
    : Math.min(0.4, clipDurationSec * 0.05);
  const fadeOutSec = Math.min(2.2, clipDurationSec * 0.2);
  const fadeOutStart = Math.max(0, clipDurationSec - fadeOutSec);
  const audioFilter = `afade=t=in:st=0:d=${fadeInSec.toFixed(3)}:curve=qsin,afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${fadeOutSec.toFixed(3)}:curve=qsin`;

  const ffmpegArgs = [
    '-y',
    '-f', 'rawvideo',
    '-vcodec', 'rawvideo',
    '-pix_fmt', 'rgba',
    '-s', `${W}x${H}`,
    '-r', String(fps),
    '-i', 'pipe:0',
    '-ss', startSec.toFixed(3),
    '-t', clipDurationSec.toFixed(3),
    '-i', audioPath,
    '-map', '0:v:0',
    '-map', '1:a:0',
    '-af', audioFilter,
    '-c:v', 'libx264',
    '-preset', 'fast',
    '-crf', '18',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-ar', '48000',
    '-movflags', '+faststart',
    '-shortest',
    outputMp4Path
  ];

  const ffmpegProc = spawn('ffmpeg', ffmpegArgs, { stdio: ['pipe', 'inherit', 'pipe'] });
  let ffmpegStderr = '';
  ffmpegProc.stderr.on('data', (chunk) => {
    ffmpegStderr += chunk.toString();
  });
  const ffmpegDone = new Promise((resolve, reject) => {
    ffmpegProc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg exited with code ${code}\n${ffmpegStderr.slice(-1500)}`));
    });
    ffmpegProc.on('error', reject);
  });

  const activeEase = 1 - Math.exp(-deltaMs / 130);
  const scrollEase = 1 - Math.exp(-deltaMs / 165);
  const logStep = Math.max(1, Math.floor(totalFrames / 20));
  const t0 = Date.now();

  for (let frame = 0; frame < totalFrames; frame++) {
    const timeSec = startSec + (frame / fps);

    // 1. Animated theme backdrop + HD particles
    drawBackdrop(ctx, W, H, theme, palette, timeSec);
    stepAndDrawParticles(ctx, particles, W, H, deltaMs);

    // 2. Artwork Showcase (Kinetic Canvas 3D Sleeve + Spinning Vinyl, or 1999 Classic Spinning Disc)
    const spinAngle = (timeSec / 22) * Math.PI * 2;
    if (isVertical) {
      // Top-center safe-zone watermark
      ctx.drawImage(watermarkSprite, (W - watermarkSprite.width) / 2, 86);

      const artCenterX = W / 2;
      const artCenterY = 250;
      if (isClassic) {
        ctx.save();
        ctx.translate(artCenterX, artCenterY);
        ctx.rotate(spinAngle);
        ctx.drawImage(vinylSprite, -vinylSprite.width / 2, -vinylSprite.height / 2);
        ctx.restore();
      } else {
        // Kinetic Canvas vertical: sleeve centered with vinyl peeking out right
        ctx.save();
        ctx.translate(artCenterX + 46, artCenterY);
        ctx.rotate(spinAngle);
        ctx.drawImage(vinylSprite, -vinylSprite.width / 2, -vinylSprite.height / 2);
        ctx.restore();
        ctx.drawImage(sleeveSprite, artCenterX - sleeveSprite.width / 2 - 12, artCenterY - sleeveSprite.height / 2);
      }

      // Artist & Song Title centered below artwork
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.78)';
      ctx.shadowBlur = 14;
      let headerY = 368;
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
    } else {
      // 16:9 Landscape header (top-left)
      ctx.save();
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.78)';
      ctx.shadowBlur = 16;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
      ctx.font = `600 32px ${FONT_ETHIOPIC}`;
      ctx.fillText(artistMain, 96, 56, 1020);
      let titleY = 98;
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

      // Right column artwork showcase
      const rightCenterX = isClassic ? 1500 : 1470;
      const rightCenterY = 475;
      if (isClassic) {
        ctx.save();
        ctx.translate(rightCenterX, rightCenterY);
        ctx.rotate(spinAngle);
        ctx.drawImage(vinylSprite, -vinylSprite.width / 2, -vinylSprite.height / 2);
        ctx.restore();
      } else {
        // Kinetic Canvas: Spinning vinyl sliding out right behind 3D sleeve
        ctx.save();
        ctx.translate(rightCenterX + 125, rightCenterY);
        ctx.rotate(spinAngle);
        ctx.drawImage(vinylSprite, -vinylSprite.width / 2, -vinylSprite.height / 2);
        ctx.restore();
        ctx.drawImage(sleeveSprite, rightCenterX - sleeveSprite.width / 2 - 42, rightCenterY - sleeveSprite.height / 2);
      }

      // Album | Year glass pill below disc
      ctx.save();
      ctx.font = `600 24px ${FONT_ETHIOPIC}`;
      const tagW = Math.min(540, ctx.measureText(albumTag).width + 64);
      const tagH = 50;
      const tagX = rightCenterX - tagW / 2;
      const tagY = 748;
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

      // Bottom-left watermark
      ctx.drawImage(watermarkSprite, 64, H - watermarkSprite.height - 32);
    }

    // 3. Smooth Subpixel Synced Lyrics
    if (lyricBlocks.length > 0) {
      const activeIdx = LyricsParser.getActiveIndex(parsedLyrics, timeSec);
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
        const opacity = 0.30 + n * 0.44 + a * 0.70;
        const clampedAlpha = Math.min(1, opacity);
        const scale = 0.94 + n * 0.03 + a * (activeScale - 0.94);

        lctx.save();
        const anchorX = isVertical ? lyricsBox.w / 2 : 38;
        lctx.translate(anchorX, drawCenterY);
        lctx.scale(scale, scale);

        lctx.textAlign = isVertical ? 'center' : 'left';
        lctx.textBaseline = 'middle';
        const weight = a > 0.35 ? '700' : '600';
        lctx.font = `${weight} ${baseFontPx}px ${FONT_ETHIOPIC}`;

        if (a > 0.08) {
          lctx.shadowColor = isClassic
            ? `rgba(220, 50, 60, ${(0.45 * a).toFixed(2)})`
            : `rgba(255, 255, 255, ${(0.34 * a).toFixed(2)})`;
          lctx.shadowBlur = 18 * a;
        } else {
          lctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
          lctx.shadowBlur = 8;
        }

        if (isClassic) {
          const r = 255;
          const gb = Math.round(235 + 20 * a);
          lctx.fillStyle = `rgba(${r}, ${gb}, ${gb}, ${clampedAlpha.toFixed(3)})`;
        } else {
          lctx.fillStyle = `rgba(255, 255, 255, ${clampedAlpha.toFixed(3)})`;
        }

        const firstLineY = -((block.lines.length - 1) * lineHeight) / 2;
        for (let li = 0; li < block.lines.length; li++) {
          lctx.fillText(block.lines[li], 0, firstLineY + li * lineHeight);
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

      // Soft top & bottom fade mask
      lctx.save();
      lctx.globalCompositeOperation = 'destination-in';
      lctx.fillStyle = fadeMask;
      lctx.fillRect(0, 0, lyricsBox.w, lyricsBox.h);
      lctx.restore();

      ctx.drawImage(lyricsCanvas, lyricsBox.x, lyricsBox.y);

      // Instrumental cue pill for long gaps
      const nextLyric = activeIdx + 1 < parsedLyrics.length ? parsedLyrics[activeIdx + 1] : null;
      const gapStart = activeIdx >= 0 ? parsedLyrics[activeIdx].time : 0;
      if (nextLyric && nextLyric.time - gapStart >= 6 && nextLyric.time - timeSec > 3.2 && (activeIdx === -1 || timeSec - gapStart > 3.5)) {
        const rem = Math.ceil(nextLyric.time - timeSec);
        const cueX = isVertical ? W / 2 : (lyricsBox.x + lyricsBox.w / 2);
        const cueY = isVertical ? (lyricsBox.y - 4) : (lyricsBox.y + 8);
        drawInstrumentalCue(ctx, cueX, cueY, rem);
      }
    }

    // 4. Pipe raw RGBA framebuffer directly to FFmpeg
    const rawPixels = canvas.data();
    const frameBuf = Buffer.from(rawPixels.buffer, rawPixels.byteOffset, rawPixels.byteLength);
    const canWrite = ffmpegProc.stdin.write(frameBuf);
    if (!canWrite) {
      await new Promise((resolve) => ffmpegProc.stdin.once('drain', resolve));
    }

    if (frame % logStep === 0 || frame === totalFrames - 1) {
      const pct = Math.round(((frame + 1) / totalFrames) * 100);
      const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
      console.log(`[${format}] Frame ${frame + 1}/${totalFrames} (${pct}%) | ${elapsedSec}s elapsed`);
    }
  }

  ffmpegProc.stdin.end();
  await ffmpegDone;
  console.log(`Finished ${format}: ${outputMp4Path} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

async function main() {
  registerFonts();

  const args = parseCliArgs(process.argv.slice(2));
  const jobId = args['job-id'] || process.env.JOB_ID || `render_${Date.now()}`;
  const jobUrl = args['job-url'] || process.env.JOB_URL || '';
  const trackId = args['track-id'] || process.env.TRACK_ID || '';
  const outDir = path.resolve(args['out-dir'] || process.env.OUT_DIR || path.join(ROOT, 'render-output'));
  fs.mkdirSync(outDir, { recursive: true });

  let jobSpec = {};
  if (jobUrl) {
    console.log(`Fetching job spec from ${jobUrl}...`);
    const res = await fetch(jobUrl);
    if (!res.ok) throw new Error(`Failed to fetch job spec (${res.status}) from ${jobUrl}`);
    jobSpec = await res.json();
  } else if (trackId) {
    console.log(`Fetching track metadata from Firestore for trackId=${trackId}...`);
    const docTrack = await fetchTrackFromFirestore(trackId);
    jobSpec = {
      trackId,
      title: docTrack.title || 'Untitled Mezmur',
      artist: docTrack.artist || '',
      artistEn: docTrack.artistEn || '',
      album: docTrack.album || '',
      year: docTrack.year || '',
      audioUrl: docTrack.audio || docTrack.audioUrl || '',
      coverUrl: docTrack.cover || docTrack.coverUrl || '',
      lrc: docTrack.lrc || '',
      duration: Number(docTrack.duration) || 180
    };
  } else {
    throw new Error('Either --job-url or --track-id must be provided.');
  }

  const audioUrl = jobSpec.audioUrl || jobSpec.audio;
  if (!audioUrl) throw new Error('Track has no audioUrl.');

  const formatInput = args.format || process.env.FORMAT || jobSpec.format || '9x16';
  const formats = formatInput === 'both' ? ['9x16', '16x9'] : [formatInput === '16x9' ? '16x9' : '9x16'];
  const rawTheme = args.theme || process.env.THEME || jobSpec.theme || 'theme-apple-kinetic';
  const theme = rawTheme === 'theme-ethio-classic' ? 'theme-ethio-classic' : 'theme-apple-kinetic';
  const fps = Number(args.fps || process.env.FPS || jobSpec.fps) === 30 ? 30 : 60;

  const tmpDir = fs.mkdtempSync(path.join(outDir, 'tmp-'));
  const audioExt = path.extname(new URL(audioUrl).pathname) || '.mp3';
  const audioPath = path.join(tmpDir, `audio${audioExt}`);
  console.log(`Downloading R2 audio: ${audioUrl}`);
  await downloadFile(audioUrl, audioPath);

  const probedDuration = probeAudioDuration(audioPath) || Number(jobSpec.duration) || 180;
  const startSec = Math.max(0, Number(args['start-sec'] ?? process.env.START_SEC ?? jobSpec.startSec ?? 0) || 0);
  const requestedEnd = Number(args['end-sec'] ?? process.env.END_SEC ?? jobSpec.endSec ?? probedDuration);
  const endSec = Math.min(probedDuration, isFinite(requestedEnd) && requestedEnd > startSec ? requestedEnd : probedDuration);

  let coverImg = null;
  const rawCoverUrl = jobSpec.coverUrl || jobSpec.cover || '';
  if (/^https?:\/\//i.test(rawCoverUrl)) {
    try {
      const coverRes = await fetch(rawCoverUrl);
      if (coverRes.ok) {
        const coverBuf = Buffer.from(await coverRes.arrayBuffer());
        coverImg = await loadImage(coverBuf);
        console.log(`Loaded cover artwork (${coverBuf.length} bytes)`);
      }
    } catch (coverErr) {
      console.warn('Cover artwork load failed, using fallback:', coverErr.message);
    }
  } else if (rawCoverUrl) {
    const localCoverPath = path.join(ROOT, rawCoverUrl.replace(/^\/+/, ''));
    if (fs.existsSync(localCoverPath)) {
      try { coverImg = await loadImage(localCoverPath); } catch { }
    }
  }

  let elmIconImg = null;
  try {
    const iconPath = path.join(ROOT, 'brand', 'elm-icon.svg');
    if (fs.existsSync(iconPath)) {
      elmIconImg = await loadImage(iconPath);
    }
  } catch { }

  const palette = extractCoverPalette(coverImg);
  const trackPayload = {
    id: jobSpec.trackId || trackId || jobId,
    title: jobSpec.title || 'Untitled Mezmur',
    artist: jobSpec.artist || '',
    artistEn: jobSpec.artistEn || '',
    album: jobSpec.album || '',
    year: jobSpec.year || '',
    lrc: jobSpec.lrc || '',
    duration: probedDuration,
    lyricsPrefs: jobSpec.lyricsPrefs || null
  };

  try {
    const slug = sanitizeFileSlug(trackPayload.title || trackPayload.id, 'mezmur');
    for (const fmt of formats) {
      const mp4Name = `${slug}_${fmt}_${jobId}.mp4`;
      const outputMp4Path = path.join(outDir, mp4Name);
      await renderFormat({
        track: trackPayload,
        coverImg,
        elmIconImg,
        palette,
        audioPath,
        format: fmt,
        theme,
        fps,
        startSec,
        endSec,
        outputMp4Path
      });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Render failed:', err);
  process.exit(1);
});
