'use strict';
/* AudioForge renderer by A.R.J. All system data is rendered with
   textContent/createElement so hostile device or application names can
   never become markup. Changes go through preview -> confirm; the
   microphone is requested only from an explicit click and is released
   on stop, view change, or unload. No recording is ever saved. */
const api = window.audioForge;
const $ = sel => document.querySelector(sel);
const VIEWS = ['overview', 'devices', 'streams', 'cards', 'test', 'guide', 'settings', 'pro'];

let snap = null;
let settings = { reducedMotion: false, showMonitorSources: false, autoRefresh: true, toneVolumePercent: 10 };
let currentView = 'overview';
let historyStack = [];
let paused = false;
let refreshTimer = null;
let pendingPlan = null; // {token, summary}
let dirtySliders = 0;

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}
let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 4200);
}
function formatRate(hz) {
  if (!hz) return 'not reported';
  return hz % 1000 === 0 ? `${hz / 1000} kHz` : `${(hz / 1000).toFixed(1)} kHz`;
}
function sinkLabel(index) {
  const sink = snap && snap.sinks.find(s => s.index === index);
  return sink ? sink.description : `sink #${index == null ? '?' : index}`;
}

/* ---------- Navigation ---------- */
function showView(view, push = true) {
  if (!VIEWS.includes(view)) return;
  if (view !== 'test') { stopTone(); stopMic(); }
  if (push && view !== currentView) historyStack.push(currentView);
  currentView = view;
  for (const v of VIEWS) $(`#view-${v}`).hidden = v !== view;
  document.querySelectorAll('.nav-item').forEach(b =>
    b.classList.toggle('active', b.dataset.view === view));
  $('#backBtn').disabled = historyStack.length === 0;
  closeDrawer();
}
function openDrawer() {
  $('#drawer').hidden = false; $('#scrim').hidden = false;
  $('#hamburger').setAttribute('aria-expanded', 'true');
}
function closeDrawer() {
  $('#drawer').hidden = true; $('#scrim').hidden = true;
  $('#hamburger').setAttribute('aria-expanded', 'false');
}

/* ---------- Preview / confirm flow ---------- */
async function requestPlan(action) {
  let plan;
  try { plan = await api.plan(action); }
  catch (e) { toast(`Could not preview the change: ${e.message || e}`); return; }
  if (!plan.ok) { toast(plan.error || 'That change cannot be previewed.'); await refresh(); return; }
  pendingPlan = plan;
  $('#modalSummary').textContent = plan.summary + '?';
  $('#modalDetail').textContent =
    `Current value: ${plan.from == null ? 'not reported' : plan.from}. ` +
    `This will run: ${plan.command}. The preview expires in two minutes and can be used once.`;
  $('#modalWrap').hidden = false;
  $('#modalConfirm').focus();
}
async function confirmPending() {
  if (arjRefreshDiscardResolve) {
    const resolve = arjRefreshDiscardResolve; arjRefreshDiscardResolve = null;
    $('#modalWrap').hidden = true;
    $('#modalTitle').textContent = 'Confirm change';
    $('#modalCancel').textContent = 'Cancel';
    $('#modalConfirm').textContent = 'Apply change';
    if (pendingPlan) { try { await api.planCancel(pendingPlan.token); } catch {} pendingPlan = null; }
    resolve(true);
    return;
  }
  if (!pendingPlan) return;
  const token = pendingPlan.token;
  pendingPlan = null;
  $('#modalWrap').hidden = true;
  let result;
  try { result = await api.planConfirm(token); }
  catch (e) { toast(`Change failed: ${e.message || e}`); return; }
  if (result.ok) {
    toast(`Done: ${result.summary}.`);
    if (result.snapshot) { snap = result.snapshot; render(); }
    else await refresh();
  } else {
    toast(result.error || 'The change was refused.');
    await refresh();
  }
}
async function cancelPending() {
  if (arjRefreshDiscardResolve) {
    const resolve = arjRefreshDiscardResolve; arjRefreshDiscardResolve = null;
    $('#modalWrap').hidden = true;
    $('#modalTitle').textContent = 'Confirm change';
    $('#modalCancel').textContent = 'Cancel';
    $('#modalConfirm').textContent = 'Apply change';
    resolve(false);
    return;
  }
  if (pendingPlan) { try { await api.planCancel(pendingPlan.token); } catch {} }
  pendingPlan = null;
  $('#modalWrap').hidden = true;
  toast('Change cancelled. Nothing was changed.');
}

