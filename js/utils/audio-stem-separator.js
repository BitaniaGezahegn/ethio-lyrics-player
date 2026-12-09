/**
 * Hybrid Vocal & Instrumental Stem Separator (Fast DSP + AI HTDemucs ONNX).
 *
 * Shared across:
 * - Browser live audition (`VideoAudioFxPreview` in `js/utils/video-audio-fx.js`)
 * - On-device GPU MP4 rendering (`js/local-gpu-renderer.js`)
 * - Video Studio stem export (MP3 via `lamejs.esm.js` / WAV)
 * - Cloud FFmpeg rendering (`scripts/render-video.mjs`)
 */

export const STEM_MODES = ['full', 'vocals', 'instrumental', 'custom'];
export const STEM_ENGINES = ['dsp', 'ai'];

const ORT_CDN_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/ort.all.min.mjs';
const ORT_WASM_BASE = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/';
const DEMUCS_CDN_URL = 'https://cdn.jsdelivr.net/npm/demucs-web@1.0.2/src/index.js';
const DEMUCS_MODEL_CACHE = 'ethio-demucs-model-v1';

let _ortModulePromise = null;
let _demucsModulePromise = null;
let _demucsProcessorPromise = null;

function clampGain(val, fallback = 1.0) {
  const n = Number(val);
  if (!isFinite(n)) return fallback;
  return Math.round(Math.max(0, Math.min(1.5, n)) * 100) / 100;
}

/**
 * Normalizes stem mix settings into a canonical object.
 */
export function normalizeStemMixOptions(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const stemMode = STEM_MODES.includes(input.stemMode) ? input.stemMode : 'full';
  const engine = STEM_ENGINES.includes(input.engine) ? input.engine : 'dsp';

  let vocalGain = clampGain(input.vocalGain, 1.0);
  let instGain = clampGain(input.instGain, 1.0);

  if (stemMode === 'full') {
    vocalGain = 1.0;
    instGain = 1.0;
  } else if (stemMode === 'vocals') {
    vocalGain = 1.0;
    instGain = 0.0;
  } else if (stemMode === 'instrumental') {
    vocalGain = 0.0;
    instGain = 1.0;
  }

  return {
    stemMode,
    engine,
    vocalGain,
    instGain
  };
}

/**
 * Resolves effective vocal/instrumental gains and whether stem processing is active.
 */
export function resolveStemGains(raw) {
  const cfg = normalizeStemMixOptions(raw);
  const isActive = cfg.stemMode !== 'full' || Math.abs(cfg.vocalGain - 1.0) > 0.01 || Math.abs(cfg.instGain - 1.0) > 0.01;
  return {
    ...cfg,
    isActive
  };
}

/**
 * Applies a 2nd-order biquad IIR filter in-place or to a new Float32Array.
 */
