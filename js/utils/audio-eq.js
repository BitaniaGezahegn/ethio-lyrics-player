import { normalizeAudioFxOptions } from './video-audio-fx.js';

/**
 * CORS-safe 5-band Web Audio Equalizer, Mastering FX (Reverb/Warmth/8D) & frequency energy reader.
 * Attaches ONLY to blob: URLs or streams verified with crossOrigin="anonymous",
 * ensuring non-CORS third-party streams are never muted by Web Audio origin rules.
 */
export const EQ_PRESETS = {
  flat: { label: 'Flat (Original)', gains: [0, 0, 0, 0, 0] },
  tizita: { label: 'Warm Zema / Begena', gains: [2.5, 1.5, 2.5, 1.0, -0.5] },
  vocal: { label: 'Choir & Lyrics', gains: [-2, 1, 4, 3, 1] },
  bass: { label: 'Deep Warmth', gains: [5.5, 3.0, 0, 0, 1.0] },
  treble: { label: 'Crisp Acoustic', gains: [0, 0, 1.5, 3.0, 4.5] }
};

const BAND_FREQUENCIES = [60, 230, 910, 3600, 14000];

export class AudioEqualizer {
  constructor() {
    this.audioCtx = null;
    this.sourceNode = null;
    this.filters = [];
    this.analyser = null;
    this._freqData = null;
    this.preset = 'flat';
    this.fx = normalizeAudioFxOptions({ preset: 'original' });
    this.attachedElement = null;
    this.corsSafeAttached = false;
    this._dryGain = null;
    this._wetGain = null;
    this._convolver = null;
    this._panner = null;
    this._lfoOsc = null;
    this._lfoDepth = null;
    this._lfoStarted = false;
    this._reverbConnected = false;
    this._reverbKey = '';
  }

  loadSavedAudioFx() {
    try {
      const raw = localStorage.getItem('ethio_live_audio_fx');
      if (raw) this.fx = normalizeAudioFxOptions(JSON.parse(raw));
    } catch { }
    return this.fx;
  }

  setAudioFx(rawFx, persist = true) {
    this.fx = normalizeAudioFxOptions(rawFx);
    if (persist) {
      try { localStorage.setItem('ethio_live_audio_fx', JSON.stringify(this.fx)); } catch { }
    }
    this._applyGains();
    this._applyFxNodes();
    return this.fx;
  }

  hasActiveFx() {
    return Boolean(
      this.preset !== 'flat' ||
      (this.fx && (
        this.fx.warmthPreset !== 'flat' ||
        this.fx.reverbLevel !== 'none' ||
        this.fx.spatial8d
      ))
    );
  }

  loadSavedPreset() {
    try {
      const saved = localStorage.getItem('ethio_audio_eq_preset');
      if (saved && EQ_PRESETS[saved]) this.preset = saved;
    } catch { }
    return this.preset;
  }

  setPreset(presetId, persist = true) {
    const key = EQ_PRESETS[presetId] ? presetId : 'flat';
    this.preset = key;
    if (persist) {
      try { localStorage.setItem('ethio_audio_eq_preset', key); } catch { }
    }
    this._applyGains();
    return key;
  }

  _applyGains() {
    let gains = (EQ_PRESETS[this.preset] || EQ_PRESETS.flat).gains;
    if (this.preset === 'flat' && this.fx && this.fx.warmthPreset !== 'flat') {
      const fxWarmthMap = {
        analog: [2.5, 1.5, 1.4, -0.4, -1.2],
        choir: [-1.0, 2.0, 3.2, 2.4, 1.2],
        bass: [5.2, 2.5, 0, 0, 0.5],
        bright: [-0.5, 0.5, 1.8, 2.8, 3.6]
      };
      gains = fxWarmthMap[this.fx.warmthPreset] || gains;
    }
    this.filters.forEach((filter, idx) => {
      try {
        filter.gain.value = gains[idx] || 0;
      } catch { }
    });
  }