/* ---------- Device / stream controls ---------- */
function volumeControls(target, label) {
  const wrap = el('div', 'vol-controls');
  const slider = document.createElement('input');
  slider.type = 'range'; slider.min = '0'; slider.max = '100'; slider.step = '1';
  slider.value = String(Math.min(100, Math.max(0, target.volumePercent == null ? 0 : target.volumePercent)));
  slider.setAttribute('aria-label', `Volume for ${label}`);
  const number = document.createElement('input');
  number.type = 'number'; number.min = '0'; number.max = '100'; number.step = '1';
  number.value = slider.value;
  number.setAttribute('aria-label', `Volume percent for ${label}`);
  const pct = el('span', 'muted', '%');
  const apply = el('button', 'btn primary small', 'Apply volume');
  apply.disabled = true;
  const markDirty = () => {
    const v = Math.min(100, Math.max(0, Math.round(Number(number.value) || 0)));
    number.value = String(v); slider.value = String(v);
    const dirty = v !== Math.min(100, target.volumePercent == null ? 0 : target.volumePercent);
    if (dirty && apply.disabled) dirtySliders++;
    if (!dirty && !apply.disabled) dirtySliders = Math.max(0, dirtySliders - 1);
    apply.disabled = !dirty;
  };
  slider.addEventListener('input', () => { number.value = slider.value; markDirty(); });
  number.addEventListener('input', markDirty);
  apply.addEventListener('click', () => {
    const action = target.kind === 'sink-input'
      ? { type: 'set-volume', kind: target.kind, index: target.index, volume: Number(number.value) }
      : { type: 'set-volume', kind: target.kind, name: target.name, volume: Number(number.value) };
    requestPlan(action);
  });
  const bar = el('div', 'bar' + (target.volumePercent > 100 ? ' hot' : ''));
  const fill = el('i'); fill.style.width = `${Math.min(100, target.volumePercent || 0)}%`;
  bar.append(fill);
  const row = el('div', 'row-gap wrap');
  row.append(slider, number, pct, apply);
  wrap.append(bar, row);
  if (target.volumePercent != null && target.volumePercent > 100) {
    wrap.append(el('p', 'muted small',
      `Currently ${target.volumePercent}% (over-amplified by another tool). AudioForge can lower it to at most 100%.`));
  }
  return wrap;
}
function muteButton(target, label) {
  const btn = el('button', 'btn ' + (target.mute ? 'primary' : 'ghost') + ' small',
    target.mute ? 'Unmute' : 'Mute');
  btn.setAttribute('aria-label', `${target.mute ? 'Unmute' : 'Mute'} ${label}`);
  btn.addEventListener('click', () => {
    const action = target.kind === 'sink-input'
      ? { type: 'set-mute', kind: target.kind, index: target.index, mute: !target.mute }
      : { type: 'set-mute', kind: target.kind, name: target.name, mute: !target.mute };
    requestPlan(action);
  });
  return btn;
}
function deviceCard(device) {
  const card = el('div', 'device-card');
  const head = el('div', 'head');
  const title = el('div', 'grow');
  title.append(el('div', 'name', device.description));
  title.append(el('div', 'muted small addr', device.name || 'unnamed'));
  head.append(title);
  if (device.isDefault) head.append(el('span', 'pill mine', 'Default'));
  head.append(el('span', 'pill ' + (device.state === 'RUNNING' ? 'up' : device.state === 'SUSPENDED' ? 'down' : ''),
    device.state.toLowerCase()));
  if (device.mute) head.append(el('span', 'pill down', 'Muted'));
  card.append(head);
  const meta = el('p', 'muted small',
    `Sample: ${device.sampleSpec.raw || 'not reported'} (${formatRate(device.sampleSpec.sampleRateHz)})` +
    ` · Channels: ${device.channelMap || 'not reported'}` +
    (device.activePort ? ` · Port: ${device.activePort}` : '') +
    (device.isMonitor ? ' · Monitor source' : ''));
  card.append(meta);
  if (!device.controllable) {
    card.append(el('p', 'muted small',
      'This device name is not safe to control, so AudioForge shows it read-only.'));
    return card;
  }
  card.append(volumeControls(device, device.description));
  const actions = el('div', 'row-gap wrap');
  actions.append(muteButton(device, device.description));
  if (!device.isDefault) {
    const makeDefault = el('button', 'btn ghost small',
      device.kind === 'sink' ? 'Make default output' : 'Make default input');
    makeDefault.addEventListener('click', () =>
      requestPlan({ type: 'set-default', kind: device.kind, name: device.name }));
    actions.append(makeDefault);
  }
  card.append(actions);
  return card;
}
function streamCard(stream) {
  const card = el('div', 'device-card');
  const head = el('div', 'head');
  const title = el('div', 'grow');
  title.append(el('div', 'name', stream.appName));
  title.append(el('div', 'muted small',
    [stream.mediaName, `stream #${stream.index}`, `to ${sinkLabel(stream.sinkIndex)}`]
      .filter(Boolean).join(' · ')));
  head.append(title);
  if (stream.corked) head.append(el('span', 'pill', 'Paused'));
  if (stream.mute) head.append(el('span', 'pill down', 'Muted'));
  card.append(head);
  card.append(el('p', 'muted small',
    `Sample: ${stream.sampleSpec.raw || 'not reported'} (${formatRate(stream.sampleSpec.sampleRateHz)})` +
    (stream.processId ? ` · Process ${stream.processId}` : '')));
  card.append(volumeControls(stream, stream.appName));
  const actions = el('div', 'row-gap wrap');
  actions.append(muteButton(stream, stream.appName));
  card.append(actions);
  return card;
}
function cardCard(card) {
  const box = el('div', 'device-card');
  const head = el('div', 'head');
  const title = el('div', 'grow');
  title.append(el('div', 'name', card.description));
  title.append(el('div', 'muted small addr', card.name || 'unnamed'));
  head.append(title);
  box.append(head);
  box.append(el('p', 'muted small',
    `Active profile: ${card.activeProfile || 'not reported'} · Driver: ${card.driver || 'not reported'}`));
  if (card.profiles.length) {
    box.append(el('h3', 'subhead', 'Profiles'));
    const list = el('ul', 'plain-list');
    for (const p of card.profiles) {
      list.append(el('li', '', `${p.description} (${p.name}) — ${p.sinks} sink(s), ${p.sources} source(s)` +
        `${p.available ? '' : ', unavailable'}${p.name === card.activeProfile ? ' — active' : ''}`));
    }
    box.append(list);
  }
  if (card.ports.length) {
    box.append(el('h3', 'subhead', 'Ports'));
    const list = el('ul', 'plain-list');
    for (const p of card.ports) {
      list.append(el('li', '', `${p.description} (${p.name}, ${p.type})${p.available ? '' : ' — unavailable'}`));
    }
    box.append(list);
  }
  return box;
}

