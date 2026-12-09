/**
 * Shared TikTok / YouTube Mezmur Audio FX Presets & FFmpeg Filter Builder.
 * Consumed by both browser Web Audio live audition (js/app.js) and
 * headless FFmpeg pre-processing (scripts/render-video.mjs).
 */
import { normalizeStemMixOptions, resolveStemGains } from './audio-stem-separator.js';

export const AUDIO_FX_PRESETS = {
  original: {
    id: 'original',
    label: 'Original Master',
    speedRate: 1.0,
    shiftPitch: false,
    reverbLevel: 'none',
    warmthPreset: 'flat',
    spatial8d: false
  },
  'slowed-reverb': {
    id: 'slowed-reverb',
    label: 'Slowed + Reverb',
    speedRate: 0.88,
    shiftPitch: true,
    reverbLevel: 'cathedral',
    warmthPreset: 'analog',
    spatial8d: false
  },
  'sacred-reverb': {
    id: 'sacred-reverb',
    label: 'Sanctuary Reverb',
    speedRate: 1.0,
    shiftPitch: false,
    reverbLevel: 'cathedral',
    warmthPreset: 'analog',
    spatial8d: false
  },
  'choir-clarity': {
    id: 'choir-clarity',
    label: 'Choir Clarity',
    speedRate: 1.0,
    shiftPitch: false,
    reverbLevel: 'room',
    warmthPreset: 'choir',
    spatial8d: false
  },
  '8d-ethereal': {
    id: '8d-ethereal',
    label: '8D Spatial',
    speedRate: 0.96,
    shiftPitch: true,
    reverbLevel: 'room',
    warmthPreset: 'analog',
    spatial8d: true
  },
  'sped-up': {
    id: 'sped-up',
    label: 'Uplifting (1.12x)',
    speedRate: 1.12,
    shiftPitch: true,
    reverbLevel: 'room',
    warmthPreset: 'bright',
    spatial8d: false
  }
};

const REVERB_LEVELS = new Set(['none', 'room', 'cathedral', 'deep']);
const WARMTH_PRESETS = new Set(['flat', 'analog', 'choir', 'bass', 'bright']);
export const CLIP_INTRO_FX_MODES = ['off', 'breath-swell', 'sanctuary-chime', 'cinematic-whoosh'];

export function normalizeClipIntroFx(mode) {
  return CLIP_INTRO_FX_MODES.includes(mode) ? mode : 'breath-swell';
}

/**
 * Resolves exact clip audio bounds (including optional 1s pre-roll engagement lead-in)
 * separately from lyricStartSec so the previous line is never accidentally shown.
 */
export function resolveClipTiming({
  startSec = 0,
  endSec = 0,
  rangeMode = 'full',
  clipIntroFx = 'breath-swell',
  audioLeadSec = null,
  audioFx = null
} = {}) {
  const s = Math.max(0, Number(startSec) || 0);
  const e = Math.max(s + 0.5, Number(endSec) || (s + 0.5));
  const introMode = rangeMode === 'clip' ? normalizeClipIntroFx(clipIntroFx) : 'off';
  const hasCustomLead = typeof audioLeadSec === 'number' && isFinite(audioLeadSec) && audioLeadSec >= 0;
  const desiredPreRoll = rangeMode === 'clip'
    ? (hasCustomLead ? Math.min(s, Math.max(0, audioLeadSec)) : (introMode !== 'off' && s >= 0.35 ? 1.0 : 0))
    : 0;
  const audioStartSec = Math.max(0, Number((s - desiredPreRoll).toFixed(2)));
  const preRollSec = Number((s - audioStartSec).toFixed(2));
  const sourceSpanSec = Math.max(0.5, e - audioStartSec);
  const outputDurationSec = estimateOutputDurationSec(sourceSpanSec, audioFx);

  return {
    introMode,
    lyricStartSec: s,
    audioStartSec,
    preRollSec,
    endSec: e,
    sourceSpanSec,
    outputDurationSec
  };
}

/**
 * Synthesizes an FFmpeg lavfi pre-roll sound effect descriptor for the lead-in before the drop.
 */
