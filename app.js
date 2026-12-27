'use strict';
/* AudioForge renderer — A.R.J. All system data is rendered with
   textContent/createElement so hostile device or application names can
   never become markup. Changes go through preview -> confirm; the
   microphone is requested only from an explicit click and is released
   on stop, view change, or unload. No recording is ever saved. */
const api = window.audioForge;
const $ = sel => document.querySelector(sel);
const VIEWS = ['overview', 'devices', 'streams', 'cards', 'presets', 'test', 'guide', 'settings', 'pro'];

let snap = null;
let settings = { reducedMotion: false, showMonitorSources: false, autoRefresh: true, toneVolumePercent: 10 };
let currentView = 'overview';
let historyStack = [];
let paused = false;
let refreshTimer = null;
let pendingPlan = null; // {token, summary}
let dirtySliders = 0; // unapplied volume/balance/port/profile/move edits
let presets = [];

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

/* Case-insensitive substring search; RTL names stay intact (dir=auto). */
function matchesQuery(haystack, query) {
  const q = String(query || '').trim().toLowerCase();
  return !q || String(haystack == null ? '' : haystack).toLowerCase().includes(q);
}
/* Strict percent text: empty/invalid is null, never silently 0. */
function parsePercentInput(v) {
  if (!/^\d{1,3}$/.test(String(v).trim())) return null;
  const n = Number(String(v).trim());
  return n <= 100 ? n : null;
}
/* One dirty-edit counter for every unapplied control, so refresh and
   close guards see balance/port/profile/move edits too, not just sliders. */
function dirtyTracker(applyBtn) {
  let dirty = false;
  return next => {
    if (next && !dirty) dirtySliders++;
    if (!next && dirty) dirtySliders = Math.max(0, dirtySliders - 1);
    dirty = next;
    applyBtn.disabled = !next;
  };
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
  document.body.classList.add('drawer-open'); // one visible link set
  $('#hamburger').setAttribute('aria-expanded', 'true');
}
function closeDrawer() {
  $('#drawer').hidden = true; $('#scrim').hidden = true;
  document.body.classList.remove('drawer-open');
  $('#hamburger').setAttribute('aria-expanded', 'false');
}