/* ---------- Rendering ---------- */
function statCard(label, value, sub) {
  const card = el('div', 'card');
  card.append(el('div', 'label', label), el('div', 'value', value), el('div', 'sub', sub));
  return card;
}
function summaryRows(container, rows, emptyText) {
  container.replaceChildren();
  if (!rows.length) { container.append(el('p', 'muted', emptyText)); return; }
  for (const [left, right] of rows) {
    const row = el('div', 'list-row');
    row.append(el('span', 'grow', left), el('span', 'muted', right));
    container.append(row);
  }
}
function render() {
  const unavailable = !snap || !snap.available;
  $('#unavailable').hidden = !unavailable;
  if (unavailable) {
    $('#unavailableMsg').textContent = (snap && snap.error) || 'Loading…';
    $('#sourceNote').textContent = 'pactl unavailable';
  }
  const server = (snap && snap.server) || {};
  const sinks = (snap && snap.sinks) || [];
  const sources = (snap && snap.sources) || [];
  const visibleSources = settings.showMonitorSources ? sources : sources.filter(s => !s.isMonitor);
  const streams = (snap && snap.sinkInputs) || [];
  const cards = (snap && snap.cards) || [];
  const defaultSink = sinks.find(s => s.isDefault);
  const defaultSource = sources.find(s => s.isDefault);

  const stats = $('#statCards');
  stats.replaceChildren(
    statCard('Default output', defaultSink ? `${defaultSink.volumePercent == null ? '—' : defaultSink.volumePercent + '%'}` : '—',
      defaultSink ? defaultSink.description : 'No default sink'),
    statCard('Default input', defaultSource ? `${defaultSource.volumePercent == null ? '—' : defaultSource.volumePercent + '%'}` : '—',
      defaultSource ? defaultSource.description : 'No default source'),
    statCard('Sample rate', formatRate(server.defaultSampleSpec && server.defaultSampleSpec.sampleRateHz),
      (server.defaultSampleSpec && server.defaultSampleSpec.raw) || 'not reported'),
    statCard('Devices', `${sinks.length} / ${visibleSources.length}`, 'outputs / inputs'),
    statCard('App streams', String(streams.length), streams.length ? 'playing now' : 'nothing playing'),
    statCard('Cards', String(cards.length), server.serverName || 'audio server'),
  );

  const defaults = $('#defaultSummary');
  defaults.replaceChildren();
  for (const [label, device] of [['Default output (sink)', defaultSink], ['Default input (source)', defaultSource]]) {
    const row = el('div', 'list-row');
    const left = el('span', 'grow');
    left.append(el('strong', '', label + ': '),
      document.createTextNode(device ? `${device.description} (${device.name})` : 'none'));
    row.append(left, el('span', 'muted',
      device ? `${device.volumePercent == null ? '—' : device.volumePercent + '%'}${device.mute ? ' · muted' : ''} · ${formatRate(device.sampleSpec.sampleRateHz)}` : ''));
    defaults.append(row);
  }
  summaryRows($('#sinkSummary'),
    sinks.map(s => [s.description, `${s.volumePercent == null ? '—' : s.volumePercent + '%'}${s.mute ? ' · muted' : ''}${s.isDefault ? ' · default' : ''}`]),
    'No output devices found.');
  summaryRows($('#streamSummary'),
    streams.map(s => [s.appName, `${s.volumePercent == null ? '—' : s.volumePercent + '%'}${s.mute ? ' · muted' : ''}`]),
    'No application is playing audio right now.');
  $('#sysLine').textContent = snap && snap.available
    ? `Server: ${server.serverName || 'unknown'} ${server.serverVersion || ''} · Updated ${new Date(snap.at).toLocaleTimeString('en-US')}` +
      (snap.warnings && snap.warnings.length ? ` · ${snap.warnings.join(' ')}` : '')
    : '';
  if (snap && snap.available) $('#sourceNote').textContent = server.serverName || 'pactl';

  // Focus preservation: signature-guard the interactive lists. An
  // unchanged snapshot must not rebuild sliders/buttons under the user's
  // keyboard focus on every auto-refresh tick.
  const listSignature = JSON.stringify([sinks, visibleSources, streams, cards,
    settings.showMonitorSources]);
  if (listSignature === render._listSignature) return;
  render._listSignature = listSignature;
  dirtySliders = 0;
  const sinkList = $('#sinkList');
  sinkList.replaceChildren(...(sinks.length ? sinks.map(deviceCard) : [el('p', 'muted', 'No output devices found.')]));
  $('#sinkCount').textContent = `${sinks.length} sink(s)`;
  const sourceList = $('#sourceList');
  sourceList.replaceChildren(...(visibleSources.length ? visibleSources.map(deviceCard)
    : [el('p', 'muted', 'No input devices found.')]));
  $('#sourceCount').textContent = `${visibleSources.length} source(s)` +
    (sources.length !== visibleSources.length ? ` (${sources.length - visibleSources.length} monitor hidden)` : '');
  const streamList = $('#streamList');
  streamList.replaceChildren(...(streams.length ? streams.map(streamCard)
    : [el('p', 'muted', 'No application streams. Start playing audio in an application, then refresh.')]));
  $('#streamCount').textContent = `${streams.length} stream(s)`;
  const cardList = $('#cardList');
  cardList.replaceChildren(...(cards.length ? cards.map(cardCard) : [el('p', 'muted', 'No sound cards found.')]));
  $('#cardCount').textContent = `${cards.length} card(s)`;
}

