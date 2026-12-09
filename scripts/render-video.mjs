#!/usr/bin/env node
/**
 * High-Speed Native Skia Canvas + FFmpeg Video Renderer
 * Renders Kinetic Canvas (default) and 1999 Classic themes directly via @napi-rs/canvas
 * using the shared scene renderer and pipes raw RGBA frames into FFmpeg.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas';
import {
  createVideoScene,
  extractCoverPalette,
  isFullBleedVideoTheme,
  normalizeVideoTheme
} from '../js/video-canvas-renderer.js';
import {
  buildFfmpegAudioFilters,
  buildFfmpegIntroSfxSpec,
  estimateOutputDurationSec,
  normalizeAudioFxOptions,
  normalizeClipIntroFx
} from '../js/utils/video-audio-fx.js';
import {
  buildFfmpegStemSeparatorFilter,
  normalizeStemMixOptions,
  resolveStemGains
} from '../js/utils/audio-stem-separator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const FIREBASE_PROJECT_ID = 'ethio-lyrics-player';

function sha256HexNode(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256Node(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function createR2ProgressReporter(jobId) {
  const accountId = (process.env.R2_ACCOUNT_ID || '').trim();
  const accessKeyId = (process.env.AWS_ACCESS_KEY_ID || process.env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.AWS_SECRET_ACCESS_KEY || process.env.R2_SECRET_ACCESS_KEY || '').trim();
  const bucket = (process.env.R2_BUCKET_NAME || 'ethio-lyrics-media').trim();
  const enabled = Boolean(jobId && accountId && accessKeyId && secretAccessKey);
  const startedMs = Date.now();
  let lastSentMs = 0;
  let inFlight = false;

  async function writeProgress(payload, force = false) {
    if (!enabled) return;
    const now = Date.now();
    if (!force && (inFlight || now - lastSentMs < 5000)) return;
    lastSentMs = now;
    inFlight = true;

    try {
      const key = `render-jobs/${jobId}.progress.json`;
      const bodyStr = JSON.stringify({
        jobId,
        ...payload,
        elapsedSec: Math.max(0, Math.round((now - startedMs) / 1000)),
        updatedAt: new Date(now).toISOString()
      });
      const host = `${accountId}.r2.cloudflarestorage.com`;
      const canonicalUri = `/${bucket}/${key}`;
      const amzDate = new Date(now).toISOString().replace(/[:-]|\.\d{3}/g, '');
      const dateStamp = amzDate.slice(0, 8);
      const payloadHash = sha256HexNode(bodyStr);

      const canonicalHeaders =
        `content-type:application/json\n` +
        `host:${host}\n` +
        `x-amz-content-sha256:${payloadHash}\n` +
        `x-amz-date:${amzDate}\n`;
      const signedHeaders = 'content-type;host;x-amz-content-sha256;x-amz-date';
      const canonicalRequest = [
        'PUT',
        canonicalUri,
        '',
        canonicalHeaders,
        signedHeaders,
        payloadHash
      ].join('\n');

      const scope = `${dateStamp}/auto/s3/aws4_request`;
      const stringToSign = [
        'AWS4-HMAC-SHA256',
        amzDate,
        scope,
        sha256HexNode(canonicalRequest)
      ].join('\n');

      const kDate = hmacSha256Node(`AWS4${secretAccessKey}`, dateStamp);
      const kRegion = hmacSha256Node(kDate, 'auto');
      const kService = hmacSha256Node(kRegion, 's3');
      const kSigning = hmacSha256Node(kService, 'aws4_request');
      const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');
      const authHeader = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

      await fetch(`https://${host}${canonicalUri}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'x-amz-content-sha256': payloadHash,
          'x-amz-date': amzDate,
          'Authorization': authHeader
        },
        body: bodyStr,
        signal: AbortSignal.timeout(3500)
      });
    } catch {
      // Best-effort live progress: never fail or stall a render
    } finally {
      inFlight = false;
    }
  }

  return { enabled, writeProgress };
}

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
  if (res.body && typeof res.body.getReader === 'function') {
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(destPath));
    return destPath;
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
    { file: 'NotoSansEthiopic-ExtraBold.ttf', family: 'Noto Sans Ethiopic' },
    { file: 'NotoSansEthiopic-ExtraBold.ttf', family: 'Noto Sans Ethiopic ExtraBold' },
    { file: 'NotoSansEthiopic-Black.ttf', family: 'Noto Sans Ethiopic' },
    { file: 'NotoSansEthiopic-Black.ttf', family: 'Noto Sans Ethiopic Black' },
    { file: 'NotoSerifEthiopic-Bold.ttf', family: 'Noto Serif Ethiopic' },
    { file: 'NotoSerifEthiopic-Black.ttf', family: 'Noto Serif Ethiopic' },
    { file: 'NotoSerifEthiopic-Black.ttf', family: 'Noto Serif Ethiopic Black' },
    { file: 'NotoSansEthiopic.ttf', family: 'Noto Sans Ethiopic' },
    { file: 'AbyssinicaSIL-Regular.ttf', family: 'Abyssinica SIL' },
    { file: 'Inter-Regular.ttf', family: 'Inter' },
    { file: 'Inter-Bold.ttf', family: 'Inter' },
    { file: 'NotoSansSymbols-Bold.ttf', family: 'Noto Sans Symbols' },
    { file: 'NotoSansSymbols2-Regular.ttf', family: 'Noto Sans Symbols 2' },
    { file: 'ebrima.ttf', family: 'Noto Sans Ethiopic' },
    { file: 'ebrimabd.ttf', family: 'Noto Sans Ethiopic Black' },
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

function extractAudioEnergyCurve(audioPath, startSec, clipDurationSec, fps) {
  try {
    const sampleRate = 2400;
    const pcmBuf = execFileSync(
      'ffmpeg',
      [
        '-v', 'error',
        '-ss', startSec.toFixed(3),
        '-t', clipDurationSec.toFixed(3),
        '-i', audioPath,
        '-ac', '1',
        '-ar', String(sampleRate),
        '-f', 'f32le',
        'pipe:1'
      ],
      { maxBuffer: 64 * 1024 * 1024 }
    );
    const totalSamples = Math.floor(pcmBuf.byteLength / 4);
    if (totalSamples < 10) return null;
    const samples = new Float32Array(pcmBuf.buffer, pcmBuf.byteOffset, totalSamples);
    const totalFrames = Math.max(1, Math.ceil(clipDurationSec * fps));
    const samplesPerFrame = Math.max(1, Math.floor(sampleRate / fps));
    const rawRms = new Float32Array(totalFrames);

    for (let f = 0; f < totalFrames; f++) {
      const s0 = Math.min(totalSamples - 1, f * samplesPerFrame);
      const s1 = Math.min(totalSamples, s0 + samplesPerFrame);
      let sumSq = 0;
      for (let i = s0; i < s1; i++) {
        const v = samples[i];
        sumSq += v * v;
      }
      rawRms[f] = Math.sqrt(sumSq / Math.max(1, s1 - s0));
    }

    const sorted = Array.from(rawRms).sort((a, b) => a - b);
    const refPeak = Math.max(0.05, sorted[Math.floor(sorted.length * 0.95)] || 0.25);

    const curve = new Float32Array(totalFrames);
    let smoothed = 0;
    for (let f = 0; f < totalFrames; f++) {
      const norm = Math.max(0, Math.min(1, rawRms[f] / refPeak));
      const alpha = norm > smoothed ? 0.42 : 0.14;
      smoothed += (norm - smoothed) * alpha;
      curve[f] = smoothed;
    }
    console.log(`Extracted audio-reactive energy envelope (${totalFrames} frames)`);
    return curve;
  } catch (err) {
    console.warn('Audio energy envelope skipped:', err.message);
    return null;
  }
}

function extractVideoSampleFrame(videoPath, destPngPath) {
  for (const seekSec of ['0.5', '0']) {
    try {
      execFileSync(
        'ffmpeg',
        ['-y', '-ss', seekSec, '-i', videoPath, '-vframes', '1', '-vf', 'scale=200:-1', destPngPath],
        { stdio: 'pipe' }
      );
      if (fs.existsSync(destPngPath)) return true;
    } catch { }
  }
  return false;
}

function runFfmpegSync(args, contextLabel) {
  try {
    execFileSync('ffmpeg', args, { stdio: 'pipe' });
  } catch (err) {
    const stderrText = err?.stderr ? err.stderr.toString('utf8').slice(-2000) : (err?.message || 'Unknown FFmpeg error');
    throw new Error(`${contextLabel} (exit ${err?.status ?? 'unknown'}):\n${stderrText}`);
  }
}

function trySeparateStemsAiCloud({ audioPath, startSec, sourceClipSec, stemCfg, tmpDir }) {
  const clipSrcWav = path.join(tmpDir, 'stem_src.wav');
  const demucsOutDir = path.join(tmpDir, 'demucs_out');
  const mixedStemWav = path.join(tmpDir, 'stem_ai_mixed.wav');

  try {
    execFileSync('python3', ['-m', 'demucs', '--help'], { stdio: 'pipe' });
  } catch {
    console.warn('Python demucs not available in runner; falling back to FFmpeg DSP stem separation.');
    return '';
  }

  runFfmpegSync([
    '-y',
    '-ss', startSec.toFixed(3),
    '-t', sourceClipSec.toFixed(3),
    '-i', audioPath,
    '-c:a', 'pcm_s16le',
    '-ar', '44100',
    '-ac', '2',
    clipSrcWav
  ], 'FFmpeg trim for AI Demucs failed');

  console.log('Running Python Demucs (htdemucs --two-stems=vocals)...');
  execFileSync(
    'python3',
    ['-m', 'demucs', '--two-stems=vocals', '-n', 'htdemucs', '-o', demucsOutDir, clipSrcWav],
    { stdio: 'pipe' }
  );

  const stemDir = path.join(demucsOutDir, 'htdemucs', 'stem_src');
  const vocalsWav = path.join(stemDir, 'vocals.wav');
  const instWav = path.join(stemDir, 'no_vocals.wav');
  if (!fs.existsSync(vocalsWav) || !fs.existsSync(instWav)) {
    throw new Error('Demucs did not emit vocals.wav and no_vocals.wav');
  }

  runFfmpegSync([
    '-y',
    '-i', vocalsWav,
    '-i', instWav,
    '-filter_complex',
    `[0:a]volume=${stemCfg.vocalGain.toFixed(3)}[v];[1:a]volume=${stemCfg.instGain.toFixed(3)}[i];[v][i]amix=inputs=2:normalize=0,alimiter=limit=0.96[outa]`,
    '-map', '[outa]',
    '-c:a', 'pcm_s16le',
    '-ar', '48000',
    '-ac', '2',
    mixedStemWav
  ], 'FFmpeg AI stem mix failed');

  return mixedStemWav;
}

function prepareProcessedAudio({ audioPath, destWavPath, startSec, sourceClipSec, audioFx, stemMix = null, normalizeAudio, smoothFades, preRollSec = 0, clipIntroFx = 'off' }) {
  const filters = buildFfmpegAudioFilters(audioFx, {
    normalizeAudio,
    smoothFades,
    sourceClipSec,
    startSec,
    preRollSec
  });
  const preOutSec = preRollSec > 0 ? (preRollSec / Math.max(0.5, Number(audioFx?.speedRate) || 1.0)) : 0;
  const sfxSpec = buildFfmpegIntroSfxSpec(clipIntroFx, preOutSec);
  const stemCfg = resolveStemGains(stemMix);

  let effectiveInputPath = audioPath;
  let effectiveStartSec = startSec;
  let dspStemFilter = '';

  if (stemCfg.isActive) {
    if (stemCfg.engine === 'ai') {
      try {
        const aiWav = trySeparateStemsAiCloud({
          audioPath,
          startSec,
          sourceClipSec,
          stemCfg,
          tmpDir: path.dirname(destWavPath)
        });
        if (aiWav) {
          effectiveInputPath = aiWav;
          effectiveStartSec = 0;
        } else {
          dspStemFilter = buildFfmpegStemSeparatorFilter(stemCfg, '[0:a]', '[stemed]');
        }
      } catch (aiErr) {
        console.warn(`AI Demucs failed (${aiErr.message}), falling back to DSP stem separation.`);
        dspStemFilter = buildFfmpegStemSeparatorFilter(stemCfg, '[0:a]', '[stemed]');
      }
    } else {
      dspStemFilter = buildFfmpegStemSeparatorFilter(stemCfg, '[0:a]', '[stemed]');
    }
  }

  const inputTrimArgs = effectiveStartSec > 0
    ? ['-ss', effectiveStartSec.toFixed(3), '-t', sourceClipSec.toFixed(3)]
    : (effectiveInputPath === audioPath ? ['-ss', '0', '-t', sourceClipSec.toFixed(3)] : []);

  const plainArgs = dspStemFilter
    ? [
        '-y',
        ...inputTrimArgs,
        '-i', effectiveInputPath,
        '-filter_complex',
        `${dspStemFilter};[stemed]${filters.length > 0 ? filters.join(',') : 'anull'}[outa]`,
        '-map', '[outa]',
        '-c:a', 'pcm_s16le',
        '-ar', '48000',
        '-ac', '2',
        destWavPath
      ]
    : [
        '-y',
        ...inputTrimArgs,
        '-i', effectiveInputPath,
        ...(filters.length > 0 ? ['-af', filters.join(',')] : []),
        '-c:a', 'pcm_s16le',
        '-ar', '48000',
        '-ac', '2',
        destWavPath
      ];

  console.log(`Pre-processing audio (${audioFx.preset}, ${audioFx.speedRate}x, pitch=${audioFx.shiftPitch ? 'shift' : 'keep'}, reverb=${audioFx.reverbLevel}, 8D=${audioFx.spatial8d}, stem=${stemCfg.stemMode}/${stemCfg.engine}, intro=${clipIntroFx})...`);
  if (sfxSpec) {
    const songPrefix = dspStemFilter
      ? `${dspStemFilter};[stemed]aresample=48000,aformat=channel_layouts=stereo`
      : `[0:a]aresample=48000,aformat=channel_layouts=stereo`;
    const songChain = `${songPrefix}${filters.length > 0 ? `,${filters.join(',')}` : ''}[song]`;
    const sfxChain = `[1:a]aresample=48000,aformat=channel_layouts=stereo,${sfxSpec.sfxFilter}[sfx]`;
    const mixChain = `[song][sfx]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[outa]`;
    const sfxArgs = [
      '-y',
      ...inputTrimArgs,
      '-i', effectiveInputPath,
      '-f', 'lavfi',
      '-i', sfxSpec.lavfiInput,
      '-filter_complex', `${songChain};${sfxChain};${mixChain}`,
      '-map', '[outa]',
      '-c:a', 'pcm_s16le',
      '-ar', '48000',
      '-ac', '2',
      destWavPath
    ];
    try {
      runFfmpegSync(sfxArgs, 'FFmpeg audio pre-roll mix failed');
    } catch (sfxErr) {
      console.warn(`Intro SFX mix skipped (${sfxErr.message.split('\n')[0]}), falling back to clean audio FX.`);
      runFfmpegSync(plainArgs, 'FFmpeg audio preparation failed');
    }
  } else {
    runFfmpegSync(plainArgs, 'FFmpeg audio preparation failed');
  }
  const probed = probeAudioDuration(destWavPath);
  return probed > 0 ? probed : estimateOutputDurationSec(sourceClipSec, audioFx);
}

async function renderFormat({
  track,
  coverImg,
  bgImg = null,
  bgVideoPath = '',
  elmIconImg,
  palette,
  processedAudioPath,
  outputDurationSec,
  audioFx,
  energyCurve,
  format,
  theme,
  fps,
  startSec,
  endSec,
  lyricStartSec = null,
  onlyClipLyrics,
  renderOptions,
  outputMp4Path,
  onProgress = null
}) {
  const sourceClipSpan = Math.max(0.5, endSec - startSec);
  const outDur = Math.max(0.5, Number(outputDurationSec) || sourceClipSpan);
  const totalFrames = Math.max(1, Math.ceil(outDur * fps));
  const deltaMs = 1000 / fps;
  const useVideoBg = Boolean(bgVideoPath && isFullBleedVideoTheme(theme));
  const bgSpeedRate = Math.max(0.25, Math.min(4, Number(audioFx?.speedRate) || 1.0));
  const bgPtsFilter = Math.abs(bgSpeedRate - 1.0) > 0.004 ? `setpts=PTS/${bgSpeedRate.toFixed(4)},` : '';

  const scene = createVideoScene({
    createCanvas,
    track,
    coverImg,
    bgMedia: bgImg,
    elmIconImg,
    palette,
    format,
    theme,
    startSec,
    endSec,
    lyricStartSec,
    outputDurationSec: outDur,
    playbackSpeed: bgSpeedRate,
    onlyClipLyrics,
    transparentBg: useVideoBg,
    renderOptions
  });

  console.log(
    `\n=== Native Skia Canvas Render: ${format} (${scene.width}x${scene.height}) | ${theme}${useVideoBg ? ' [VIDEO BG]' : ''} | fx=${audioFx.preset} (${bgSpeedRate.toFixed(2)}x) | ${scene.lyricCount} lyric(s) | ${totalFrames} frames @ ${fps} FPS | out=${outDur.toFixed(1)}s ===`
  );

  const ffmpegArgs = useVideoBg
    ? [
        '-y',
        '-stream_loop', '-1',
        '-an',
        '-i', bgVideoPath,
        '-f', 'rawvideo',
        '-vcodec', 'rawvideo',
        '-pix_fmt', 'rgba',
        '-s', `${scene.width}x${scene.height}`,
        '-r', String(fps),
        '-i', 'pipe:0',
        '-i', processedAudioPath,
        '-filter_complex',
        `[0:v]scale=${scene.width}:${scene.height}:force_original_aspect_ratio=increase,crop=${scene.width}:${scene.height},${bgPtsFilter}setsar=1,fps=${fps},format=yuv420p[bg];[bg][1:v]overlay=0:0:shortest=1,format=yuv420p[v]`,
        '-map', '[v]',
        '-map', '2:a:0',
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
      ]
    : [
        '-y',
        '-f', 'rawvideo',
        '-vcodec', 'rawvideo',
        '-pix_fmt', 'rgba',
        '-s', `${scene.width}x${scene.height}`,
        '-r', String(fps),
        '-i', 'pipe:0',
        '-i', processedAudioPath,
        '-map', '0:v:0',
        '-map', '1:a:0',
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

  const logStep = Math.max(1, Math.floor(totalFrames / 20));
  const t0 = Date.now();
  const activeStretchDur = Math.max(0.5, sourceClipSpan / Math.max(0.25, audioFx.speedRate));

  for (let frame = 0; frame < totalFrames; frame++) {
    const outTimeSec = frame / fps;
    const progress = Math.min(1, outTimeSec / activeStretchDur);
    const sourceTimeSec = startSec + progress * sourceClipSpan;
    const frameEnergy = energyCurve ? energyCurve[Math.min(frame, energyCurve.length - 1)] : null;
    scene.renderFrame(sourceTimeSec, deltaMs, false, frameEnergy, outTimeSec);

    const rawPixels = scene.canvas.data();
    const frameBuf = Buffer.from(rawPixels.buffer, rawPixels.byteOffset, rawPixels.byteLength);
    const canWrite = ffmpegProc.stdin.write(frameBuf);
    if (!canWrite) {
      await new Promise((resolve) => ffmpegProc.stdin.once('drain', resolve));
    }

    if (onProgress && (frame === 0 || frame % 15 === 0 || frame === totalFrames - 1)) {
      const elapsedSecRaw = Math.max(0.25, (Date.now() - t0) / 1000);
      const actualFps = (frame + 1) / elapsedSecRaw;
      const remFrames = Math.max(0, totalFrames - (frame + 1));
      const etaSec = Math.max(0, Math.round(remFrames / Math.max(1, actualFps)));
      onProgress({
        phase: 'rendering',
        format,
        currentFrame: frame + 1,
        totalFrames,
        actualFps: Math.round(actualFps * 10) / 10,
        etaSec
      });
    }

    if (frame % logStep === 0 || frame === totalFrames - 1) {
      const pct = Math.round(((frame + 1) / totalFrames) * 100);
      const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
      console.log(`[${format}] Frame ${frame + 1}/${totalFrames} (${pct}%) | ${elapsedSec}s elapsed`);
    }
  }

  if (onProgress) {
    const elapsedSecRaw = Math.max(0.25, (Date.now() - t0) / 1000);
    onProgress({
      phase: 'encoding',
      format,
      currentFrame: totalFrames,
      totalFrames,
      actualFps: Math.round((totalFrames / elapsedSecRaw) * 10) / 10,
      etaSec: 8
    }, true);
  }
  ffmpegProc.stdin.end();
  await ffmpegDone;
  console.log(`Finished ${format}: ${outputMp4Path} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

async function main() {
  registerFonts();

  const args = parseCliArgs(process.argv.slice(2));
  const jobId = args['job-id'] || process.env.JOB_ID || `render_${Date.now()}`;
  const progressReporter = createR2ProgressReporter(jobId);
  await progressReporter.writeProgress({ phase: 'preparing', pct: 2, currentFrame: 0, totalFrames: 0 }, true);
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
  const theme = normalizeVideoTheme(rawTheme);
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
  const rawLyricStart = args['lyric-start-sec'] ?? process.env.LYRIC_START_SEC ?? jobSpec.lyricStartSec;
  const lyricStartNum = rawLyricStart !== null && rawLyricStart !== undefined ? Number(rawLyricStart) : NaN;
  const lyricStartSec = isFinite(lyricStartNum) && lyricStartNum >= startSec && lyricStartNum < endSec
    ? lyricStartNum
    : null;
  const preRollSec = lyricStartSec !== null ? Math.max(0, lyricStartSec - startSec) : 0;
  const clipIntroFx = preRollSec >= 0.35
    ? normalizeClipIntroFx(args['clip-intro-fx'] ?? process.env.CLIP_INTRO_FX ?? jobSpec.clipIntroFx ?? 'breath-swell')
    : 'off';

  const rawOnlyClip = args['only-clip-lyrics'] ?? process.env.ONLY_CLIP_LYRICS ?? jobSpec.onlyClipLyrics;
  const isSubClip = startSec > 0.5 || endSec < (probedDuration - 0.5);
  const onlyClipLyrics = isSubClip && String(rawOnlyClip) !== 'false';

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

  let bgImg = null;
  let bgVideoPath = '';
  const bgMedia = jobSpec.bgMedia && typeof jobSpec.bgMedia === 'object' ? jobSpec.bgMedia : null;
  const bgUrl = bgMedia && /^https?:\/\//i.test(String(bgMedia.bgMediaUrl || '')) ? String(bgMedia.bgMediaUrl).trim() : '';
  if (bgUrl && bgMedia.bgMediaType === 'video') {
    try {
      const vidExt = path.extname(new URL(bgUrl).pathname) || '.mp4';
      const candidatePath = path.join(tmpDir, `bg_video${vidExt}`);
      console.log(`Downloading custom backdrop video: ${bgUrl}`);
      await downloadFile(bgUrl, candidatePath);
      bgVideoPath = candidatePath;
      const samplePng = path.join(tmpDir, 'bg_sample.png');
      if (extractVideoSampleFrame(bgVideoPath, samplePng)) {
        bgImg = await loadImage(samplePng);
      }
    } catch (bgErr) {
      console.warn('Backdrop video load failed, falling back:', bgErr.message);
      bgVideoPath = '';
    }
  } else if (bgUrl && bgMedia.bgMediaType === 'image') {
    try {
      const bgRes = await fetch(bgUrl);
      if (bgRes.ok) {
        const bgBuf = Buffer.from(await bgRes.arrayBuffer());
        bgImg = await loadImage(bgBuf);
        console.log(`Loaded custom backdrop image (${bgBuf.length} bytes)`);
      }
    } catch (bgErr) {
      console.warn('Backdrop image load failed, falling back:', bgErr.message);
    }
  }

  const palette = extractCoverPalette(createCanvas, bgImg || coverImg);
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

  const opts = jobSpec.renderOptions && typeof jobSpec.renderOptions === 'object' ? jobSpec.renderOptions : {};
  const audioFx = normalizeAudioFxOptions(jobSpec.audioFx);
  const stemMix = normalizeStemMixOptions(jobSpec.stemMix);
  const needEnergy = opts.audioReactive !== false || opts.spectrumRing !== false;
  const clipDurationSec = Math.max(0.5, endSec - startSec);
  const processedAudioPath = path.join(tmpDir, 'processed_audio.wav');
  const outputDurationSec = prepareProcessedAudio({
    audioPath,
    destWavPath: processedAudioPath,
    startSec: jobSpec.audioSourceTrimmed ? 0 : startSec,
    sourceClipSec: clipDurationSec,
    audioFx,
    stemMix,
    normalizeAudio: opts.normalizeAudio !== false,
    smoothFades: opts.smoothFades !== false,
    preRollSec,
    clipIntroFx
  });
  const energyCurve = needEnergy ? extractAudioEnergyCurve(processedAudioPath, 0, outputDurationSec, fps) : null;

  try {
    const slug = sanitizeFileSlug(trackPayload.title || trackPayload.id, 'mezmur');
    const framesPerFormat = Math.max(1, Math.ceil(outputDurationSec * fps));
    const overallTotalFrames = framesPerFormat * formats.length;
    let lastActualFps = 0;

    for (let fmtIdx = 0; fmtIdx < formats.length; fmtIdx++) {
      const fmt = formats[fmtIdx];
      const mp4Name = `${slug}_${fmt}_${jobId}.mp4`;
      const outputMp4Path = path.join(outDir, mp4Name);
      await renderFormat({
        track: trackPayload,
        coverImg,
        bgImg,
        bgVideoPath,
        elmIconImg,
        palette,
        processedAudioPath,
        outputDurationSec,
        audioFx,
        energyCurve,
        format: fmt,
        theme,
        fps,
        startSec,
        endSec,
        lyricStartSec,
        onlyClipLyrics,
        renderOptions: jobSpec.renderOptions || null,
        outputMp4Path,
        onProgress: (info, force = false) => {
          if (info.actualFps > 0) lastActualFps = info.actualFps;
          const overallFrame = fmtIdx * framesPerFormat + info.currentFrame;
          const overallPct = Math.min(96, Math.max(3, Math.round((overallFrame / overallTotalFrames) * 95)));
          const remOverallFrames = Math.max(0, overallTotalFrames - overallFrame);
          const overallEtaSec = lastActualFps > 0
            ? Math.round(remOverallFrames / lastActualFps) + (info.phase === 'encoding' ? 8 : 10)
            : info.etaSec;
          void progressReporter.writeProgress({
            phase: info.phase,
            format: fmt,
            formatIndex: fmtIdx + 1,
            formatCount: formats.length,
            currentFrame: overallFrame,
            totalFrames: overallTotalFrames,
            pct: overallPct,
            actualFps: lastActualFps || info.actualFps,
            etaSec: overallEtaSec
          }, force);
        }
      });
    }
    await progressReporter.writeProgress({
      phase: 'uploading',
      currentFrame: overallTotalFrames,
      totalFrames: overallTotalFrames,
      pct: 97,
      actualFps: lastActualFps,
      etaSec: 12
    }, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Render failed:', err);
  process.exit(1);
});