  _buildImpulseBuffer(ctx, durationSec = 1.6, decay = 2.6) {
    const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        const env = Math.pow(1 - i / length, decay);
        data[i] = (Math.random() * 2 - 1) * env;
      }
    }
    return impulse;
  }

  _applyFxNodes() {
    if (!this.audioCtx || !this._dryGain || !this._wetGain || !this._convolver || !this._panner || !this._lfoDepth) return;
    const fx = this.fx || normalizeAudioFxOptions({ preset: 'original' });
    try {
      const fxTail = this.filters.length ? this.filters[this.filters.length - 1] : this.sourceNode;
      if (fx.reverbLevel === 'none') {
        this._dryGain.gain.value = 1.0;
        this._wetGain.gain.value = 0;
        if (this._reverbConnected && fxTail) {
          try { fxTail.disconnect(this._convolver); } catch { }
          this._reverbConnected = false;
        }
      } else {
        if (!this._reverbConnected && fxTail) {
          fxTail.connect(this._convolver);
          this._reverbConnected = true;
        }
        if (fx.reverbLevel === 'room') {
          if (this._reverbKey !== 'room') {
            this._convolver.buffer = this._buildImpulseBuffer(this.audioCtx, 0.9, 2.8);
            this._reverbKey = 'room';
          }
          this._dryGain.gain.value = 0.88;
          this._wetGain.gain.value = 0.24;
        } else if (fx.reverbLevel === 'cathedral') {
          if (this._reverbKey !== 'cathedral') {
            this._convolver.buffer = this._buildImpulseBuffer(this.audioCtx, 1.8, 2.4);
            this._reverbKey = 'cathedral';
          }
          this._dryGain.gain.value = 0.80;
          this._wetGain.gain.value = 0.42;
        } else {
          if (this._reverbKey !== 'deep') {
            this._convolver.buffer = this._buildImpulseBuffer(this.audioCtx, 2.5, 2.1);
            this._reverbKey = 'deep';
          }
          this._dryGain.gain.value = 0.74;
          this._wetGain.gain.value = 0.52;
        }
      }

      if (fx.spatial8d) {
        if (!this._lfoStarted && this._lfoOsc) {
          this._lfoOsc.start();
          this._lfoStarted = true;
        }
        this._lfoDepth.gain.value = 0.78;
      } else {
        this._lfoDepth.gain.value = 0;
        this._panner.pan.value = 0;
      }
    } catch { }
  }

  /**
   * Safely wire a MediaElementAudioSourceNode if not yet attached and the element is CORS-safe.
   * Note: Once a media element has a MediaElementAudioSourceNode, all audio flows through Web Audio,
   * so we ONLY create the node when verified CORS-safe or local blob URL.
   *
   * @param {HTMLAudioElement} audioEl
   * @param {boolean} isCorsSafe
   * @returns {boolean}
   */
  ensureGraphForElement(audioEl, isCorsSafe) {
    if (!audioEl || typeof window === 'undefined') return false;
    if (this.attachedElement === audioEl && this.sourceNode) {
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => { });
      }
      return true;
    }
    if (!isCorsSafe) {
      return false;
    }

    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return false;
      if (!this.audioCtx) {
        this.audioCtx = new AudioCtx();
      }
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => { });
      }

      this.sourceNode = this.audioCtx.createMediaElementSource(audioEl);
      this.filters = BAND_FREQUENCIES.map((freq, idx) => {
        const f = this.audioCtx.createBiquadFilter();
        f.type = idx === 0 ? 'lowshelf' : (idx === BAND_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking');
        f.frequency.value = freq;
        f.Q.value = 1.0;
        return f;
      });
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 64;
      this.analyser.smoothingTimeConstant = 0.8;
      this._freqData = new Uint8Array(this.analyser.frequencyBinCount);

      let prev = this.sourceNode;
      for (const f of this.filters) {
        prev.connect(f);
        prev = f;
      }

      if (typeof this.audioCtx.createStereoPanner === 'function' && typeof this.audioCtx.createConvolver === 'function') {
        this._dryGain = this.audioCtx.createGain();
        this._wetGain = this.audioCtx.createGain();
        this._convolver = this.audioCtx.createConvolver();
        this._panner = this.audioCtx.createStereoPanner();
        this._lfoOsc = this.audioCtx.createOscillator();
        this._lfoOsc.type = 'sine';
        this._lfoOsc.frequency.value = 0.095;
        this._lfoDepth = this.audioCtx.createGain();
        this._lfoDepth.gain.value = 0;
        this._lfoOsc.connect(this._lfoDepth);
        this._lfoDepth.connect(this._panner.pan);
        // LFO is started lazily only when 8D spatial FX is enabled

        prev.connect(this._dryGain);
        this._convolver.connect(this._wetGain);
        this._dryGain.connect(this._panner);
        this._wetGain.connect(this._panner);
        this._panner.connect(this.analyser);
        this._reverbConnected = false;
      } else {
        prev.connect(this.analyser);
      }
      this.analyser.connect(this.audioCtx.destination);

      this.attachedElement = audioEl;
      this.corsSafeAttached = true;
      this._applyGains();
      this._applyFxNodes();
      return true;
    } catch (err) {
      console.warn('AudioEqualizer graph skipped:', err);
      return false;
    }
  }

  /**
   * Returns normalized [0..1] low-mid energy for subtle stage glow reactivity.
   * Returns 0 if not attached cleanly.
   */
  getEnergyLevel() {
    if (!this.analyser || !this._freqData || !this.corsSafeAttached) return 0;
    try {
      this.analyser.getByteFrequencyData(this._freqData);
      let sum = 0;
      const bins = Math.min(8, this._freqData.length);
      for (let i = 0; i < bins; i++) sum += this._freqData[i];
      return Math.min(1, sum / (bins * 255));
    } catch {
      return 0;
    }
  }
}
