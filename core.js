'use strict';
/* AudioForge core — A.R.J. Pure parsers, validators, and calculations.
   No I/O, no shell, no network access in this module. All pactl output is
   treated as untrusted text: fields are cleaned, capped, and validated
   before they can ever become a command argument. */

const MAX_DEVICES = 128;
const MAX_STREAMS = 256;
const MAX_CARDS = 64;

function clamp(v, lo, hi) { v = Number(v); if (!Number.isFinite(v)) return lo; return Math.min(hi, Math.max(lo, v)); }
function cleanText(v, cap = 300) {
  const s = String(v == null ? '' : v).replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, cap);
  // Never leave a lone high surrogate when the cap splits a pair.
  return /[\uD800-\uDBFF]$/.test(s) ? s.slice(0, -1) : s;
}
/* Device names pactl accepts look like
   alsa_output.pci-0000_00_1f.3.analog-stereo or bluez_output.AA_BB.1.
   Anything outside this conservative charset (spaces, quotes, shell
   metacharacters, slashes, a leading dash that could read as an option)
   is display-only and can never be controlled. */
const DEVICE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._\-:]{0,254}$/;
function isDeviceName(s) {
  return typeof s === 'string' && DEVICE_NAME_RE.test(s) && !s.includes('..');
}
function isStreamId(v) {
  const n = typeof v === 'string' && /^\d{1,10}$/.test(v) ? Number(v) : v;
  return Number.isInteger(n) && n >= 0 && n <= 4294967295;
}

/* ---------- Sample specification / volume parsing ---------- */
/* "s16le 2ch 48000Hz" -> {format, channels, sampleRateHz} */
function parseSampleSpec(s) {
  const m = cleanText(s, 80).match(/^([A-Za-z0-9]+)\s+(\d{1,2})ch\s+(\d{4,7})Hz$/);
  if (!m) return { format: cleanText(s, 40) || null, channels: null, sampleRateHz: null, raw: cleanText(s, 80) || null };
  return { format: m[1], channels: Number(m[2]), sampleRateHz: Number(m[3]), raw: cleanText(s, 80) };
}
function formatSampleRate(hz) {
  const v = Number(hz);
  if (!Number.isFinite(v) || v <= 0) return 'not reported';
  return v % 1000 === 0 ? `${v / 1000} kHz` : `${(v / 1000).toFixed(1)} kHz`;
}
/* "front-left: 32768 /  50% / -18.06 dB,   front-right: ..." -> channels.
   Percentages may exceed 100 in pactl output (over-amplification set by
   other tools); AudioForge reports them honestly but never sets >100. */
function parseVolumeLine(s) {
  const channels = [];
  const re = /([A-Za-z0-9\-]+):\s*(\d+)\s*\/\s*(\d{1,4})%\s*\/\s*(-?\d+(?:\.\d+)?|-inf)\s*dB/g;
  let m;
  while ((m = re.exec(String(s || ''))) !== null && channels.length < 16) {
    channels.push({ channel: m[1], raw: Number(m[2]), percent: Number(m[3]),
      db: m[4] === '-inf' ? null : Number(m[4]) });
  }
  if (!channels.length) {
    // Mono form: "mono: 65536 / 100% / 0.00 dB" is covered above; a bare
    // percent is tolerated for robustness.
    const bare = String(s || '').match(/(\d{1,4})%/);
    if (bare) channels.push({ channel: 'mono', raw: null, percent: Number(bare[1]), db: null });
  }
  const percent = channels.length
    ? Math.round(channels.reduce((a, c) => a + c.percent, 0) / channels.length) : null;
  return { channels, percent };
}

/* ---------- pactl info ---------- */
function parsePactlInfo(text) {
  const fields = {};
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^([A-Za-z][A-Za-z ]{0,40}):\s*(.*)$/);
    if (m) fields[m[1].trim()] = m[2].trim();
  }
  const spec = parseSampleSpec(fields['Default Sample Specification'] || '');
  return {
    serverName: cleanText(fields['Server Name'], 120) || null,
    serverVersion: cleanText(fields['Server Version'], 60) || null,
    serverString: cleanText(fields['Server String'], 160) || null,
    isLocal: /^yes$/i.test(fields['Is Local'] || ''),
    defaultSink: isDeviceName(fields['Default Sink']) ? fields['Default Sink'] : null,
    defaultSource: isDeviceName(fields['Default Source']) ? fields['Default Source'] : null,
    defaultSampleSpec: spec,
    defaultChannelMap: cleanText(fields['Default Channel Map'], 80) || null,
  };
}

