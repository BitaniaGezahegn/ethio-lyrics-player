/**
 * On-Device Hardware GPU Video Renderer (WebCodecs H.264/AAC + OfflineAudioContext + MP4 Muxer)
 * Executes the exact same shared `createVideoScene()` renderer and Audio FX mastering
 * entirely on the user's phone/PC GPU without uploading large backdrop videos to the cloud.
 */
import { Muxer, ArrayBufferTarget } from './libs/mp4-muxer.mjs';
import { createVideoScene, isFullBleedVideoTheme } from './video-canvas-renderer.js';
import {
  estimateOutputDurationSec,
  normalizeAudioFxOptions,
  normalizeClipIntroFx,
  resolveClipTiming
} from './utils/video-audio-fx.js';
import {
  mixSeparatedStems,
  resolveStemGains,
  separateStemsAiDemucs,
  separateStemsDsp
} from './utils/audio-stem-separator.js';

const AVC_CODEC_CANDIDATES = [
  'avc1.640032', // High Profile L5.0 (supports 1080p60+)
  'avc1.64002a', // High Profile L4.2 (supports 1080p60)
  'avc1.4d0032', // Main Profile L5.0
  'avc1.4d002a', // Main Profile L4.2
  'avc1.42002a', // Baseline Profile L4.2
  'avc1.42001f'  // Baseline Profile L3.1
];

const FX_WARMTH_GAINS = {
  flat: [0, 0, 0, 0, 0],
  analog: [2.5, 1.5, 1.4, -0.4, -1.2],
  choir: [-1.0, 2.0, 3.2, 2.4, 1.2],
  bass: [5.2, 2.5, 0, 0, 0.5],
  bright: [-0.5, 0.5, 1.8, 2.8, 3.6]
};

const BAND_FREQUENCIES = [60, 230, 910, 3600, 14000];

const _capabilityCache = new Map();

/**
 * Inspects the device WebGL renderer name cleanly (e.g., "Adreno (TM) 725").
 */
export function detectDeviceGpuLabel() {
  try {
    if (typeof document === 'undefined') return '';
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl') || c.getContext('experimental-webgl');
    if (!gl) return '';
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (!dbg) return '';
    let raw = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '').trim();
    if (!raw) return '';
    const angleMatch = raw.match(/ANGLE\s*\((?:[^,]+,\s*)?([^,)]+)/i);
    if (angleMatch && angleMatch[1]) {
      raw = angleMatch[1].trim();
    }
    raw = raw.replace(/\s*\(TM\)/gi, '').replace(/\s+Direct3D.*/i, '').replace(/\s+Vulkan.*/i, '').trim();
    if (/swiftshader|llvmpipe|software|basic render|mesa offscreen/i.test(raw)) {
      return `${raw} (Software)`;
    }
    return raw;
  } catch {
    return '';
  }
}

/**
 * Probes WebCodecs VideoEncoder (hardware GPU preferred) & AudioEncoder (AAC / Opus) support.
 */
