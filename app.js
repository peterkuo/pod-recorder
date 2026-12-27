'use strict';

// Pod Recorder — pure front-end podcast studio.
// Raw audio stays in local memory as 16-bit PCM chunks (no server upload, no heavy ML).
// Metadata, markers and preferences persist safely in browser storage with schemaVersion.

const STORAGE_KEY = 'pod-recorder.state.v1';
const LANG_KEY = 'pod-recorder.language';
const SCHEMA_VERSION = 1;
const SOFT_LIMIT_SECONDS = 20 * 60; // 20 min iOS Safari memory safety hint

const el = id => document.getElementById(id);
const dsp = globalThis.PodDsp;

const DEFAULT_SETTINGS = {
  highpass: true,
  highpassHz: 80,
  denoise: true,
  voiceEq: true,
  limiter: true,
  normalize: false,
  gainDb: 0,
  listenMode: 'processed', // 'processed' | 'raw'
  channels: 1,
  browserNs: false
};

// Runtime state
let langChoice = matchLanguage(new URLSearchParams(location.search).get('lang'));
try { langChoice ||= matchLanguage(localStorage.getItem(LANG_KEY)); } catch {}

let settings = Object.assign({}, DEFAULT_SETTINGS);
let takes = []; // { id, name, sampleRate, samples (Float32Array), duration, clips, createdAt, isDemo, markers: [{id, time, note}] }
let activeTakeId = null;

// Recording state
let isRecording = false;
let isPaused = false;
let recChunks = [];
let recSampleCount = 0;
let recSampleRate = 48000;
let recClips = 0;
let recLiveMarkers = [];
let recLiveWave = [];
let recContext = null;
let recStream = null;
let recSource = null;
let recProcessor = null;
let recMuteGain = null;
let memWarned = false;

// Live meter state
let livePeak = 0;
let liveRms = 0;
let peakHold = 0;
let peakHoldUntil = 0;
let clipFlashUntil = 0;
let liveMeterRaf = 0;

// Playback state
let isPlaying = false;
let playContext = null;
let playSource = null;
let playStartCtxTime = 0;
let playOffset = 0;
let playRaf = 0;
let processedCache = new Map(); // takeId -> { key, samples }

// Undo / Toast state
let toastTimer = 0;
let undoHandler = null;
let takeCounter = 1;

// DOM references
const languageSelect = el('language');
const helpDialog = el('helpDialog');
const meterCanvas = el('meterCanvas');
const meterCtx = meterCanvas.getContext('2d');
const waveCanvas = el('waveCanvas');
const waveCtx = waveCanvas.getContext('2d');

function currentLang() {
  return langChoice || detectLanguage(navigator.languages, navigator.language);
}

function t(key) {
  const dict = messages[currentLang()] || messages.en;
  return dict[key] ?? messages.en[key] ?? key;
}

function safeLoadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || parsed.schemaVersion !== SCHEMA_VERSION) return null;
    return parsed;
  } catch {
    return null;
  }
}

