'use strict';

/* =============================================================================
   CHRONOS — Precision Stopwatch
   Vanilla JS, organised into small modules on one IIFE namespace.
   Timing strategy: performance.now() deltas drive an animation-frame loop for
   drift-free accuracy within a session; Date.now() anchors state across
   page reloads so a running timer keeps counting even after a refresh.
   ============================================================================= */

(() => {

  /* ---------------------------------------------------------------------
     0. Constants & DOM references
     --------------------------------------------------------------------- */
  const STORAGE_KEY = 'chronos.state.v1';
  const THEME_KEY = 'chronos.theme';
  const MUTE_KEY = 'chronos.muted';
  const SAVE_INTERVAL_MS = 800; // periodic autosave while running

  const el = {
    loadingScreen: document.getElementById('loadingScreen'),
    liveClock: document.getElementById('liveClock'),
    liveDate: document.getElementById('liveDate'),

    muteToggle: document.getElementById('muteToggle'),
    themeToggle: document.getElementById('themeToggle'),
    fullscreenToggle: document.getElementById('fullscreenToggle'),

    timerPanel: document.querySelector('.timer-panel'),
    statusPill: document.getElementById('statusPill'),
    statusText: document.getElementById('statusText'),

    dialProgress: document.getElementById('dialProgress'),
    hoursDisplay: document.getElementById('hoursDisplay'),
    minutesDisplay: document.getElementById('minutesDisplay'),
    secondsDisplay: document.getElementById('secondsDisplay'),
    msDisplay: document.getElementById('msDisplay'),

    startPauseBtn: document.getElementById('startPauseBtn'),
    startPauseLabel: document.getElementById('startPauseLabel'),
    lapBtn: document.getElementById('lapBtn'),
    resetBtn: document.getElementById('resetBtn'),
    restartBtn: document.getElementById('restartBtn'),

    statElapsed: document.getElementById('statElapsed'),
    statLapCount: document.getElementById('statLapCount'),
    statFastest: document.getElementById('statFastest'),
    statSlowest: document.getElementById('statSlowest'),
    statAverage: document.getElementById('statAverage'),
    statStatus: document.getElementById('statStatus'),

    lapsPanel: document.querySelector('.laps-panel'),
    lapsList: document.getElementById('lapsList'),
    lapsEmpty: document.getElementById('lapsEmpty'),

    copyLapsBtn: document.getElementById('copyLapsBtn'),
    exportTxtBtn: document.getElementById('exportTxtBtn'),
    exportCsvBtn: document.getElementById('exportCsvBtn'),
    printLapsBtn: document.getElementById('printLapsBtn'),
    clearLapsBtn: document.getElementById('clearLapsBtn'),

    toastContainer: document.getElementById('toastContainer'),
  };

  const DIAL_CIRCUMFERENCE = 2 * Math.PI * 108; // matches r=108 in SVG

  /* ---------------------------------------------------------------------
     1. Stopwatch engine (performance.now()-based, drift-free)
     --------------------------------------------------------------------- */
  const Stopwatch = {
    accumulatedMs: 0,      // total elapsed time before the *current* run segment
    segmentStartPerf: 0,   // performance.now() when the current run segment began
    isRunning: false,
    rafId: null,
    lastWholeSecond: -1,   // used to trigger the digit "pop" animation once per second

    /** Current total elapsed time in milliseconds. */
    getElapsedMs() {
      if (this.isRunning) {
        return this.accumulatedMs + (performance.now() - this.segmentStartPerf);
      }
      return this.accumulatedMs;
    },

    start() {
      if (this.isRunning) return;
      this.isRunning = true;
      this.segmentStartPerf = performance.now();
      this.loop();
    },

    pause() {
      if (!this.isRunning) return;
      this.accumulatedMs = this.getElapsedMs();
      this.isRunning = false;
      if (this.rafId) cancelAnimationFrame(this.rafId);
    },

    reset() {
      this.isRunning = false;
      if (this.rafId) cancelAnimationFrame(this.rafId);
      this.accumulatedMs = 0;
      this.lastWholeSecond = -1;
      renderTime(0);
    },

    /** Main render loop, throttled implicitly to the display's refresh rate via rAF. */
    loop() {
      if (!this.isRunning) return;
      const elapsed = this.getElapsedMs();
      renderTime(elapsed);
      this.rafId = requestAnimationFrame(() => this.loop());
    },
  };

  /* ---------------------------------------------------------------------
     2. Time formatting & rendering
     --------------------------------------------------------------------- */
  function formatParts(ms) {
    const totalMs = Math.max(0, Math.floor(ms));
    const hours = Math.floor(totalMs / 3600000);
    const minutes = Math.floor((totalMs % 3600000) / 60000);
    const seconds = Math.floor((totalMs % 60000) / 1000);
    const millis = totalMs % 1000;
    return {
      hh: String(hours).padStart(2, '0'),
      mm: String(minutes).padStart(2, '0'),
      ss: String(seconds).padStart(2, '0'),
      ms: String(millis).padStart(3, '0'),
    };
  }

  function formatFull(ms) {
    const p = formatParts(ms);
    return `${p.hh}:${p.mm}:${p.ss}.${p.ms}`;
  }

  function renderTime(elapsedMs) {
    const p = formatParts(elapsedMs);
    el.hoursDisplay.textContent = p.hh;
    el.minutesDisplay.textContent = p.mm;
    el.secondsDisplay.textContent = p.ss;
    el.msDisplay.textContent = p.ms;

    // Trigger a subtle "pop" once per whole second, not every frame.
    const wholeSecond = Math.floor(elapsedMs / 1000);
    if (wholeSecond !== Stopwatch.lastWholeSecond) {
      Stopwatch.lastWholeSecond = wholeSecond;
      el.secondsDisplay.classList.remove('pop');
      // Force reflow so the animation can restart.
      void el.secondsDisplay.offsetWidth;
      el.secondsDisplay.classList.add('pop');
    }

    // Sweep the progress ring once per minute.
    const fraction = (elapsedMs % 60000) / 60000;
    const offset = DIAL_CIRCUMFERENCE * (1 - fraction);
    el.dialProgress.style.strokeDashoffset = offset.toFixed(2);

    el.statElapsed.textContent = formatFull(elapsedMs);
  }

  /* ---------------------------------------------------------------------
     3. Lap management
     --------------------------------------------------------------------- */
  const Laps = {
    items: [], // { id, number, splitMs (time since previous lap), totalMs (elapsed at lap) }

    add(totalMs) {
      const previousTotal = this.items.length ? this.items[this.items.length - 1].totalMs : 0;
      const splitMs = totalMs - previousTotal;
      const lap = {
        id: `lap-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        number: this.items.length + 1,
        splitMs,
        totalMs,
      };
      this.items.push(lap);
      return lap;
    },

    removeById(id) {
      this.items = this.items.filter((l) => l.id !== id);
      // Renumber remaining laps so numbering stays sequential.
      this.items.forEach((l, i) => (l.number = i + 1));
    },

    clear() {
      this.items = [];
    },

    fastest() {
      if (!this.items.length) return null;
      return this.items.reduce((a, b) => (b.splitMs < a.splitMs ? b : a));
    },

    slowest() {
      if (!this.items.length) return null;
      return this.items.reduce((a, b) => (b.splitMs > a.splitMs ? b : a));
    },

    average() {
      if (!this.items.length) return 0;
      const sum = this.items.reduce((s, l) => s + l.splitMs, 0);
      return sum / this.items.length;
    },
  };

  function renderLaps() {
    const hasLaps = Laps.items.length > 0;
    el.lapsPanel.classList.toggle('is-empty', !hasLaps);
    el.lapsList.innerHTML = '';

    if (!hasLaps) {
      updateStats();
      return;
    }

    const fastest = Laps.fastest();
    const slowest = Laps.slowest();
    const showHighlights = Laps.items.length > 1; // no point highlighting a single lap

    // Render newest lap first for quick scanning.
    [...Laps.items].reverse().forEach((lap) => {
      const li = document.createElement('li');
      li.className = 'lap-item';
      li.dataset.id = lap.id;
      if (showHighlights && lap.id === fastest.id) li.classList.add('lap-fastest');
      if (showHighlights && lap.id === slowest.id) li.classList.add('lap-slowest');

      li.innerHTML = `
        <span class="lap-number">#${String(lap.number).padStart(2, '0')}</span>
        <span class="lap-time">${formatFull(lap.splitMs)}</span>
        <span class="lap-total">${formatFull(lap.totalMs)}</span>
        <button class="lap-delete" type="button" aria-label="Delete lap ${lap.number}" title="Delete lap">
          <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        </button>`;

      li.querySelector('.lap-delete').addEventListener('click', () => deleteLap(lap.id));
      el.lapsList.appendChild(li);
    });

    updateStats();
  }

  function deleteLap(id) {
    const node = el.lapsList.querySelector(`[data-id="${id}"]`);
    if (node) {
      node.classList.add('lap-removing');
      node.addEventListener('animationend', () => {
        Laps.removeById(id);
        renderLaps();
        persistState();
      }, { once: true });
    } else {
      Laps.removeById(id);
      renderLaps();
      persistState();
    }
    showToast('Lap deleted', 'warn');
  }

  /* ---------------------------------------------------------------------
     4. Statistics panel
     --------------------------------------------------------------------- */
  function updateStats() {
    el.statLapCount.textContent = String(Laps.items.length);

    const fastest = Laps.fastest();
    const slowest = Laps.slowest();
    const average = Laps.average();

    el.statFastest.textContent = fastest ? formatFull(fastest.splitMs) : '—';
    el.statSlowest.textContent = slowest ? formatFull(slowest.splitMs) : '—';
    el.statAverage.textContent = Laps.items.length ? formatFull(average) : '—';

    const statusLabel = Stopwatch.isRunning ? 'Running' : (Stopwatch.accumulatedMs > 0 ? 'Paused' : 'Idle');
    el.statStatus.textContent = statusLabel;
  }

  /* ---------------------------------------------------------------------
     5. UI state (status pill, buttons, panel classes)
     --------------------------------------------------------------------- */
  function setUiState(state) {
    // state: 'idle' | 'running' | 'paused'
    el.statusPill.classList.remove('status-idle', 'status-running', 'status-paused');
    el.statusPill.classList.add(`status-${state}`);
    el.timerPanel.classList.toggle('is-running', state === 'running');

    const iconPlay = el.startPauseBtn.querySelector('.icon-play');
    const iconPause = el.startPauseBtn.querySelector('.icon-pause');

    if (state === 'running') {
      el.statusText.textContent = 'Running';
      el.startPauseLabel.textContent = 'Pause';
      el.startPauseBtn.setAttribute('aria-label', 'Pause stopwatch');
      el.startPauseBtn.classList.add('is-active');
      iconPlay.hidden = true;
      iconPause.hidden = false;
      el.lapBtn.disabled = false;
    } else if (state === 'paused') {
      el.statusText.textContent = 'Paused';
      el.startPauseLabel.textContent = 'Resume';
      el.startPauseBtn.setAttribute('aria-label', 'Resume stopwatch');
      el.startPauseBtn.classList.remove('is-active');
      iconPlay.hidden = false;
      iconPause.hidden = true;
      el.lapBtn.disabled = false;
    } else {
      el.statusText.textContent = 'Ready';
      el.startPauseLabel.textContent = 'Start';
      el.startPauseBtn.setAttribute('aria-label', 'Start stopwatch');
      el.startPauseBtn.classList.remove('is-active');
      iconPlay.hidden = false;
      iconPause.hidden = true;
      el.lapBtn.disabled = true;
    }
    updateStats();
  }

  /* ---------------------------------------------------------------------
     6. Sound effects (Web Audio API — no external audio files needed)
     --------------------------------------------------------------------- */
  const Sound = {
    ctx: null,
    muted: localStorage.getItem(MUTE_KEY) === 'true',

    ensureContext() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return this.ctx;
    },

    play(type) {
      if (this.muted) return;
      try {
        const ctx = this.ensureContext();
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);

        const presets = {
          start: { freq: 720, duration: 0.09, type: 'sine' },
          pause: { freq: 420, duration: 0.09, type: 'sine' },
          lap: { freq: 900, duration: 0.06, type: 'triangle' },
          reset: { freq: 300, duration: 0.14, type: 'sawtooth' },
          click: { freq: 600, duration: 0.04, type: 'square' },
        };
        const preset = presets[type] || presets.click;

        osc.type = preset.type;
        osc.frequency.setValueAtTime(preset.freq, now);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(0.12, now + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + preset.duration);

        osc.start(now);
        osc.stop(now + preset.duration + 0.02);
      } catch (err) {
        // Web Audio may be blocked before first user gesture — fail silently.
      }
    },

    setMuted(muted) {
      this.muted = muted;
      localStorage.setItem(MUTE_KEY, String(muted));
      el.muteToggle.setAttribute('aria-pressed', String(muted));
      el.muteToggle.querySelector('.icon-sound-on').hidden = muted;
      el.muteToggle.querySelector('.icon-sound-off').hidden = !muted;
    },
  };

  /* ---------------------------------------------------------------------
     7. Toast notifications
     --------------------------------------------------------------------- */
  function showToast(message, kind = 'default') {
    const toast = document.createElement('div');
    toast.className = `toast toast-${kind === 'default' ? 'info' : kind}`;
    toast.innerHTML = `<span class="toast-dot"></span><span>${message}</span>`;
    el.toastContainer.appendChild(toast);

    setTimeout(() => {
      toast.classList.add('toast-out');
      toast.addEventListener('animationend', () => toast.remove(), { once: true });
    }, 2200);
  }

  /* ---------------------------------------------------------------------
     8. Ripple micro-interaction on buttons
     --------------------------------------------------------------------- */
  function attachRipple(button) {
    button.addEventListener('click', (e) => {
      const rect = button.getBoundingClientRect();
      const size = Math.max(rect.width, rect.height);
      const ripple = document.createElement('span');
      ripple.className = 'ripple-effect';
      ripple.style.width = ripple.style.height = `${size}px`;
      ripple.style.left = `${(e.clientX ?? rect.left + rect.width / 2) - rect.left - size / 2}px`;
      ripple.style.top = `${(e.clientY ?? rect.top + rect.height / 2) - rect.top - size / 2}px`;
      button.appendChild(ripple);
      ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
    });
  }
  document.querySelectorAll('.ripple').forEach(attachRipple);

  /* ---------------------------------------------------------------------
     9. Core actions
     --------------------------------------------------------------------- */
  function handleStartPause() {
    if (Stopwatch.isRunning) {
      Stopwatch.pause();
      setUiState('paused');
      Sound.play('pause');
      showToast('Paused', 'warn');
    } else {
      Stopwatch.start();
      setUiState('running');
      Sound.play('start');
      showToast(Stopwatch.accumulatedMs > 0 ? 'Resumed' : 'Stopwatch started', 'success');
    }
    persistState();
  }

  function handleLap() {
    if (!Stopwatch.isRunning && Stopwatch.accumulatedMs === 0) return;
    const elapsed = Stopwatch.getElapsedMs();
    Laps.add(elapsed);
    renderLaps();
    Sound.play('lap');
    showToast('Lap recorded', 'success');
    persistState();
  }

  function handleReset() {
    Stopwatch.reset();
    Laps.clear();
    renderLaps();
    setUiState('idle');
    Sound.play('reset');
    showToast('Reset completed', 'default');
    persistState();
  }

  function handleRestart() {
    // Restart = reset the clock to zero but keep it running immediately.
    Stopwatch.isRunning = false;
    if (Stopwatch.rafId) cancelAnimationFrame(Stopwatch.rafId);
    Stopwatch.accumulatedMs = 0;
    Stopwatch.lastWholeSecond = -1;
    Laps.clear();
    renderLaps();
    renderTime(0);
    Stopwatch.start();
    setUiState('running');
    Sound.play('start');
    showToast('Restarted from zero', 'success');
    persistState();
  }

  /* ---------------------------------------------------------------------
     10. Persistence (localStorage) — survives refresh, keeps running clock
          honest by anchoring the running segment to a real-world epoch time.
     --------------------------------------------------------------------- */
  function persistState() {
    const state = {
      accumulatedMs: Stopwatch.getElapsedMs(),
      isRunning: Stopwatch.isRunning,
      savedAtEpoch: Date.now(),
      laps: Laps.items,
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (err) {
      // Storage may be unavailable (private mode, quota) — degrade silently.
    }
  }

  function restoreState() {
    let raw;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
    } catch (err) {
      return;
    }
    if (!raw) return;

    let state;
    try {
      state = JSON.parse(raw);
    } catch (err) {
      return;
    }

    Laps.items = Array.isArray(state.laps) ? state.laps : [];

    let elapsed = Number(state.accumulatedMs) || 0;
    if (state.isRunning && state.savedAtEpoch) {
      // Account for real-world time that passed while the tab was closed.
      elapsed += Date.now() - state.savedAtEpoch;
    }

    Stopwatch.accumulatedMs = Math.max(0, elapsed);
    renderTime(Stopwatch.accumulatedMs);
    renderLaps();

    if (state.isRunning) {
      Stopwatch.start();
      setUiState('running');
    } else if (Stopwatch.accumulatedMs > 0) {
      setUiState('paused');
    } else {
      setUiState('idle');
    }
  }

  /* ---------------------------------------------------------------------
     11. Export & clipboard tools
     --------------------------------------------------------------------- */
  function buildReportLines() {
    const header = ['Lap', 'Split Time', 'Total Elapsed'];
    const rows = Laps.items.map((l) => [String(l.number), formatFull(l.splitMs), formatFull(l.totalMs)]);
    return { header, rows };
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function exportTxt() {
    if (!Laps.items.length) { showToast('No laps to export', 'warn'); return; }
    const { rows } = buildReportLines();
    const lines = [
      'CHRONOS — Lap Report',
      `Generated: ${new Date().toLocaleString()}`,
      `Total elapsed: ${formatFull(Stopwatch.getElapsedMs())}`,
      '-'.repeat(40),
      ...rows.map(([n, split, total]) => `Lap ${n.padStart(2, '0')}   Split ${split}   Total ${total}`),
    ];
    downloadFile('chronos-laps.txt', lines.join('\n'), 'text/plain');
    showToast('Exported as TXT', 'success');
  }

  function exportCsv() {
    if (!Laps.items.length) { showToast('No laps to export', 'warn'); return; }
    const { header, rows } = buildReportLines();
    const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    downloadFile('chronos-laps.csv', csv, 'text/csv');
    showToast('Exported as CSV', 'success');
  }

  async function copyLaps() {
    if (!Laps.items.length) { showToast('No laps to copy', 'warn'); return; }
    const { rows } = buildReportLines();
    const text = rows.map(([n, split, total]) => `Lap ${n}: ${split} (total ${total})`).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      showToast('Lap history copied', 'success');
    } catch (err) {
      showToast('Copy failed — clipboard blocked', 'danger');
    }
  }

  function printLaps() {
    if (!Laps.items.length) { showToast('No laps to print', 'warn'); return; }
    window.print();
  }

  /* ---------------------------------------------------------------------
     12. Theme, fullscreen, live clock
     --------------------------------------------------------------------- */
  function applyTheme(theme) {
    document.body.setAttribute('data-theme', theme);
    localStorage.setItem(THEME_KEY, theme);
    el.themeToggle.setAttribute('aria-pressed', String(theme === 'light'));
    el.themeToggle.querySelector('.icon-moon').hidden = theme === 'light';
    el.themeToggle.querySelector('.icon-sun').hidden = theme !== 'light';
  }

  function toggleTheme() {
    const current = document.body.getAttribute('data-theme');
    const next = current === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    Sound.play('click');
    showToast(`${next === 'dark' ? 'Dark' : 'Light'} mode enabled`, 'default');
  }

  function toggleFullscreen() {
    const iconExpand = el.fullscreenToggle.querySelector('.icon-expand');
    const iconCollapse = el.fullscreenToggle.querySelector('.icon-collapse');
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().then(() => {
        el.fullscreenToggle.setAttribute('aria-pressed', 'true');
        iconExpand.hidden = true;
        iconCollapse.hidden = false;
      }).catch(() => showToast('Fullscreen not available', 'danger'));
    } else {
      document.exitFullscreen?.().then(() => {
        el.fullscreenToggle.setAttribute('aria-pressed', 'false');
        iconExpand.hidden = false;
        iconCollapse.hidden = true;
      });
    }
  }

  function tickLiveClock() {
    const now = new Date();
    el.liveClock.textContent = now.toLocaleTimeString([], { hour12: false });
    el.liveDate.textContent = now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  }

  /* ---------------------------------------------------------------------
     13. Keyboard shortcuts
     --------------------------------------------------------------------- */
  function handleKeydown(e) {
    // Ignore shortcuts while typing in an input/textarea (future-proofing).
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    switch (e.code) {
      case 'Space':
        e.preventDefault();
        handleStartPause();
        break;
      case 'KeyR':
        e.preventDefault();
        handleReset();
        break;
      case 'KeyL':
        e.preventDefault();
        handleLap();
        break;
      case 'KeyT':
        e.preventDefault();
        toggleTheme();
        break;
      case 'KeyM':
        e.preventDefault();
        Sound.setMuted(!Sound.muted);
        break;
      default:
        break;
    }
  }

  /* ---------------------------------------------------------------------
     14. Wiring
     --------------------------------------------------------------------- */
  function init() {
    // Theme
    const savedTheme = localStorage.getItem(THEME_KEY) || 'dark';
    applyTheme(savedTheme);

    // Sound
    Sound.setMuted(Sound.muted);

    // Restore previous session (elapsed time + laps), or start fresh.
    restoreState();

    // Live clock
    tickLiveClock();
    setInterval(tickLiveClock, 1000);

    // Periodic autosave while running, so a crash/close never loses more than ~1s.
    setInterval(() => { if (Stopwatch.isRunning) persistState(); }, SAVE_INTERVAL_MS);
    window.addEventListener('beforeunload', persistState);

    // Controls
    el.startPauseBtn.addEventListener('click', handleStartPause);
    el.lapBtn.addEventListener('click', handleLap);
    el.resetBtn.addEventListener('click', handleReset);
    el.restartBtn.addEventListener('click', handleRestart);

    // Header actions
    el.themeToggle.addEventListener('click', toggleTheme);
    el.muteToggle.addEventListener('click', () => Sound.setMuted(!Sound.muted));
    el.fullscreenToggle.addEventListener('click', toggleFullscreen);

    // Laps tools
    el.copyLapsBtn.addEventListener('click', copyLaps);
    el.exportTxtBtn.addEventListener('click', exportTxt);
    el.exportCsvBtn.addEventListener('click', exportCsv);
    el.printLapsBtn.addEventListener('click', printLaps);
    el.clearLapsBtn.addEventListener('click', () => {
      if (!Laps.items.length) { showToast('No laps to clear', 'warn'); return; }
      Laps.clear();
      renderLaps();
      persistState();
      showToast('All laps cleared', 'default');
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', handleKeydown);

    // Loading screen fade-out
    setTimeout(() => el.loadingScreen.classList.add('is-hidden'), 550);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