export async function probeLocalGpuRenderCapabilities({ width = 1080, height = 1920, fps = 60 } = {}) {
  const key = `${width}x${height}@${fps}`;
  if (_capabilityCache.has(key)) return _capabilityCache.get(key);

  const hasWebCodecs =
    typeof window !== 'undefined' &&
    typeof window.VideoEncoder === 'function' &&
    typeof window.VideoFrame === 'function' &&
    typeof window.AudioEncoder === 'function' &&
    typeof window.AudioData === 'function';

  const gpuLabel = detectDeviceGpuLabel();

  if (!hasWebCodecs) {
    const unsupported = {
      supported: false,
      hardwareAccelerated: false,
      gpuLabel,
      reason: 'Chrome/Edge WebCodecs API is required for on-device MP4 rendering.'
    };
    _capabilityCache.set(key, unsupported);
    return unsupported;
  }

  const bitrate = width * height >= 1920 * 1080
    ? (fps >= 50 ? 12_000_000 : 8_000_000)
    : (fps >= 50 ? 6_500_000 : 4_800_000);

  let chosenVideo = null;
  for (const accel of ['prefer-hardware', 'prefer-software']) {
    for (const codec of AVC_CODEC_CANDIDATES) {
      try {
        const cfg = {
          codec,
          width,
          height,
          bitrate,
          framerate: fps,
          hardwareAcceleration: accel,
          avc: { format: 'avc' }
        };
        const res = await VideoEncoder.isConfigSupported(cfg);
        if (res && res.supported) {
          chosenVideo = {
            config: res.config || cfg,
            codec,
            hardwareAccelerated: accel === 'prefer-hardware' && !/\(Software\)/i.test(gpuLabel)
          };
          break;
        }
      } catch { }
    }
    if (chosenVideo) break;
  }

  let chosenAudio = null;
  const audioCandidates = [
    { codec: 'mp4a.40.2', muxCodec: 'aac', sampleRate: 48000, numberOfChannels: 2, bitrate: 192_000 },
    { codec: 'mp4a.40.2', muxCodec: 'aac', sampleRate: 44100, numberOfChannels: 2, bitrate: 160_000 },
    { codec: 'opus', muxCodec: 'opus', sampleRate: 48000, numberOfChannels: 2, bitrate: 160_000 }
  ];
  for (const cand of audioCandidates) {
    try {
      const cfg = {
        codec: cand.codec,
        sampleRate: cand.sampleRate,
        numberOfChannels: cand.numberOfChannels,
        bitrate: cand.bitrate
      };
      const res = await AudioEncoder.isConfigSupported(cfg);
      if (res && res.supported) {
        chosenAudio = { ...cand, config: res.config || cfg };
        break;
      }
    } catch { }
  }

  const result = {
    supported: Boolean(chosenVideo && chosenAudio),
    hardwareAccelerated: Boolean(chosenVideo?.hardwareAccelerated),
    gpuLabel,
    video: chosenVideo,
    audio: chosenAudio,
    reason: !chosenVideo
      ? 'Device browser does not support H.264 WebCodecs VideoEncoder.'
      : (!chosenAudio ? 'Device browser does not support AAC/Opus WebCodecs AudioEncoder.' : '')
  };

  _capabilityCache.set(key, result);
  return result;
}

/**
 * Pure JS WSOLA (Waveform Similarity Overlap-Add) time-stretcher so speed changes
 * with `shiftPitch === false` preserve natural vocal pitch cleanly.
 */
function stretchStereoWsola(leftIn, rightIn, sampleRate, speedRate) {
  const rate = Math.max(0.7, Math.min(1.35, Number(speedRate) || 1));
  if (Math.abs(rate - 1.0) < 0.005 || leftIn.length < 2048) {
    return { left: leftIn, right: rightIn };
  }

  const winSize = Math.round(sampleRate * 0.044); // ~44ms window
  const synHop = Math.floor(winSize / 2);          // 50% overlap
  const anaHop = synHop * rate;
  const searchRadius = Math.round(sampleRate * 0.012); // +/-12ms cross-correlation search

  const hann = new Float32Array(winSize);
  for (let i = 0; i < winSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (winSize - 1)));
  }

  const outLen = Math.max(winSize, Math.ceil(leftIn.length / rate));
  const outL = new Float32Array(outLen + winSize);
  const outR = new Float32Array(outLen + winSize);
  const norm = new Float32Array(outLen + winSize);

  let outPos = 0;
  let inPos = 0;
  let prevOffset = 0;

  while (outPos < outLen && Math.floor(inPos) + winSize < leftIn.length) {
    let bestOffset = Math.round(inPos);
    if (outPos > 0) {
      const refStart = prevOffset + synHop;
      const minCand = Math.max(0, Math.round(inPos) - searchRadius);
      const maxCand = Math.min(leftIn.length - winSize - 1, Math.round(inPos) + searchRadius);
      let bestCorr = -Infinity;
      const cmpLen = Math.min(synHop, winSize);
      for (let cand = minCand; cand <= maxCand; cand += 4) {
        let corr = 0;
        for (let k = 0; k < cmpLen; k += 4) {
          const idxRef = Math.min(leftIn.length - 1, refStart + k);
          corr += leftIn[idxRef] * leftIn[cand + k];
        }
        if (corr > bestCorr) {
          bestCorr = corr;
          bestOffset = cand;
        }
      }
    }

    for (let i = 0; i < winSize; i++) {
      const srcIdx = Math.min(leftIn.length - 1, bestOffset + i);
      const w = hann[i];
      outL[outPos + i] += leftIn[srcIdx] * w;
      outR[outPos + i] += rightIn[srcIdx] * w;
      norm[outPos + i] += w;
    }

    prevOffset = bestOffset;
    outPos += synHop;
    inPos += anaHop;
  }

  const finalL = new Float32Array(outLen);
  const finalR = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const n = norm[i] > 1e-4 ? norm[i] : 1;
    finalL[i] = outL[i] / n;
    finalR[i] = outR[i] / n;
  }
  return { left: finalL, right: finalR };
}