function runBiquad(input, sampleRate, type, freq, q = 0.7071, gainDb = 0) {
  const len = input.length;
  const out = new Float32Array(len);
  const sr = Math.max(8000, Number(sampleRate) || 48000);
  const w0 = (2 * Math.PI * Math.min(sr * 0.45, Math.max(20, freq))) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * Math.max(0.1, q));
  const A = Math.pow(10, gainDb / 40);

  let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;

  if (type === 'lowpass') {
    b0 = (1 - cosW0) / 2;
    b1 = 1 - cosW0;
    b2 = (1 - cosW0) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (type === 'highpass') {
    b0 = (1 + cosW0) / 2;
    b1 = -(1 + cosW0);
    b2 = (1 + cosW0) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (type === 'bandpass') {
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (type === 'peaking') {
    b0 = 1 + alpha * A;
    b1 = -2 * cosW0;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosW0;
    a2 = 1 - alpha / A;
  }

  const nb0 = b0 / a0;
  const nb1 = b1 / a0;
  const nb2 = b2 / a0;
  const na1 = a1 / a0;
  const na2 = a2 / a0;

  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < len; i++) {
    const x0 = input[i];
    const y0 = nb0 * x0 + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

/**
 * Fast built-in DSP vocal & instrumental separator using frequency-split Mid/Side matrixing
 * with automatic mono spectral fallback.
 *
 * - Frequencies < 220 Hz (bass, kebero drum, low pads) are preserved in the instrumental stem.
 * - Above 220 Hz on stereo tracks: Side = (L - R)/2 feeds instrumental; center-panned Mid
 *   in the vocal range (220 Hz - 7.5 kHz) feeds vocals and is cancelled from the stereo mix.
 * - On mono or near-mono tracks: falls back to spectral vocal-band (300-3600 Hz) isolation
 *   and mid-dip accompaniment extraction so tracks never silence out.
 */
export function separateStemsDsp(leftIn, rightIn, sampleRate = 48000) {
  const len = leftIn.length;
  const srcR = rightIn && rightIn.length === len ? rightIn : leftIn;

  const mid = new Float32Array(len);
  const side = new Float32Array(len);
  let midEnergy = 0;
  let sideEnergy = 0;

  for (let i = 0; i < len; i++) {
    const l = leftIn[i];
    const r = srcR[i];
    const m = (l + r) * 0.5;
    const s = (l - r) * 0.5;
    mid[i] = m;
    side[i] = s;
    midEnergy += m * m;
    sideEnergy += s * s;
  }

  const midRms = Math.sqrt(midEnergy / Math.max(1, len));
  const sideRms = Math.sqrt(sideEnergy / Math.max(1, len));
  const isMonoFallback = midRms < 1e-6 || (sideRms / midRms) < 0.045;

  const vocL = new Float32Array(len);
  const vocR = new Float32Array(len);
  const instL = new Float32Array(len);
  const instR = new Float32Array(len);

  if (isMonoFallback) {
    // Mono spectral vocal vs accompaniment split
    const hpVocal = runBiquad(mid, sampleRate, 'highpass', 280, 0.707);
    const bpVocal = runBiquad(hpVocal, sampleRate, 'lowpass', 3900, 0.707);
    const vocalFocused = runBiquad(bpVocal, sampleRate, 'peaking', 1800, 0.9, 3.0);

    const lowInst = runBiquad(mid, sampleRate, 'lowpass', 260, 0.707);
    const highInst = runBiquad(mid, sampleRate, 'highpass', 3600, 0.707);
    const dippedMid = runBiquad(mid, sampleRate, 'peaking', 1450, 0.65, -13.5);

    for (let i = 0; i < len; i++) {
      const v = Math.max(-0.98, Math.min(0.98, vocalFocused[i] * 1.15));
      const inst = Math.max(-0.98, Math.min(0.98, lowInst[i] * 0.55 + highInst[i] * 0.45 + dippedMid[i] * 0.75));
      vocL[i] = v;
      vocR[i] = v;
      instL[i] = inst;
      instR[i] = inst;
    }
    return {
      vocals: { left: vocL, right: vocR },
      instrumental: { left: instL, right: instR },
      sampleRate,
      engine: 'dsp',
      isMonoFallback: true
    };
  }

  // Stereo Frequency-Split Mid/Side Separation
  const midLow = runBiquad(mid, sampleRate, 'lowpass', 220, 0.707);
  const midHigh = runBiquad(mid, sampleRate, 'highpass', 220, 0.707);
  const midVocalBand = runBiquad(midHigh, sampleRate, 'lowpass', 7800, 0.707);
  const midVocalFocused = runBiquad(midVocalBand, sampleRate, 'peaking', 2100, 0.85, 2.2);
  const midAir = runBiquad(mid, sampleRate, 'highpass', 7800, 0.707);

  for (let i = 0; i < len; i++) {
    // Center vocal estimate (plus slight stereo shimmer cancellation)
    const v = Math.max(-0.98, Math.min(0.98, midVocalFocused[i]));
    vocL[i] = v;
    vocR[i] = v;

    // Instrumental: full low-end (<220Hz) + stereo side + high air (>7.8kHz) + slight residual center
    const centerBed = midLow[i] + midAir[i] * 0.65 + midVocalBand[i] * 0.08;
    instL[i] = Math.max(-0.98, Math.min(0.98, centerBed + side[i] * 1.18));
    instR[i] = Math.max(-0.98, Math.min(0.98, centerBed - side[i] * 1.18));
  }

  return {
    vocals: { left: vocL, right: vocR },
    instrumental: { left: instL, right: instR },
    sampleRate,
    engine: 'dsp',
    isMonoFallback: false
  };
}

/**
 * Mixes separated stereo Vocal and Instrumental stems with soft limiting.
 */
export function mixSeparatedStems(vocals, instrumental, stemMix) {
  const { vocalGain, instGain } = resolveStemGains(stemMix);
  const len = Math.min(vocals.left.length, instrumental.left.length);
  const outL = new Float32Array(len);
  const outR = new Float32Array(len);

  for (let i = 0; i < len; i++) {
    let l = vocals.left[i] * vocalGain + instrumental.left[i] * instGain;
    let r = vocals.right[i] * vocalGain + instrumental.right[i] * instGain;
    if (l > 0.98 || l < -0.98) l = Math.tanh(l);
    if (r > 0.98 || r < -0.98) r = Math.tanh(r);
    outL[i] = l;
    outR[i] = r;
  }
  return { left: outL, right: outR };
}

/**
 * Builds an FFmpeg filter_complex segment for fast DSP vocal/instrumental separation.
 */
export function buildFfmpegStemSeparatorFilter(stemMix, inputLabel = '[0:a]', outputLabel = '[stemed]') {
  const { vocalGain, instGain, isActive } = resolveStemGains(stemMix);
  if (!isActive) return '';

  // Split input into 3 branches: low-end instrumental (<220Hz), side instrumental, and center vocal band
  return [
    `${inputLabel}aresample=48000,aformat=channel_layouts=stereo,asplit=3[s_low][s_side][s_voc]`,
    `[s_low]lowpass=f=220,pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1[inst_low]`,
    `[s_side]highpass=f=220,pan=stereo|c0=0.6*c0-0.6*c1|c1=0.6*c1-0.6*c0[inst_side]`,
    `[inst_low][inst_side]amix=inputs=2:normalize=0,volume=${instGain.toFixed(3)}[inst_mix]`,
    `[s_voc]highpass=f=220,lowpass=f=7600,pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1,volume=${vocalGain.toFixed(3)}[voc_mix]`,
    `[voc_mix][inst_mix]amix=inputs=2:normalize=0,alimiter=limit=0.96${outputLabel}`
  ].join(';');
}

/**
 * Linearly resamples stereo Float32Arrays between sample rates (e.g., 48000 <-> 44100 for Demucs).
 */
export function resampleStereoFloat32(left, right, srcRate, dstRate) {
  if (!left || srcRate === dstRate || !srcRate || !dstRate) {
    return { left, right: right || left };
  }
  const ratio = srcRate / dstRate;
  const outLen = Math.max(1, Math.round(left.length / ratio));
  const outL = new Float32Array(outLen);
  const outR = new Float32Array(outLen);
  const srcR = right && right.length === left.length ? right : left;
  const maxIdx = left.length - 1;

  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const nextIdx = idx < maxIdx ? idx + 1 : maxIdx;
    outL[i] = left[idx] + (left[nextIdx] - left[idx]) * frac;
    outR[i] = srcR[idx] + (srcR[nextIdx] - srcR[idx]) * frac;
  }
  return { left: outL, right: outR };
}

async function fetchDemucsModelWithCache(modelUrl, onDownloadProgress) {
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(DEMUCS_MODEL_CACHE);
      const cached = await cache.match(modelUrl);
      if (cached) {
        if (onDownloadProgress) onDownloadProgress(1, 1, true);
        return await cached.arrayBuffer();
      }
    } catch { }
  }

  const res = await fetch(modelUrl, { mode: 'cors' });
  if (!res.ok) {
    throw new Error(`Failed downloading AI Demucs model (${res.status}).`);
  }

  let buffer;
  const total = Number(res.headers.get('Content-Length') || 0);
  if (total > 0 && res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.length;
      if (onDownloadProgress) onDownloadProgress(loaded, total, false);
    }
    const merged = new Uint8Array(loaded);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    buffer = merged.buffer;
  } else {
    buffer = await res.arrayBuffer();
  }

  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(DEMUCS_MODEL_CACHE);
      await cache.put(
        modelUrl,
        new Response(buffer.slice(0), {
          headers: { 'Content-Type': 'application/octet-stream' }
        })
      );
    } catch { }
  }

  return buffer;
}

