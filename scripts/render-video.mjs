#!/usr/bin/env node
/**
 * Deterministic Headless Video Renderer (Playwright + FFmpeg)
 * Renders exact app themes frame-by-frame with zero real-time lag/jitter.
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const FIREBASE_PROJECT_ID = 'ethio-lyrics-player';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4'
};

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
  const url = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/public_tracks/${encodeURIComponent(trackId)}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Firestore public_tracks lookup failed (${res.status}) for trackId=${trackId}`);
  }
  const doc = await res.json();
  const fields = doc.fields || {};
  const out = { id: trackId };
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeFirestoreField(v);
  }
  return out;
}

function startStaticServer(rootDir, extraFiles = {}) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let relPath = decodeURIComponent(reqUrl.pathname);
      if (relPath === '/') relPath = '/index.html';

      if (extraFiles[relPath] && fs.existsSync(extraFiles[relPath].path)) {
        res.writeHead(200, {
          'Content-Type': extraFiles[relPath].contentType || 'image/jpeg',
          'Access-Control-Allow-Origin': '*'
        });
        fs.createReadStream(extraFiles[relPath].path).pipe(res);
        return;
      }

      const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
      const fullPath = path.join(rootDir, safePath);

      if (!fullPath.startsWith(rootDir) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }

      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Access-Control-Allow-Origin': '*'
      });
      fs.createReadStream(fullPath).pipe(res);
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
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

async function renderFormat({
  chromium,
  baseUrl,
  track,
  audioPath,
  format,
  theme,
  fps,
  startSec,
  endSec,
  outputMp4Path
}) {
  const isVertical = format === '9x16';
  const viewport = isVertical ? { width: 540, height: 960 } : { width: 1280, height: 720 };
  const deviceScaleFactor = isVertical ? 2 : 1.5; // 1080x1920 or 1920x1080

  const clipDurationSec = Math.max(0.5, endSec - startSec);
  const totalFrames = Math.max(1, Math.ceil(clipDurationSec * fps));
  const deltaMs = 1000 / fps;

  console.log(`\n=== Rendering ${format} (${viewport.width * deviceScaleFactor}x${viewport.height * deviceScaleFactor}) | ${totalFrames} frames @ ${fps} FPS | ${startSec.toFixed(1)}s -> ${endSec.toFixed(1)}s ===`);

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  });

  try {
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor
    });
    const page = await context.newPage();
    page.on('pageerror', (err) => {
      console.error('[Browser pageerror]', err.message || err);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        console.error('[Browser console error]', msg.text());
      }
    });

    const targetUrl = `${baseUrl}/index.html?renderMode=1&format=${encodeURIComponent(format)}&theme=${encodeURIComponent(theme)}&fps=${fps}`;
    await page.goto(targetUrl, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => Boolean(window.__RENDER_API__), { timeout: 30000 });
    await page.evaluate((trackPayload) => window.__RENDER_API__.loadTrackData(trackPayload), track);

    // Wait for Ethiopic/web fonts, cover images, and dynamic palette extraction to settle
    await page.evaluate(async () => {
      try {
        if (document.fonts && document.fonts.ready) await document.fonts.ready;
      } catch {}
      const imgs = ['discArtwork', 'kineticSleeveArt', 'stageMobileCoverImg']
        .map((id) => document.getElementById(id))
        .filter(Boolean);
      await Promise.race([
        Promise.all(imgs.map((img) => img.complete ? Promise.resolve() : new Promise((r) => {
          img.addEventListener('load', r, { once: true });
          img.addEventListener('error', r, { once: true });
        }))),
        new Promise((r) => setTimeout(r, 4000))
      ]);
    });
    await page.waitForTimeout(500);

    // Pre-warm scroll position at startSec
    await page.evaluate(([t, dt]) => window.__RENDER_API__.seekFrame(t, dt), [startSec, deltaMs]);
    await page.waitForTimeout(100);

    const fadeInSec = startSec > 0.5
      ? Math.min(1.5, clipDurationSec * 0.15)
      : Math.min(0.4, clipDurationSec * 0.05);
    const fadeOutSec = Math.min(2.2, clipDurationSec * 0.2);
    const fadeOutStart = Math.max(0, clipDurationSec - fadeOutSec);
    const audioFilter = `afade=t=in:st=0:d=${fadeInSec.toFixed(3)}:curve=qsin,afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${fadeOutSec.toFixed(3)}:curve=qsin`;

    const ffmpegArgs = [
      '-y',
      '-f', 'image2pipe',
      '-vcodec', 'mjpeg',
      '-framerate', String(fps),
      '-i', '-',
      '-ss', startSec.toFixed(3),
      '-t', clipDurationSec.toFixed(3),
      '-i', audioPath,
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-af', audioFilter,
      '-c:v', 'libx264',
      '-preset', 'medium',
      '-crf', '18',
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-ar', '48000',
      '-movflags', '+faststart',
      '-shortest',
      outputMp4Path
    ];

    const ffmpegProc = spawn('ffmpeg', ffmpegArgs, { stdio: ['pipe', 'inherit', 'pipe'] });
    ffmpegProc.stdin.on('error', () => {});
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

    const logStep = Math.max(1, Math.floor(totalFrames / 20));
    for (let frame = 0; frame < totalFrames; frame++) {
      const timeSec = startSec + (frame / fps);
      await page.evaluate(([t, dt]) => window.__RENDER_API__.seekFrame(t, dt), [timeSec, deltaMs]);
      const buf = await page.screenshot({ type: 'jpeg', quality: 94 });
      const ok = ffmpegProc.stdin.write(buf);
      if (!ok) {
        await new Promise((resolve) => ffmpegProc.stdin.once('drain', resolve));
      }
      if (frame % logStep === 0 || frame === totalFrames - 1) {
        const pct = Math.round(((frame + 1) / totalFrames) * 100);
        console.log(`[${format}] Frame ${frame + 1}/${totalFrames} (${pct}%)`);
      }
    }

    ffmpegProc.stdin.end();
    await ffmpegDone;
    console.log(`Finished ${format}: ${outputMp4Path}`);
  } finally {
    await browser.close();
  }
}

async function main() {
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
  const theme = args.theme || process.env.THEME || jobSpec.theme || 'theme-artwork-ambient';
  const fps = Number(args.fps || process.env.FPS || jobSpec.fps) === 60 ? 60 : 30;

  const tmpDir = fs.mkdtempSync(path.join(outDir, 'tmp-'));
  const audioExt = path.extname(new URL(audioUrl).pathname) || '.mp3';
  const audioPath = path.join(tmpDir, `audio${audioExt}`);
  console.log(`Downloading R2 audio: ${audioUrl}`);
  await downloadFile(audioUrl, audioPath);

  const probedDuration = probeAudioDuration(audioPath) || Number(jobSpec.duration) || 180;
  const startSec = Math.max(0, Number(args['start-sec'] ?? process.env.START_SEC ?? jobSpec.startSec ?? 0) || 0);
  const requestedEnd = Number(args['end-sec'] ?? process.env.END_SEC ?? jobSpec.endSec ?? probedDuration);
  const endSec = Math.min(probedDuration, isFinite(requestedEnd) && requestedEnd > startSec ? requestedEnd : probedDuration);

  const rawCoverUrl = jobSpec.coverUrl || jobSpec.cover || '';
  const extraFiles = {};
  let localCoverUrl = rawCoverUrl;
  if (/^https?:\/\//i.test(rawCoverUrl)) {
    try {
      const coverRes = await fetch(rawCoverUrl);
      if (coverRes.ok) {
        const contentType = coverRes.headers.get('content-type') || 'image/jpeg';
        const coverBuf = Buffer.from(await coverRes.arrayBuffer());
        const coverPath = path.join(tmpDir, 'cover.bin');
        fs.writeFileSync(coverPath, coverBuf);
        extraFiles['/__render_cover'] = { path: coverPath, contentType };
        console.log(`Pre-fetched cover artwork locally (${coverBuf.length} bytes)`);
      }
    } catch (coverErr) {
      console.warn('Cover pre-fetch failed, using original URL:', coverErr.message);
    }
  }

  const { chromium } = await import('playwright');
  const { server, port } = await startStaticServer(ROOT, extraFiles);
  const baseUrl = `http://127.0.0.1:${port}`;
  if (extraFiles['/__render_cover']) {
    localCoverUrl = `${baseUrl}/__render_cover`;
  }

  const trackPayload = {
    id: jobSpec.trackId || trackId || jobId,
    title: jobSpec.title || 'Untitled Mezmur',
    artist: jobSpec.artist || '',
    artistEn: jobSpec.artistEn || '',
    album: jobSpec.album || '',
    year: jobSpec.year || '',
    audio: audioUrl,
    cover: localCoverUrl,
    lrc: jobSpec.lrc || '',
    duration: probedDuration,
    lyricsPrefs: jobSpec.lyricsPrefs || null
  };

  try {
    const slug = sanitizeFileSlug(jobSpec.title || trackPayload.id, 'mezmur');
    for (const fmt of formats) {
      const mp4Name = `${slug}_${fmt}_${jobId}.mp4`;
      const outputMp4Path = path.join(outDir, mp4Name);
      await renderFormat({
        chromium,
        baseUrl,
        track: trackPayload,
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
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Render failed:', err);
  process.exit(1);
});