function buildConvolverImpulse(ctx, reverbLevel) {
  const specs = {
    room: { duration: 0.72, decay: 3.1 },
    cathedral: { duration: 1.55, decay: 2.3 },
    deep: { duration: 2.35, decay: 1.85 }
  };
  const cfg = specs[reverbLevel];
  if (!cfg) return null;
  const sr = ctx.sampleRate;
  const len = Math.max(1, Math.floor(sr * cfg.duration));
  const buf = ctx.createBuffer(2, len, sr);
  const preDelaySamples = Math.floor(sr * 0.022);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      if (i < preDelaySamples) {
        d[i] = 0;
        continue;
      }
      const tNorm = (i - preDelaySamples) / Math.max(1, len - preDelaySamples);
      const env = Math.pow(1 - tNorm, cfg.decay);
      const white = Math.random() * 2 - 1;
      // Gently warm-filter impulse tail so choral reverb never hisses
      lp = lp * 0.62 + white * 0.38;
      d[i] = lp * env;
    }
  }
  return buf;
}

function addPreRollIntroSfxToOffline(ctx, destNode, clipIntroFx, preRollSec) {
  const mode = normalizeClipIntroFx(clipIntroFx);
  const dur = Math.min(1.4, Math.max(0, Number(preRollSec) || 0));
  if (mode === 'off' || dur < 0.35) return;

  if (mode === 'sanctuary-chime') {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, 0); // D5 gentle sanctuary bell
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, 0);
    gain.gain.exponentialRampToValueAtTime(0.11, 0.045);
    gain.gain.exponentialRampToValueAtTime(0.0005, Math.min(dur + 0.35, ctx.length / ctx.sampleRate));
    osc.connect(gain);
    gain.connect(destNode);
    osc.start(0);
    osc.stop(Math.min(dur + 0.4, ctx.length / ctx.sampleRate));
    return;
  }

  // Breath Swell or Cinematic Whoosh via shaped noise buffer
  const sr = ctx.sampleRate;
  const nLen = Math.max(1, Math.floor(sr * Math.min(dur + 0.35, ctx.length / sr)));
  const noiseBuf = ctx.createBuffer(2, nLen, sr);
  for (let ch = 0; ch < 2; ch++) {
    const d = noiseBuf.getChannelData(ch);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < nLen; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.950 * b2 + white * 0.048;
      d[i] = (b0 + b1 + b2) * 0.25;
    }
  }

  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const filter = ctx.createBiquadFilter();
  filter.type = mode === 'cinematic-whoosh' ? 'bandpass' : 'lowpass';
  filter.frequency.setValueAtTime(mode === 'cinematic-whoosh' ? 720 : 1800, 0);
  if (mode === 'cinematic-whoosh') filter.Q.value = 0.85;

  const gain = ctx.createGain();
  const peak = mode === 'cinematic-whoosh' ? 0.16 : 0.12;
  gain.gain.setValueAtTime(0.0001, 0);
  gain.gain.exponentialRampToValueAtTime(peak, Math.max(0.08, dur * 0.85));
  gain.gain.exponentialRampToValueAtTime(0.0005, Math.max(dur + 0.25, dur * 0.9));

  src.connect(filter);
  filter.connect(gain);
  gain.connect(destNode);
  src.start(0);
}

/**
 * Fetches/reads track audio and decodes the exact [startSec..endSec] stereo PCM segment.
 */
export async function decodeTrackSegmentAudio({
  audioBlob = null,
  audioUrl = '',
  startSec = 0,
  endSec = 0,
  onStatus = null
}) {
  if (onStatus) onStatus('Decoding track audio...');
  let rawBytes;
  if (audioBlob && typeof audioBlob.arrayBuffer === 'function') {
    rawBytes = await audioBlob.arrayBuffer();
  } else if (audioUrl) {
    const res = await fetch(audioUrl, { mode: 'cors' });
    if (!res.ok) {
      throw new Error(`Failed loading track audio (${res.status}).`);
    }
    rawBytes = await res.arrayBuffer();
  } else {
    throw new Error('Track has no audio source.');
  }

  const tempCtx = new (window.AudioContext || window.webkitAudioContext)();
  let decoded;
  try {
    decoded = await tempCtx.decodeAudioData(rawBytes);
  } finally {
    try { await tempCtx.close(); } catch { }
  }

  const srcSr = decoded.sampleRate || 48000;
  const sIdx = Math.max(0, Math.min(decoded.length - 1, Math.floor(startSec * srcSr)));
  const eIdx = Math.max(sIdx + 1, Math.min(decoded.length, Math.floor(endSec * srcSr)));

  const left = decoded.getChannelData(0).slice(sIdx, eIdx);
  const right = (decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : decoded.getChannelData(0)).slice(sIdx, eIdx);
  return { left, right, sampleRate: srcSr };
}