/* ---------- pactl list <kind> block parsing ---------- */
/* Split long-format output into blocks headed by e.g. "Sink #52". */
function splitBlocks(text, headerRe) {
  const blocks = [];
  let current = null;
  for (const line of String(text || '').split('\n')) {
    const m = line.match(headerRe);
    if (m) { current = { index: Number(m[1]), lines: [] }; blocks.push(current); }
    else if (current) current.lines.push(line);
  }
  return blocks;
}
/* Parse "Key: value" lines and a Properties: section of key = "value".
   Nested sections (Ports:, Profiles:, Formats:) are collected raw by the
   callers that need them; here we capture top-level keys only. */
function parseBlockFields(lines) {
  const fields = {};
  const properties = {};
  let section = null;
  for (const line of lines) {
    const prop = line.match(/^\s+([A-Za-z0-9_.\-]+)\s*=\s*"(.*)"\s*$/);
    if (section === 'Properties' && prop) { properties[prop[1]] = cleanText(prop[2], 300); continue; }
    const top = line.match(/^\t?([A-Za-z][A-Za-z ]{0,40}):\s*(.*)$/);
    if (top && !/^\s{2,}/.test(line)) {
      const key = top[1].trim();
      section = key;
      if (!(key in fields)) fields[key] = top[2].trim();
    }
  }
  return { fields, properties };
}
/* Device Ports: section. Real pactl ends each line with ", available)",
   ", not available)" or ", available: yes|no|unknown)" depending on
   version; all three forms must parse, unknown stays null (honest). */
