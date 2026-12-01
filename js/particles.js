/**
 * Ambient Particles Engine
 * Renders subtle floating dust motes on the Lyrics stage.
 * Optimized for low-spec PCs: capped at ~24 FPS, DPR=1, paused when hidden,
 * paused when playback stops, and completely disabled in Lite mode.
 */
export class AmbientParticles {
  constructor(canvasElement) {
    this.canvas = canvasElement;
    if (!this.canvas) return;

    this.ctx = this.canvas.getContext('2d', { alpha: true });
    this.particles = [];
    this.numParticles = 22;
    this.isRunning = false;
    this.renderMode = false;
    this.enabled = true;
    this.stageActive = false;
    this.playing = false;
    this.rafId = null;
    this._lastFrameMs = 0;
    this._frameIntervalMs = 42; // ~24 FPS cap
    this._resizeTimer = null;

    this.init();
  }

  init() {
    this.resize();
    window.addEventListener('resize', () => {
      if (this._resizeTimer) clearTimeout(this._resizeTimer);
      this._resizeTimer = setTimeout(() => {
        this.resize();
        if (this.enabled && this.stageActive && !this.isRunning) {
          this.renderStaticFrame();
        }
      }, 150);
    }, { passive: true });

    this.particles = [];
    for (let i = 0; i < this.numParticles; i++) {
      this.particles.push(this.createParticle(true));
    }

    document.addEventListener('visibilitychange', () => {
      this.syncState();
    });

    this.syncState();
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (!this.enabled) {
      this.stop();
      this.clear();
    } else {
      this.syncState();
    }
  }

  setActiveContext({ isLyricsTab, isPlaying } = {}) {
    if (typeof isLyricsTab === 'boolean') this.stageActive = isLyricsTab;
    if (typeof isPlaying === 'boolean') this.playing = isPlaying;
    this.syncState();
  }

  syncState() {
    if (!this.canvas) return;
    if (this.renderMode) {
      this.stop();
      return;
    }
    if (!this.enabled || document.hidden || !this.stageActive) {
      this.stop();
      this.clear();
      return;
    }
    if (this.playing) {
      this.start();
    } else {
      this.stop();
      this.renderStaticFrame();
    }
  }

  setRenderMode(active) {
    this.renderMode = Boolean(active);
    if (this.renderMode) {
      this.stop();
      this.numParticles = 78;
      this.resize();
      this.particles = [];
      for (let i = 0; i < this.numParticles; i++) {
        this.particles.push(this.createParticle(true));
      }
      this.stageActive = true;
      this.playing = true;
      this.drawParticles(false);
    } else {
      this.numParticles = 22;
      this.syncState();
    }
  }

  stepDeterministic(deltaMs = 33.33) {
    if (!this.ctx || !this.canvas || !this.enabled) return;
    if (!this.width || !this.height) this.resize();
    const scale = Math.max(0.05, Number(deltaMs) / 42);
    this.drawParticles(true, scale);
  }

  resize() {
    if (!this.canvas) return;
    const cssW = this.canvas.offsetWidth || window.innerWidth;
    const cssH = this.canvas.offsetHeight || window.innerHeight;
    const dpr = this.renderMode ? Math.min(3, window.devicePixelRatio || 1) : 1;
    this.width = cssW;
    this.height = cssH;
    this.canvas.width = Math.max(1, Math.round(cssW * dpr));
    this.canvas.height = Math.max(1, Math.round(cssH * dpr));
    if (this.ctx) {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  clear() {
    if (!this.ctx || !this.canvas) return;
    this.ctx.clearRect(0, 0, this.width || this.canvas.width, this.height || this.canvas.height);
  }

  createParticle(randomY = false) {
    const isBokeh = this.renderMode && Math.random() < 0.18;
    return {
      x: Math.random() * (this.width || 1000),
      y: randomY ? Math.random() * (this.height || 800) : -10,
      size: this.renderMode
        ? (isBokeh ? (Math.random() * 1.4 + 2.2) : (Math.random() * 1.3 + 0.9))
        : (Math.random() * 1.8 + 1.2),
      bucket: this.renderMode ? (isBokeh ? 2 : (Math.random() < 0.5 ? 0 : 1)) : (Math.random() < 0.5 ? 0 : 1),
      vy: Math.random() * 0.65 + 0.3,
      vx: (Math.random() - 0.5) * 0.35,
      sway: Math.random() * Math.PI * 2,
      swaySpeed: Math.random() * 0.025 + 0.012
    };
  }

  start() {
    if (this.isRunning || !this.enabled || document.hidden || !this.stageActive) return;
    this.isRunning = true;
    this._lastFrameMs = 0;
    this.rafId = requestAnimationFrame((ts) => this.loop(ts));
  }

  stop() {
    this.isRunning = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  renderStaticFrame() {
    if (!this.ctx || !this.enabled || !this.stageActive) return;
    this.drawParticles(false);
  }

  drawParticles(advance, stepScale = 1) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    ctx.clearRect(0, 0, w, h);

    if (advance) {
      for (let i = 0; i < this.particles.length; i++) {
        const p = this.particles[i];
        p.sway += p.swaySpeed * stepScale;
        p.y += p.vy * stepScale;
        p.x += (p.vx + Math.sin(p.sway) * 0.35) * stepScale;
        if (p.y > h + 15) {
          p.y = -10;
          p.x = ((p.x + w * 0.37) % w + w) % w;
        }
        if (p.x < -15) p.x = w + 10;
        else if (p.x > w + 15) p.x = -10;
      }
    }

    if (this.renderMode) {
      const renderStyles = [
        'rgba(255, 255, 255, 0.20)',
        'rgba(255, 255, 255, 0.36)',
        'rgba(255, 255, 255, 0.14)'
      ];
      for (let bucket = 0; bucket < 3; bucket++) {
        ctx.fillStyle = renderStyles[bucket];
        ctx.beginPath();
        for (let i = 0; i < this.particles.length; i++) {
          const p = this.particles[i];
          if (p.bucket === bucket) {
            const radius = bucket === 2 ? p.size * 1.45 : p.size * 0.68;
            ctx.moveTo(p.x + radius, p.y);
            ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
          }
        }
        ctx.fill();
      }
      return;
    }

    const styles = ['rgba(255, 255, 255, 0.16)', 'rgba(255, 255, 255, 0.30)'];
    for (let bucket = 0; bucket < 2; bucket++) {
      ctx.fillStyle = styles[bucket];
      for (let i = 0; i < this.particles.length; i++) {
        const p = this.particles[i];
        if (p.bucket === bucket) {
          ctx.fillRect(p.x | 0, p.y | 0, p.size, p.size);
        }
      }
    }
  }

  loop(now) {
    if (!this.isRunning) return;
    if (!this._lastFrameMs || (now - this._lastFrameMs) >= this._frameIntervalMs) {
      this._lastFrameMs = now;
      this.drawParticles(true);
    }
    this.rafId = requestAnimationFrame((ts) => this.loop(ts));
  }
}