function safeSaveState() {
  try {
    const demoTake = takes.find(x => x.isDemo);
    const payload = {
      schemaVersion: SCHEMA_VERSION,
      settings,
      takeCounter,
      demoMeta: demoTake ? {
        name: demoTake.name,
        markers: demoTake.markers
      } : null,
      savedHistory: takes.filter(x => !x.isDemo).slice(0, 10).map(x => ({
        name: x.name,
        duration: Number(x.duration.toFixed(1)),
        clips: x.clips,
        markerCount: x.markers.length,
        createdAt: x.createdAt
      }))
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

function renderRichText(node, text) {
  node.replaceChildren();
  const parts = String(text || '').split(/(\*\*[^*]+\*\*)/g);
  for (const part of parts) {
    if (part.startsWith('**') && part.endsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = part.slice(2, -2);
      node.appendChild(strong);
    } else if (part) {
      node.appendChild(document.createTextNode(part));
    }
  }
}

function showToast(message, durationMs = 2000, onUndo = null) {
  const toast = el('toast');
  const toastText = el('toastText');
  const toastUndo = el('toastUndo');
  if (!toast || !toastText) return;
  clearTimeout(toastTimer);
  toastText.textContent = String(message ?? '');
  undoHandler = typeof onUndo === 'function' ? onUndo : null;
  toastUndo.hidden = !undoHandler;
  toastUndo.textContent = t('takeUndo');
  if (typeof toast.showPopover === 'function') {
    try { if (toast.matches(':popover-open')) toast.hidePopover(); } catch {}
    try { toast.showPopover(); } catch {}
  }
  toast.classList.add('show');
  toastTimer = setTimeout(() => {
    hideToast();
  }, onUndo ? Math.max(durationMs, 4200) : durationMs);
}

function hideToast() {
  const toast = el('toast');
  if (!toast) return;
  undoHandler = null;
  toast.classList.remove('show');
  if (typeof toast.hidePopover === 'function') {
    try { if (toast.matches(':popover-open')) toast.hidePopover(); } catch {}
  }
}

el('toastUndo').onclick = () => {
  const fn = undoHandler;
  hideToast();
  if (fn) fn();
};

function showNotice(message) {
  const banner = el('noticeBanner');
  if (!message) {
    banner.hidden = true;
    banner.textContent = '';
  } else {
    banner.textContent = message;
    banner.hidden = false;
  }
}

// Language & translation
languageSelect.add(new Option('', 'auto'));
for (const [code, dict] of Object.entries(messages)) {
  languageSelect.add(new Option(dict.name, code));
}

function translate() {
  const code = currentLang();
  const dict = messages[code] || messages.en;
  document.documentElement.lang = code;
  document.documentElement.dir = code === 'ar' ? 'rtl' : 'ltr';
  document.title = dict.appTitle || 'Pod Recorder';
  el('version').textContent = RELEASE + ' · Beta by TaiOne';

  languageSelect.options[0].textContent = dict.auto;
  languageSelect.value = langChoice || 'auto';

  el('help').setAttribute('aria-label', dict.help);
  el('close').setAttribute('aria-label', dict.close);
  languageSelect.setAttribute('aria-label', dict.language);
  el('markerNoteInput').placeholder = dict.markerAddPlaceholder;

  for (const node of document.querySelectorAll('[data-text]')) {
    const key = node.dataset.text;
    if (dict[key] !== undefined) node.textContent = dict[key];
  }
  for (const node of document.querySelectorAll('[data-rich]')) {
    const key = node.dataset.rich;
    if (dict[key] !== undefined) renderRichText(node, dict[key]);
  }

  // Update dynamic labels
  el('fxHighpassBtn').textContent = code === 'zh-TW'
    ? '高通濾波 ' + settings.highpassHz + ' Hz'
    : 'High-pass ' + settings.highpassHz + ' Hz';
  el('recordBtnLabel').textContent = isRecording ? dict.stop : dict.record;
  el('pauseBtnLabel').textContent = isPaused ? dict.resume : dict.pause;
  el('playBtnLabel').textContent = isPlaying ? dict.pausePlay : dict.play;

  const fb = el('feedback');
  if (fb) {
    const params = new URLSearchParams({ app: 'pod-recorder', v: RELEASE, lang: code });
    fb.setAttribute('href', 'https://peterkuo.github.io/webApps/feedback/?' + params.toString());
  }

  updateStatusBadge();
  renderTakes();
  renderMarkers();
  updateActiveReadout();
}

languageSelect.onchange = () => {
  langChoice = matchLanguage(languageSelect.value);
  try {
    if (langChoice) localStorage.setItem(LANG_KEY, langChoice);
    else localStorage.removeItem(LANG_KEY);
  } catch {}
  if (location.protocol !== 'file:') {
    const url = new URL(location.href);
    url.searchParams.delete('lang');
    history.replaceState(null, '', url);
  }
  translate();
};

window.addEventListener('languagechange', () => {
  if (!langChoice) translate();
});

// Active take helpers
function getActiveTake() {
  return takes.find(item => item.id === activeTakeId) || takes[0] || null;
}

function fxCacheKey(take) {
  return [
    take.id,
    take.samples.length,
    settings.highpass ? settings.highpassHz : 0,
    settings.denoise ? 1 : 0,
    settings.voiceEq ? 1 : 0,
    settings.limiter ? 1 : 0,
    settings.normalize ? 1 : 0,
    settings.gainDb
  ].join('|');
}

function getProcessedSamples(take, forceRaw = false) {
  if (!take) return new Float32Array(0);
  if (forceRaw || settings.listenMode === 'raw') {
    const gainLin = dsp.dbToLinear(settings.gainDb);
    if (Math.abs(gainLin - 1) < 0.001) return take.samples;
    const rawScaled = new Float32Array(take.samples.length);
    for (let i = 0; i < take.samples.length; i++) {
      rawScaled[i] = dsp.clamp(take.samples[i] * gainLin, -1, 1);
    }
    return rawScaled;
  }
  const key = fxCacheKey(take);
  const cached = processedCache.get(take.id);
  if (cached && cached.key === key) return cached.samples;
  const processed = dsp.applyPodcastChain(take.samples, take.sampleRate, {
    highpass: settings.highpass,
    highpassHz: settings.highpassHz,
    denoise: settings.denoise,
    voiceEq: settings.voiceEq,
    limiter: settings.limiter,
    normalize: settings.normalize,
    gainDb: settings.gainDb
  });
  processedCache.set(take.id, { key, samples: processed });
  return processed;
}

function updateStatusBadge() {
  const badge = el('stateBadge');
  if (isRecording && isPaused) {
    badge.dataset.state = 'paused';
    badge.textContent = t('statusPaused');
  } else if (isRecording) {
    badge.dataset.state = 'recording';
    badge.textContent = t('statusRecording');
  } else if (isPlaying) {
    badge.dataset.state = 'playing';
    badge.textContent = t('statusPlaying');
  } else {
    badge.dataset.state = 'idle';
    badge.textContent = t('statusIdle');
  }
}

function updateFxUI() {
  el('fxHighpassBtn').setAttribute('aria-pressed', String(settings.highpass));
  el('fxHighpassBtn').textContent = currentLang() === 'zh-TW'
    ? '高通濾波 ' + settings.highpassHz + ' Hz'
    : 'High-pass ' + settings.highpassHz + ' Hz';
  el('fxDenoiseBtn').setAttribute('aria-pressed', String(settings.denoise));
  el('fxVoiceEqBtn').setAttribute('aria-pressed', String(settings.voiceEq));
  el('fxLimiterBtn').setAttribute('aria-pressed', String(settings.limiter));
  el('fxNormalizeBtn').setAttribute('aria-pressed', String(settings.normalize));
  el('listenProcessedBtn').setAttribute('aria-pressed', String(settings.listenMode === 'processed'));
  el('listenRawBtn').setAttribute('aria-pressed', String(settings.listenMode === 'raw'));
  el('gainSlider').value = String(settings.gainDb);
  el('gainValue').textContent = (settings.gainDb > 0 ? '+' : '') + Number(settings.gainDb).toFixed(1) + ' dB';
  el('prefHighpassFreq').value = String(settings.highpassHz);
  el('prefChannels').value = String(settings.channels);
  el('prefBrowserNs').checked = Boolean(settings.browserNs);
}

function updateActiveReadout() {
  const take = getActiveTake();
  if (isRecording) {
    const secs = recSampleCount / recSampleRate;
    el('timecode').textContent = dsp.formatTimecode(secs);
    el('takeDuration').textContent = dsp.formatTimecode(secs);
    el('playPos').textContent = dsp.formatTimecode(secs);
    el('takeSpec').textContent = (recSampleRate / 1000).toFixed(1).replace(/\.0$/, '') + ' kHz · ' + (settings.channels === 2 ? '2ch' : '1ch') + ' · 16-bit WAV';
    el('activeTakeName').textContent = t('statusRecording');
    el('wavSizeHint').textContent = dsp.formatBytes(dsp.estimateWavBytes(recSampleCount, settings.channels));
    el('clipCount').textContent = String(recClips);
    el('clipCount').parentElement.classList.toggle('has-clips', recClips > 0);
    return;
  }

  if (!take) {
    el('timecode').textContent = '00:00.0';
    el('takeDuration').textContent = '00:00.0';
    el('playPos').textContent = '00:00.0';
    el('activeTakeName').textContent = '—';
    el('wavSizeHint').textContent = '';
    el('peakDb').textContent = '−∞ dB';
    el('rmsDb').textContent = '−∞ dB';
    el('clipCount').textContent = '0';
    el('exportWavBtn').disabled = true;
    el('playBtn').disabled = true;
    drawWaveform();
    drawMeter(0, 0, false);
    return;
  }

  el('exportWavBtn').disabled = false;
  el('playBtn').disabled = false;
  el('timecode').textContent = dsp.formatTimecode(isPlaying ? currentPlayTime() : take.duration);
  el('takeDuration').textContent = dsp.formatTimecode(take.duration);
  el('playPos').textContent = dsp.formatTimecode(playOffset);
  el('takeSpec').textContent = (take.sampleRate / 1000).toFixed(1).replace(/\.0$/, '') + ' kHz · ' + (settings.channels === 2 ? '2ch' : '1ch') + ' · 16-bit WAV';
  el('activeTakeName').textContent = take.name;
  el('wavSizeHint').textContent = dsp.formatBytes(dsp.estimateWavBytes(take.samples.length, settings.channels));

  const processed = getProcessedSamples(take);
  const metrics = dsp.computeMetrics(processed);
  if (!isPlaying) {
    el('peakDb').textContent = dsp.formatDb(metrics.peakDb);
    el('rmsDb').textContent = dsp.formatDb(metrics.rmsDb);
    el('clipCount').textContent = String(metrics.clips);
    el('clipCount').parentElement.classList.toggle('has-clips', metrics.clips > 0);
    el('meterAlert').hidden = metrics.clips === 0;
    if (metrics.clips > 0) el('meterAlert').textContent = t('clipWarn');
    drawMeter(metrics.peak, metrics.rms, metrics.clips > 0);
  }
  drawWaveform();
}

// Canvas: Peak + RMS + Peak Hold meter
function resizeCanvasToDpr(canvas) {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return { w: canvas.width, h: canvas.height };
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(rect.width * dpr);
  const h = Math.round(rect.height * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  return { w, h, dpr };
}

function dbToNorm(db) {
  return dsp.clamp((db - dsp.MIN_DB) / (dsp.MAX_DB - dsp.MIN_DB), 0, 1);
}

function drawMeter(peakLin, rmsLin, clipped) {
  const { w, h, dpr = 1 } = resizeCanvasToDpr(meterCanvas);
  const ctx = meterCtx;
  ctx.clearRect(0, 0, w, h);

  // Background track
  ctx.fillStyle = '#ddd9ce';
  ctx.fillRect(0, 0, w, h);

  const trackY = Math.round(h * 0.2);
  const trackH = Math.round(h * 0.42);
  const peakDb = dsp.linearToDb(peakLin);
  const rmsDb = dsp.linearToDb(rmsLin);
  const peakNorm = dbToNorm(peakDb);
  const rmsNorm = dbToNorm(rmsDb);
  const now = performance.now();

  if (peakNorm >= peakHold) {
    peakHold = peakNorm;
    peakHoldUntil = now + 1800;
  } else if (now > peakHoldUntil) {
    peakHold = Math.max(peakNorm, peakHold - 0.015);
  }

  // Green / amber / red zones
  const safeEnd = w * dbToNorm(-12);
  const warnEnd = w * dbToNorm(-3);

  function fillBar(y, height, norm, alpha) {
    const px = Math.round(w * norm);
    if (px <= 0) return;
    ctx.globalAlpha = alpha;
    const gW = Math.min(px, safeEnd);
    if (gW > 0) { ctx.fillStyle = '#2c5e4b'; ctx.fillRect(0, y, gW, height); }
    if (px > safeEnd) {
      ctx.fillStyle = '#c48312';
      ctx.fillRect(safeEnd, y, Math.min(px, warnEnd) - safeEnd, height);
    }
    if (px > warnEnd) {
      ctx.fillStyle = '#b83a2d';
      ctx.fillRect(warnEnd, y, px - warnEnd, height);
    }
    ctx.globalAlpha = 1;
  }

  // Subtle peak bar behind solid RMS bar
  fillBar(trackY, trackH, peakNorm, 0.35);
  fillBar(trackY + Math.round(trackH * 0.12), Math.round(trackH * 0.76), rmsNorm, 1);

  // Peak hold needle
  if (peakHold > 0.01) {
    const hx = Math.round(w * peakHold);
    ctx.fillStyle = peakHold >= dbToNorm(-1) ? '#b83a2d' : '#1f2421';
    ctx.fillRect(Math.max(0, hx - Math.round(2 * dpr)), trackY - Math.round(2 * dpr), Math.max(2, Math.round(2 * dpr)), trackH + Math.round(4 * dpr));
  }

  // Tick marks
  const ticks = [-48, -36, -24, -18, -12, -6, -3, 0];
  ctx.fillStyle = '#555c57';
  ctx.font = Math.round(9.5 * dpr) + 'px system-ui, sans-serif';
  ctx.textBaseline = 'bottom';
  for (const db of ticks) {
    const x = Math.round(w * dbToNorm(db));
    ctx.fillRect(Math.min(x, w - 1), trackY + trackH + Math.round(2 * dpr), Math.max(1, Math.round(dpr)), Math.round(4 * dpr));
    if (db === -48 || db === -24 || db === -12 || db === -6 || db === 0) {
      ctx.textAlign = db === 0 ? 'right' : (db === -48 ? 'left' : 'center');
      ctx.fillText(String(db), db === 0 ? w - 2 : (db === -48 ? 2 : x), h - 1);
    }
  }

  // Clip lamp
  const clipActive = clipped || now < clipFlashUntil;
  el('clipLamp').classList.toggle('active', clipActive);
}

// Canvas: Interactive waveform + markers + playhead
function drawWaveform() {
  const { w, h, dpr = 1 } = resizeCanvasToDpr(waveCanvas);
  const ctx = waveCtx;
  ctx.clearRect(0, 0, w, h);

  // Subtle center line
  const midY = h / 2;
  ctx.fillStyle = '#d3cfc3';
  ctx.fillRect(0, Math.round(midY), w, Math.max(1, Math.round(dpr)));

  if (isRecording) {
    const bars = Math.max(40, Math.floor(w / (5 * dpr)));
    const slice = recLiveWave.slice(-bars);
    const step = w / bars;
    ctx.fillStyle = '#b83a2d';
    for (let i = 0; i < slice.length; i++) {
      const amp = Math.max(0.03, slice[i]);
      const barH = amp * h * 0.84;
      const x = Math.round((bars - slice.length + i) * step);
      ctx.fillRect(x, midY - barH / 2, Math.max(2, Math.round(step * 0.62)), barH);
    }
    return;
  }

  const take = getActiveTake();
  if (!take) return;

  const samples = getProcessedSamples(take);
  const barCount = Math.max(60, Math.floor(w / (4.5 * dpr)));
  const bins = dsp.downsampleWaveform(samples, barCount);
  const barW = w / barCount;
  const progress = take.duration > 0 ? dsp.clamp(playOffset / take.duration, 0, 1) : 0;
  const playX = progress * w;

  for (let i = 0; i < barCount; i++) {
    const amp = Math.max(0.025, bins[i]);
    const barH = amp * h * 0.82;
    const x = i * barW;
    ctx.fillStyle = x <= playX ? '#2c5e4b' : '#969a94';
    ctx.fillRect(x + barW * 0.14, midY - barH / 2, Math.max(1.5, barW * 0.66), barH);
  }

  // Markers
  for (const m of take.markers) {
    const mx = Math.round(dsp.clamp(m.time / Math.max(0.001, take.duration), 0, 1) * w);
    ctx.fillStyle = '#b83a2d';
    ctx.fillRect(mx - Math.round(dpr), 0, Math.max(2, Math.round(1.5 * dpr)), h);
    ctx.beginPath();
    ctx.moveTo(mx, 0);
    ctx.lineTo(mx + Math.round(9 * dpr), 0);
    ctx.lineTo(mx, Math.round(11 * dpr));
    ctx.closePath();
    ctx.fill();
  }

  // Playhead
  ctx.fillStyle = '#1f2421';
  ctx.fillRect(Math.round(playX) - Math.round(dpr), 0, Math.max(2, Math.round(2 * dpr)), h);
  waveCanvas.setAttribute('aria-valuenow', String(Math.round(progress * 100)));
}

function seekFromPointer(clientX) {
  if (isRecording) return;
  const take = getActiveTake();
  if (!take || take.duration <= 0) return;
  const rect = waveCanvas.getBoundingClientRect();
  const ratio = dsp.clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
  playOffset = ratio * take.duration;
  el('playPos').textContent = dsp.formatTimecode(playOffset);
  el('timecode').textContent = dsp.formatTimecode(playOffset);
  drawWaveform();
  if (isPlaying) {
    startPlayback(playOffset);
  }
}

let draggingWave = false;
waveCanvas.addEventListener('pointerdown', e => {
  if (isRecording) return;
  draggingWave = true;
  try { waveCanvas.setPointerCapture(e.pointerId); } catch {}
  seekFromPointer(e.clientX);
});
waveCanvas.addEventListener('pointermove', e => {
  if (!draggingWave) return;
  seekFromPointer(e.clientX);
});
waveCanvas.addEventListener('pointerup', () => { draggingWave = false; });
waveCanvas.addEventListener('pointercancel', () => { draggingWave = false; });
waveCanvas.addEventListener('keydown', e => {
  const take = getActiveTake();
  if (!take || isRecording) return;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    const delta = e.key === 'ArrowRight' ? 0.5 : -0.5;
    playOffset = dsp.clamp(playOffset + delta, 0, take.duration);
    updateActiveReadout();
    if (isPlaying) startPlayback(playOffset);
  }
});

// Takes & Markers rendering
function renderTakes() {
  const list = el('takesList');
  list.replaceChildren();
  el('takeCount').textContent = String(takes.length);
  const active = getActiveTake();
  el('demoHint').hidden = !(active && active.isDemo);

  if (takes.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty-note';
    empty.textContent = t('takeEmpty');
    list.appendChild(empty);
    return;
  }

  for (const take of takes) {
    const li = document.createElement('li');
    li.className = 'take-item' + (take.id === activeTakeId ? ' active' : '');

    const mainBtn = document.createElement('button');
    mainBtn.type = 'button';
    mainBtn.className = 'item-main';
    mainBtn.onclick = () => selectTake(take.id);

    const title = document.createElement('span');
    title.className = 'item-title';
    title.textContent = take.name;

    const meta = document.createElement('span');
    meta.className = 'item-meta';
    const clipInfo = take.clips > 0 ? ' · ' + take.clips + ' clip' : '';
    meta.textContent = dsp.formatTimecode(take.duration) + ' · ' + (take.sampleRate / 1000).toFixed(0) + ' kHz' + clipInfo;

    mainBtn.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'item-actions';

    const renameBtn = document.createElement('button');
    renameBtn.type = 'button';
    renameBtn.className = 'mini-btn';
    renameBtn.textContent = t('takeRename');
    renameBtn.setAttribute('aria-label', t('takeRename') + ' ' + take.name);
    renameBtn.onclick = () => renameTake(take.id);

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'mini-btn danger';
    deleteBtn.textContent = t('takeDelete');
    deleteBtn.setAttribute('aria-label', t('takeDelete') + ' ' + take.name);
    deleteBtn.onclick = () => deleteTake(take.id);

    actions.append(renameBtn, deleteBtn);
    li.append(mainBtn, actions);
    list.appendChild(li);
  }
}

function renderMarkers() {
  const list = el('markersList');
  list.replaceChildren();
  const markers = isRecording ? recLiveMarkers : (getActiveTake()?.markers || []);
  el('markerCount').textContent = String(markers.length);
  el('markerEmpty').hidden = markers.length > 0;

  const sorted = markers.slice().sort((a, b) => a.time - b.time);
  for (const m of sorted) {
    const li = document.createElement('li');
    li.className = 'marker-item';

    const jumpBtn = document.createElement('button');
    jumpBtn.type = 'button';
    jumpBtn.className = 'item-main';
    jumpBtn.onclick = () => {
      if (isRecording) return;
      const take = getActiveTake();
      if (!take) return;
      playOffset = dsp.clamp(m.time, 0, take.duration);
      updateActiveReadout();
      if (isPlaying) startPlayback(playOffset);
    };

    const title = document.createElement('span');
    title.className = 'item-title';
    title.textContent = m.note || t('markerDefault');

    const meta = document.createElement('span');
    meta.className = 'item-meta';
    meta.textContent = dsp.formatTimecode(m.time);

    jumpBtn.append(title, meta);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'mini-btn danger';
    delBtn.textContent = t('markerDelete');
    delBtn.setAttribute('aria-label', t('markerDelete') + ' ' + dsp.formatTimecode(m.time));
    delBtn.onclick = () => removeMarker(m.id);

    li.append(jumpBtn, delBtn);
    list.appendChild(li);
  }
}

function selectTake(id) {
  if (isRecording) return;
  stopPlayback();
  activeTakeId = id;
  playOffset = 0;
  renderTakes();
  renderMarkers();
  updateActiveReadout();
}

let pendingRenameId = null;

function renameTake(id) {
  const take = takes.find(item => item.id === id);
  if (!take) return;
  const dlg = el('renameDialog');
  const input = el('renameInput');
  if (!dlg || !input || typeof dlg.showModal !== 'function') return;
  pendingRenameId = id;
  input.value = take.name;
  if (!dlg.open) dlg.showModal();
  input.focus();
  input.select();
}

function wireRenameDialog() {
  const dlg = el('renameDialog');
  const form = el('renameForm');
  const input = el('renameInput');
  const cancelBtn = el('renameCancelBtn');
  if (!dlg || !form || !input) return;
  form.addEventListener('submit', ev => {
    ev.preventDefault();
    const take = takes.find(item => item.id === pendingRenameId);
    const trimmed = input.value.trim().slice(0, 64);
    pendingRenameId = null;
    dlg.close();
    if (!take || !trimmed) return;
    take.name = trimmed;
    safeSaveState();
    renderTakes();
    updateActiveReadout();
  });
  if (cancelBtn) {
    cancelBtn.onclick = () => {
      pendingRenameId = null;
      dlg.close();
    };
  }
  dlg.addEventListener('click', ev => {
    if (ev.target === dlg) {
      pendingRenameId = null;
      dlg.close();
    }
  });
  dlg.addEventListener('close', () => {
    pendingRenameId = null;
  });
}
wireRenameDialog();

function deleteTake(id) {
  const idx = takes.findIndex(item => item.id === id);
  if (idx === -1) return;
  if (activeTakeId === id) stopPlayback();
  const [removed] = takes.splice(idx, 1);
  const prevActive = activeTakeId;
  if (activeTakeId === id) activeTakeId = takes[0]?.id || null;
  playOffset = 0;
  processedCache.delete(id);
  renderTakes();
  renderMarkers();
  updateActiveReadout();
  safeSaveState();
  showToast(t('takeDeleted'), 4500, () => {
    takes.splice(Math.min(idx, takes.length), 0, removed);
    activeTakeId = prevActive || removed.id;
    renderTakes();
    renderMarkers();
    updateActiveReadout();
    safeSaveState();
  });
}

function addMarker(customNote) {
  const noteInput = el('markerNoteInput');
  const note = String(customNote !== undefined ? customNote : noteInput.value).trim().slice(0, 80);
  const marker = {
    id: 'm-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
    time: isRecording ? (recSampleCount / recSampleRate) : (isPlaying ? currentPlayTime() : playOffset),
    note: note || (t('markerDefault') + ' ' + ((isRecording ? recLiveMarkers.length : (getActiveTake()?.markers.length || 0)) + 1))
  };
  if (isRecording) {
    recLiveMarkers.push(marker);
  } else {
    const take = getActiveTake();
    if (!take) return;
    take.markers.push(marker);
    safeSaveState();
  }
  noteInput.value = '';
  renderMarkers();
  drawWaveform();
  showToast(dsp.formatTimecode(marker.time) + ' · ' + marker.note, 1600);
}

function removeMarker(markerId) {
  const list = isRecording ? recLiveMarkers : getActiveTake()?.markers;
  if (!list) return;
  const idx = list.findIndex(m => m.id === markerId);
  if (idx === -1) return;
  const [removed] = list.splice(idx, 1);
  renderMarkers();
  drawWaveform();
  safeSaveState();
  showToast(t('markerDeleted'), 4200, () => {
    list.splice(Math.min(idx, list.length), 0, removed);
    renderMarkers();
    drawWaveform();
    safeSaveState();
  });
}

// Playback engine
function currentPlayTime() {
  if (!isPlaying || !playContext) return playOffset;
  const take = getActiveTake();
  if (!take) return 0;
  return dsp.clamp(playContext.currentTime - playStartCtxTime, 0, take.duration);
}

function stopPlayback() {
  cancelAnimationFrame(playRaf);
  if (playSource) {
    try { playSource.onended = null; playSource.stop(); } catch {}
    try { playSource.disconnect(); } catch {}
    playSource = null;
  }
  isPlaying = false;
  el('playBtnLabel').textContent = t('play');
  updateStatusBadge();
}

function startPlayback(offsetSec = 0) {
  const take = getActiveTake();
  if (!take || isRecording) return;
  stopPlayback();
  showNotice('');
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!playContext || playContext.state === 'closed') {
      playContext = new AudioCtx();
    }
    if (playContext.state === 'suspended') {
      playContext.resume().catch(() => {});
    }
    const processed = getProcessedSamples(take);
    const buffer = playContext.createBuffer(1, processed.length, take.sampleRate);
    buffer.getChannelData(0).set(processed);

    const sourceNode = playContext.createBufferSource();
    sourceNode.buffer = buffer;
    sourceNode.connect(playContext.destination);

    const safeOffset = offsetSec >= take.duration - 0.05 ? 0 : Math.max(0, offsetSec);
    playOffset = safeOffset;
    playStartCtxTime = playContext.currentTime - safeOffset;
    playSource = sourceNode;
    isPlaying = true;
    el('playBtnLabel').textContent = t('pausePlay');
    updateStatusBadge();

    sourceNode.onended = () => {
      if (playSource !== sourceNode) return;
      isPlaying = false;
      playOffset = 0;
      playSource = null;
      el('playBtnLabel').textContent = t('play');
      updateStatusBadge();
      updateActiveReadout();
    };

    sourceNode.start(0, safeOffset);

    const tick = () => {
      if (!isPlaying) return;
      const cur = currentPlayTime();
      playOffset = cur;
      el('playPos').textContent = dsp.formatTimecode(cur);
      el('timecode').textContent = dsp.formatTimecode(cur);

      // Show short window live meter of currently playing audio
      const idx = Math.floor(cur * take.sampleRate);
      const winLen = Math.min(2048, processed.length - idx);
      if (winLen > 0) {
        let p = 0, s = 0;
        for (let i = 0; i < winLen; i++) {
          const v = processed[idx + i];
          const a = Math.abs(v);
          if (a > p) p = a;
          s += v * v;
        }
        const rms = Math.sqrt(s / winLen);
        el('peakDb').textContent = dsp.formatDb(dsp.linearToDb(p));
        el('rmsDb').textContent = dsp.formatDb(dsp.linearToDb(rms));
        drawMeter(p, rms, p >= dsp.CLIP_THRESHOLD);
      }
      drawWaveform();
      playRaf = requestAnimationFrame(tick);
    };
    playRaf = requestAnimationFrame(tick);
  } catch {
    stopPlayback();
    showNotice(t('micError'));
  }
}

// Recording engine (Chunked Int16 PCM — iOS Safari safe, zero COOP/COEP)
async function startRecording() {
  stopPlayback();
  showNotice('');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showNotice(t('micUnavailable'));
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        autoGainControl: false,
        noiseSuppression: Boolean(settings.browserNs)
      }
    });
  } catch (err) {
    const denied = err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError');
    showNotice(denied ? t('micDenied') : t('micError'));
    return;
  }

  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    recContext = new AudioCtx();
    if (recContext.state === 'suspended') {
      await recContext.resume();
    }
    recStream = stream;
    recSampleRate = recContext.sampleRate || 48000;
    recChunks = [];
    recSampleCount = 0;
    recClips = 0;
    recLiveMarkers = [];
    recLiveWave = [];
    memWarned = false;
    isRecording = true;
    isPaused = false;

    recSource = recContext.createMediaStreamSource(stream);
    recProcessor = recContext.createScriptProcessor(4096, 1, 1);
    // Route through zero-gain node so ScriptProcessor stays active without mic feedback
    recMuteGain = recContext.createGain();
    recMuteGain.gain.value = 0;

    recProcessor.onaudioprocess = ev => {
      if (!isRecording || isPaused) return;
      const input = ev.inputBuffer.getChannelData(0);
      const gainLin = dsp.dbToLinear(settings.gainDb);
      const int16 = new Int16Array(input.length);
      let peak = 0;
      let sumSq = 0;
      let chunkClips = 0;

      for (let i = 0; i < input.length; i++) {
        // Save clean raw signal (scaled only slightly if user wants input gain trim)
        const raw = input[i];
        const metered = raw * gainLin;
        const absM = Math.abs(metered);
        if (absM > peak) peak = absM;
        if (absM >= dsp.CLIP_THRESHOLD) chunkClips++;
        sumSq += metered * metered;
        const c = dsp.clamp(raw, -1, 1);
        int16[i] = c < 0 ? Math.round(c * 32768) : Math.round(c * 32767);
      }

      recChunks.push(int16);
      recSampleCount += int16.length;
      recClips += chunkClips;
      livePeak = peak;
      liveRms = Math.sqrt(sumSq / input.length);
      if (chunkClips > 0) clipFlashUntil = performance.now() + 900;
      recLiveWave.push(peak);
      if (recLiveWave.length > 360) recLiveWave.shift();

      if (!memWarned && (recSampleCount / recSampleRate) >= SOFT_LIMIT_SECONDS) {
        memWarned = true;
        showNotice(t('memWarn'));
      }
    };

    recSource.connect(recProcessor);
    recProcessor.connect(recMuteGain);
    recMuteGain.connect(recContext.destination);

    el('recordBtn').setAttribute('aria-pressed', 'true');
    el('recordBtnLabel').textContent = t('stop');
    el('pauseBtn').hidden = false;
    el('pauseBtnLabel').textContent = t('pause');
    el('playBtn').disabled = true;
    el('exportWavBtn').disabled = true;
    updateStatusBadge();
    renderMarkers();

    const meterLoop = () => {
      if (!isRecording) return;
      const secs = recSampleCount / recSampleRate;
      el('timecode').textContent = dsp.formatTimecode(secs);
      el('playPos').textContent = dsp.formatTimecode(secs);
      el('takeDuration').textContent = dsp.formatTimecode(secs);
      el('wavSizeHint').textContent = dsp.formatBytes(dsp.estimateWavBytes(recSampleCount, settings.channels));
      el('peakDb').textContent = dsp.formatDb(dsp.linearToDb(livePeak));
      el('rmsDb').textContent = dsp.formatDb(dsp.linearToDb(liveRms));
      el('clipCount').textContent = String(recClips);
      el('clipCount').parentElement.classList.toggle('has-clips', recClips > 0);
      if (livePeak >= dsp.CLIP_THRESHOLD) {
        el('meterAlert').textContent = t('clipWarn');
        el('meterAlert').hidden = false;
      } else if (performance.now() > clipFlashUntil) {
        el('meterAlert').hidden = true;
      }
      drawMeter(livePeak, liveRms, livePeak >= dsp.CLIP_THRESHOLD);
      drawWaveform();
      liveMeterRaf = requestAnimationFrame(meterLoop);
    };
    liveMeterRaf = requestAnimationFrame(meterLoop);
  } catch {
    cleanupRecordingAudio();
    isRecording = false;
    isPaused = false;
    showNotice(t('micError'));
  }
}