/**
 * Fetches/reads track audio and masters the exact clip with WebAudio OfflineAudioContext.
 */
async function prepareMasteredClipAudio({
  audioBlob = null,
  audioUrl = '',
  startSec = 0,
  endSec = 0,
  audioFx = null,
  stemMix = null,
  cachedStems = null,
  abortSignal = null,
  clipIntroFx = 'off',
  preRollSec = 0,
  normalizeAudio = true,
  smoothFades = true,
  targetSampleRate = 48000,
  onStatus = null
}) {
  const segment = await decodeTrackSegmentAudio({ audioBlob, audioUrl, startSec, endSec, onStatus });
  const fx = normalizeAudioFxOptions(audioFx);
  const srcSr = segment.sampleRate || 48000;
  let segL = segment.left;
  let segR = segment.right;

  const stemCfg = resolveStemGains(stemMix);
  if (stemCfg.isActive) {
    let stems = null;
    if (
      cachedStems &&
      cachedStems.vocals?.left?.length === segL.length &&
      cachedStems.instrumental?.left?.length === segL.length &&
      (stemCfg.engine === 'dsp' || cachedStems.engine === 'ai')
    ) {
      stems = cachedStems;
    } else if (stemCfg.engine === 'ai') {
      stems = await separateStemsAiDemucs({
        left: segL,
        right: segR,
        sampleRate: srcSr,
        onStatus,
        abortSignal
      });
    } else {
      if (onStatus) onStatus('Separating Vocals & Instrumental (DSP)...');
      stems = separateStemsDsp(segL, segR, srcSr);
    }
    const mixed = mixSeparatedStems(stems.vocals, stems.instrumental, stemCfg);
    segL = mixed.left;
    segR = mixed.right;
  }

  if (!fx.shiftPitch && Math.abs(fx.speedRate - 1.0) > 0.005) {
    if (onStatus) onStatus('Time-stretching audio cleanly...');
    const stretched = stretchStereoWsola(segL, segR, srcSr, fx.speedRate);
    segL = stretched.left;
    segR = stretched.right;
  }

  const clipSpanSrc = Math.max(0.5, endSec - startSec);
  const outDurSec = estimateOutputDurationSec(clipSpanSrc, fx);
  const sr = Number(targetSampleRate) || 48000;
  const outFrames = Math.max(Math.ceil(outDurSec * sr), 1024);

  if (onStatus) onStatus('Mastering Audio FX (EQ, Reverb & Normalization)...');

  const offline = new OfflineAudioContext(2, outFrames, sr);
  const srcBuf = offline.createBuffer(2, segL.length, srcSr);
  srcBuf.copyToChannel(segL, 0);
  srcBuf.copyToChannel(segR, 1);

  const source = offline.createBufferSource();
  source.buffer = srcBuf;
  source.playbackRate.value = fx.shiftPitch ? fx.speedRate : 1.0;

  let node = source;

  // 5-band Warmth / EQ
  const gains = FX_WARMTH_GAINS[fx.warmthPreset] || FX_WARMTH_GAINS.flat;
  BAND_FREQUENCIES.forEach((freq, idx) => {
    const gVal = gains[idx] || 0;
    if (Math.abs(gVal) > 0.01) {
      const bq = offline.createBiquadFilter();
      bq.type = idx === 0 ? 'lowshelf' : (idx === BAND_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking');
      bq.frequency.value = freq;
      bq.Q.value = 1.0;
      bq.gain.value = gVal;
      node.connect(bq);
      node = bq;
    }
  });

  // Reverb Wet / Dry mix
  const wetMap = { none: 0, room: 0.24, cathedral: 0.38, deep: 0.50 };
  const wetAmt = wetMap[fx.reverbLevel] || 0;
  const impulse = wetAmt > 0 ? buildConvolverImpulse(offline, fx.reverbLevel) : null;
  const mixOut = offline.createGain();
  mixOut.gain.value = 1.0;

  if (impulse) {
    const dryGain = offline.createGain();
    const wetGain = offline.createGain();
    const convolver = offline.createConvolver();
    convolver.buffer = impulse;
    dryGain.gain.value = 1.0 - wetAmt * 0.35;
    wetGain.gain.value = wetAmt;
    node.connect(dryGain);
    dryGain.connect(mixOut);
    node.connect(convolver);
    convolver.connect(wetGain);
    wetGain.connect(mixOut);
  } else {
    node.connect(mixOut);
  }

  let masterChain = mixOut;

  // 8D Spatial slow pan sweep (~0.16 Hz)
  if (fx.spatial8d && typeof offline.createStereoPanner === 'function') {
    const panner = offline.createStereoPanner();
    const steps = Math.max(10, Math.ceil(outDurSec * 25));
    for (let s = 0; s <= steps; s++) {
      const t = Math.min(outDurSec, (s / steps) * outDurSec);
      panner.pan.setValueAtTime(Math.sin(t * 2 * Math.PI * 0.16) * 0.82, t);
    }
    masterChain.connect(panner);
    masterChain = panner;
  }

  // Smooth fade-in / fade-out envelope
  const masterGain = offline.createGain();
  if (smoothFades) {
    const fadeInDur = Math.min(0.35, outDurSec * 0.12);
    const fadeOutDur = Math.min(1.2, outDurSec * 0.22);
    masterGain.gain.setValueAtTime(0.001, 0);
    masterGain.gain.linearRampToValueAtTime(1.0, fadeInDur);
    if (outDurSec > fadeInDur + fadeOutDur + 0.1) {
      masterGain.gain.setValueAtTime(1.0, Math.max(fadeInDur, outDurSec - fadeOutDur));
      masterGain.gain.linearRampToValueAtTime(0.001, outDurSec);
    }
  } else {
    masterGain.gain.value = 1.0;
  }

  masterChain.connect(masterGain);
  masterGain.connect(offline.destination);

  // Mix optional pre-roll engagement SFX
  if (clipIntroFx && clipIntroFx !== 'off' && preRollSec >= 0.35) {
    addPreRollIntroSfxToOffline(offline, masterGain, clipIntroFx, preRollSec);
  }

  source.start(0);
  const rendered = await offline.startRendering();

  // Two-pass loudness normalization (~ -14 LUFS) & true-peak -1 dBTP limiter
  const outL = rendered.getChannelData(0);
  const outR = rendered.getChannelData(1);
  if (normalizeAudio) {
    let sumSq = 0;
    let peak = 0;
    const len = rendered.length;
    for (let i = 0; i < len; i++) {
      const l = outL[i];
      const r = outR[i];
      sumSq += (l * l + r * r) * 0.5;
      const aL = Math.abs(l);
      const aR = Math.abs(r);
      if (aL > peak) peak = aL;
      if (aR > peak) peak = aR;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, len));
    if (rms > 1e-4 && peak > 1e-4) {
      const targetRms = 0.20; // ~ -14 dBFS RMS
      const gain = Math.min(3.5, Math.min(targetRms / rms, 0.89 / peak));
      for (let i = 0; i < len; i++) {
        outL[i] = Math.max(-0.96, Math.min(0.96, outL[i] * gain));
        outR[i] = Math.max(-0.96, Math.min(0.96, outR[i] * gain));
      }
    }
  }

  return { buffer: rendered, outputDurationSec: rendered.length / sr };
}

