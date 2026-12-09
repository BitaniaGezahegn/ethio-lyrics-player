/**
 * Interactive controller for ELM's Single-Page Information & Community Hub (about.html).
 * Zero external dependencies — pure ES module.
 */

const DEMO_LINES = [
  { am: 'ውለታህ ብዙ ነው በሕይወቴ', en: 'Your grace abounds throughout my life' },
  { am: 'ልቤ በምስጋና ይሞላል ዘወትር', en: 'My heart overflows with thanksgiving always' },
  { am: 'በቸርነትህ መንገድ መራኸኝ', en: 'You guided me upon Your path of mercy' },
  { am: 'ስምህን ከፍ አድርጌ አመሰግናለሁ', en: 'Exalting Your name, I give You praise' }
];

const LRC_SAMPLE_LINES = [
  'ውለታህ ብዙ ነው በሕይወቴ',
  'ልቤ በምስጋና ይሞላል ዘወትር',
  'በቸርነትህ መንገድ መራኸኝ',
  'ስምህን ከፍ አድርጌ አመሰግናለሁ'
];

function formatLrcTimestamp(totalSeconds) {
  const clamped = Math.max(0, totalSeconds);
  const mins = Math.floor(clamped / 60);
  const secs = Math.floor(clamped % 60);
  const centis = Math.floor((clamped - Math.floor(clamped)) * 100);
  return `[${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}]`;
}

function initScrollAndNav() {
  const progressBar = document.getElementById('scrollProgressBar');
  const navLinks = Array.from(document.querySelectorAll('.nav-links .nav-link, .mobile-drawer .nav-link'));
  const sections = Array.from(document.querySelectorAll('main section[id]'));
  const mobileBtn = document.getElementById('btnMobileMenu');
  const mobileDrawer = document.getElementById('mobileDrawer');

  if (mobileBtn && mobileDrawer) {
    mobileBtn.addEventListener('click', () => {
      const open = mobileDrawer.classList.toggle('open');
      mobileBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });

    mobileDrawer.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => {
        mobileDrawer.classList.remove('open');
        mobileBtn.setAttribute('aria-expanded', 'false');
      });
    });
  }

  const updateScroll = () => {
    const scrollTop = window.scrollY || document.documentElement.scrollTop || 0;
    const docHeight = document.documentElement.scrollHeight - document.documentElement.clientHeight;
    if (progressBar && docHeight > 0) {
      progressBar.style.width = `${Math.min(100, (scrollTop / docHeight) * 100).toFixed(1)}%`;
    }

    let currentId = sections[0]?.id || 'mission';
    for (const sec of sections) {
      const rect = sec.getBoundingClientRect();
      if (rect.top <= 160) {
        currentId = sec.id;
      }
    }

    navLinks.forEach((link) => {
      const href = link.getAttribute('href') || '';
      link.classList.toggle('active', href === `#${currentId}`);
    });
  };

  window.addEventListener('scroll', updateScroll, { passive: true });
  updateScroll();
}

function initStageDemo() {
  const viewport = document.getElementById('stageDemoViewport');
  const lyricsStack = document.getElementById('stageDemoLyrics');
  const btnPlay = document.getElementById('btnStageDemoPlay');
  const timeLabel = document.getElementById('stageDemoTime');
  if (!viewport || !lyricsStack || !btnPlay) return;

  let isPlaying = true;
  let activeLine = 0;
  let sweepPct = 15;
  let elapsedSec = 14.2;

  const renderLines = () => {
    lyricsStack.innerHTML = DEMO_LINES.map((line, idx) => {
      const isActive = idx === activeLine;
      return `
        <div class="demo-lyric-line ${isActive ? 'is-active' : ''}" data-line-idx="${idx}">
          <span class="demo-lyric-text" style="--sweep:${isActive ? sweepPct : 0}%">${line.am}</span>
          ${isActive ? `<span class="demo-lyric-en">${line.en}</span>` : ''}
        </div>
      `;
    }).join('');
  };

  document.querySelectorAll('[data-demo-theme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const theme = btn.dataset.demoTheme || 'kinetic';
      viewport.setAttribute('data-theme', theme);
      document.querySelectorAll('[data-demo-theme]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
    });
  });

  document.querySelectorAll('[data-demo-font]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const font = btn.dataset.demoFont || 'poster-black';
      viewport.setAttribute('data-font', font);
      document.querySelectorAll('[data-demo-font]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
    });
  });

  btnPlay.addEventListener('click', () => {
    isPlaying = !isPlaying;
    viewport.classList.toggle('is-playing', isPlaying);
    btnPlay.textContent = isPlaying ? 'Pause Preview' : 'Play Preview';
  });

  lyricsStack.addEventListener('click', (e) => {
    const row = e.target.closest('[data-line-idx]');
    if (!row) return;
    activeLine = Number(row.dataset.lineIdx) || 0;
    sweepPct = 8;
    renderLines();
  });

  renderLines();

  window.setInterval(() => {
    if (!isPlaying) return;
    sweepPct += 4;
    elapsedSec += 0.14;
    if (sweepPct > 100) {
      sweepPct = 5;
      activeLine = (activeLine + 1) % DEMO_LINES.length;
      renderLines();
    } else {
      const activeText = lyricsStack.querySelector('.demo-lyric-line.is-active .demo-lyric-text');
      if (activeText) activeText.style.setProperty('--sweep', `${sweepPct}%`);
    }
    if (timeLabel) {
      const m = Math.floor(elapsedSec / 60);
      const s = Math.floor(elapsedSec % 60);
      timeLabel.textContent = `${m}:${String(s).padStart(2, '0')} / 4:18`;
    }
  }, 140);
}