function cleanupRecordingAudio() {
  cancelAnimationFrame(liveMeterRaf);
  if (recProcessor) {
    try { recProcessor.onaudioprocess = null; recProcessor.disconnect(); } catch {}
    recProcessor = null;
  }
  if (recSource) {
    try { recSource.disconnect(); } catch {}
    recSource = null;
  }
  if (recMuteGain) {
    try { recMuteGain.disconnect(); } catch {}
    recMuteGain = null;
  }
  if (recStream) {
    for (const track of recStream.getTracks()) {
      try { track.stop(); } catch {}
    }
    recStream = null;
  }
  if (recContext) {
    try { recContext.close(); } catch {}
    recContext = null;
  }
}

function stopRecording() {
  if (!isRecording) return;
  cleanupRecordingAudio();
  isRecording = false;
  isPaused = false;
  el('recordBtn').setAttribute('aria-pressed', 'false');
  el('recordBtnLabel').textContent = t('record');
  el('pauseBtn').hidden = true;
  el('playBtn').disabled = false;
  el('exportWavBtn').disabled = false;

  if (recSampleCount > 0) {
    const floatSamples = dsp.chunksToFloat32(recChunks, recSampleCount);
    const id = 'take-' + Date.now();
    const num = String(takeCounter++).padStart(2, '0');
    const take = {
      id,
      name: t('takeDefaultPrefix') + ' ' + num,
      sampleRate: recSampleRate,
      samples: floatSamples,
      duration: recSampleCount / recSampleRate,
      clips: recClips,
      createdAt: new Date().toISOString(),
      isDemo: false,
      markers: recLiveMarkers.slice()
    };
    takes.unshift(take);
    activeTakeId = id;
    playOffset = 0;
    safeSaveState();
  }
  recChunks = [];
  recSampleCount = 0;
  recLiveMarkers = [];
  recLiveWave = [];
  updateStatusBadge();
  renderTakes();
  renderMarkers();
  updateActiveReadout();
}