async function ensureDemucsProcessor(onProgress, onStatus) {
  if (typeof window === 'undefined') {
    throw new Error('Browser AI Demucs separation is only available in browser environments.');
  }

  if (!_ortModulePromise) {
    _ortModulePromise = import(ORT_CDN_URL).then((ort) => {
      if (ort?.env?.wasm) {
        ort.env.wasm.wasmPaths = ORT_WASM_BASE;
        ort.env.wasm.numThreads = (typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated) ? 4 : 1;
      }
      return ort;
    });
  }
  if (!_demucsModulePromise) {
    _demucsModulePromise = import(DEMUCS_CDN_URL);
  }

  const [ort, demucsMod] = await Promise.all([_ortModulePromise, _demucsModulePromise]);
  const { DemucsProcessor, CONSTANTS } = demucsMod;

  if (!_demucsProcessorPromise) {
    _demucsProcessorPromise = (async () => {
      const hasWebGpu = typeof navigator !== 'undefined' && Boolean(navigator.gpu);
      const processor = new DemucsProcessor({
        ort,
        sessionOptions: {
          executionProviders: hasWebGpu ? ['webgpu', 'wasm'] : ['wasm'],
          graphOptimizationLevel: 'basic'
        }
      });

      if (onStatus) onStatus('Checking cached AI Demucs model (~172MB first-time download)...');
      const modelBuf = await fetchDemucsModelWithCache(
        CONSTANTS.DEFAULT_MODEL_URL,
        (loaded, total, fromCache) => {
          if (fromCache) {
            if (onStatus) onStatus('Loaded cached AI Demucs model...');
          } else if (total > 0) {
            const mbDone = (loaded / (1024 * 1024)).toFixed(1);
            const mbTotal = (total / (1024 * 1024)).toFixed(1);
            const pct = Math.min(99, Math.round((loaded / total) * 100));
            if (onStatus) onStatus(`Downloading AI Demucs model: ${mbDone} / ${mbTotal} MB (${pct}%)`);
            if (onProgress) onProgress({ phase: 'model', pct });
          }
        }
      );

      if (onStatus) onStatus(`Initializing AI model (${hasWebGpu ? 'WebGPU' : 'WASM'})...`);
      await processor.loadModel(modelBuf);
      return { processor, sampleRate: CONSTANTS.SAMPLE_RATE || 44100 };
    })().catch((err) => {
      _demucsProcessorPromise = null;
      throw err;
    });
  }

  return _demucsProcessorPromise;
}