async function refresh() {
  try { snap = await api.snapshot(); }
  catch (e) {
    snap = { at: Date.now(), available: false, error: `Could not read audio state: ${e.message || e}`,
      server: null, sinks: [], sources: [], cards: [], sinkInputs: [] };
  }
  render();
}
function scheduleRefresh() {
  clearInterval(refreshTimer);
  if (!settings.autoRefresh || paused) return;
  refreshTimer = setInterval(() => {
    // Never yank controls away mid-edit, while a preview is open, or
    // while keyboard focus sits inside the interactive device lists.
    const ae = document.activeElement;
    const focusInLists = ae && ae !== document.body &&
      ['sinkList', 'sourceList', 'streamList', 'cardList']
        .some(id => document.getElementById(id)?.contains(ae));
    if (!pendingPlan && dirtySliders === 0 && !document.hidden && !focusInLists) refresh();
  }, 5000);
}

/* ---------- Speaker test (generated tone, hard gain cap) ---------- */
let toneCtx = null, toneNodes = null, toneTimer = null;
function stopTone() {
  clearTimeout(toneTimer);
  if (toneNodes) {
    try { toneNodes.osc.stop(); } catch {}
    try { toneNodes.osc.disconnect(); toneNodes.gain.disconnect(); } catch {}
    toneNodes = null;
  }
  if (toneCtx) { toneCtx.close().catch(() => {}); toneCtx = null; }
  const stop = $('#toneStop'), play = $('#tonePlay');
  if (stop) stop.disabled = true;
  if (play) play.disabled = false;
}
async function playTone() {
  stopTone();
  const frequency = Number($('#toneFreq').value);
  const channel = $('#toneChannel').value;
  const gainValue = Math.min(0.15, Math.max(0, settings.toneVolumePercent / 100));
  try {
    toneCtx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = toneCtx.createOscillator();
    osc.type = 'sine'; osc.frequency.value = frequency;
    const gain = toneCtx.createGain();
    const now = toneCtx.currentTime;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(gainValue, now + 0.05);
    gain.gain.setValueAtTime(gainValue, now + 2.8);
    gain.gain.linearRampToValueAtTime(0, now + 3);
    let tail = gain;
    if (channel !== 'both' && toneCtx.createStereoPanner) {
      const panner = toneCtx.createStereoPanner();
      panner.pan.value = channel === 'left' ? -1 : 1;
      gain.connect(panner); tail = panner;
    }
    osc.connect(gain); tail.connect(toneCtx.destination);
    osc.start(); osc.stop(now + 3.05);
    toneNodes = { osc, gain };
    $('#toneStop').disabled = false;
    $('#tonePlay').disabled = true;
    $('#toneMsg').textContent =
      `Playing ${frequency} Hz (${channel}) at ${Math.round(gainValue * 100)}% gain for three seconds.`;
    toneTimer = setTimeout(() => { stopTone(); $('#toneMsg').textContent = 'Tone finished.'; }, 3200);
  } catch (e) {
    $('#toneMsg').textContent = `Could not play the test tone: ${e.message || e}`;
    stopTone();
  }
}