function togglePauseRecording() {
  if (!isRecording) return;
  isPaused = !isPaused;
  el('pauseBtnLabel').textContent = isPaused ? t('resume') : t('pause');
  updateStatusBadge();
}

// Export WAV
function exportActiveWav() {
  const take = getActiveTake();
  if (!take || isRecording) return;
  const btn = el('exportWavBtn');
  btn.disabled = true;
  el('exportWavLabel').textContent = t('exporting');
  setTimeout(() => {
    try {
      const audio = getProcessedSamples(take, false);
      const wavBuf = dsp.encodeWav(audio, take.sampleRate, settings.channels);
      const blob = new Blob([wavBuf], { type: 'audio/wav' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const safeName = take.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').trim().slice(0, 48) || 'pod-take';
      a.setAttribute('href', url);
      a.download = safeName + '.wav';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      showToast(t('wavSaved') + ' (' + dsp.formatBytes(wavBuf.byteLength) + ')', 2400);
    } catch {
      showNotice(t('wavFailed'));
    } finally {
      el('exportWavLabel').textContent = t('exportWav');
      btn.disabled = false;
    }
  }, 20);
}

// JSON backup (markers, take metadata & filter presets)
function exportJsonBackup() {
  try {
    const payload = {
      app: 'pod-recorder',
      release: RELEASE,
      schemaVersion: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      settings,
      takesMeta: takes.map(item => ({
        name: item.name,
        duration: Number(item.duration.toFixed(2)),
        sampleRate: item.sampleRate,
        clips: item.clips,
        isDemo: Boolean(item.isDemo),
        createdAt: item.createdAt,
        markers: item.markers
      }))
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.setAttribute('href', url);
    a.download = 'pod-recorder-notes-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    showToast(t('backupExported'), 2000);
  } catch {
    showNotice(t('backupInvalid'));
  }
}

function importJsonBackup(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result || ''));
      if (!parsed || typeof parsed !== 'object' || parsed.app !== 'pod-recorder') {
        throw Error('Invalid backup format');
      }
      if (parsed.settings && typeof parsed.settings === 'object') {
        const s = parsed.settings;
        settings = {
          highpass: Boolean(s.highpass),
          highpassHz: s.highpassHz === 120 ? 120 : 80,
          denoise: Boolean(s.denoise),
          voiceEq: Boolean(s.voiceEq),
          limiter: Boolean(s.limiter),
          normalize: Boolean(s.normalize),
          gainDb: dsp.clamp(Number(s.gainDb) || 0, -12, 12),
          listenMode: s.listenMode === 'raw' ? 'raw' : 'processed',
          channels: s.channels === 2 ? 2 : 1,
          browserNs: Boolean(s.browserNs)
        };
      }
      if (Array.isArray(parsed.takesMeta)) {
        const demoEntry = parsed.takesMeta.find(x => x && x.isDemo);
        const demoTake = takes.find(x => x.isDemo);
        if (demoTake && demoEntry) {
          if (typeof demoEntry.name === 'string' && demoEntry.name.trim()) {
            demoTake.name = demoEntry.name.trim().slice(0, 64);
          }
          if (Array.isArray(demoEntry.markers)) {
            demoTake.markers = demoEntry.markers
              .filter(m => m && Number.isFinite(m.time))
              .map(m => ({
                id: 'm-' + Math.random().toString(36).slice(2, 8),
                time: dsp.clamp(Number(m.time), 0, demoTake.duration),
                note: String(m.note || t('markerDefault')).slice(0, 80)
              }));
          }
        }
      }
      processedCache.clear();
      updateFxUI();
      renderTakes();
      renderMarkers();
      updateActiveReadout();
      safeSaveState();
      showToast(t('backupImported'), 2200);
    } catch {
      showNotice(t('backupInvalid'));
    }
  };
  reader.readAsText(file);
}