function parseDevicePorts(lines) {
  const ports = [];
  let truncated = false;
  let section = null;
  for (const line of lines) {
    const top = line.match(/^\t?([A-Za-z][A-Za-z ]{0,40}):\s*(.*)$/);
    if (top && !/^\s{2,}/.test(line)) { section = top[1].trim(); continue; }
    if (section !== 'Ports') continue;
    const m = line.match(/^\s+([A-Za-z0-9._\-:+]+):\s+(.+?)\s*\(type:\s*([^,]+),\s*priority:\s*(\d+),\s*availability group:\s*([^,]+),\s*(available(?::\s*(yes|no|unknown))?|not available)\)/i);
    if (!m) continue;
    if (ports.length >= 64) { truncated = true; continue; }
    ports.push({ name: cleanText(m[1], 120), description: cleanText(m[2], 200),
      type: cleanText(m[3], 40), priority: Number(m[4]),
      available: /^not available$/i.test(m[6]) ? false
        : m[7] == null ? true
        : /^unknown$/i.test(m[7]) ? null : /^yes$/i.test(m[7]) });
  }
  return { ports, truncated };
}
function parseDeviceBlock(block, kind, defaultName) {
  const { fields, properties } = parseBlockFields(block.lines);
  const { ports, truncated: portsTruncated } = parseDevicePorts(block.lines);
  const name = cleanText(fields.Name, 300);
  const volume = parseVolumeLine(fields.Volume || '');
  const spec = parseSampleSpec(fields['Sample Specification'] || '');
  const monitorOf = cleanText(fields['Monitor of Sink'], 300) || null;
  return {
    kind, index: block.index,
    name: name || null,
    controllable: isDeviceName(name),
    description: cleanText(fields.Description, 200) || properties['device.description'] || name || 'Unnamed device',
    state: cleanText(fields.State, 24).toUpperCase() || 'UNKNOWN',
    driver: cleanText(fields.Driver, 80) || null,
    mute: /^yes$/i.test(fields.Mute || ''),
    volumePercent: volume.percent,
    channels: volume.channels,
    sampleSpec: spec,
    channelMap: cleanText(fields['Channel Map'], 80) || null,
    activePort: cleanText(fields['Active Port'], 120) || null,
    ports, portsTruncated,
    monitorOf,
    isMonitor: kind === 'source' && (monitorOf != null || /\.monitor$/.test(name)),
    isDefault: !!defaultName && name === defaultName,
    card: fields.Card != null && /^\d+$/.test(fields.Card.trim()) ? Number(fields.Card) : null,
    latency: cleanText(fields.Latency, 80) || null,
    properties: {
      deviceDescription: properties['device.description'] || null,
      deviceClass: properties['device.class'] || null,
      deviceBus: properties['device.bus'] || null,
      deviceVendor: properties['device.vendor.name'] || null,
      deviceProduct: properties['device.product.name'] || null,
    },
  };
}
function parseSinks(text, defaultName) {
  return splitBlocks(text, /^Sink #(\d+)\s*$/).slice(0, MAX_DEVICES)
    .map(b => parseDeviceBlock(b, 'sink', defaultName));
}
function parseSources(text, defaultName) {
  return splitBlocks(text, /^Source #(\d+)\s*$/).slice(0, MAX_DEVICES)
    .map(b => parseDeviceBlock(b, 'source', defaultName));
}
function parseSinkInputs(text) {
  return splitBlocks(text, /^Sink Input #(\d+)\s*$/).slice(0, MAX_STREAMS).map(block => {
    const { fields, properties } = parseBlockFields(block.lines);
    const volume = parseVolumeLine(fields.Volume || '');
    const spec = parseSampleSpec(fields['Sample Specification'] || '');
    const sinkIndex = fields.Sink != null && /^\d+$/.test(fields.Sink.trim()) ? Number(fields.Sink) : null;
    return {
      kind: 'sink-input', index: block.index, controllable: isStreamId(block.index),
      appName: properties['application.name'] || cleanText(fields.Client, 120) || 'Unknown application',
      mediaName: properties['media.name'] || null,
      appId: properties['application.id'] || null,
      processId: properties['application.process.id'] && /^\d+$/.test(properties['application.process.id'])
        ? Number(properties['application.process.id']) : null,
      sinkIndex, mute: /^yes$/i.test(fields.Mute || ''),
      corked: /^yes$/i.test(fields.Corked || ''),
      volumePercent: volume.percent, channels: volume.channels,
      sampleSpec: spec, driver: cleanText(fields.Driver, 80) || null,
      resampleMethod: cleanText(fields['Resample method'], 60) || null,
    };
  });
}
function parseCards(text) {
  return splitBlocks(text, /^Card #(\d+)\s*$/).slice(0, MAX_CARDS).map(block => {
    const { fields, properties } = parseBlockFields(block.lines);
    const profiles = [];
    const ports = [];
    let profilesTruncated = false;
    let portsTruncated = false;
    let section = null;
    for (const line of block.lines) {
      const top = line.match(/^\t?([A-Za-z][A-Za-z ]{0,40}):\s*(.*)$/);
      if (top && !/^\s{2,}/.test(line)) { section = top[1].trim(); continue; }
      // pactl also reports "available: unknown"; those profiles/ports
      // exist and must not silently vanish (available: null = unknown).
      if (section === 'Profiles') {
        const m = line.match(/^\s+([A-Za-z0-9._\-:+]+):\s+(.+?)\s*\(sinks:\s*(\d+),\s*sources:\s*(\d+),\s*priority:\s*(\d+),\s*available:\s*(yes|no|unknown)\)/i);
        if (m) {
          if (profiles.length < 64) profiles.push({ name: cleanText(m[1], 120),
            description: cleanText(m[2], 200), sinks: Number(m[3]), sources: Number(m[4]),
            priority: Number(m[5]),
            available: /^unknown$/i.test(m[6]) ? null : /^yes$/i.test(m[6]) });
          else profilesTruncated = true;
        }
      } else if (section === 'Ports') {
        const m = line.match(/^\s+([A-Za-z0-9._\-:+]+):\s+(.+?)\s*\(type:\s*([^,]+),\s*priority:\s*(\d+),\s*availability group:\s*([^,]+),\s*available:\s*(yes|no|unknown)\)/i);
        if (m) {
          if (ports.length < 64) ports.push({ name: cleanText(m[1], 120),
            description: cleanText(m[2], 200), type: cleanText(m[3], 40),
            priority: Number(m[4]),
            available: /^unknown$/i.test(m[6]) ? null : /^yes$/i.test(m[6]) });
          else portsTruncated = true;
        }
      }
    }
    const name = cleanText(fields.Name, 300);
    return {
      index: block.index, name: name || null, controllable: isDeviceName(name),
      description: properties['device.description'] || properties['alsa.card_name'] || name || 'Unnamed card',
      driver: cleanText(fields.Driver, 80) || null,
      activeProfile: cleanText(fields['Active Profile'], 120) || null,
      profiles, ports, profilesTruncated, portsTruncated,
      properties: {
        deviceDescription: properties['device.description'] || null,
        deviceBus: properties['device.bus'] || null,
        deviceVendor: properties['device.vendor.name'] || null,
        deviceProduct: properties['device.product.name'] || null,
      },
    };
  });
}