/* ---------- Microphone test (explicit click, local only, no recording) ---------- */
let micStream = null, micCtx = null, micRaf = null, micPeak = 0;
function stopMic() {
  if (micRaf) cancelAnimationFrame(micRaf);
  micRaf = null;
  if (micStream) { micStream.getTracks().forEach(t => t.stop()); micStream = null; }
  if (micCtx) { micCtx.close().catch(() => {}); micCtx = null; }
  const bar = $('#micBar'); if (bar) bar.style.width = '0%';
  const start = $('#micStart'), stop = $('#micStop');
  if (start) start.disabled = false;
  if (stop) stop.disabled = true;
}
async function startMic() {
  stopMic();
  micPeak = 0;
  $('#micPeak').textContent = '';
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    $('#micMsg').textContent = 'Microphone capture is not available in this environment.';
    return;
  }
  try {
    // Audio only, and only here: after the explicit button click.
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  } catch (e) {
    $('#micMsg').textContent =
      `Microphone permission was not granted (${e.name || 'error'}). Nothing was recorded.`;
    return;
  }
  try {
    micCtx = new (window.AudioContext || window.webkitAudioContext)();
    const source = micCtx.createMediaStreamSource(micStream);
    const analyser = micCtx.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser); // analyser only: never connected to output, never recorded
    const samples = new Float32Array(analyser.fftSize);
    $('#micStart').disabled = true;
    $('#micStop').disabled = false;
    $('#micMsg').textContent = 'Listening locally for the level meter. No recording is saved.';
    const tick = () => {
      if (!micStream) return;
      analyser.getFloatTimeDomainData(samples);
      let sum = 0, peak = 0;
      for (const v of samples) { sum += v * v; peak = Math.max(peak, Math.abs(v)); }
      const rms = Math.sqrt(sum / samples.length);
      const dbfs = rms > 0 ? 20 * Math.log10(rms) : -60;
      const percent = Math.round(Math.min(1, Math.max(0, (dbfs + 60) / 60)) * 100);
      micPeak = Math.max(micPeak, peak);
      $('#micBar').style.width = `${percent}%`;
      $('#micBar').classList.toggle('hot', peak > 0.9);
      $('#micPeak').textContent =
        `Level ${percent}% (${dbfs.toFixed(1)} dBFS) · Peak ${Math.round(micPeak * 100)}%`;
      micRaf = requestAnimationFrame(tick);
    };
    tick();
  } catch (e) {
    $('#micMsg').textContent = `Could not start the level meter: ${e.message || e}`;
    stopMic();
  }
}