function initTabGroup(btnSelector, btnKey, panelSelector, panelKey) {
  const buttons = Array.from(document.querySelectorAll(btnSelector));
  const panels = Array.from(document.querySelectorAll(panelSelector));
  if (!buttons.length || !panels.length) return;

  buttons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset[btnKey];
      buttons.forEach((b) => {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      panels.forEach((p) => {
        p.classList.toggle('active', p.dataset[panelKey] === target);
      });
    });
  });
}

function initLrcPlayground() {
  const linesWrap = document.getElementById('lrcPlaygroundLines');
  const timerEl = document.getElementById('lrcPlaygroundTimer');
  const outputEl = document.getElementById('lrcPlaygroundOutput');
  const btnToggle = document.getElementById('btnLrcTimerToggle');
  const btnTap = document.getElementById('btnLrcTapStamp');
  const btnReset = document.getElementById('btnLrcReset');
  const btnCopy = document.getElementById('btnLrcCopy');

  if (!linesWrap || !timerEl || !outputEl || !btnToggle || !btnTap || !btnReset) return;

  let running = false;
  let elapsed = 0;
  let lastTick = 0;
  let rafId = null;
  let stamps = LRC_SAMPLE_LINES.map(() => null);
  let nextIdx = 0;

  const render = () => {
    timerEl.textContent = formatLrcTimestamp(elapsed).slice(1, -1);
    linesWrap.innerHTML = LRC_SAMPLE_LINES.map((text, idx) => {
      const stamp = stamps[idx];
      const cls = [
        'lrc-play-line',
        idx === nextIdx ? 'is-next' : '',
        stamp !== null ? 'is-stamped' : ''
      ].filter(Boolean).join(' ');
      return `
        <div class="${cls}">
          <span>${text}</span>
          <span class="lrc-stamp">${stamp !== null ? formatLrcTimestamp(stamp) : (idx === nextIdx ? 'Next tap' : 'Pending')}</span>
        </div>
      `;
    }).join('');

    outputEl.value = LRC_SAMPLE_LINES.map((text, idx) => {
      const ts = stamps[idx] !== null ? formatLrcTimestamp(stamps[idx]) : '[--:--.--]';
      return `${ts}${text}`;
    }).join('\n');
  };

  const tick = (now) => {
    if (!running) return;
    if (lastTick) {
      elapsed += (now - lastTick) / 1000;
    }
    lastTick = now;
    timerEl.textContent = formatLrcTimestamp(elapsed).slice(1, -1);
    rafId = window.requestAnimationFrame(tick);
  };

  const stampCurrentLine = () => {
    if (!running) {
      running = true;
      lastTick = performance.now();
      btnToggle.textContent = 'Pause Timer';
      rafId = window.requestAnimationFrame(tick);
    }
    if (nextIdx >= LRC_SAMPLE_LINES.length) return;
    stamps[nextIdx] = elapsed;
    nextIdx += 1;
    render();
  };

  btnToggle.addEventListener('click', () => {
    running = !running;
    if (running) {
      lastTick = performance.now();
      btnToggle.textContent = 'Pause Timer';
      rafId = window.requestAnimationFrame(tick);
    } else {
      if (rafId) window.cancelAnimationFrame(rafId);
      lastTick = 0;
      btnToggle.textContent = 'Start Timer';
    }
  });

  btnTap.addEventListener('click', stampCurrentLine);

  btnReset.addEventListener('click', () => {
    running = false;
    if (rafId) window.cancelAnimationFrame(rafId);
    elapsed = 0;
    lastTick = 0;
    stamps = LRC_SAMPLE_LINES.map(() => null);
    nextIdx = 0;
    btnToggle.textContent = 'Start Timer';
    render();
  });

  if (btnCopy) {
    btnCopy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(outputEl.value);
        const orig = btnCopy.textContent;
        btnCopy.textContent = 'Copied!';
        window.setTimeout(() => { btnCopy.textContent = orig; }, 1600);
      } catch {
        outputEl.select();
      }
    });
  }

  render();
}

function initChecklistAndCopyButtons() {
  document.querySelectorAll('.checklist-item input[type="checkbox"]').forEach((cb) => {
    const sync = () => cb.closest('.checklist-item')?.classList.toggle('checked', cb.checked);
    cb.addEventListener('change', sync);
    sync();
  });

  document.querySelectorAll('[data-copy-target]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const targetId = btn.dataset.copyTarget;
      const el = targetId ? document.getElementById(targetId) : null;
      if (!el) return;
      try {
        await navigator.clipboard.writeText(el.textContent.trim());
        const prev = btn.textContent;
        btn.textContent = 'Copied!';
        window.setTimeout(() => { btn.textContent = prev; }, 1500);
      } catch {
        // Ignore clipboard permission errors in restricted contexts
      }
    });
  });
}

function initFaqAccordion() {
  const items = Array.from(document.querySelectorAll('.faq-item'));
  items.forEach((item) => {
    const trigger = item.querySelector('.faq-trigger');
    if (!trigger) return;
    trigger.addEventListener('click', () => {
      const willOpen = !item.classList.contains('open');
      items.forEach((other) => {
        other.classList.remove('open');
        other.querySelector('.faq-trigger')?.setAttribute('aria-expanded', 'false');
      });
      if (willOpen) {
        item.classList.add('open');
        trigger.setAttribute('aria-expanded', 'true');
      }
    });
  });
}

document.addEventListener('DOMContentLoaded', () => {
  initScrollAndNav();
  initStageDemo();
  initTabGroup('[data-feature-tab]', 'featureTab', '[data-feature-panel]', 'featurePanel');
  initTabGroup('[data-guide-tab]', 'guideTab', '[data-guide-panel]', 'guidePanel');
  initLrcPlayground();
  initChecklistAndCopyButtons();
  initFaqAccordion();
});