export function buildFfmpegIntroSfxSpec(clipIntroFx, preRollSec) {
  const mode = normalizeClipIntroFx(clipIntroFx);
  const rawDur = Math.max(0, Number(preRollSec) || 0);
  if (mode === 'off' || rawDur < 0.35) return null;
  const dur = Math.min(1.4, rawDur);

  if (mode === 'sanctuary-chime') {
    const total = (dur + 0.45).toFixed(2);
    return {
      lavfiInput: `sine=f=587.33:r=48000:d=${total}`,
      sfxFilter: `aecho=0.8:0.86:85|195:0.42|0.25,afade=t=in:st=0:d=0.05,afade=t=out:st=0.18:d=${(dur + 0.2).toFixed(2)}:curve=exp,volume=0.16`
    };
  }
  if (mode === 'cinematic-whoosh') {
    const total = (dur + 0.30).toFixed(2);
    return {
      lavfiInput: `anoisesrc=color=pink:r=48000:d=${total}:a=0.22`,
      sfxFilter: `highpass=f=240,lowpass=f=2400,afade=t=in:st=0:d=${(dur * 0.85).toFixed(2)}:curve=qsin,afade=t=out:st=${(dur * 0.88).toFixed(2)}:d=0.30:curve=qsin`
    };
  }
  // default: 'breath-swell'
  const total = (dur + 0.35).toFixed(2);
  return {
    lavfiInput: `anoisesrc=color=pink:r=48000:d=${total}:a=0.14`,
    sfxFilter: `lowpass=f=2200,afade=t=in:st=0:d=${(dur * 0.82).toFixed(2)}:curve=qsin,afade=t=out:st=${(dur * 0.92).toFixed(2)}:d=0.32:curve=qsin`
  };
}

export function normalizeAudioFxOptions(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const presetKey = AUDIO_FX_PRESETS[input.preset] ? input.preset : 'original';
  const base = AUDIO_FX_PRESETS[presetKey];

  const rawRate = Number(input.speedRate ?? base.speedRate);
  const speedRate = isFinite(rawRate)
    ? Math.round(Math.max(0.75, Math.min(1.25, rawRate)) * 100) / 100
    : base.speedRate;

  const shiftPitch = typeof input.shiftPitch === 'boolean' ? input.shiftPitch : base.shiftPitch;
  const reverbLevel = REVERB_LEVELS.has(input.reverbLevel) ? input.reverbLevel : base.reverbLevel;
  const warmthPreset = WARMTH_PRESETS.has(input.warmthPreset) ? input.warmthPreset : base.warmthPreset;
  const spatial8d = typeof input.spatial8d === 'boolean' ? input.spatial8d : base.spatial8d;

  return {
    preset: presetKey,
    speedRate,
    shiftPitch,
    reverbLevel,
    warmthPreset,
    spatial8d
  };
}

export function getReverbTailSec(reverbLevel) {
  switch (reverbLevel) {
    case 'room': return 0.35;
    case 'cathedral': return 0.75;
    case 'deep': return 1.05;
    default: return 0;
  }
}

/**
 * Calculates total rendered output clip duration after tempo alteration and reverb tail padding.
 */
export function estimateOutputDurationSec(sourceClipSec, rawFx) {
  const clip = Math.max(0.5, Number(sourceClipSec) || 0.5);
  const fx = normalizeAudioFxOptions(rawFx);
  const stretched = clip / fx.speedRate;
  return stretched + getReverbTailSec(fx.reverbLevel);
}

/**
 * Builds an ordered FFmpeg -af filter array.
 * Order: Sample Rate Lock -> Speed/Pitch -> Tonal EQ/Compression -> Reverb Pad & Echo -> 8D Pan -> Fades -> Loudnorm.
 */