function extractEnergyCurveFromAudioBuffer(buffer, fps, totalFrames) {
  const curve = new Float32Array(totalFrames);
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  const sr = buffer.sampleRate;
  const samplesPerFrame = Math.max(1, Math.floor(sr / fps));
  const raw = new Float32Array(totalFrames);

  for (let f = 0; f < totalFrames; f++) {
    const s0 = Math.min(ch0.length - 1, f * samplesPerFrame);
    const s1 = Math.min(ch0.length, s0 + samplesPerFrame);
    let sumSq = 0;
    for (let i = s0; i < s1; i++) {
      const m = (ch0[i] + ch1[i]) * 0.5;
      sumSq += m * m;
    }
    raw[f] = Math.sqrt(sumSq / Math.max(1, s1 - s0));
  }

  const sorted = Array.from(raw).sort((a, b) => a - b);
  const refPeak = Math.max(0.05, sorted[Math.floor(sorted.length * 0.95)] || 0.25);
  let smoothed = 0;
  for (let f = 0; f < totalFrames; f++) {
    const norm = Math.max(0, Math.min(1, raw[f] / refPeak));
    const alpha = norm > smoothed ? 0.42 : 0.14;
    smoothed += (norm - smoothed) * alpha;
    curve[f] = smoothed;
  }
  return curve;
}