/* ---------- Action validation (the plan contract) ---------- */
const ACTION_TYPES = ['set-volume', 'set-mute', 'set-default',
  'set-card-profile', 'set-port', 'move-stream', 'set-balance'];
const TARGET_KINDS = ['sink', 'source', 'sink-input', 'card'];
/* Profile/port identifiers from pactl, e.g.
   output:analog-stereo+input:analog-stereo or analog-output-speaker. */
const PROFILE_PORT_RE = /^[A-Za-z0-9][A-Za-z0-9._\-:+]{0,119}$/;
function isProfileOrPort(v) {
  return typeof v === 'string' && PROFILE_PORT_RE.test(v) && !v.includes('..');
}
function isPercent(v) {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100;
}
/* Strict percent text from a number field: "" and "abc" are invalid,
   never silently 0 (fake-zero). Returns an integer 0-100 or null. */
function parsePercentInput(v) {
  if (typeof v !== 'string' || !/^\d{1,3}$/.test(v.trim())) return null;
  const n = Number(v.trim());
  return n <= 100 ? n : null;
}
/* Validate a renderer-supplied action request. Returns a normalised action
   or {ok:false,error}. Volume is a whole percent 0-100: over-amplification
   above 100% is refused by design. */
function validateAction(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'Invalid action.' };
  }
  const type = input.type;
  const kind = input.kind;
  if (!ACTION_TYPES.includes(type)) return { ok: false, error: 'Unknown action type.' };
  if (!TARGET_KINDS.includes(kind)) return { ok: false, error: 'Unknown target kind.' };
  if (type === 'set-default' && !['sink', 'source'].includes(kind)) {
    return { ok: false, error: 'Only a sink or source can become the default device.' };
  }
  if (type === 'set-card-profile' && kind !== 'card') {
    return { ok: false, error: 'Only a sound card has a profile.' };
  }
  if (type === 'set-port' && !['sink', 'source'].includes(kind)) {
    return { ok: false, error: 'Only a sink or source has a selectable port.' };
  }
  if (type === 'move-stream' && kind !== 'sink-input') {
    return { ok: false, error: 'Only an application stream can be moved to another output.' };
  }
  if (['set-volume', 'set-mute', 'set-balance'].includes(type) && kind === 'card') {
    return { ok: false, error: 'A sound card has no volume or mute; use its devices.' };
  }
  let target;
  if (kind === 'sink-input') {
    if (!isStreamId(input.index)) return { ok: false, error: 'Invalid stream index.' };
    target = { kind, index: Number(input.index) };
  } else {
    if (!isDeviceName(input.name)) return { ok: false, error: 'Invalid device name.' };
    target = { kind, name: input.name };
  }
  if (type === 'set-volume') {
    if (!isPercent(input.volume)) {
      return { ok: false, error: 'Volume must be a whole number between 0 and 100 percent. AudioForge never over-amplifies.' };
    }
    return { ok: true, action: { type, ...target, volume: input.volume } };
  }
  if (type === 'set-balance') {
    if (!isPercent(input.left) || !isPercent(input.right)) {
      return { ok: false, error: 'Left and right volume must each be a whole number between 0 and 100 percent.' };
    }
    return { ok: true, action: { type, ...target, left: input.left, right: input.right } };
  }
  if (type === 'set-mute') {
    if (typeof input.mute !== 'boolean') return { ok: false, error: 'Mute must be true or false.' };
    return { ok: true, action: { type, ...target, mute: input.mute } };
  }
  if (type === 'set-card-profile') {
    if (!isProfileOrPort(input.profile)) return { ok: false, error: 'Invalid card profile.' };
    return { ok: true, action: { type, ...target, profile: input.profile } };
  }
  if (type === 'set-port') {
    if (!isProfileOrPort(input.port)) return { ok: false, error: 'Invalid device port.' };
    return { ok: true, action: { type, ...target, port: input.port } };
  }
  if (type === 'move-stream') {
    if (!isDeviceName(input.sinkName)) return { ok: false, error: 'Invalid destination output.' };
    return { ok: true, action: { type, ...target, sinkName: input.sinkName } };
  }
  return { ok: true, action: { type, ...target } };
}
/* The exact pactl argument array for a validated action. No shell, ever. */
function actionArgs(action) {
  const id = action.kind === 'sink-input' ? String(action.index) : action.name;
  if (action.type === 'set-volume') {
    const cmd = { sink: 'set-sink-volume', source: 'set-source-volume', 'sink-input': 'set-sink-input-volume' }[action.kind];
    return [cmd, id, `${action.volume}%`];
  }
  if (action.type === 'set-balance') {
    const cmd = { sink: 'set-sink-volume', source: 'set-source-volume', 'sink-input': 'set-sink-input-volume' }[action.kind];
    return [cmd, id, `${action.left}%`, `${action.right}%`];
  }
  if (action.type === 'set-mute') {
    const cmd = { sink: 'set-sink-mute', source: 'set-source-mute', 'sink-input': 'set-sink-input-mute' }[action.kind];
    return [cmd, id, action.mute ? '1' : '0'];
  }
  if (action.type === 'set-card-profile') return ['set-card-profile', action.name, action.profile];
  if (action.type === 'set-port') {
    return [action.kind === 'sink' ? 'set-sink-port' : 'set-source-port', action.name, action.port];
  }
  if (action.type === 'move-stream') return ['move-sink-input', String(action.index), action.sinkName];
  return [action.kind === 'sink' ? 'set-default-sink' : 'set-default-source', action.name];
}
function describeAction(action, label) {
  const who = cleanText(label, 160) || (action.kind === 'sink-input' ? `stream #${action.index}` : action.name);
  if (action.type === 'set-volume') return `Set volume of ${who} to ${action.volume}%`;
  if (action.type === 'set-balance') return `Set left/right volume of ${who} to ${action.left}% / ${action.right}%`;
  if (action.type === 'set-mute') return `${action.mute ? 'Mute' : 'Unmute'} ${who}`;
  if (action.type === 'set-card-profile') return `Set profile of ${who} to ${action.profile}`;
  if (action.type === 'set-port') return `Set port of ${who} to ${action.port}`;
  if (action.type === 'move-stream') return `Move ${who} to output ${action.sinkName}`;
  return `Make ${who} the default ${action.kind === 'sink' ? 'output (sink)' : 'input (source)'}`;
}
/* Left/right percents of a stereo target, or null when not reported as
   exactly two channels (never invent a balance). */