// Event bindings
el('help').onclick = () => helpDialog.showModal();
el('recordBtn').onclick = () => {
  if (isRecording) stopRecording();
  else startRecording();
};
el('pauseBtn').onclick = togglePauseRecording;
el('playBtn').onclick = () => {
  if (isPlaying) stopPlayback();
  else startPlayback(playOffset);
};
el('markBtn').onclick = () => addMarker();
el('markerAddBtn').onclick = () => addMarker();
el('markerNoteInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    e.preventDefault();
    addMarker();
  }
});
el('exportWavBtn').onclick = exportActiveWav;

function bindFxToggle(id, field) {
  el(id).onclick = () => {
    settings[field] = !settings[field];
    processedCache.clear();
    updateFxUI();
    updateActiveReadout();
    safeSaveState();
    if (isPlaying) startPlayback(playOffset);
  };
}
bindFxToggle('fxHighpassBtn', 'highpass');
bindFxToggle('fxDenoiseBtn', 'denoise');
bindFxToggle('fxVoiceEqBtn', 'voiceEq');
bindFxToggle('fxLimiterBtn', 'limiter');
bindFxToggle('fxNormalizeBtn', 'normalize');

el('listenProcessedBtn').onclick = () => {
  settings.listenMode = 'processed';
  updateFxUI();
  updateActiveReadout();
  safeSaveState();
  if (isPlaying) startPlayback(playOffset);
};
el('listenRawBtn').onclick = () => {
  settings.listenMode = 'raw';
  updateFxUI();
  updateActiveReadout();
  safeSaveState();
  if (isPlaying) startPlayback(playOffset);
};