/* ---------- Wiring ---------- */
function applySettingsToUi() {
  document.body.classList.toggle('reduced-motion', settings.reducedMotion);
  $('#optMotion').checked = settings.reducedMotion;
  $('#optMonitors').checked = settings.showMonitorSources;
  $('#optAutoRefresh').checked = settings.autoRefresh;
  $('#optToneVolume').value = String(settings.toneVolumePercent);
}
async function init() {
  const guide = $('#guideBody');
  for (const [title, body] of window.AUDIOFORGE_GUIDE || []) {
    const item = el('div', 'guide-item');
    item.append(el('h3', '', title), el('p', '', body));
    guide.append(item);
  }
  try { settings = await api.settingsGet(); } catch {}
  applySettingsToUi();
  await refresh();
  scheduleRefresh();
}
document.querySelectorAll('.nav-item').forEach(b =>
  b.addEventListener('click', () => showView(b.dataset.view)));
document.querySelectorAll('[data-goto]').forEach(b =>
  b.addEventListener('click', () => showView(b.dataset.goto)));
$('#hamburger').addEventListener('click', () =>
  $('#drawer').hidden ? openDrawer() : closeDrawer());
$('#drawerClose').addEventListener('click', closeDrawer);
$('#scrim').addEventListener('click', closeDrawer);
$('#backBtn').addEventListener('click', () => {
  const prev = historyStack.pop();
  if (prev) showView(prev, false);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (!$('#modalWrap').hidden) cancelPending();
    else closeDrawer();
  }
});
$('#refreshBtn').addEventListener('click', arjManualRefresh);
$('#retryBtn').addEventListener('click', arjManualRefresh);
$('#pauseBtn').addEventListener('click', () => {
  paused = !paused;
  $('#pauseBtn').textContent = paused ? 'Resume' : 'Pause';
  $('#pauseBtn').setAttribute('aria-pressed', String(paused));
  $('#liveDot').classList.toggle('paused', paused);
  scheduleRefresh();
});
$('#modalConfirm').addEventListener('click', confirmPending);
$('#modalCancel').addEventListener('click', cancelPending);
$('#tonePlay').addEventListener('click', playTone);
$('#toneStop').addEventListener('click', () => { stopTone(); $('#toneMsg').textContent = 'Tone stopped.'; });
$('#micStart').addEventListener('click', startMic);
$('#micStop').addEventListener('click', () => {
  stopMic();
  $('#micMsg').textContent = 'Microphone is off. Nothing was recorded.';
});
async function doExport(kind) {
  try {
    const r = await api.exportReport(kind);
    if (r.ok) toast(`Report saved to ${r.filePath}`);
    else if (!r.canceled) toast(r.error || 'Export failed.');
  } catch (e) { toast(`Export failed: ${e.message || e}`); }
}
$('#exportText').addEventListener('click', () => doExport('text'));
$('#exportJson').addEventListener('click', () => doExport('json'));
$('#saveSettings').addEventListener('click', async () => {
  try {
    settings = await api.settingsSet({
      reducedMotion: $('#optMotion').checked,
      showMonitorSources: $('#optMonitors').checked,
      autoRefresh: $('#optAutoRefresh').checked,
      toneVolumePercent: Number($('#optToneVolume').value),
    });
    applySettingsToUi();
    scheduleRefresh();
    render();
    $('#settingsMsg').textContent = 'Settings saved.';
  } catch (e) { $('#settingsMsg').textContent = `Could not save: ${e.message || e}`; }
});
$('#githubBtn').addEventListener('click', () => api.openGithub());
window.addEventListener('beforeunload', () => { stopTone(); stopMic(); clearInterval(refreshTimer); });
init();