function balanceFromChannels(channels) {
  if (!Array.isArray(channels) || channels.length !== 2) return null;
  const [l, r] = channels;
  if (!l || !r || !Number.isFinite(l.percent) || !Number.isFinite(r.percent)) return null;
  return { left: l.percent, right: r.percent };
}
/* Case-insensitive substring search that keeps RTL text intact: no
   bidi stripping, no transliteration, empty query matches everything. */
function matchesQuery(haystack, query) {
  const q = cleanText(query, 120).toLowerCase();
  if (!q) return true;
  return String(haystack == null ? '' : haystack).toLowerCase().includes(q);
}

/* ---------- Settings ---------- */
function validateSettings(input) {
  const s = input && typeof input === 'object' ? input : {};
  return {
    reducedMotion: s.reducedMotion === true,
    showMonitorSources: s.showMonitorSources === true,
    autoRefresh: s.autoRefresh !== false,
    toneVolumePercent: Math.round(clamp(s.toneVolumePercent == null ? 10 : s.toneVolumePercent, 1, 15)),
  };
}

/* ---------- Test-tone and microphone level math ---------- */
const TONE_FREQUENCIES = [220, 440, 880, 1000, 4000];
const TONE_MAX_GAIN = 0.15; // hard cap: test tones can never exceed 15% gain
function validateTone(input) {
  const frequency = Number(input && input.frequency);
  if (!TONE_FREQUENCIES.includes(frequency)) {
    return { ok: false, error: `Tone frequency must be one of: ${TONE_FREQUENCIES.join(', ')} Hz.` };
  }
  const channel = ['both', 'left', 'right'].includes(input && input.channel) ? input.channel : 'both';
  const gain = clamp((input && input.volumePercent) / 100, 0, TONE_MAX_GAIN);
  return { ok: true, frequency, channel, gain, durationMs: 3000 };
}
/* RMS of time-domain samples in [-1,1] -> level percent + dBFS estimate. */
function levelFromSamples(samples) {
  if (!samples || !samples.length) return { percent: 0, dbfs: -Infinity, peak: 0 };
  let sum = 0, peak = 0;
  for (const v of samples) { const x = clamp(v, -1, 1); sum += x * x; peak = Math.max(peak, Math.abs(x)); }
  const rms = Math.sqrt(sum / samples.length);
  const dbfs = rms > 0 ? 20 * Math.log10(rms) : -Infinity;
  // Map -60 dBFS..0 dBFS onto 0..100 for the meter.
  const percent = Math.round(clamp((dbfs + 60) / 60, 0, 1) * 100);
  return { percent, dbfs: Number.isFinite(dbfs) ? Math.round(dbfs * 10) / 10 : null, peak: Math.round(peak * 1000) / 1000 };
}