/* ---------- Preview / confirm flow ---------- */
let planRequestSeq = 0;
async function requestPlan(action) {
  // A second click must not orphan the first preview token or let a
  // slower earlier preview overwrite a newer one in the modal.
  const seq = ++planRequestSeq;
  if (pendingPlan) { try { await api.planCancel(pendingPlan.token); } catch {} pendingPlan = null; }
  let plan;
  try { plan = await api.plan(action); }
  catch (e) { if (seq === planRequestSeq) toast(`Could not preview the change: ${e.message || e}`); return; }
  if (seq !== planRequestSeq) {
    if (plan.ok) { try { await api.planCancel(plan.token); } catch {} }
    return;
  }
  if (!plan.ok) { toast(plan.error || 'That change cannot be previewed.'); await refresh(); return; }
  showPlan(plan);
}
function showPlan(plan) {
  pendingPlan = plan;
  $('#modalSummary').textContent = plan.summary + '?';
  $('#modalDetail').textContent =
    `Current value: ${plan.from == null ? 'not reported' : plan.from}. ` +
    (plan.detail ? plan.detail + ' ' : '') +
    `This will run:\n${plan.command}\nThe preview expires in two minutes and can be used once.`;
  $('#modalWrap').hidden = false;
  $('#modalConfirm').focus();
}
async function requestPresetPlan(name) {
  const seq = ++planRequestSeq;
  if (pendingPlan) { try { await api.planCancel(pendingPlan.token); } catch {} pendingPlan = null; }
  let plan;
  try { plan = await api.presetPlan(name); }
  catch (e) { if (seq === planRequestSeq) toast(`Could not preview the preset: ${e.message || e}`); return; }
  if (seq !== planRequestSeq) {
    if (plan.ok) { try { await api.planCancel(plan.token); } catch {} }
    return;
  }
  if (!plan.ok) { toast(plan.error || 'That preset cannot be previewed.'); await refresh(); return; }
  showPlan(plan);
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
  const plan = pendingPlan;
  const token = plan.token;
  pendingPlan = null;
  $('#modalWrap').hidden = true;
  let result;
  try { result = await api.planConfirm(token); }
  catch (e) { toast(`Change failed: ${e.message || e}`); return; }
  if (result && result.busy) {
    // The engine kept this preview usable; restore it instead of
    // silently discarding it while telling the user to confirm again.
    pendingPlan = plan;
    $('#modalWrap').hidden = false;
    $('#modalConfirm').focus();
    toast(result.error || 'Another change is in progress. Confirm again in a moment.');
    return;
  }
  if (result.ok) {
    toast(`Done: ${result.summary}.`);
    if (result.snapshot) { refreshSeq++; snap = result.snapshot; render(); }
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
  const wrap = el('div', 'vol-controls preserve-wrap');
  wrap.dataset.preserveKey = 'vol:' + target.kind + ':' +
    (target.kind === 'sink-input' ? target.index : target.name);
  if (target.volumePercent == null) {
    // Unreported volume is shown as unreported, never as a fake 0%.
    wrap.append(el('p', 'muted small',
      'Volume is not reported for this target, so AudioForge will not guess a value to change.'));
    return wrap;
  }
  const slider = document.createElement('input');
  slider.type = 'range'; slider.min = '0'; slider.max = '100'; slider.step = '1';
  slider.value = String(Math.min(100, Math.max(0, target.volumePercent)));
  slider.setAttribute('aria-label', `Volume for ${label}`);
  const number = document.createElement('input');
  number.type = 'number'; number.min = '0'; number.max = '100'; number.step = '1';
  number.value = slider.value;
  number.setAttribute('aria-label', `Volume percent for ${label}`);
  const pct = el('span', 'muted', '%');
  const apply = el('button', 'btn primary small', 'Apply volume');
  apply.disabled = true;
  const setDirty = dirtyTracker(apply);
  const current = Math.min(100, target.volumePercent);
  const markDirty = () => {
    const v = parsePercentInput(number.value);
    if (v === null) { setDirty(false); return; } // keep typing; never snap to 0
    slider.value = String(v);
    setDirty(v !== current);
  };
  slider.addEventListener('input', () => { number.value = slider.value; markDirty(); });
  number.addEventListener('input', markDirty);
  apply.addEventListener('click', () => {
    const volume = parsePercentInput(number.value);
    if (volume === null) { toast('Volume must be a whole number between 0 and 100 percent.'); return; }
    const action = target.kind === 'sink-input'
      ? { type: 'set-volume', kind: target.kind, index: target.index, volume }
      : { type: 'set-volume', kind: target.kind, name: target.name, volume };
    requestPlan(action);
  });
  const bar = el('div', 'bar' + (target.volumePercent > 100 ? ' hot' : ''));
  const fill = el('i'); fill.style.width = `${Math.min(100, target.volumePercent)}%`;
  bar.append(fill);
  const row = el('div', 'row-gap wrap');
  row.append(slider, number, pct, apply);
  wrap.append(bar, row);
  if (target.volumePercent > 100) {
    wrap.append(el('p', 'muted small',
      `Currently ${target.volumePercent}% (over-amplified by another tool). AudioForge can lower it to at most 100%.`));
  }
  return wrap;
}
/* Left/right balance for stereo targets with reported channel volumes. */
function balanceControls(target, label) {
  const channels = target.channels || [];
  if (channels.length !== 2) return null;
  const wrap = el('div', 'balance-controls preserve-wrap');
  wrap.dataset.preserveKey = 'bal:' + target.kind + ':' +
    (target.kind === 'sink-input' ? target.index : target.name);
  const [curL, curR] = channels.map(c => c.percent);
  const mk = (text, value) => {
    const lab = el('label', '', text);
    const input = document.createElement('input');
    input.type = 'number'; input.min = '0'; input.max = '100'; input.step = '1';
    input.value = String(Math.min(100, Math.max(0, value)));
    input.setAttribute('aria-label', `${text} volume percent for ${label}`);
    lab.append(input);
    return { lab, input };
  };
  const left = mk('Left', curL);
  const right = mk('Right', curR);
  const apply = el('button', 'btn ghost small', 'Apply balance');
  apply.disabled = true;
  const setDirty = dirtyTracker(apply);
  const markDirty = () => {
    const l = parsePercentInput(left.input.value);
    const r = parsePercentInput(right.input.value);
    setDirty(l !== null && r !== null && (l !== curL || r !== curR));
  };
  left.input.addEventListener('input', markDirty);
  right.input.addEventListener('input', markDirty);
  apply.addEventListener('click', () => {
    const l = parsePercentInput(left.input.value);
    const r = parsePercentInput(right.input.value);
    if (l === null || r === null) {
      toast('Left and right volume must each be a whole number between 0 and 100 percent.');
      return;
    }
    const base = target.kind === 'sink-input'
      ? { kind: target.kind, index: target.index }
      : { kind: target.kind, name: target.name };
    requestPlan({ type: 'set-balance', ...base, left: l, right: r });
  });
  wrap.append(el('span', 'muted small', `Balance ${curL}% / ${curR}%:`),
    left.lab, right.lab, apply);
  return wrap;
}
/* Generic previewed select (port, card profile, move stream). */
function selectControls({ key, label, options, current, applyText, onApply }) {
  const wrap = el('div', 'select-controls preserve-wrap');
  wrap.dataset.preserveKey = key;
  const lab = el('label', '', label);
  const select = document.createElement('select');
  select.setAttribute('aria-label', label);
  select.dir = 'auto';
  for (const opt of options) {
    const o = document.createElement('option');
    o.value = opt.value;
    o.textContent = opt.text;
    o.disabled = !!opt.disabled;
    select.append(o);
  }
  if (current != null && options.some(o => o.value === current)) select.value = current;
  lab.append(select);
  const apply = el('button', 'btn ghost small', applyText);
  apply.disabled = true;
  const setDirty = dirtyTracker(apply);
  const markDirty = () => setDirty(select.value !== current &&
    !select.selectedOptions[0]?.disabled);
  select.addEventListener('change', markDirty);
  apply.addEventListener('click', () => { if (!apply.disabled) onApply(select.value); });
  wrap.append(lab, apply);
  return wrap;
}
function portControls(device) {
  if (!device.ports || !device.ports.length) return null;
  return selectControls({
    key: 'port:' + device.kind + ':' + device.name,
    label: 'Port',
    current: device.activePort,
    applyText: 'Apply port',
    options: device.ports.map(po => ({
      value: po.name,
      text: `${po.description} (${po.type})` +
        (po.available === false ? ' — unavailable' : po.available === null ? ' — availability unknown' : ''),
      disabled: po.available === false,
    })),
    onApply: port => requestPlan({ type: 'set-port', kind: device.kind, name: device.name, port }),
  });
}
function moveControls(stream) {
  const sinks = (snap && snap.sinks || []).filter(d => d.controllable);
  if (sinks.length < 2) return null;
  const currentSink = sinks.find(d => d.index === stream.sinkIndex);
  return selectControls({
    key: 'move:' + stream.index,
    label: 'Play on',
    current: currentSink ? currentSink.name : null,
    applyText: 'Move stream',
    options: sinks.map(d => ({ value: d.name, text: d.description })),
    onApply: sinkName => requestPlan(
      { type: 'move-stream', kind: 'sink-input', index: stream.index, sinkName }),
  });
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
  const dn = el('div', 'name', device.description); dn.dir = 'auto'; title.append(dn);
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
    (device.latency ? ` · Latency: ${device.latency}` : '') +
    (device.driver ? ` · Driver: ${device.driver}` : '') +
    (device.isMonitor ? ' · Monitor source' : ''));
  card.append(meta);
  if (!device.controllable) {
    card.append(el('p', 'muted small',
      'This device name is not safe to control, so AudioForge shows it read-only.'));
    return card;
  }
  card.append(volumeControls(device, device.description));
  const balance = balanceControls(device, device.description);
  if (balance) card.append(balance);
  const port = portControls(device);
  if (port) card.append(port);
  if (device.portsTruncated) {
    card.append(el('p', 'muted small', 'Port list truncated; not every port is shown.'));
  }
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
  const sn = el('div', 'name', stream.appName); sn.dir = 'auto'; title.append(sn);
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
  const balance = balanceControls(stream, stream.appName);
  if (balance) card.append(balance);
  const move = moveControls(stream);
  if (move) card.append(move);
  const actions = el('div', 'row-gap wrap');
  actions.append(muteButton(stream, stream.appName));
  card.append(actions);
  return card;
}
function cardCard(card) {
  const box = el('div', 'device-card');
  const head = el('div', 'head');
  const title = el('div', 'grow');
  const cn = el('div', 'name', card.description); cn.dir = 'auto'; title.append(cn);
  title.append(el('div', 'muted small addr', card.name || 'unnamed'));
  head.append(title);
  box.append(head);
  box.append(el('p', 'muted small',
    `Active profile: ${card.activeProfile || 'not reported'} · Driver: ${card.driver || 'not reported'}`));
  if (card.controllable && card.profiles.length) {
    box.append(selectControls({
      key: 'profile:' + card.name,
      label: 'Profile',
      current: card.activeProfile,
      applyText: 'Apply profile',
      options: card.profiles.map(pr => ({
        value: pr.name,
        text: pr.description +
          (pr.available === false ? ' — unavailable' : pr.available === null ? ' — availability unknown' : ''),
        disabled: pr.available === false,
      })),
      onApply: profile => requestPlan(
        { type: 'set-card-profile', kind: 'card', name: card.name, profile }),
    }));
  } else if (!card.controllable) {
    box.append(el('p', 'muted small',
      'This card name is not safe to control, so its profile is read-only.'));
  }
  if (card.profiles.length) {
    box.append(el('h3', 'subhead', 'Profiles'));
    const list = el('ul', 'plain-list');
    for (const p of card.profiles) {
      list.append(el('li', '', `${p.description} (${p.name}) — ${p.sinks} sink(s), ${p.sources} source(s)` +
        `${p.available === false ? ', unavailable' : p.available === null ? ', availability unknown' : ''}` +
        `${p.name === card.activeProfile ? ' — active' : ''}`));
    }
    if (card.profilesTruncated) list.append(el('li', 'muted', 'Profile list truncated.'));
    box.append(list);
  }
  if (card.ports.length) {
    box.append(el('h3', 'subhead', 'Ports'));
    const list = el('ul', 'plain-list');
    for (const p of card.ports) {
      list.append(el('li', '', `${p.description} (${p.name}, ${p.type})` +
        `${p.available === false ? ' — unavailable' : p.available === null ? ' — availability unknown' : ''}`));
    }
    if (card.portsTruncated) list.append(el('li', 'muted', 'Port list truncated.'));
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

  // Search filters (RTL-safe substring match on names and details).
  const deviceQuery = ($('#deviceSearch') || {}).value || '';
  const streamQuery = ($('#streamSearch') || {}).value || '';
  const deviceHay = d => [d.description, d.name, d.state, d.activePort,
    ...(d.ports || []).map(po => po.description + ' ' + po.name)].join(' ');
  const shownSinks = sinks.filter(d => matchesQuery(deviceHay(d), deviceQuery));
  const shownSources = visibleSources.filter(d => matchesQuery(deviceHay(d), deviceQuery));
  const shownStreams = streams.filter(st => matchesQuery(
    [st.appName, st.mediaName, sinkLabel(st.sinkIndex)].join(' '), streamQuery));
  // Focus preservation: signature-guard the interactive lists. An
  // unchanged snapshot must not rebuild sliders/buttons under the user's
  // keyboard focus on every auto-refresh tick.
  const listSignature = JSON.stringify([sinks, visibleSources, streams, cards,
    settings.showMonitorSources, deviceQuery, streamQuery]);
  if (listSignature === render._listSignature) return;
  render._listSignature = listSignature;
  // Preserve unapplied edits (volume, balance, port, profile, move)
  // across a rebuild: rebuilding must never silently discard a change
  // the user has not applied yet.
  const preservedDirty = new Map();
  document.querySelectorAll('.preserve-wrap').forEach(wrap => {
    const applyBtn = wrap.querySelector('button');
    if (!applyBtn || applyBtn.disabled || !wrap.dataset.preserveKey) return;
    const values = [...wrap.querySelectorAll('input[type=number], select')]
      .map(field => field.value);
    if (values.length) preservedDirty.set(wrap.dataset.preserveKey, values);
  });
  dirtySliders = 0;
  const sinkList = $('#sinkList');
  sinkList.replaceChildren(...(shownSinks.length ? shownSinks.map(deviceCard)
    : [el('p', 'muted', deviceQuery ? 'No output devices match your search.' : 'No output devices found.')]));
  $('#sinkCount').textContent = deviceQuery
    ? `${shownSinks.length} of ${sinks.length} sink(s)` : `${sinks.length} sink(s)`;
  const sourceList = $('#sourceList');
  sourceList.replaceChildren(...(shownSources.length ? shownSources.map(deviceCard)
    : [el('p', 'muted', deviceQuery ? 'No input devices match your search.' : 'No input devices found.')]));
  $('#sourceCount').textContent = (deviceQuery
    ? `${shownSources.length} of ${visibleSources.length} source(s)`
    : `${visibleSources.length} source(s)`) +
    (sources.length !== visibleSources.length ? ` (${sources.length - visibleSources.length} monitor hidden)` : '');
  const streamList = $('#streamList');
  streamList.replaceChildren(...(shownStreams.length ? shownStreams.map(streamCard)
    : [el('p', 'muted', streamQuery ? 'No application streams match your search.'
      : 'No application streams. Start playing audio in an application, then refresh.')]));
  $('#streamCount').textContent = streamQuery
    ? `${shownStreams.length} of ${streams.length} stream(s)` : `${streams.length} stream(s)`;
  const cardList = $('#cardList');
  cardList.replaceChildren(...(cards.length ? cards.map(cardCard) : [el('p', 'muted', 'No sound cards found.')]));
  $('#cardCount').textContent = `${cards.length} card(s)`;
  if (preservedDirty.size) {
    document.querySelectorAll('.preserve-wrap').forEach(wrap => {
      const saved = preservedDirty.get(wrap.dataset.preserveKey);
      if (!saved) return;
      const fields = [...wrap.querySelectorAll('input[type=number], select')];
      fields.forEach((field, i) => {
        if (saved[i] == null) return;
        field.value = saved[i];
        field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input'));
      });
    });
  }
}

/* ---------- Presets ---------- */
function renderPresets() {
  const list = $('#presetList');
  if (!list) return;
  $('#presetCount').textContent = `${presets.length} preset(s), stored only on this device`;
  if (!presets.length) {
    list.replaceChildren(el('p', 'muted',
      'No presets yet. Set up your audio the way you like it, name it above, and save the current state.'));
    return;
  }
  list.replaceChildren(...presets.map(preset => {
    const card = el('div', 'device-card');
    const head = el('div', 'head');
    const title = el('div', 'grow');
    const name = el('div', 'name', preset.name);
    name.dir = 'auto';
    title.append(name);
    title.append(el('div', 'muted small',
      `${preset.devices.length} device(s)` +
      (preset.defaultSink ? ` · default output ${preset.defaultSink}` : '') +
      (preset.defaultSource ? ` · default input ${preset.defaultSource}` : '') +
      (preset.createdAt ? ` · saved ${new Date(preset.createdAt).toLocaleString('en-US')}` : '')));
    head.append(title);
    card.append(head);
    const actions = el('div', 'row-gap wrap');
    const apply = el('button', 'btn primary small', 'Apply preset');
    apply.setAttribute('aria-label', `Apply preset ${preset.name}`);
    apply.addEventListener('click', () => requestPresetPlan(preset.name));
    const del = el('button', 'btn danger small', 'Delete');
    del.setAttribute('aria-label', `Delete preset ${preset.name}`);
    let armed = false, armTimer = null;
    del.addEventListener('click', async () => {
      if (!armed) {
        armed = true;
        del.textContent = 'Confirm delete';
        armTimer = setTimeout(() => { armed = false; del.textContent = 'Delete'; }, 5000);
        return;
      }
      clearTimeout(armTimer);
      del.disabled = true;
      try {
        const r = await api.presetDelete(preset.name);
        if (r.ok) { presets = r.presets; renderPresets(); toast(`Preset "${preset.name}" deleted.`); }
        else { toast(r.error || 'Could not delete the preset.'); del.disabled = false; }
      } catch (e) { toast(`Could not delete the preset: ${e.message || e}`); del.disabled = false; }
    });
    actions.append(apply, del);
    card.append(actions);
    return card;
  }));
}

let refreshSeq = 0;
async function refresh() {
  // Only the latest refresh may render: a slower earlier snapshot must
  // not overwrite newer state (or a just-confirmed change).
  const seq = ++refreshSeq;
  let next;
  try { next = await api.snapshot(); }
  catch (e) {
    next = { at: Date.now(), available: false, error: `Could not read audio state: ${e.message || e}`,
      server: null, sinks: [], sources: [], cards: [], sinkInputs: [] };
  }
  if (seq !== refreshSeq) return;
  snap = next;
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
    if (toneCtx.state === 'suspended') await toneCtx.resume();
    if (toneCtx.state !== 'running') {
      $('#toneMsg').textContent = 'The audio output is suspended, so no tone was played.';
      stopTone();
      return;
    }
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
let micGeneration = 0;
function stopMic() {
  micGeneration++; // invalidate any getUserMedia still in flight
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
  const generation = micGeneration;
  micPeak = 0;
  $('#micPeak').textContent = '';
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    $('#micMsg').textContent = 'Microphone capture is not available in this environment.';
    return;
  }
  let stream;
  try {
    // Audio only, and only here: after the explicit button click.
    stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  } catch (e) {
    $('#micMsg').textContent =
      `Microphone permission was not granted (${e.name || 'error'}). Nothing was recorded.`;
    return;
  }
  if (generation !== micGeneration) {
    // Stop was pressed or the view changed while permission was pending:
    // release the microphone immediately instead of starting to listen.
    stream.getTracks().forEach(t => t.stop());
    return;
  }
  micStream = stream;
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
  try { presets = await api.presetsGet(); } catch { presets = []; }
  renderPresets();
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
  // Focus trap: Tab must not escape the modal into the page behind it.
  if (e.key === 'Tab' && !$('#modalWrap').hidden) {
    const focusable = [...$('#modalWrap').querySelectorAll('button:not(:disabled)')];
    if (!focusable.length) return;
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    else if (!focusable.includes(document.activeElement)) { e.preventDefault(); first.focus(); }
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
let exporting = false;
async function doExport(kind) {
  if (exporting) return;
  exporting = true;
  try {
    const r = await api.exportReport(kind);
    if (r.ok) toast(`Report saved to ${r.filePath}`);
    else if (!r.canceled) toast(r.error || 'Export failed.');
  } catch (e) { toast(`Export failed: ${e.message || e}`); }
  finally { exporting = false; }
}
$('#exportText').addEventListener('click', () => doExport('text'));
$('#exportJson').addEventListener('click', () => doExport('json'));
let savingSettings = false;
$('#saveSettings').addEventListener('click', async () => {
  if (savingSettings) return;
  const toneText = $('#optToneVolume').value.trim();
  if (!/^\d{1,2}$/.test(toneText) || Number(toneText) < 1 || Number(toneText) > 15) {
    $('#settingsMsg').textContent =
      'Speaker test volume must be a whole number between 1 and 15 percent. Nothing was saved.';
    return;
  }
  savingSettings = true;
  $('#saveSettings').disabled = true;
  try {
    settings = await api.settingsSet({
      reducedMotion: $('#optMotion').checked,
      showMonitorSources: $('#optMonitors').checked,
      autoRefresh: $('#optAutoRefresh').checked,
      toneVolumePercent: Number(toneText),
    });
    applySettingsToUi();
    scheduleRefresh();
    render();
    $('#settingsMsg').textContent = 'Settings saved.';
  } catch (e) { $('#settingsMsg').textContent = `Could not save: ${e.message || e}`; }
  finally { savingSettings = false; $('#saveSettings').disabled = false; }
});
$('#githubBtn').addEventListener('click', async () => {
  try {
    const r = await api.openLink('https://github.com/ARJ-CODEX');
    if (r && !r.ok) toast(r.error || 'Could not open the link.');
  } catch (e) { toast(`Could not open the link: ${e.message || e}`); }
});
$('#deviceSearch').addEventListener('input', render);
$('#streamSearch').addEventListener('input', render);
let presetBusy = false;
$('#presetSave').addEventListener('click', async () => {
  if (presetBusy) return;
  const name = $('#presetName').value.trim();
  if (!name) { $('#presetMsg').textContent = 'Give the preset a name first.'; return; }
  presetBusy = true;
  $('#presetSave').disabled = true;
  try {
    const r = await api.presetSave(name);
    if (r.ok) {
      presets = r.presets;
      $('#presetName').value = '';
      renderPresets();
      $('#presetMsg').textContent = r.replaced
        ? `Preset "${name}" updated with the current state.`
        : `Preset "${name}" saved from the current state.`;
    } else $('#presetMsg').textContent = r.error || 'Could not save the preset.';
  } catch (e) { $('#presetMsg').textContent = `Could not save the preset: ${e.message || e}`; }
  finally { presetBusy = false; $('#presetSave').disabled = false; }
});
$('#presetsExport').addEventListener('click', async () => {
  if (presetBusy) return;
  presetBusy = true;
  try {
    const r = await api.presetsExport();
    if (r.ok) toast(`Exported ${r.count} preset(s) to ${r.filePath}`);
    else if (!r.canceled) toast(r.error || 'Export failed.');
  } catch (e) { toast(`Export failed: ${e.message || e}`); }
  finally { presetBusy = false; }
});
$('#presetsImport').addEventListener('click', async () => {
  if (presetBusy) return;
  presetBusy = true;
  try {
    const r = await api.presetsImport();
    if (r.ok) {
      presets = r.presets;
      renderPresets();
      $('#presetMsg').textContent =
        `Imported: ${r.added} added, ${r.replaced} replaced` +
        (r.skippedCap ? `, ${r.skippedCap} skipped at the preset limit` : '') + '.';
    } else if (!r.canceled) $('#presetMsg').textContent = r.error || 'Import failed.';
  } catch (e) { $('#presetMsg').textContent = `Import failed: ${e.message || e}`; }
  finally { presetBusy = false; }
});
window.addEventListener('beforeunload', () => { stopTone(); stopMic(); clearInterval(refreshTimer); });
init();

/* Back/close law (2026-12-17): report unsaved/running state to the
   main process, which asks Stay/Exit before the window closes. */
window.__arjCloseState = () => {
  const details = [];
  if (dirtySliders > 0)
    details.push(dirtySliders + ' unapplied audio change(s) (volume, balance, port, profile, or stream move) will be lost.');
  if (pendingPlan || !$('#modalWrap').hidden)
    details.push('A previewed audio change has not been applied; exiting discards that preview and changes nothing.');
  const running = !!micStream || !!toneCtx;
  if (micStream) details.push('The microphone level test is running and will be stopped. Nothing was recorded.');
  if (toneCtx) details.push('The speaker test tone is playing and will be stopped.');
  if ($('#presetName').value.trim())
    details.push('A preset name has been typed but the preset has not been saved.');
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
    (dirtySliders > 0 ? dirtySliders + ' unapplied audio change(s)' : 'the open preview') + '.';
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
