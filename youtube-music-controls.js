// ==UserScript==
// @name         YouTube Music Audio Controls — DOM-Safe Panel
// @namespace    youtube-music-audio-controls
// @version      6.1.0
// @description  DOM-built volume, pitch, tempo, presets, and movable/resizable/minimizable panel.
// @match        https://music.youtube.com/*
// @run-at       document-idle
// @inject-into  content
// @sandbox      DOM
// @grant        GM_getValue
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  const PANEL_ID = 'youtube-music-floating-controls';
  const VOLUME_KEY = 'youtube-music-floating-volume-v1';
  const PITCH_KEY = 'youtube-music-floating-pitch-v1';
  const LAYOUT_KEY = 'youtube-music-audio-panel-layout-v1';
  const PORTAMENTO_KEY = 'youtube-music-floating-portamento-v1';

  if (document.getElementById(PANEL_ID)) return;

  const clamp = (value, min, max) =>
    Math.max(min, Math.min(max, value));

  function readJSON(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      return value === null ? fallback : value;
    } catch {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {}
  }

  // Only DOM construction; no HTML-string parsing.
  function element(tag, attributes = {}, text) {
    const node = document.createElement(tag);

    for (const [name, value] of Object.entries(attributes)) {
      node.setAttribute(name, String(value));
    }

    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(text, attributes = {}) {
    return element('button', { type: 'button', ...attributes }, text);
  }

  // ------------------------------------------------------------
  // Audio state
  // ------------------------------------------------------------

  let volume = 1;
  let muted = false;
  let semitones = 0;
  let keySemitones = 0;
  let tempo = 1;
  let portamento = 0; // milliseconds, applied to Key changes

  try {
    const savedGlide = Number(localStorage.getItem(PORTAMENTO_KEY));

    if (Number.isFinite(savedGlide)) {
      portamento = clamp(Math.round(savedGlide), 0, 5000);
    }
  } catch {}

  const savedVolume = readJSON(VOLUME_KEY, null);

  if (savedVolume && Number.isFinite(savedVolume.volume)) {
    volume = clamp(savedVolume.volume, 0, 1);
    muted = savedVolume.muted === true;
  }

  try {
    const saved = localStorage.getItem(PITCH_KEY);

    if (saved !== null && Number.isFinite(Number(saved))) {
      semitones = clamp(Number(saved), -12, 12);
    }
  } catch {}

  let lastNonzero = volume > 0 ? volume : 0.5;
  let audioContext = null;
  let independentEnabled = false;
  let enabling = false;
  let processingError = '';

  const media = new Set();
  const tracked = new WeakSet();
  const graphs = new WeakMap();

  const playbackRate = () => tempo * 2 ** (semitones / 12);
  const totalPitch = () => keySemitones + semitones;
  const signed = value =>
    `${value > 0 ? '+' : ''}${value.toFixed(1)}`;

  // ------------------------------------------------------------
  // Panel construction
  // ------------------------------------------------------------

  const host = element('div', { id: PANEL_ID });

  host.style.cssText = `
    position: fixed !important;
    left: 8px !important;
    top: 8px !important;
    right: auto !important;
    bottom: auto !important;
    z-index: 2147483647 !important;
    max-width: none !important;
  `;

  const root = host.attachShadow({ mode: 'open' });
  const style = element('style');

  style.textContent = `
    :host { color-scheme: dark; }
    * { box-sizing: border-box; }

    .panel {
      position: relative;
      display: flex;
      flex-direction: column;
      width: 360px;
      overflow: hidden;
      border: 1px solid #ffffff30;
      border-radius: 12px;
      background: #17191ff5;
      color: white;
      box-shadow: 0 4px 22px #0006;
      font: 13px/1.4 system-ui, sans-serif;
    }

    .heading {
      display: flex;
      flex: 0 0 auto;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      min-height: 42px;
      padding: 8px 10px 8px 14px;
      border-bottom: 1px solid #ffffff18;
      color: #d7e0eb;
      font-size: 12px;
      cursor: grab;
      touch-action: none;
      user-select: none;
    }

    .heading.dragging { cursor: grabbing; }

    .title {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .body {
      flex: 1 1 auto;
      min-height: 0;
      overflow: auto;
      padding: 14px 14px 20px;
      scrollbar-width: thin;
    }

    .row {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .section {
      margin-top: 12px;
      padding-top: 12px;
      border-top: 1px solid #ffffff25;
    }

    label {
      flex: 0 0 45px;
      font-size: 12px;
    }

    input[type="range"] {
      flex: 1;
      min-width: 0;
      width: 100%;
      margin: 0;
      accent-color: #65d9ed;
      cursor: pointer;
    }

    input:disabled { opacity: .45; cursor: not-allowed; }

    output {
      flex: 0 0 43px;
      text-align: right;
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }

    button {
      flex-shrink: 0;
      height: 30px;
      padding: 0 8px;
      border: 0;
      border-radius: 6px;
      background: #ffffff15;
      color: white;
      font: inherit;
      cursor: pointer;
    }

    button:hover:not(:disabled) { background: #ffffff29; }
    button:disabled { opacity: .45; cursor: default; }

    button:focus-visible,
    input:focus-visible,
    .resize:focus-visible {
      outline: 2px solid #65d9ed;
      outline-offset: 2px;
    }

    .reset { font-size: 11px; }
    .mute { width: 34px; padding: 0; font-size: 18px; }

    .minimize {
      width: 28px;
      height: 26px;
      padding: 0;
      font-size: 17px;
      line-height: 1;
    }

    .enable {
      width: 100%;
      margin-bottom: 10px;
      font-size: 12px;
    }

    .presets { display: grid; gap: 6px; margin-top: 11px; }

    .preset-row {
      display: grid;
      grid-template-columns: repeat(12, minmax(0, 1fr));
      gap: 3px;
    }

    .preset {
      width: 100%;
      min-width: 0;
      height: 28px;
      padding: 0;
      font-size: 10px;
      font-variant-numeric: tabular-nums;
    }

    .preset[aria-pressed="true"] {
      background: #65d9ed;
      color: #10151c;
    }

    .preset[aria-pressed="true"]:hover:not(:disabled) {
      background: #8ce8f7;
    }

    .note {
      margin-top: 8px;
      color: #aab5c4;
      font-size: 11px;
      overflow-wrap: anywhere;
    }

    .footer {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      margin-top: 10px;
      color: #aab5c4;
      font-size: 11px;
    }

    .speed {
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }

    .resize {
      position: absolute;
      right: 0;
      bottom: 0;
      width: 18px;
      height: 18px;
      cursor: nwse-resize;
      touch-action: none;
      background: repeating-linear-gradient(
        135deg,
        transparent 0 3px,
        #ffffff65 3px 4px,
        transparent 4px 6px
      );
      clip-path: polygon(100% 0, 100% 100%, 0 100%);
    }

    .panel.minimized .body,
    .panel.minimized .resize { display: none; }

    .panel.minimized .heading { border-bottom: 0; }
  `;

  const panel = element('section', {
    class: 'panel',
    'aria-label': 'YouTube Music audio controls'
  });

  const heading = element('div', { class: 'heading' });
  const title = element(
    'span',
    { class: 'title' },
    'YouTube Music · Audio Controls'
  );

  const minimizeButton = button('−', {
    class: 'minimize',
    'aria-controls': 'ytm-controls-body'
  });

  heading.append(title, minimizeButton);

  const body = element('div', {
    class: 'body',
    id: 'ytm-controls-body'
  });

  const volumeRow = element('div', { class: 'row' });
  const muteButton = button('🔊', {
    class: 'mute',
    'aria-label': 'Mute'
  });

  const volumeSlider = element('input', {
    type: 'range',
    min: 0,
    max: 100,
    step: 1,
    'aria-label': 'Volume'
  });

  const volumeValue = element('output');
  volumeRow.append(muteButton, volumeSlider, volumeValue);
  body.appendChild(volumeRow);

  function sliderRow(id, labelText, min, max, step, ariaLabel) {
    const row = element('div', { class: 'row' });
    const label = element('label', { for: id }, labelText);

    const slider = element('input', {
      id,
      type: 'range',
      min,
      max,
      step,
      'aria-label': ariaLabel
    });

    const output = element('output', { for: id });
    const reset = button('Reset', { class: 'reset' });

    row.append(label, slider, output, reset);
    return { row, slider, output, reset };
  }

  function note(text) {
    return element('div', { class: 'note' }, text);
  }

  const pitchSection = element('div', { class: 'section' });

  const pitch = sliderRow(
    'ytm-turntable-pitch', 'Pitch', -12, 12, 0.1,
    'Turntable pitch in semitones'
  );

  pitchSection.append(
    pitch.row,
    note('Turntable mode: pitch and speed change together.')
  );

  body.appendChild(pitchSection);

  const independentSection = element('div', { class: 'section' });

  const enableButton = button(
    'Enable independent pitch & tempo',
    { class: 'enable' }
  );

  const key = sliderRow(
    'ytm-independent-key', 'Key', -12, 12, 0.1,
    'Independent pitch in semitones'
  );

  const glide = sliderRow(
    'ytm-independent-glide', 'Glide', 0, 5000, 1,
    'Key portamento time in milliseconds'
  );

  const formatGlide = ms =>
    ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(2)}s`;

  const presets = element('div', {
    class: 'presets',
    role: 'group',
    'aria-label': 'Independent pitch semitone presets'
  });

  const presetButtons = [];

  for (const direction of [1, -1]) {
    const row = element('div', { class: 'preset-row' });

    for (let amount = 1; amount <= 12; amount++) {
      const value = direction * amount;
      const label = `${value > 0 ? '+' : '−'}${amount}`;

      const preset = button(label, {
        class: 'preset',
        title: `Set independent pitch to ${label} semitones`,
        'aria-label': `Set independent pitch to ${label} semitones`,
        'aria-pressed': 'false'
      });

      preset.disabled = true;

      preset.addEventListener('click', () => {
        if (independentEnabled) setKey(value);
      });

      presetButtons.push({ button: preset, value });
      row.appendChild(preset);
    }

    presets.appendChild(row);
  }

  const tempoControl = sliderRow(
    'ytm-independent-tempo', 'Tempo', 25, 150, 1,
    'Pitch-preserving tempo percentage'
  );

  tempoControl.row.classList.add('section');

  const processingStatus = note('');
  const status = element('span');
  const speedValue = element('span', { class: 'speed' });
  const footer = element('div', { class: 'footer' });

  footer.append(status, speedValue);

  independentSection.append(
    enableButton,
    key.row,
    glide.row,
    presets,
    note('Key changes pitch without changing playback speed. ' +
      'Glide sets how long Key changes take to slide into place.'),
    tempoControl.row,
    note('Tempo changes speed while keeping your pitch settings.'),
    processingStatus
  );

  body.append(independentSection, footer);

  const resizeHandle = element('div', {
    class: 'resize',
    tabindex: 0,
    role: 'button',
    'aria-label': 'Resize panel. Use arrow keys or drag.',
    title: 'Drag to resize; arrow keys also work'
  });

  panel.append(heading, body, resizeHandle);
  root.append(style, panel);

  // ------------------------------------------------------------
  // Layout
  // ------------------------------------------------------------

  const storedLayout = readJSON(LAYOUT_KEY, {});
  const layout = storedLayout && typeof storedLayout === 'object'
    ? storedLayout : {};

  let minimized = layout.minimized === true;
  let expandedWidth = Number.isFinite(layout.width)
    ? layout.width : 360;
  let expandedHeight = Number.isFinite(layout.height)
    ? layout.height : null;

  let dragState = null;
  let resizeState = null;
  let layoutTimer;

  const margin = 8;

  function viewport() {
    return {
      width: Math.max(1, window.innerWidth),
      height: Math.max(1, window.innerHeight)
    };
  }

  function setPosition(left, top) {
    const view = viewport();
    const rect = panel.getBoundingClientRect();

    host.style.setProperty(
      'left',
      `${clamp(left, margin, Math.max(
        margin, view.width - rect.width - margin
      ))}px`,
      'important'
    );

    host.style.setProperty(
      'top',
      `${clamp(top, margin, Math.max(
        margin, view.height - rect.height - margin
      ))}px`,
      'important'
    );
  }

  function fitLayout() {
    const view = viewport();
    const maxWidth = Math.max(1, view.width - margin * 2);
    const maxHeight = Math.max(1, view.height - margin * 2);

    panel.style.minWidth = `${Math.min(280, maxWidth)}px`;

    panel.style.width = `${clamp(
      expandedWidth, Math.min(280, maxWidth), maxWidth
    )}px`;

    panel.style.maxHeight = `${maxHeight}px`;
    panel.classList.toggle('minimized', minimized);

    panel.style.height = minimized || expandedHeight === null
      ? 'auto'
      : `${clamp(
          expandedHeight, Math.min(140, maxHeight), maxHeight
        )}px`;

    minimizeButton.textContent = minimized ? '+' : '−';
    minimizeButton.title = minimized ? 'Expand panel' : 'Minimize panel';
    minimizeButton.setAttribute('aria-label', minimizeButton.title);
    minimizeButton.setAttribute('aria-expanded', String(!minimized));

    const left = parseFloat(host.style.left);
    const top = parseFloat(host.style.top);

    setPosition(
      Number.isFinite(left) ? left : margin,
      Number.isFinite(top) ? top : margin
    );
  }

  function saveLayout() {
    const rect = panel.getBoundingClientRect();

    writeJSON(LAYOUT_KEY, {
      left: rect.left,
      top: rect.top,
      width: expandedWidth,
      height: expandedHeight,
      minimized
    });
  }

  minimizeButton.addEventListener('click', event => {
    event.stopPropagation();
    minimized = !minimized;
    fitLayout();
    saveLayout();
  });

  heading.addEventListener('pointerdown', event => {
    if (
      event.button !== 0 ||
      event.target.closest('button') ||
      dragState || resizeState
    ) return;

    event.preventDefault();
    const rect = panel.getBoundingClientRect();

    dragState = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: rect.left,
      top: rect.top
    };

    heading.classList.add('dragging');
    heading.setPointerCapture(event.pointerId);
  });

  heading.addEventListener('pointermove', event => {
    if (!dragState || event.pointerId !== dragState.pointerId) return;

    setPosition(
      dragState.left + event.clientX - dragState.x,
      dragState.top + event.clientY - dragState.y
    );
  });

  function finishDrag(event) {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    dragState = null;
    heading.classList.remove('dragging');
    saveLayout();
  }

  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    heading.addEventListener(event, finishDrag);
  }

  function resizeTo(width, height) {
    const view = viewport();
    const rect = panel.getBoundingClientRect();

    const maxWidth = Math.max(1, view.width - rect.left - margin);
    const maxHeight = Math.max(1, view.height - rect.top - margin);

    expandedWidth = clamp(width, Math.min(280, maxWidth), maxWidth);
    expandedHeight = clamp(height, Math.min(140, maxHeight), maxHeight);

    fitLayout();
  }

  resizeHandle.addEventListener('pointerdown', event => {
    if (
      event.button !== 0 || minimized ||
      dragState || resizeState
    ) return;

    event.preventDefault();
    event.stopPropagation();

    const rect = panel.getBoundingClientRect();

    resizeState = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      width: rect.width,
      height: rect.height
    };

    resizeHandle.setPointerCapture(event.pointerId);
  });

  resizeHandle.addEventListener('pointermove', event => {
    if (!resizeState || event.pointerId !== resizeState.pointerId) return;

    resizeTo(
      resizeState.width + event.clientX - resizeState.x,
      resizeState.height + event.clientY - resizeState.y
    );
  });

  function finishResize(event) {
    if (!resizeState || event.pointerId !== resizeState.pointerId) return;
    resizeState = null;
    saveLayout();
  }

  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    resizeHandle.addEventListener(event, finishResize);
  }

  resizeHandle.addEventListener('keydown', event => {
    if (minimized) return;

    const delta = {
      ArrowLeft: [-10, 0],
      ArrowRight: [10, 0],
      ArrowUp: [0, -10],
      ArrowDown: [0, 10]
    }[event.key];

    if (!delta) return;

    event.preventDefault();
    event.stopPropagation();

    const rect = panel.getBoundingClientRect();
    resizeTo(rect.width + delta[0], rect.height + delta[1]);
    saveLayout();
  });

  window.addEventListener('resize', () => {
    fitLayout();
    clearTimeout(layoutTimer);
    layoutTimer = setTimeout(saveLayout, 200);
  });

  // Keep player keyboard shortcuts away from panel controls.
  for (const event of ['keydown', 'keyup']) {
    panel.addEventListener(event, e => e.stopPropagation());
  }

  // ------------------------------------------------------------
  // Audio UI
  // ------------------------------------------------------------

  function saveAudioSettings() {
    writeJSON(VOLUME_KEY, { volume, muted });

    try {
      localStorage.setItem(PITCH_KEY, String(semitones));
    } catch {}
  }

  function render() {
    const silent = muted || volume === 0;

    volumeSlider.value = String(Math.round(volume * 100));
    volumeValue.textContent =
      silent ? '0%' : `${Math.round(volume * 100)}%`;

    muteButton.textContent = silent ? '🔇' : '🔊';
    muteButton.title = silent ? 'Unmute' : 'Mute';
    muteButton.setAttribute('aria-label', muteButton.title);
    muteButton.setAttribute('aria-pressed', String(silent));

    pitch.slider.value = String(semitones);
    pitch.output.textContent = signed(semitones);
    pitch.slider.disabled = enabling;
    pitch.reset.disabled = enabling;
    pitch.slider.setAttribute(
      'aria-valuetext', `${semitones.toFixed(1)} turntable semitones`
    );

    key.slider.value = String(keySemitones);
    key.output.textContent = signed(keySemitones);
    key.slider.disabled = !independentEnabled;
    key.reset.disabled = !independentEnabled;
    key.slider.setAttribute(
      'aria-valuetext', `${keySemitones.toFixed(1)} independent semitones`
    );

    glide.slider.value = String(portamento);
    glide.output.textContent = formatGlide(portamento);
    glide.slider.disabled = !independentEnabled;
    glide.reset.disabled = !independentEnabled;
    glide.slider.setAttribute(
      'aria-valuetext', `${portamento} milliseconds glide`
    );

    tempoControl.slider.value = String(Math.round(tempo * 100));
    tempoControl.output.textContent = `${Math.round(tempo * 100)}%`;
    tempoControl.slider.disabled = !independentEnabled;
    tempoControl.reset.disabled = !independentEnabled;
    tempoControl.slider.setAttribute(
      'aria-valuetext', `${Math.round(tempo * 100)} percent tempo`
    );

    for (const { button: preset, value } of presetButtons) {
      preset.disabled = !independentEnabled;
      preset.setAttribute(
        'aria-pressed',
        String(Math.abs(keySemitones - value) < 0.001)
      );
    }

    enableButton.disabled = enabling || independentEnabled;
    enableButton.textContent = enabling
      ? 'Enabling…'
      : independentEnabled
        ? 'Independent pitch & tempo enabled'
        : 'Enable independent pitch & tempo';

    status.textContent = media.size
      ? 'Player detected' : 'Start a song to begin';

    speedValue.textContent =
      `${playbackRate().toFixed(2)}× total speed`;

    processingStatus.textContent = processingError ||
      (independentEnabled
        ? 'Processing active. Silence? Reload the page.'
        : 'Experimental processing. Enable manually to use Key and Tempo.');
  }

  // ------------------------------------------------------------
  // Native media controls
  // ------------------------------------------------------------

  const preservationProperties = [
    'preservesPitch',
    'webkitPreservesPitch',
    'mozPreservesPitch'
  ];

  function supportsPitchPreservation(target) {
    return preservationProperties.some(property => property in target);
  }

  function applyNative(target) {
    try {
      if (Math.abs(target.volume - volume) > 0.001) {
        target.volume = volume;
      }

      if (target.muted !== muted) target.muted = muted;
    } catch {}

    try {
      for (const property of preservationProperties) {
        if (
          property in target &&
          target[property] !== independentEnabled
        ) {
          target[property] = independentEnabled;
        }
      }

      const rate = playbackRate();

      if (Math.abs(target.playbackRate - rate) > 0.0001) {
        target.playbackRate = rate;
      }
    } catch {}
  }

  // ------------------------------------------------------------
  // AudioWorklet
  // Extension builds load pitch-processor.js; this inline copy is
  // only the userscript fallback. Keep the two in sync.
  // ------------------------------------------------------------

  const processorCode = `
    class YTMusicGranularPitch extends AudioWorkletProcessor {
      constructor() {
        super();

        this.size = Math.ceil(sampleRate * 0.5);
        this.buffers = [
          new Float32Array(this.size),
          new Float32Array(this.size)
        ];

        this.write = 0;
        this.phase = 0;
        this.ratio = 1;
        this.wet = 0;
        this.window = sampleRate * 0.08;
        this.minimumDelay = sampleRate * 0.02;

        // Portamento: pitch glides linearly in semitones toward target.
        this.current = 0;
        this.target = 0;
        this.step = 0;

        this.port.onmessage = event => {
          const data = event.data || {};
          if (!Number.isFinite(data.semitones)) return;

          this.target = Math.max(-24, Math.min(24, data.semitones));

          const glideMs = Number.isFinite(data.glide)
            ? Math.max(0, data.glide) : 0;
          const samples = glideMs / 1000 * sampleRate;

          if (samples < 1) {
            this.current = this.target;
            this.step = 0;
          } else {
            this.step = (this.target - this.current) / samples;
          }
        };
      }

      read(buffer, delay) {
        let position = (this.write - delay) % this.size;
        if (position < 0) position += this.size;

        const first = Math.floor(position);
        const fraction = position - first;
        const second = (first + 1) % this.size;

        return buffer[first] * (1 - fraction) +
               buffer[second] * fraction;
      }

      process(inputs, outputs) {
        const input = inputs[0] || [];
        const output = outputs[0];

        if (!output || !output.length) return true;

        for (let i = 0; i < output[0].length; i++) {
          if (this.current !== this.target) {
            this.current += this.step;

            if (
              this.step === 0 ||
              (this.step > 0 && this.current >= this.target) ||
              (this.step < 0 && this.current <= this.target)
            ) {
              this.current = this.target;
              this.step = 0;
            }
          }

          // Light smoothing on top of the glide to avoid clicks.
          const glideRatio = Math.pow(2, this.current / 12);
          this.ratio += (glideRatio - this.ratio) * 0.002;

          const active =
            Math.abs(this.target) > 0.00001 ||
            Math.abs(this.current) > 0.00001 ||
            Math.abs(this.ratio - 1) > 0.00001;

          this.wet += ((active ? 1 : 0) - this.wet) * 0.002;

          const phaseA = this.phase;
          const phaseB = (phaseA + 0.5) % 1;
          const weightA = Math.sin(Math.PI * phaseA) ** 2;
          const weightB = 1 - weightA;

          const delayA = this.minimumDelay + phaseA * this.window;
          const delayB = this.minimumDelay + phaseB * this.window;

          for (let channel = 0; channel < 2; channel++) {
            const source = input[channel] || input[0];
            const sample = source ? source[i] : 0;
            const buffer = this.buffers[channel];

            buffer[this.write] = sample;

            const shifted =
              this.read(buffer, delayA) * weightA +
              this.read(buffer, delayB) * weightB;

            if (output[channel]) {
              output[channel][i] =
                sample * (1 - this.wet) + shifted * this.wet;
            }
          }

          this.write = (this.write + 1) % this.size;
          this.phase += (1 - this.ratio) / this.window;
          this.phase -= Math.floor(this.phase);
        }

        return true;
      }
    }

    registerProcessor('ytmusic-granular-pitch', YTMusicGranularPitch);
  `;

  async function prepareAudioContext() {
    if (!audioContext) {
      const context = new AudioContext();
      let moduleURL;

      try {
        if (!context.audioWorklet) {
          throw new Error('AudioWorklet is unavailable in this browser.');
        }

        // Extension build: load the processor from a packaged file.
        // Sites with a strict CSP (YouTube Music) block blob: module
        // URLs, but extension resources are exempt from page CSP.
        const extensionURL =
          typeof chrome !== 'undefined' && chrome.runtime?.getURL
            ? chrome.runtime.getURL('pitch-processor.js')
            : null;

        if (extensionURL) {
          await context.audioWorklet.addModule(extensionURL);
        } else {
          // Userscript build: fall back to a blob URL.
          moduleURL = URL.createObjectURL(
            new Blob([processorCode], { type: 'text/javascript' })
          );

          await context.audioWorklet.addModule(moduleURL);
        }
        audioContext = context;
      } catch (error) {
        try {
          await context.close();
        } catch {}

        throw error;
      } finally {
        if (moduleURL) URL.revokeObjectURL(moduleURL);
      }
    }

    await audioContext.resume();

    if (audioContext.state !== 'running') {
      throw new Error('Audio context did not start. Try enabling again.');
    }
  }

  function attachProcessor(target) {
    let graph = graphs.get(target);

    if (graph) {
      if (graph.error) throw new Error(graph.error);
      return graph;
    }

    if (!supportsPitchPreservation(target)) {
      throw new Error('Pitch-preserving playback is unavailable.');
    }

    const node = new AudioWorkletNode(
      audioContext,
      'ytmusic-granular-pitch',
      {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: 'explicit'
      }
    );

    node.port.postMessage({ semitones: totalPitch(), glide: 0 });

    let source;

    try {
      source = audioContext.createMediaElementSource(target);
      source.connect(node);
      node.connect(audioContext.destination);

      graph = {
        source,
        node,
        error: null,
        lastPitch: totalPitch(),
        lastKey: keySemitones
      };

      graphs.set(target, graph);

      node.onprocessorerror = () => {
        try {
          source.disconnect();
          node.disconnect();
          source.connect(audioContext.destination);
        } catch {}

        graph.error =
          'Pitch processor stopped. Reload to restore normal controls.';
        processingError = graph.error;
        render();
      };

      return graph;
    } catch (error) {
      node.disconnect();

      if (source) {
        try {
          source.disconnect();
          source.connect(audioContext.destination);
        } catch {}

        graphs.set(target, {
          source,
          node: null,
          error: 'Audio routing failed. Reload to retry.'
        });
      }

      throw error;
    }
  }

  function applyIndependent(target) {
    if (!independentEnabled) return;

    try {
      const graph = attachProcessor(target);
      const pitchValue = totalPitch();

      if (graph.lastPitch !== pitchValue) {
        // Glide only Key changes; turntable pitch must stay in step
        // with playback speed, so it changes immediately.
        const glideTime =
          graph.lastKey !== keySemitones ? portamento : 0;

        graph.node.port.postMessage({
          semitones: pitchValue,
          glide: glideTime
        });

        graph.lastPitch = pitchValue;
        graph.lastKey = keySemitones;
      }
    } catch (error) {
      const message =
        `${error.message} Reload if playback was affected.`;

      if (processingError !== message) {
        console.error('[YouTube Music audio controls]', error);
      }

      processingError = message;
    }
  }

  // ------------------------------------------------------------
  // Player discovery
  // ------------------------------------------------------------

  function findMedia() {
    const player = document.querySelector('ytmusic-player');

    if (player) {
      const targets = [...player.querySelectorAll('video, audio')];
      if (targets.length) return targets;
    }

    const mainVideo = document.querySelector('video.html5-main-video');
    if (mainVideo) return [mainVideo];

    return [...document.querySelectorAll('video, audio')];
  }

  function discoverMedia() {
    const current = new Set(findMedia());

    for (const target of media) {
      if (!target.isConnected || !current.has(target)) {
        media.delete(target);
      }
    }

    for (const target of current) {
      media.add(target);

      if (!tracked.has(target)) {
        tracked.add(target);

        for (const event of ['play', 'loadedmetadata', 'emptied']) {
          target.addEventListener(event, () => {
            if (!media.has(target)) return;
            applyNative(target);
            applyIndependent(target);
          });
        }
      }

      applyNative(target);
      applyIndependent(target);
    }

    if (!host.isConnected) {
      document.documentElement.appendChild(host);
      fitLayout();
    }

    render();
  }

  function updateNative() {
    media.forEach(target => {
      applyNative(target);
      applyIndependent(target);
    });

    saveAudioSettings();
    render();
  }

  function setKey(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return;

    keySemitones = clamp(numeric, -12, 12);
    media.forEach(applyIndependent);
    render();
  }

  // ------------------------------------------------------------
  // Audio control events
  // ------------------------------------------------------------

  volumeSlider.addEventListener('input', () => {
    volume = Number(volumeSlider.value) / 100;
    muted = false;
    if (volume > 0) lastNonzero = volume;
    updateNative();
  });

  muteButton.addEventListener('click', () => {
    if (muted || volume === 0) {
      muted = false;
      if (volume === 0) volume = lastNonzero;
    } else {
      muted = true;
    }

    updateNative();
  });

  pitch.slider.addEventListener('input', () => {
    semitones = Number(pitch.slider.value);
    updateNative();
  });

  pitch.reset.addEventListener('click', () => {
    semitones = 0;
    updateNative();
  });

  key.slider.addEventListener('input', () => setKey(key.slider.value));
  key.reset.addEventListener('click', () => setKey(0));

  function setPortamento(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return;

    portamento = clamp(Math.round(numeric), 0, 5000);

    try {
      localStorage.setItem(PORTAMENTO_KEY, String(portamento));
    } catch {}

    render();
  }

  glide.slider.addEventListener('input', () =>
    setPortamento(glide.slider.value));
  glide.reset.addEventListener('click', () => setPortamento(0));

  // ------------------------------------------------------------
  // Fine adjustment: Ctrl-drag (or Cmd-drag) any slider to move it
  // at one tenth of the normal speed.
  // ------------------------------------------------------------

  const FINE_FACTOR = 0.1;

  function enableFineDrag(slider) {
    let fine = null;

    slider.addEventListener('pointerdown', event => {
      if (
        event.button !== 0 || slider.disabled ||
        !(event.ctrlKey || event.metaKey)
      ) return;

      event.preventDefault();
      event.stopPropagation();
      slider.focus();

      fine = {
        pointerId: event.pointerId,
        x: event.clientX,
        value: Number(slider.value)
      };

      slider.setPointerCapture(event.pointerId);
    });

    slider.addEventListener('pointermove', event => {
      if (!fine || event.pointerId !== fine.pointerId) return;

      const min = Number(slider.min);
      const max = Number(slider.max);
      const width = Math.max(1, slider.getBoundingClientRect().width);
      const delta =
        (event.clientX - fine.x) / width * (max - min) * FINE_FACTOR;

      const before = slider.value;
      slider.value = String(clamp(fine.value + delta, min, max));

      if (slider.value !== before) {
        slider.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });

    const finish = event => {
      if (!fine || event.pointerId !== fine.pointerId) return;
      fine = null;
      slider.dispatchEvent(new Event('change', { bubbles: true }));
    };

    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      slider.addEventListener(name, finish);
    }

    // macOS turns Ctrl-click into a right-click; suppress the menu.
    slider.addEventListener('contextmenu', event => {
      if (event.ctrlKey) event.preventDefault();
    });
  }

  for (const slider of [
    volumeSlider, pitch.slider, key.slider,
    glide.slider, tempoControl.slider
  ]) {
    enableFineDrag(slider);
  }

  tempoControl.slider.addEventListener('input', () => {
    tempo = Number(tempoControl.slider.value) / 100;
    updateNative();
  });

  tempoControl.reset.addEventListener('click', () => {
    tempo = 1;
    updateNative();
  });

  enableButton.addEventListener('click', async () => {
    if (enabling || independentEnabled) return;

    discoverMedia();

    if (!media.size) {
      processingError = 'Start a song first, then click Enable.';
      render();
      return;
    }

    if ([...media].some(target => !supportsPitchPreservation(target))) {
      processingError =
        'Pitch-preserving playback is unavailable in this browser.';
      render();
      return;
    }

    const approved = window.confirm(
      'Enable experimental independent pitch and tempo?\n\n' +
      'This reroutes playback through Web Audio. If YouTube Music ' +
      'blocks audio access, playback may become silent.\n\n' +
      'If that happens, reload and leave this feature disabled. ' +
      'Resetting the sliders will not undo an audio-access restriction.\n\n' +
      'Continue?'
    );

    if (!approved) return;

    enabling = true;
    processingError = '';
    render();

    try {
      // Load the worklet before rerouting any media.
      await prepareAudioContext();
      media.forEach(attachProcessor);
      independentEnabled = true;

      media.forEach(target => {
        applyNative(target);
        applyIndependent(target);
      });
    } catch (error) {
      processingError =
        `Could not enable: ${error.message} ` +
        'Reload if playback was affected.';

      console.error('[YouTube Music audio controls]', error);
    } finally {
      enabling = false;
      render();
    }
  });

  // ------------------------------------------------------------
  // Startup
  // ------------------------------------------------------------

  document.documentElement.appendChild(host);
  render();
  fitLayout();

  const initialRect = panel.getBoundingClientRect();

  setPosition(
    Number.isFinite(layout.left)
      ? layout.left
      : window.innerWidth - initialRect.width - 16,
    Number.isFinite(layout.top)
      ? layout.top
      : window.innerHeight - initialRect.height - 100
  );

  discoverMedia();
  setInterval(discoverMedia, 1000);
})();