/* ---------- Presets (scenes) ----------
   A preset remembers default devices plus per-device volume/mute, saved
   locally. Applying one is a previewed multi-step plan in the engine;
   nothing here touches the system. Caps keep a hostile import bounded. */
const MAX_PRESETS = 50;
const MAX_PRESET_DEVICES = 64;
function validatePreset(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const name = cleanText(input.name, 60);
  if (!name) return null;
  const defaultSink = input.defaultSink == null ? null
    : isDeviceName(input.defaultSink) ? input.defaultSink : undefined;
  const defaultSource = input.defaultSource == null ? null
    : isDeviceName(input.defaultSource) ? input.defaultSource : undefined;
  if (defaultSink === undefined || defaultSource === undefined) return null;
  if (!Array.isArray(input.devices) || input.devices.length > MAX_PRESET_DEVICES) return null;
  const seen = new Set();
  const devices = [];
  for (const d of input.devices) {
    if (!d || typeof d !== 'object' || !['sink', 'source'].includes(d.kind) ||
        !isDeviceName(d.name) || typeof d.mute !== 'boolean' ||
        !(d.volumePercent === null || isPercent(d.volumePercent))) return null;
    const key = d.kind + ':' + d.name;
    if (seen.has(key)) return null;
    seen.add(key);
    devices.push({ kind: d.kind, name: d.name, volumePercent: d.volumePercent, mute: d.mute });
  }
  const createdAt = typeof input.createdAt === 'string' &&
    !Number.isNaN(Date.parse(input.createdAt)) ? new Date(input.createdAt).toISOString() : null;
  return { name, createdAt, defaultSink, defaultSource, devices };
}
function validatePresetList(input) {
  if (!Array.isArray(input) || input.length > MAX_PRESETS) return null;
  const seen = new Set();
  const out = [];
  for (const item of input) {
    const preset = validatePreset(item);
    if (!preset) return null;
    const key = preset.name.toLowerCase();
    if (seen.has(key)) return null;
    seen.add(key);
    out.push(preset);
  }
  return out;
}
function presetFromSnapshot(name, snapshot, at = Date.now()) {
  const controllable = [...(snapshot.sinks || []), ...(snapshot.sources || [])]
    .filter(d => d.controllable);
  // Never silently truncate a scene: too many devices is an honest refusal.
  if (controllable.length > MAX_PRESET_DEVICES) return null;
  const devices = [];
  for (const d of controllable) {
    devices.push({ kind: d.kind, name: d.name,
      // Over-amplified values are stored capped at what AudioForge may
      // set (100), never above; unreported volume stays null.
      volumePercent: d.volumePercent == null ? null : Math.min(100, Math.max(0, d.volumePercent)),
      mute: !!d.mute });
  }
  return validatePreset({ name,
    createdAt: new Date(at).toISOString(),
    defaultSink: snapshot.server ? snapshot.server.defaultSink : null,
    defaultSource: snapshot.server ? snapshot.server.defaultSource : null,
    devices });
}
/* Merge imported presets into existing ones: same name (any case) is
   replaced by the import, the 50-preset cap is honoured, and counts are
   reported honestly. Returns null when the import itself is invalid. */
function mergePresets(existing, imported) {
  const base = validatePresetList(existing);
  const incoming = validatePresetList(imported);
  if (!base || !incoming) return null;
  const byName = new Map(base.map(p => [p.name.toLowerCase(), p]));
  let added = 0, replaced = 0, skippedCap = 0;
  for (const preset of incoming) {
    const key = preset.name.toLowerCase();
    if (byName.has(key)) { byName.set(key, preset); replaced++; }
    else if (byName.size >= MAX_PRESETS) skippedCap++;
    else { byName.set(key, preset); added++; }
  }
  return { presets: [...byName.values()], added, replaced, skippedCap };
}