export function buildFfmpegAudioFilters(rawFx, {
  normalizeAudio = true,
  smoothFades = true,
  sourceClipSec = 30,
  startSec = 0,
  preRollSec = 0
} = {}) {
  const fx = normalizeAudioFxOptions(rawFx);
  const filters = [];

  // 1. Speed & Pitch alteration (force 48kHz base so asetrate ratio is source-rate independent)
  if (Math.abs(fx.speedRate - 1.0) > 0.004) {
    if (fx.shiftPitch) {
      filters.push('aresample=48000', `asetrate=48000*${fx.speedRate.toFixed(4)}`, 'aresample=48000');
    } else {
      filters.push(`atempo=${fx.speedRate.toFixed(4)}`);
    }
  }

  // 2. Warmth / Choir Clarity mastering chain
  switch (fx.warmthPreset) {
    case 'analog':
      filters.push(
        'lowshelf=f=130:g=2.5',
        'equalizer=f=2200:t=q:w=1.3:g=1.4',
        'lowpass=f=14500',
        'acompressor=threshold=-17dB:ratio=2.2:attack=18:release=160'
      );
      break;
    case 'choir':
      filters.push(
        'lowshelf=f=110:g=2.0',
        'equalizer=f=2400:t=q:w=1.3:g=3.0',
        'highshelf=f=9500:g=1.8',
        'acompressor=threshold=-16dB:ratio=2.5:attack=15:release=140'
      );
      break;
    case 'bass':
      filters.push(
        'lowshelf=f=95:g=5.2',
        'equalizer=f=2000:t=q:w=1.4:g=1.5',
        'acompressor=threshold=-15dB:ratio=2.6:attack=14:release=130'
      );
      break;
    case 'bright':
      filters.push(
        'highshelf=f=7500:g=2.8',
        'equalizer=f=2600:t=q:w=1.3:g=1.8',
        'acompressor=threshold=-17dB:ratio=2.0:attack=16:release=140'
      );
      break;
    default:
      break;
  }

  // 3. Natural reverb tail padding + multi-tap reflections
  const tailSec = getReverbTailSec(fx.reverbLevel);
  if (tailSec > 0) {
    filters.push(`apad=pad_dur=${tailSec.toFixed(2)}`);
    if (fx.reverbLevel === 'room') {
      filters.push('aecho=0.88:0.90:42|95:0.26|0.14');
    } else if (fx.reverbLevel === 'cathedral') {
      filters.push('aecho=0.82:0.86:55|135|280|490:0.42|0.34|0.24|0.14');
    } else if (fx.reverbLevel === 'deep') {
      filters.push('aecho=0.78:0.84:75|185|390|720:0.48|0.38|0.28|0.18');
    }
  }

  // 4. Optional 8D binaural pan rotation
  if (fx.spatial8d) {
    filters.push('apulsator=mode=sine:amount=0.82:hz=0.095');
  }

  // 5. Smooth Fade In / Out aligned to altered output duration
  const outDuration = estimateOutputDurationSec(sourceClipSec, fx);
  if (smoothFades || preRollSec >= 0.35) {
    const preOutSec = preRollSec > 0 ? (preRollSec / fx.speedRate) : 0;
    const fadeInSec = preRollSec >= 0.35
      ? Math.min(1.2, Math.max(0.55, preOutSec * 0.95))
      : (startSec > 0.5
          ? Math.min(1.5, outDuration * 0.15)
          : Math.min(0.4, outDuration * 0.05));
    const fadeOutSec = smoothFades ? Math.min(2.2, outDuration * 0.2) : 0.05;
    const fadeOutStart = Math.max(0, outDuration - fadeOutSec);
    filters.push(
      `afade=t=in:st=0:d=${fadeInSec.toFixed(3)}:curve=qsin`
    );
    if (smoothFades) {
      filters.push(`afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${fadeOutSec.toFixed(3)}:curve=qsin`);
    }
  }

  // 6. Broadcast loudness normalization (-14 LUFS) or protective ceiling limiter
  if (normalizeAudio) {
    filters.push('loudnorm=I=-14:TP=-1.5:LRA=11');
  } else if (fx.reverbLevel !== 'none' || fx.warmthPreset !== 'flat' || fx.spatial8d) {
    filters.push('alimiter=limit=0.94');
  }

  return filters;
}

/**
 * Real-time browser Web Audio preview chain for Cloud Video Studio Live Preview.
 * Auditions Speed/Pitch, Warmth/Choir EQ, algorithmic Cathedral Reverb, and 8D Panning.
 */
export class VideoAudioFxPreview {
  constructor() {
    this.audioEl = null;
    this.audioCtx = null;
    this.sourceNode = null;
    this.lowShelf = null;
    this.midPeak = null;
    this.highShelf = null;
    this.dryGain = null;
    this.wetGain = null;
    this.convolver = null;
    this.panner = null;
    this.lfoOsc = null;
    this.lfoDepth = null;
    this.compressor = null;
    this.currentUrl = '';
    this.graphReady = false;
    this.corsBlocked = false;
    this.currentFx = normalizeAudioFxOptions({});
    this.currentStemMix = normalizeStemMixOptions({});
    this._impulseCache = new Map();
    this._bypassGain = null;
    this._stemMixBus = null;
    this._dspVocalGain = null;
    this._dspInstGain = null;
    this._aiVocalGain = null;
    this._aiInstGain = null;
    this._aiStems = null;
    this._aiActiveNodes = null;
  }