/**
 * Separates stereo PCM buffers into Vocals & Instrumental using Meta's HTDemucs ONNX model in the browser.
 * Caches the ~172MB model locally via Cache API after the first download.
 */
export async function separateStemsAiDemucs({
  left,
  right,
  sampleRate = 48000,
  onProgress = null,
  onStatus = null,
  abortSignal = null
}) {
  if (!left || left.length === 0) {
    throw new Error('No audio samples provided for AI separation.');
  }
  if (abortSignal?.aborted) throw new Error('Separation cancelled.');

  const { processor, sampleRate: modelSr } = await ensureDemucsProcessor(onProgress, onStatus);
  if (abortSignal?.aborted) throw new Error('Separation cancelled.');

  const prevOnProgress = processor.onProgress;
  processor.onProgress = (progress) => {
    const raw = progress && typeof progress === 'object' ? progress.progress : progress;
    const pct = Math.max(0, Math.min(100, Math.round((Number(raw) || 0) * 100)));
    if (onProgress) onProgress({ phase: 'separating', pct });
    if (onStatus) onStatus(`AI separating Vocals & Instrumental (${pct}%)...`);
  };

  try {
    const resampled = resampleStereoFloat32(left, right || left, sampleRate, modelSr);
    if (onStatus) onStatus('Running HTDemucs neural separation...');
    const stems = await processor.separate(resampled.left, resampled.right);
    if (abortSignal?.aborted) throw new Error('Separation cancelled.');

    const n = stems.vocals.left.length;
    const instL44 = new Float32Array(n);
    const instR44 = new Float32Array(n);
    const drums = stems.drums;
    const bass = stems.bass;
    const other = stems.other;

    for (let i = 0; i < n; i++) {
      instL44[i] = (drums?.left[i] || 0) + (bass?.left[i] || 0) + (other?.left[i] || 0);
      instR44[i] = (drums?.right[i] || 0) + (bass?.right[i] || 0) + (other?.right[i] || 0);
    }

    const vocOut = resampleStereoFloat32(stems.vocals.left, stems.vocals.right, modelSr, sampleRate);
    const instOut = resampleStereoFloat32(instL44, instR44, modelSr, sampleRate);

    if (onProgress) onProgress({ phase: 'done', pct: 100 });
    return {
      vocals: vocOut,
      instrumental: instOut,
      sampleRate,
      engine: 'ai',
      isMonoFallback: false
    };
  } finally {
    processor.onProgress = prevOnProgress;
  }
}