async function loadImageSafe(url) {
  if (!url) return null;
  try {
    const img = new Image();
    if (/^https?:/i.test(url) && !url.startsWith(location.origin)) {
      img.crossOrigin = 'anonymous';
    }
    return await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 8000);
      img.onload = () => { clearTimeout(timer); resolve(img); };
      img.onerror = () => { clearTimeout(timer); resolve(null); };
      img.src = url;
    });
  } catch {
    return null;
  }
}

function seekVideoElement(videoEl, targetSec) {
  return new Promise((resolve) => {
    if (!videoEl || !isFinite(targetSec)) {
      resolve();
      return;
    }
    if (Math.abs((videoEl.currentTime || 0) - targetSec) < 0.008) {
      resolve();
      return;
    }
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      videoEl.removeEventListener('seeked', done);
      resolve();
    };
    const timer = setTimeout(done, 350);
    videoEl.addEventListener('seeked', done, { once: true });
    try {
      videoEl.currentTime = targetSec;
    } catch {
      done();
    }
  });
}

async function waitForEncoderQueueDrain(encoder, maxQueue = 5) {
  if (!encoder || encoder.encodeQueueSize <= maxQueue) return;
  await new Promise((resolve) => {
    const check = () => {
      if (!encoder || encoder.state === 'closed' || encoder.encodeQueueSize <= Math.max(1, maxQueue - 2)) {
        resolve();
      } else {
        setTimeout(check, 4);
      }
    };
    if ('ondequeue' in encoder) {
      const onDeq = () => {
        if (encoder.encodeQueueSize <= Math.max(1, maxQueue - 2)) {
          encoder.removeEventListener?.('dequeue', onDeq);
          resolve();
        }
      };
      encoder.addEventListener?.('dequeue', onDeq);
      setTimeout(check, 8);
    } else {
      check();
    }
  });
}

/**
 * Renders an MP4 video directly on-device using GPU WebCodecs + OfflineAudioContext.
 */