/* Back/close law (2026-12-17): report unsaved/running state to the
   main process, which asks Stay/Exit before the window closes. */
window.__arjCloseState = () => {
  const details = [];
  if (dirtySliders > 0)
    details.push(dirtySliders + ' volume slider change(s) have not been applied and will be lost.');
  if (pendingPlan || !$('#modalWrap').hidden)
    details.push('A previewed audio change has not been applied; exiting discards that preview and changes nothing.');
  const running = !!micStream || !!toneCtx;
  if (micStream) details.push('The microphone level test is running and will be stopped. Nothing was recorded.');
  if (toneCtx) details.push('The speaker test tone is playing and will be stopped.');
  if ($('#optMotion').checked !== !!settings.reducedMotion ||
      $('#optMonitors').checked !== !!settings.showMonitorSources ||
      $('#optAutoRefresh').checked !== !!settings.autoRefresh ||
      Number($('#optToneVolume').value) !== Number(settings.toneVolumePercent))
    details.push('Settings changes have not been saved.');
  return { dirty: details.length > 0 && !running, running, detail: details.join(' ') };
};
/* Manual Refresh must not silently drop unapplied slider changes. */
let arjRefreshDiscardResolve = null;
function arjConfirmRefreshDiscard() {
  if (dirtySliders === 0 && !pendingPlan) return Promise.resolve(true);
  $('#modalTitle').textContent = 'Discard unapplied changes?';
  $('#modalSummary').textContent = 'Refreshing now discards ' +
    (dirtySliders > 0 ? dirtySliders + ' unapplied volume slider change(s)' : 'the open preview') + '.';
  $('#modalDetail').textContent = 'Choose Keep editing to stay with your changes, or Discard and refresh to reload the current audio state. Nothing has been changed on the system yet.';
  $('#modalCancel').textContent = 'Keep editing';
  $('#modalConfirm').textContent = 'Discard and refresh';
  $('#modalWrap').hidden = false;
  $('#modalCancel').focus();
  return new Promise(resolve => { arjRefreshDiscardResolve = resolve; });
}
async function arjManualRefresh() {
  if (await arjConfirmRefreshDiscard()) await refresh();
  else toast('Refresh cancelled. Your unapplied changes are still here.');
}