el('gainSlider').addEventListener('input', () => {
  settings.gainDb = Number(el('gainSlider').value) || 0;
  el('gainValue').textContent = (settings.gainDb > 0 ? '+' : '') + settings.gainDb.toFixed(1) + ' dB';
  processedCache.clear();
  updateActiveReadout();
  safeSaveState();
});

el('prefHighpassFreq').onchange = () => {
  settings.highpassHz = Number(el('prefHighpassFreq').value) === 120 ? 120 : 80;
  processedCache.clear();
  updateFxUI();
  updateActiveReadout();
  safeSaveState();
  if (isPlaying) startPlayback(playOffset);
};

el('prefChannels').onchange = () => {
  settings.channels = Number(el('prefChannels').value) === 2 ? 2 : 1;
  updateActiveReadout();
  safeSaveState();
};

el('prefBrowserNs').onchange = () => {
  settings.browserNs = Boolean(el('prefBrowserNs').checked);
  safeSaveState();
};

el('prefResetBtn').onclick = () => {
  settings = Object.assign({}, DEFAULT_SETTINGS);
  processedCache.clear();
  updateFxUI();
  updateActiveReadout();
  safeSaveState();
  showToast(t('prefResetDone'), 1800);
};

el('exportJsonBtn').onclick = exportJsonBackup;
el('importJsonBtn').onclick = () => el('importJsonInput').click();
el('importJsonInput').onchange = e => {
  const file = e.target.files?.[0];
  e.target.value = '';
  importJsonBackup(file);
};