  _ensureAudioElement() {
    if (this.audioEl || typeof Audio === 'undefined') return;
    const el = new Audio();
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    el.volume = 0.9;
    el.addEventListener('error', () => {
      if (el.crossOrigin && this.currentUrl && !this.corsBlocked) {
        this.corsBlocked = true;
        el.removeAttribute('crossOrigin');
        el.src = this.currentUrl;
        el.load();
      }
    });
    this.audioEl = el;
  }

  _buildImpulseBuffer(ctx, durationSec, decay) {
    const key = `${ctx.sampleRate}:${durationSec}:${decay}`;
    if (this._impulseCache.has(key)) return this._impulseCache.get(key);
    const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
    const buf = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        const env = Math.pow(1 - i / length, decay);
        data[i] = (Math.random() * 2 - 1) * env;
      }
    }
    this._impulseCache.set(key, buf);
    return buf;
  }

  _ensureGraph() {
    if (this.graphReady || this.corsBlocked || !this.audioEl || typeof window === 'undefined') return false;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;
    try {
      if (!this.audioCtx) this.audioCtx = new AudioCtx();
      if (this.audioCtx.state === 'suspended') this.audioCtx.resume().catch(() => { });

      const ctx = this.audioCtx;
      this.sourceNode = ctx.createMediaElementSource(this.audioEl);

      // Stem Separation Bus (Bypass vs Real-Time DSP Mid/Side Crossover vs AI Buffer Nodes)
      this._bypassGain = ctx.createGain();
      this._bypassGain.gain.value = 1;

      this._stemMixBus = ctx.createGain();
      this._stemMixBus.gain.value = 0;

      this._dspVocalGain = ctx.createGain();
      this._dspVocalGain.gain.value = 1;
      this._dspInstGain = ctx.createGain();
      this._dspInstGain.gain.value = 1;

      this._aiVocalGain = ctx.createGain();
      this._aiVocalGain.gain.value = 1;
      this._aiInstGain = ctx.createGain();
      this._aiInstGain.gain.value = 1;

      const splitter = ctx.createChannelSplitter(2);
      const midSum = ctx.createGain();
      midSum.gain.value = 0.5;
      splitter.connect(midSum, 0);
      splitter.connect(midSum, 1);

      // Low-end (< 220 Hz) always feeds Instrumental
      const instLow = ctx.createBiquadFilter();
      instLow.type = 'lowpass';
      instLow.frequency.value = 220;
      midSum.connect(instLow);
      instLow.connect(this._dspInstGain);

      // Center Vocal Band (220 Hz - 7.6 kHz)
      const vocHp = ctx.createBiquadFilter();
      vocHp.type = 'highpass';
      vocHp.frequency.value = 220;
      const vocLp = ctx.createBiquadFilter();
      vocLp.type = 'lowpass';
      vocLp.frequency.value = 7600;
      midSum.connect(vocHp);
      vocHp.connect(vocLp);
      vocLp.connect(this._dspVocalGain);

      // Side channel ((L - R) * 0.6) feeds Stereo Instrumental
      const sideLPlus = ctx.createGain();
      sideLPlus.gain.value = 0.6;
      const sideRMinus = ctx.createGain();
      sideRMinus.gain.value = -0.6;
      const sideRPlus = ctx.createGain();
      sideRPlus.gain.value = 0.6;
      const sideLMinus = ctx.createGain();
      sideLMinus.gain.value = -0.6;
      const sideMerger = ctx.createChannelMerger(2);
      splitter.connect(sideLPlus, 0);
      splitter.connect(sideRMinus, 1);
      sideLPlus.connect(sideMerger, 0, 0);
      sideRMinus.connect(sideMerger, 0, 0);
      splitter.connect(sideRPlus, 1);
      splitter.connect(sideLMinus, 0);
      sideRPlus.connect(sideMerger, 0, 1);
      sideLMinus.connect(sideMerger, 0, 1);
      const sideHp = ctx.createBiquadFilter();
      sideHp.type = 'highpass';
      sideHp.frequency.value = 220;
      sideMerger.connect(sideHp);
      sideHp.connect(this._dspInstGain);

      this.lowShelf = ctx.createBiquadFilter();
      this.lowShelf.type = 'lowshelf';
      this.lowShelf.frequency.value = 130;

      this.midPeak = ctx.createBiquadFilter();
      this.midPeak.type = 'peaking';
      this.midPeak.frequency.value = 2300;
      this.midPeak.Q.value = 1.25;

      this.highShelf = ctx.createBiquadFilter();
      this.highShelf.type = 'highshelf';
      this.highShelf.frequency.value = 8500;

      this.dryGain = ctx.createGain();
      this.wetGain = ctx.createGain();
      this.convolver = ctx.createConvolver();

      this.panner = ctx.createStereoPanner();
      this.lfoOsc = ctx.createOscillator();
      this.lfoOsc.type = 'sine';
      this.lfoOsc.frequency.value = 0.095;
      this.lfoDepth = ctx.createGain();
      this.lfoDepth.gain.value = 0;
      this.lfoOsc.connect(this.lfoDepth);
      this.lfoDepth.connect(this.panner.pan);
      this.lfoOsc.start();

      this.compressor = ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -16;
      this.compressor.ratio.value = 2.4;

      this.sourceNode.connect(this._bypassGain);
      this.sourceNode.connect(splitter);
      this._bypassGain.connect(this.lowShelf);
      this._dspVocalGain.connect(this._stemMixBus);
      this._dspInstGain.connect(this._stemMixBus);
      this._stemMixBus.connect(this.lowShelf);

      this._aiVocalGain.connect(this.lowShelf);
      this._aiInstGain.connect(this.lowShelf);

      this.lowShelf.connect(this.midPeak);
      this.lowShelf.connect(this.midPeak);
      this.midPeak.connect(this.highShelf);

      this.highShelf.connect(this.dryGain);
      this.highShelf.connect(this.convolver);
      this.convolver.connect(this.wetGain);

      this.dryGain.connect(this.panner);
      this.wetGain.connect(this.panner);
      this.panner.connect(this.compressor);
      this.compressor.connect(ctx.destination);

      this.graphReady = true;
      return true;
    } catch {
      return false;
    }
  }

  applyStemMix(rawStemMix) {
    const resolved = resolveStemGains(rawStemMix);
    this.currentStemMix = resolved;
    if (!this.graphReady || !this.audioCtx) return;

    if (this._aiVocalGain && this._aiInstGain) {
      this._aiVocalGain.gain.value = resolved.vocalGain;
      this._aiInstGain.gain.value = resolved.instGain;
    }

    if (this._bypassGain && this._stemMixBus && this._dspVocalGain && this._dspInstGain) {
      if (!resolved.isActive) {
        this._bypassGain.gain.value = 1.0;
        this._stemMixBus.gain.value = 0;
      } else {
        this._bypassGain.gain.value = 0;
        this._stemMixBus.gain.value = 1.0;
        this._dspVocalGain.gain.value = resolved.vocalGain;
        this._dspInstGain.gain.value = resolved.instGain;
      }
    }
  }

  setAiStemBuffers(stemData) {
    if (!stemData || !stemData.vocals || !stemData.instrumental) {
      this._aiStems = null;
      return;
    }
    this._aiStems = stemData;
  }

  clearAiStemBuffers() {
    this._stopAiNodes();
    this._aiStems = null;
  }

  _stopAiNodes() {
    if (!this._aiActiveNodes) return;
    try { this._aiActiveNodes.vocSrc.stop(); } catch { }
    try { this._aiActiveNodes.instSrc.stop(); } catch { }
    try { this._aiActiveNodes.vocSrc.disconnect(); } catch { }
    try { this._aiActiveNodes.instSrc.disconnect(); } catch { }
    this._aiActiveNodes = null;
  }

  _hasMatchingAiStems(sourceSec) {
    if (!this._aiStems || !this.audioCtx) return false;
    if (this.currentStemMix?.engine !== 'ai' || !this.currentStemMix?.isActive) return false;
    const s = Number(sourceSec) || 0;
    return s >= (this._aiStems.startSec - 0.15) && s < (this._aiStems.endSec - 0.05);
  }

  applyFx(rawFx, rawStemMix = null) {
    const fx = normalizeAudioFxOptions(rawFx);
    this.currentFx = fx;
    if (rawStemMix !== null) {
      this.applyStemMix(rawStemMix);
    }
    if (this.audioEl) {
      this.audioEl.playbackRate = fx.speedRate;
      const keepPitch = !fx.shiftPitch;
      this.audioEl.preservesPitch = keepPitch;
      if ('mozPreservesPitch' in this.audioEl) this.audioEl.mozPreservesPitch = keepPitch;
      if ('webkitPreservesPitch' in this.audioEl) this.audioEl.webkitPreservesPitch = keepPitch;
    }
    if (this._aiActiveNodes) {
      try {
        this._aiActiveNodes.vocSrc.playbackRate.value = fx.speedRate;
        this._aiActiveNodes.instSrc.playbackRate.value = fx.speedRate;
      } catch { }
    }
    if (!this.graphReady || !this.audioCtx) return;

    const eqMap = {
      flat: [0, 0, 0],
      analog: [2.5, 1.4, -1.2],
      choir: [2.0, 3.0, 1.8],
      bass: [5.2, 1.5, 0],
      bright: [0, 1.8, 2.8]
    };
    const [low, mid, high] = eqMap[fx.warmthPreset] || eqMap.flat;
    this.lowShelf.gain.value = low;
    this.midPeak.gain.value = mid;
    this.highShelf.gain.value = high;

    if (fx.reverbLevel === 'none') {
      this.dryGain.gain.value = 1.0;
      this.wetGain.gain.value = 0;
    } else if (fx.reverbLevel === 'room') {
      this.convolver.buffer = this._buildImpulseBuffer(this.audioCtx, 0.9, 2.8);
      this.dryGain.gain.value = 0.88;
      this.wetGain.gain.value = 0.24;
    } else if (fx.reverbLevel === 'cathedral') {
      this.convolver.buffer = this._buildImpulseBuffer(this.audioCtx, 1.8, 2.4);
      this.dryGain.gain.value = 0.80;
      this.wetGain.gain.value = 0.42;
    } else {
      this.convolver.buffer = this._buildImpulseBuffer(this.audioCtx, 2.5, 2.1);
      this.dryGain.gain.value = 0.74;
      this.wetGain.gain.value = 0.52;
    }

    this.lfoDepth.gain.value = fx.spatial8d ? 0.82 : 0;
    if (!fx.spatial8d) {
      this.panner.pan.value = 0;
    }
  }

  loadSource(url) {
    const clean = String(url || '').trim();
    if (!clean) return;
    this._ensureAudioElement();
    if (!this.audioEl) return;
    if (this.currentUrl === clean) return;
    this.clearAiStemBuffers();
    this.currentUrl = clean;
    this.corsBlocked = false;
    this.audioEl.crossOrigin = 'anonymous';
    this.audioEl.src = clean;
    this.audioEl.load();
  }

  async playFromSourceTime(sourceSec, rawFx, introOpts = null, rawStemMix = null) {
    this._ensureAudioElement();
    if (!this.audioEl || !this.currentUrl) return;
    this._ensureGraph();
    this.applyFx(rawFx, rawStemMix);
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      try { await this.audioCtx.resume(); } catch { }
    }
    this._stopAiNodes();

    if (this._hasMatchingAiStems(sourceSec) && this._aiVocalGain && this._aiInstGain) {
      try { this.audioEl.pause(); } catch { }
      try {
        const ctx = this.audioCtx;
        const { vocals, instrumental, sampleRate, startSec } = this._aiStems;
        const sr = sampleRate || 48000;
        const makeBuf = (stem) => {
          const buf = ctx.createBuffer(2, stem.left.length, sr);
          buf.copyToChannel(stem.left, 0);
          buf.copyToChannel(stem.right, 1);
          return buf;
        };
        const vocSrc = ctx.createBufferSource();
        vocSrc.buffer = makeBuf(vocals);
        vocSrc.playbackRate.value = this.currentFx.speedRate || 1.0;

        const instSrc = ctx.createBufferSource();
        instSrc.buffer = makeBuf(instrumental);
        instSrc.playbackRate.value = this.currentFx.speedRate || 1.0;

        vocSrc.connect(this._aiVocalGain);
        instSrc.connect(this._aiInstGain);

        const offsetSec = Math.max(0, (Number(sourceSec) || 0) - (Number(startSec) || 0));
        const now = ctx.currentTime + 0.01;
        vocSrc.start(now, offsetSec);
        instSrc.start(now, offsetSec);
        this._aiActiveNodes = { vocSrc, instSrc };

        if (introOpts && introOpts.preRollSec >= 0.35 && introOpts.introMode && introOpts.introMode !== 'off') {
          const delayMs = Math.max(0, ((introOpts.lyricStartSec || 0) - (Number(sourceSec) || 0)) * 1000);
          if (delayMs > 120) {
            this.playPreRollSfx(introOpts.introMode, delayMs / 1000);
          }
        }
        return;
      } catch {
        this._stopAiNodes();
      }
    }

    try {
      const targetSec = Math.max(0, Number(sourceSec) || 0);
      if (this.audioEl.readyState < 1) {
        await new Promise((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            this.audioEl.removeEventListener('loadedmetadata', finish);
            this.audioEl.removeEventListener('canplay', finish);
            this.audioEl.removeEventListener('error', finish);
            resolve();
          };
          this.audioEl.addEventListener('loadedmetadata', finish, { once: true });
          this.audioEl.addEventListener('canplay', finish, { once: true });
          this.audioEl.addEventListener('error', finish, { once: true });
          setTimeout(finish, 4000);
        });
      }
      this.audioEl.currentTime = targetSec;
      await this.audioEl.play();
      if (introOpts && introOpts.preRollSec >= 0.35 && introOpts.introMode && introOpts.introMode !== 'off') {
        const delayMs = Math.max(0, ((introOpts.lyricStartSec || 0) - (Number(sourceSec) || 0)) * 1000);
        if (delayMs > 120) {
          this.playPreRollSfx(introOpts.introMode, delayMs / 1000);
        }
      }
    } catch { }
  }

  playPreRollSfx(mode = 'breath-swell', durationSec = 1.0) {
    if (!this.audioCtx || mode === 'off') return;
    try {
      const ctx = this.audioCtx;
      const now = ctx.currentTime;
      const dur = Math.max(0.35, Math.min(1.5, Number(durationSec) || 1.0));

      if (mode === 'sanctuary-chime') {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(587.33, now);
        g.gain.setValueAtTime(0.001, now);
        g.gain.linearRampToValueAtTime(0.09, now + 0.06);
        g.gain.exponentialRampToValueAtTime(0.001, now + dur + 0.3);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + dur + 0.32);
        return;
      }

      // Soft pink noise swell ('breath-swell' or 'cinematic-whoosh')
      const bufSize = Math.max(1, Math.floor(ctx.sampleRate * (dur + 0.25)));
      const buf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
      const data = buf.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < bufSize; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + w * 0.029;
        b1 = 0.985 * b1 + w * 0.032;
        b2 = 0.950 * b2 + w * 0.048;
        data[i] = (b0 + b1 + b2 + w * 0.04) * 0.6;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const filter = ctx.createBiquadFilter();
      filter.type = mode === 'cinematic-whoosh' ? 'bandpass' : 'lowpass';
      filter.frequency.setValueAtTime(mode === 'cinematic-whoosh' ? 420 : 600, now);
      filter.frequency.exponentialRampToValueAtTime(mode === 'cinematic-whoosh' ? 2400 : 2200, now + dur);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(mode === 'cinematic-whoosh' ? 0.16 : 0.11, now + dur * 0.9);
      gain.gain.linearRampToValueAtTime(0.001, now + dur + 0.2);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      src.start(now);
    } catch { }
  }

  seekToSourceTime(sourceSec) {
    if (this._aiActiveNodes) {
      this.playFromSourceTime(sourceSec, this.currentFx, null, this.currentStemMix);
      return;
    }
    if (!this.audioEl || !this.currentUrl) return;
    try {
      this.audioEl.currentTime = Math.max(0, Number(sourceSec) || 0);
    } catch { }
  }

  pause() {
    this._stopAiNodes();
    if (this.audioEl) {
      try { this.audioEl.pause(); } catch { }
    }
  }
}