/* ---------- Report ---------- */
function buildReport(snapshot) {
  return {
    app: 'AudioForge', version: '1.0.3', generatedAt: new Date(snapshot.at || Date.now()).toISOString(),
    available: !!snapshot.available,
    error: snapshot.error || null,
    // Truncation/warning honesty must survive into the export: a capped
    // list must never read as a complete inventory.
    warnings: snapshot.warnings || [],
    truncated: snapshot.truncated || null,
    totals: snapshot.totals || null,
    server: snapshot.server || null,
    sinks: snapshot.sinks || [], sources: snapshot.sources || [],
    cards: snapshot.cards || [], sinkInputs: snapshot.sinkInputs || [],
  };
}
function deviceLine(d) {
  return `- ${d.description} [${d.name}] state=${d.state} volume=${d.volumePercent == null ? 'n/a' : d.volumePercent + '%'} ` +
    `muted=${d.mute ? 'yes' : 'no'} sample=${d.sampleSpec && d.sampleSpec.raw || 'n/a'}${d.activePort ? ' port=' + d.activePort : ''}${d.isDefault ? ' DEFAULT' : ''}`;
}
function buildReportText(report) {
  const lines = [`AudioForge audio report`, `Generated: ${report.generatedAt}`, ''];
  if (!report.available) {
    lines.push(`Audio server unavailable: ${report.error || 'pactl not found.'}`);
    return lines.join('\n') + '\n';
  }
  const s = report.server || {};
  for (const w of report.warnings || []) lines.push(`Warning: ${w}`);
  if (report.warnings && report.warnings.length) lines.push('');
  lines.push(`Server: ${s.serverName || 'unknown'} ${s.serverVersion || ''}`.trim());
  lines.push(`Default sink: ${s.defaultSink || 'none'}`);
  lines.push(`Default source: ${s.defaultSource || 'none'}`);
  lines.push(`Default sample specification: ${s.defaultSampleSpec && s.defaultSampleSpec.raw || 'n/a'}`, '');
  lines.push(`Output devices (sinks): ${report.sinks.length}`);
  report.sinks.forEach(d => lines.push(deviceLine(d)));
  lines.push('', `Input devices (sources): ${report.sources.length}`);
  report.sources.forEach(d => lines.push(deviceLine(d)));
  lines.push('', `Cards: ${report.cards.length}`);
  report.cards.forEach(c => lines.push(`- ${c.description} [${c.name}] active profile=${c.activeProfile || 'n/a'} profiles=${c.profiles.length}${c.profilesTruncated ? ' (truncated)' : ''} ports=${c.ports.length}${c.portsTruncated ? ' (truncated)' : ''}`));
  lines.push('', `Application streams (sink inputs): ${report.sinkInputs.length}`);
  report.sinkInputs.forEach(st => lines.push(
    `- ${st.appName}${st.mediaName ? ' — ' + st.mediaName : ''} [#${st.index}] volume=${st.volumePercent == null ? 'n/a' : st.volumePercent + '%'} muted=${st.mute ? 'yes' : 'no'}`));
  return lines.join('\n') + '\n';
}

function blockCounts(texts) {
  const count = (text, re) => splitBlocks(text || '', re).length;
  return {
    sinks: count(texts.sinks, /^Sink #(\d+)\s*$/),
    sources: count(texts.sources, /^Source #(\d+)\s*$/),
    sinkInputs: count(texts.sinkInputs, /^Sink Input #(\d+)\s*$/),
    cards: count(texts.cards, /^Card #(\d+)\s*$/),
  };
}
module.exports = {
  MAX_DEVICES, MAX_STREAMS, MAX_CARDS, blockCounts, clamp, cleanText, isDeviceName, isStreamId,
  parseSampleSpec, formatSampleRate, parseVolumeLine, parsePactlInfo,
  parseSinks, parseSources, parseSinkInputs, parseCards,
  validateAction, actionArgs, describeAction, validateSettings,
  isProfileOrPort, parsePercentInput, balanceFromChannels, matchesQuery,
  MAX_PRESETS, validatePreset, validatePresetList, presetFromSnapshot, mergePresets,
  TONE_FREQUENCIES, TONE_MAX_GAIN, validateTone, levelFromSamples,
  buildReport, buildReportText,
};