export async function renderVideoLocallyGpu({
  track,
  coverUrl,
  elmIconUrl = 'brand/elm-icon.svg',
  bgMedia = null,
  config,
  cachedStems = null,
  resolution = '1080p',
  previewCanvas = null,
  abortSignal = null,
  onProgress = null
}) {
  if (!track) throw new Error('Select a Mezmur first.');
  if (!config || !config.rangeValid) throw new Error('End time must be greater than Start time.');

  const format = config.format === '16x9' ? '16x9' : '9x16';
  const isVertical = format !== '16x9';
  const use720p = resolution === '720p';
  const outW = isVertical ? (use720p ? 720 : 1080) : (use720p ? 1280 : 1920);
  const outH = isVertical ? (use720p ? 1280 : 1920) : (use720p ? 720 : 1080);
  const fps = config.fps === 30 ? 30 : 60;

  const emitProgress = (payload) => {
    if (typeof onProgress === 'function') onProgress(payload);
  };

  emitProgress({ phase: 'probing', message: 'Initializing device GPU & WebCodecs encoder...' });
  const caps = await probeLocalGpuRenderCapabilities({ width: outW, height: outH, fps });
  if (!caps.supported) {
    throw new Error(caps.reason || 'On-device MP4 rendering is not supported on this browser.');
  }

  let wakeLock = null;
  try {
    if (typeof navigator !== 'undefined' && navigator.wakeLock?.request) {
      wakeLock = await navigator.wakeLock.request('screen').catch(() => null);
    }
  } catch { }

  const renderStartMs = performance.now();
  const baseStartSec = config.audioStartSec ?? config.startSec;
  const endSec = config.endSec;

  try {
    if (abortSignal?.aborted) throw new Error('Render cancelled.');

    const audioDecodeStartSec = config.audioSourceTrimmed ? 0 : baseStartSec;
    const audioDecodeEndSec = config.audioSourceTrimmed ? Math.max(0.5, endSec - baseStartSec) : endSec;

    const mastered = await prepareMasteredClipAudio({
      audioBlob: track.audioBlob || null,
      audioUrl: track.audio || track.audioUrl || '',
      startSec: audioDecodeStartSec,
      endSec: audioDecodeEndSec,
      audioFx: config.audioFx,
      stemMix: config.stemMix || null,
      cachedStems,
      abortSignal,
      clipIntroFx: config.rangeMode === 'clip' ? config.clipIntroFx : 'off',
      preRollSec: config.preRollSec,
      normalizeAudio: config.renderOptions?.normalizeAudio !== false,
      smoothFades: config.renderOptions?.smoothFades !== false,
      targetSampleRate: caps.audio.sampleRate,
      onStatus: (msg) => emitProgress({ phase: 'audio', message: msg })
    });

    if (abortSignal?.aborted) throw new Error('Render cancelled.');

    const outputDurationSec = mastered.outputDurationSec;
    const totalFrames = Math.max(1, Math.round(outputDurationSec * fps));
    const frameDurUs = Math.round(1_000_000 / fps);
    const frameDeltaMs = 1000 / fps;
    const sourceSpan = Math.max(0.5, endSec - baseStartSec);
    const speedRate = config.audioFx?.speedRate || 1.0;

    const energyCurve = (config.renderOptions?.audioReactive !== false || config.renderOptions?.spectrumRing !== false)
      ? extractEnergyCurveFromAudioBuffer(mastered.buffer, fps, totalFrames)
      : null;

    emitProgress({ phase: 'assets', message: 'Loading artwork & GPU scene canvas...' });
    const [coverImg, elmIconImg] = await Promise.all([
      loadImageSafe(coverUrl),
      loadImageSafe(elmIconUrl)
    ]);

    // Canvas backing store kept cleanly on GPU (`willReadFrequently: false`)
    const sceneW = isVertical ? 1080 : 1920;
    const sceneH = isVertical ? 1920 : 1080;
    const sceneCanvas = document.createElement('canvas');
    sceneCanvas.width = sceneW;
    sceneCanvas.height = sceneH;

    let encodeCanvas = sceneCanvas;
    let encodeCtx = null;
    if (outW !== sceneW || outH !== sceneH) {
      encodeCanvas = document.createElement('canvas');
      encodeCanvas.width = outW;
      encodeCanvas.height = outH;
      encodeCtx = encodeCanvas.getContext('2d', { alpha: false, willReadFrequently: false });
    }

    const activeBgMedia = isFullBleedVideoTheme(config.theme) ? bgMedia : null;
    const isVideoBackdrop = Boolean(
      activeBgMedia &&
      typeof activeBgMedia.videoWidth === 'number' &&
      activeBgMedia.videoWidth > 0 &&
      isFinite(activeBgMedia.duration) &&
      activeBgMedia.duration > 0
    );
    if (isVideoBackdrop) {
      try { activeBgMedia.pause(); } catch { }
    }

    const scene = createVideoScene({
      createCanvas: (w, h) => {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        return c;
      },
      targetCanvas: sceneCanvas,
      track,
      coverImg,
      bgMedia: activeBgMedia,
      elmIconImg,
      format,
      theme: config.theme,
      startSec: baseStartSec,
      lyricStartSec: config.rangeMode === 'clip' ? config.lyricStartSec : null,
      endSec,
      outputDurationSec,
      playbackSpeed: speedRate,
      onlyClipLyrics: config.onlyClipLyrics,
      renderOptions: config.renderOptions
    });

    const target = new ArrayBufferTarget();
    const muxer = new Muxer({
      target,
      video: {
        codec: 'avc',
        width: outW,
        height: outH
      },
      audio: {
        codec: caps.audio.muxCodec,
        numberOfChannels: 2,
        sampleRate: mastered.buffer.sampleRate
      },
      fastStart: 'in-memory',
      firstTimestampBehavior: 'offset'
    });

    let encoderFatalErr = null;
    const videoEncoder = new VideoEncoder({
      output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
      error: (err) => { encoderFatalErr = err; }
    });
    videoEncoder.configure(caps.video.config);

    const audioEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: (err) => { encoderFatalErr = err; }
    });
    audioEncoder.configure(caps.audio.config);

    // Encode Audio cleanly into 1024-sample stereo AudioData packets
    emitProgress({
      phase: 'encoding_audio',
      message: `Encoding mastered audio (${caps.audio.muxCodec.toUpperCase()})...`
    });
    const audioLen = mastered.buffer.length;
    const sr = mastered.buffer.sampleRate;
    const chL = mastered.buffer.getChannelData(0);
    const chR = mastered.buffer.getChannelData(1);
    const audioBlockSize = 1024;
    for (let offset = 0; offset < audioLen; offset += audioBlockSize) {
      if (encoderFatalErr) throw encoderFatalErr;
      if (abortSignal?.aborted) throw new Error('Render cancelled.');
      const count = Math.min(audioBlockSize, audioLen - offset);
      const planar = new Float32Array(count * 2);
      planar.set(chL.subarray(offset, offset + count), 0);
      planar.set(chR.subarray(offset, offset + count), count);
      const audioData = new AudioData({
        format: 'f32-planar',
        sampleRate: sr,
        numberOfChannels: 2,
        numberOfFrames: count,
        timestamp: Math.round((offset / sr) * 1_000_000),
        data: planar
      });
      audioEncoder.encode(audioData);
      audioData.close();
      if (audioEncoder.encodeQueueSize > 16) {
        await waitForEncoderQueueDrain(audioEncoder, 8);
      }
    }

    // Encode GPU video frames cleanly
    const previewCtx = previewCanvas ? previewCanvas.getContext('2d') : null;
    let lastVidSeekTime = -1;
    const minVidStep = fps >= 50 ? 0.020 : 0.015;
    const renderLoopStartMs = performance.now();

    for (let i = 0; i < totalFrames; i++) {
      if (encoderFatalErr) throw encoderFatalErr;
      if (abortSignal?.aborted) throw new Error('Render cancelled.');

      await waitForEncoderQueueDrain(videoEncoder, 5);

      const outSec = i / fps;
      const ratio = totalFrames > 1 ? i / (totalFrames - 1) : 0;
      const sourceTimeSec = baseStartSec + ratio * sourceSpan;

      if (isVideoBackdrop) {
        const targetVidTime = Math.max(0, (outSec * speedRate) % activeBgMedia.duration);
        if (lastVidSeekTime < 0 || Math.abs(targetVidTime - lastVidSeekTime) >= minVidStep) {
          await seekVideoElement(activeBgMedia, targetVidTime);
          lastVidSeekTime = targetVidTime;
        }
      }

      const energy = energyCurve ? energyCurve[i] : null;
      scene.renderFrame(sourceTimeSec, frameDeltaMs, i === 0, energy, outSec);

      if (encodeCtx && encodeCanvas !== sceneCanvas) {
        encodeCtx.drawImage(sceneCanvas, 0, 0, outW, outH);
      }

      if (previewCtx && previewCanvas && i % 6 === 0) {
        try {
          previewCtx.drawImage(sceneCanvas, 0, 0, previewCanvas.width, previewCanvas.height);
        } catch { }
      }

      const vFrame = new VideoFrame(encodeCanvas, {
        timestamp: Math.round(outSec * 1_000_000),
        duration: frameDurUs
      });
      try {
        videoEncoder.encode(vFrame, {
          keyFrame: i === 0 || (i % (fps * 2) === 0)
        });
      } finally {
        vFrame.close();
      }

      if ((i % 4) === 0 || i === totalFrames - 1) {
        const elapsedLoopSec = Math.max(0.1, (performance.now() - renderLoopStartMs) / 1000);
        const actualFps = (i + 1) / elapsedLoopSec;
        const pct = Math.min(99, Math.round(((i + 1) / totalFrames) * 100));
        const etaSec = actualFps > 0.1 ? Math.max(0, Math.round((totalFrames - (i + 1)) / actualFps)) : 0;
        emitProgress({
          phase: 'rendering',
          currentFrame: i + 1,
          totalFrames,
          pct,
          actualFps,
          etaSec,
          hardwareAccelerated: caps.hardwareAccelerated,
          gpuLabel: caps.gpuLabel
        });
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    emitProgress({
      phase: 'finalizing',
      pct: 99,
      message: 'Finalizing MP4 container...'
    });
    await Promise.all([videoEncoder.flush(), audioEncoder.flush()]);
    if (encoderFatalErr) throw encoderFatalErr;
    videoEncoder.close();
    audioEncoder.close();
    muxer.finalize();

    const mp4Buffer = target.buffer;
    const blob = new Blob([mp4Buffer], { type: 'video/mp4' });
    const safeTitle = String(track.title || 'mezmur')
      .replace(/[^a-zA-Z0-9\u1200-\u137F_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48) || 'mezmur';
    const fileName = `${safeTitle}_${format}_gpu_${use720p ? '720p' : '1080p'}.mp4`;
    const elapsedSec = Math.max(1, Math.round((performance.now() - renderStartMs) / 1000));

    return {
      blob,
      fileName,
      width: outW,
      height: outH,
      fps,
      durationSec: outputDurationSec,
      elapsedSec,
      hardwareAccelerated: caps.hardwareAccelerated,
      gpuLabel: caps.gpuLabel,
      audioCodec: caps.audio.muxCodec,
      sizeBytes: blob.size
    };
  } finally {
    if (wakeLock && typeof wakeLock.release === 'function') {
      try { await wakeLock.release(); } catch { }
    }
  }
}