el('shareBtn').onclick = async () => {
  const shareUrl = location.protocol === 'file:'
    ? 'https://peterkuo.github.io/pod-recorder/'
    : location.origin + location.pathname;
  const payload = {
    title: t('appTitle'),
    text: t('shareText'),
    url: shareUrl
  };
  try {
    if (navigator.share) {
      await navigator.share(payload);
      return;
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return;
  }
  const text = t('appTitle') + ' — ' + t('shareText') + ' ' + shareUrl;
  try {
    await navigator.clipboard.writeText(text);
    showToast(t('shareDone'), 2000);
  } catch {
    showToast(shareUrl, 3200);
  }
};

// Global keyboard shortcuts
document.addEventListener('keydown', e => {
  const tag = e.target?.tagName;
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  if (e.key === '?' && !typing && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    if (!helpDialog.open) helpDialog.showModal();
    return;
  }
  if (helpDialog.open || typing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === ' ') {
    e.preventDefault();
    if (!isRecording) {
      if (isPlaying) stopPlayback();
      else startPlayback(playOffset);
    }
  } else if (e.key.toLowerCase() === 'r') {
    e.preventDefault();
    if (isRecording) stopRecording();
    else startRecording();
  } else if (e.key.toLowerCase() === 'm') {
    e.preventDefault();
    addMarker();
  }
});

// Safe global error handler (no dead white screens)
window.addEventListener('error', () => {
  showNotice(t('micError'));
});
window.addEventListener('unhandledrejection', () => {
  showNotice(t('micError'));
});

window.addEventListener('resize', () => {
  drawWaveform();
  if (!isRecording && !isPlaying) updateActiveReadout();
});

// Initialization with instant playable Demo Take
function init() {
  const saved = safeLoadState();
  if (saved?.settings) {
    const s = saved.settings;
    settings = {
      highpass: s.highpass !== undefined ? Boolean(s.highpass) : DEFAULT_SETTINGS.highpass,
      highpassHz: s.highpassHz === 120 ? 120 : 80,
      denoise: s.denoise !== undefined ? Boolean(s.denoise) : DEFAULT_SETTINGS.denoise,
      voiceEq: s.voiceEq !== undefined ? Boolean(s.voiceEq) : DEFAULT_SETTINGS.voiceEq,
      limiter: s.limiter !== undefined ? Boolean(s.limiter) : DEFAULT_SETTINGS.limiter,
      normalize: Boolean(s.normalize),
      gainDb: dsp.clamp(Number(s.gainDb) || 0, -12, 12),
      listenMode: s.listenMode === 'raw' ? 'raw' : 'processed',
      channels: s.channels === 2 ? 2 : 1,
      browserNs: Boolean(s.browserNs)
    };
  }
  if (Number.isInteger(saved?.takeCounter) && saved.takeCounter > 0) {
    takeCounter = saved.takeCounter;
  }

  const demo = dsp.synthesizeDemoTake(48000);
  const demoMarkers = Array.isArray(saved?.demoMeta?.markers)
    ? saved.demoMeta.markers.filter(m => m && Number.isFinite(m.time)).map(m => ({
      id: m.id || ('m-' + Math.random().toString(36).slice(2, 8)),
      time: dsp.clamp(Number(m.time), 0, demo.duration),
      note: String(m.note || 'Marker').slice(0, 80)
    }))
    : [
      { id: 'demo-m1', time: 0.35, note: currentLang() === 'zh-TW' ? '開場問候' : 'Opening intro' },
      { id: 'demo-m2', time: 2.40, note: currentLang() === 'zh-TW' ? '收尾重點' : 'Closing line' }
    ];

  const demoTake = {
    id: 'demo-take',
    name: (typeof saved?.demoMeta?.name === 'string' && saved.demoMeta.name.trim())
      ? saved.demoMeta.name.trim().slice(0, 64)
      : t('demoTakeName'),
    sampleRate: demo.sampleRate,
    samples: demo.samples,
    duration: demo.duration,
    clips: 0,
    createdAt: new Date().toISOString(),
    isDemo: true,
    markers: demoMarkers
  };

  takes = [demoTake];
  activeTakeId = demoTake.id;

  updateFxUI();
  translate();
}

init();