function floatToInt16Pcm(floatArr) {
  const out = new Int16Array(floatArr.length);
  for (let i = 0; i < floatArr.length; i++) {
    const s = Math.max(-1, Math.min(1, floatArr[i]));
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}

/**
 * Encodes stereo Float32Array PCM into a standard 16-bit PCM WAV Blob.
 */
export function encodeStereoToWavBlob(left, right, sampleRate = 48000) {
  const srcR = right && right.length === left.length ? right : left;
  const numChannels = 2;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataBytes = left.length * blockAlign;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < left.length; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, srcR[i]));
    view.setInt16(offset, l < 0 ? Math.round(l * 0x8000) : Math.round(l * 0x7fff), true);
    view.setInt16(offset + 2, r < 0 ? Math.round(r * 0x8000) : Math.round(r * 0x7fff), true);
    offset += 4;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * Encodes stereo Float32Array PCM into an MP3 Blob using the bundled `lamejs.esm.js`.
 */
export async function encodeStereoToMp3Blob(left, right, sampleRate = 48000, kbps = 192, onProgress = null) {
  const { Mp3Encoder } = await import('../libs/lamejs.esm.js');
  const encoder = new Mp3Encoder(2, sampleRate, kbps);
  const leftPcm = floatToInt16Pcm(left);
  const rightPcm = floatToInt16Pcm(right && right.length === left.length ? right : left);

  const blockSize = 1152;
  const total = leftPcm.length;
  const chunks = [];
  let frames = 0;

  for (let i = 0; i < total; i += blockSize) {
    const lChunk = leftPcm.subarray(i, i + blockSize);
    const rChunk = rightPcm.subarray(i, i + blockSize);
    const enc = encoder.encodeBuffer(lChunk, rChunk);
    if (enc && enc.length > 0) chunks.push(new Uint8Array(enc));
    frames++;
    if (frames % 32 === 0) {
      if (onProgress) onProgress(Math.min(98, Math.round((i / total) * 100)));
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  const tail = encoder.flush();
  if (tail && tail.length > 0) chunks.push(new Uint8Array(tail));
  if (onProgress) onProgress(100);
  return new Blob(chunks, { type: 'audio/mpeg' });
}
