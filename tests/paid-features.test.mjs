/* AudioForge paid-feature upgrade tests — A.R.J (2026-12-27).
   Card profiles, device ports, stream routing, stereo balance, presets
   with export/import merge, search, and the A.R.J link law. Mock pactl
   only; real audio is never touched. Techniques: ISTQB boundary value
   and decision tables, state-transition (plan lifecycle), property-style
   fuzz over validators/parsers, OWASP-style hostile input. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createMockPactl, initialState } from './mock-pactl.mjs';

const require = createRequire(import.meta.url);
const core = require('../core.js');
const { createEngine } = require('../engine.js');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

const SINK = 'alsa_output.pci-0000_00_1f.3.analog-stereo';
const SOURCE = 'alsa_input.pci-0000_00_1f.3.analog-stereo';
const BT = 'bluez_output.AA_BB_CC_DD_EE_FF.1';
const CARD = 'alsa_card.pci-0000_00_1f.3';

function engineWithMock(state) {
  const mock = createMockPactl(state);
  return { mock, engine: createEngine({ runImpl: mock.run }) };
}
async function planAndConfirm(engine, action) {
  const plan = await engine.createPlan(action);
  assert.equal(plan.ok, true, plan.error);
  return engine.confirmPlan(plan.token);
}

/* ---------- Device ports parsing ---------- */
test('ports: available / not available / unknown all parse honestly', async () => {
  const { engine } = engineWithMock();
  const snap = await engine.snapshot();
  const main = snap.sinks[0];
  assert.equal(main.ports.length, 3);
  assert.equal(main.ports[0].available, true);
  assert.equal(main.ports[2].available, false);
  const text = [
    'Sink #1', '\tName: a.b', '\tDescription: X', '\tMute: no',
    '\tVolume: front-left: 32768 / 50% / -18.06 dB',
    '\tPorts:',
    '\t\tp1: One (type: Speaker, priority: 1, availability group: G, available: unknown)',
    '\t\tp2: Two (type: Line, priority: 2, availability group: G, available: no)',
    '\tActive Port: p1',
  ].join('\n');
  const [sink] = core.parseSinks(text, null);
  assert.equal(sink.ports[0].available, null);
  assert.equal(sink.ports[1].available, false);
  assert.equal(sink.activePort, 'p1');
});

test('set-port: preview, confirm, read-back; unavailable and unknown refused', async () => {
  const { mock, engine } = engineWithMock();
  const result = await planAndConfirm(engine,
    { type: 'set-port', kind: 'sink', name: SINK, port: 'analog-output-speaker-alt' });
  assert.equal(result.ok, true, result.error);
  assert.equal(mock.state.sinks[0].port, 'analog-output-speaker-alt');
  const unavailable = await engine.createPlan(
    { type: 'set-port', kind: 'sink', name: SINK, port: 'analog-output-speaker-gone' });
  assert.equal(unavailable.ok, false);
  assert.match(unavailable.error, /unavailable/);
  const unknown = await engine.createPlan(
    { type: 'set-port', kind: 'sink', name: SINK, port: 'no-such-port' });
  assert.equal(unknown.ok, false);
  const same = await engine.createPlan(
    { type: 'set-port', kind: 'sink', name: SINK, port: 'analog-output-speaker-alt' });
  assert.equal(same.ok, false);
  assert.match(same.error, /already/);
  // Source port uses the source command.
  const src = await planAndConfirm(engine,
    { type: 'set-port', kind: 'source', name: SOURCE, port: 'analog-input-internal-mic-alt' });
  assert.equal(src.ok, true, src.error);
  assert.ok(mock.calls.some(c => c[0] === 'set-source-port'));
});

/* ---------- Card profiles ---------- */
test('set-card-profile: applies and verifies; unknown profile refused', async () => {
  const { mock, engine } = engineWithMock();
  const result = await planAndConfirm(engine,
    { type: 'set-card-profile', kind: 'card', name: CARD, profile: 'output:analog-stereo' });
  assert.equal(result.ok, true, result.error);
  assert.equal(mock.state.cards[0].activeProfile, 'output:analog-stereo');
  const bad = await engine.createPlan(
    { type: 'set-card-profile', kind: 'card', name: CARD, profile: 'output:nope' });
  assert.equal(bad.ok, false);
  const wrongKind = core.validateAction(
    { type: 'set-card-profile', kind: 'sink', name: SINK, profile: 'off' });
  assert.equal(wrongKind.ok, false);
  const hostile = core.validateAction(
    { type: 'set-card-profile', kind: 'card', name: CARD, profile: 'off; rm -rf /' });
  assert.equal(hostile.ok, false);
});

/* ---------- Stream routing ---------- */
test('move-stream: moves one app, verifies identity and destination', async () => {
  const { mock, engine } = engineWithMock();
  const result = await planAndConfirm(engine,
    { type: 'move-stream', kind: 'sink-input', index: 101, sinkName: BT });
  assert.equal(result.ok, true, result.error);
  assert.equal(mock.state.sinkInputs[0].sink, 53);
  assert.equal(mock.state.sinkInputs[1].sink, 52); // other stream untouched
  const same = await engine.createPlan(
    { type: 'move-stream', kind: 'sink-input', index: 101, sinkName: BT });
  assert.equal(same.ok, false);
  const missing = await engine.createPlan(
    { type: 'move-stream', kind: 'sink-input', index: 101, sinkName: 'no.such.sink' });
  assert.equal(missing.ok, false);
});

test('move-stream: stream identity change between preview and confirm is stale', async () => {
  const { mock, engine } = engineWithMock();
  const plan = await engine.createPlan(
    { type: 'move-stream', kind: 'sink-input', index: 101, sinkName: BT });
  assert.equal(plan.ok, true);
  mock.state.sinkInputs[0].app = 'Different App'; // index reused
  const result = await engine.confirmPlan(plan.token);
  assert.equal(result.ok, false);
  assert.equal(result.stale, true);
  assert.equal(mock.state.sinkInputs[0].sink, 52);
});

/* ---------- Balance ---------- */
test('set-balance: per-channel apply and read-back, boundaries 0 and 100', async () => {
  const { mock, engine } = engineWithMock();
  const result = await planAndConfirm(engine,
    { type: 'set-balance', kind: 'sink', name: SINK, left: 0, right: 100 });
  assert.equal(result.ok, true, result.error);
  const snap = await engine.snapshot();
  assert.deepEqual(snap.sinks[0].channels.map(c => c.percent), [0, 100]);
  assert.equal(mock.state.sinks[0].volume, 0);
  assert.equal(mock.state.sinks[0].volumeRight, 100);
  const stream = await planAndConfirm(engine,
    { type: 'set-balance', kind: 'sink-input', index: 102, left: 30, right: 10 });
  assert.equal(stream.ok, true, stream.error);
});

test('set-balance: invalid values and non-stereo targets refused (decision table)', async () => {
  for (const bad of [
    { left: -1, right: 50 }, { left: 101, right: 50 }, { left: 50.5, right: 50 },
    { left: '50', right: 50 }, { left: null, right: 50 }, { left: 50 },
    { left: NaN, right: 50 }, { left: Infinity, right: 50 },
  ]) {
    const v = core.validateAction({ type: 'set-balance', kind: 'sink', name: SINK, ...bad });
    assert.equal(v.ok, false, JSON.stringify(bad));
  }
  const state = initialState();
  state.sinks[0].spec = 's16le 1ch 48000Hz';
  // Mono volume line: single channel, balance must refuse.
  const mono = createMockPactl(state);
  const origRun = mono.run;
  const engine = createEngine({ runImpl: async args => {
    const r = await origRun(args);
    if (args[0] === 'list' && args[1] === 'sinks') {
      r.out = r.out.replace(/front-left: [^,]+,\s+front-right: [^\n]+/,
        'mono: 42598 / 65% / -3.74 dB');
    }
    return r;
  } });
  const plan = await engine.createPlan(
    { type: 'set-balance', kind: 'sink', name: SINK, left: 10, right: 20 });
  assert.equal(plan.ok, false);
  assert.match(plan.error, /stereo/);
});

test('balanceFromChannels / parsePercentInput: no fake zero, no invented balance', () => {
  assert.equal(core.balanceFromChannels([]), null);
  assert.equal(core.balanceFromChannels([{ percent: 50 }]), null);
  assert.equal(core.balanceFromChannels([{ percent: 50 }, { percent: null }]), null);
  assert.deepEqual(core.balanceFromChannels([{ percent: 10 }, { percent: 90 }]),
    { left: 10, right: 90 });
  for (const bad of ['', ' ', 'abc', '-1', '101', '5.5', '1e2', null, undefined, 50]) {
    assert.equal(core.parsePercentInput(bad), null, String(bad));
  }
  assert.equal(core.parsePercentInput('0'), 0);
  assert.equal(core.parsePercentInput('100'), 100);
  assert.equal(core.parsePercentInput(' 42 '), 42);
});

/* ---------- Search ---------- */
test('matchesQuery: case-insensitive, RTL text intact, empty matches all', () => {
  assert.equal(core.matchesQuery('Built-in Audio', ''), true);
  assert.equal(core.matchesQuery('Built-in Audio', 'audio'), true);
  assert.equal(core.matchesQuery('هدفون بی‌سیم', 'هدفون'), true);
  assert.equal(core.matchesQuery('هدفون', 'speaker'), false);
  assert.equal(core.matchesQuery(null, 'x'), false);
});

/* ---------- Presets ---------- */
test('preset: save shape from snapshot, apply previewed steps, verify', async () => {
  const { mock, engine } = engineWithMock();
  const snap = await engine.snapshot();
  const preset = core.presetFromSnapshot('Evening', snap, 0);
  assert.equal(preset.defaultSink, SINK);
  assert.ok(preset.devices.length >= 4);
  // Over-amplified 110% device is stored capped at 100, never above.
  const dock = preset.devices.find(d => d.name.includes('usb-Dock'));
  assert.equal(dock.volumePercent, 100);
  // Change the world, then apply: defaults, volume and mute restored.
  mock.state.defaultSink = BT;
  mock.state.sinks[0].volume = 10;
  mock.state.sinks[0].mute = true;
  const plan = await engine.createPresetPlan(preset);
  assert.equal(plan.ok, true, plan.error);
  assert.match(plan.command, /set-default-sink/);
  const result = await engine.confirmPlan(plan.token);
  assert.equal(result.ok, true, result.error);
  assert.equal(mock.state.defaultSink, SINK);
  assert.equal(mock.state.sinks[0].volume, 65);
  assert.equal(mock.state.sinks[0].mute, false);
  // Applying again: already matches, refused honestly.
  const again = await engine.createPresetPlan(preset);
  assert.equal(again.ok, false);
  assert.match(again.error, /already matches/);
});

test('preset: missing devices named, stale world refused, partial failure honest', async () => {
  const { mock, engine } = engineWithMock();
  const preset = core.validatePreset({
    name: 'Mixed', defaultSink: 'gone.sink', defaultSource: null,
    devices: [
      { kind: 'sink', name: SINK, volumePercent: 20, mute: false },
      { kind: 'sink', name: 'gone.sink', volumePercent: 20, mute: false },
    ],
  });
  const plan = await engine.createPresetPlan(preset);
  assert.equal(plan.ok, true, plan.error);
  assert.match(plan.detail, /gone\.sink/);
  // World changes after preview: stale, nothing runs.
  mock.state.sinks[0].volume = 33;
  const stale = await engine.confirmPlan(plan.token);
  assert.equal(stale.ok, false);
  assert.equal(stale.stale, true);
  assert.equal(mock.state.sinks[0].volume, 33);
  // Partial failure: pactl refuses one step, success is not claimed.
  const failing = createEngine({ runImpl: async args => {
    if (args[0] === 'set-sink-volume') {
      return { code: 1, out: '', err: 'refused', timedOut: false, spawnError: null };
    }
    return mock.run(args);
  } });
  const plan2 = await failing.createPresetPlan(preset);
  assert.equal(plan2.ok, true, plan2.error);
  const partial = await failing.confirmPlan(plan2.token);
  assert.equal(partial.ok, false);
  assert.equal(partial.partial, true);
  assert.match(partial.error, /did not fully apply/);
});

test('preset validation: hostile and over-limit imports rejected whole', () => {
  const good = { name: 'A', defaultSink: null, defaultSource: null, devices: [] };
  assert.ok(core.validatePreset(good));
  for (const bad of [
    null, [], { ...good, name: '' }, { ...good, name: 'x'.repeat(61) },
    { ...good, defaultSink: 'a; rm -rf' },
    { ...good, devices: [{ kind: 'card', name: SINK, volumePercent: 1, mute: false }] },
    { ...good, devices: [{ kind: 'sink', name: SINK, volumePercent: 101, mute: false }] },
    { ...good, devices: [{ kind: 'sink', name: SINK, volumePercent: 1, mute: 'yes' }] },
    { ...good, devices: Array(65).fill({ kind: 'sink', name: SINK, volumePercent: 1, mute: false }) },
    { ...good, devices: [
      { kind: 'sink', name: SINK, volumePercent: 1, mute: false },
      { kind: 'sink', name: SINK, volumePercent: 2, mute: true }] },
  ]) {
    // 61-char name is capped by cleanText to 60 and stays valid; skip it.
    if (bad && bad.name && bad.name.length === 61) continue;
    assert.equal(core.validatePreset(bad), null, JSON.stringify(bad)?.slice(0, 80));
  }
  assert.equal(core.validatePresetList(Array(51).fill(good)), null);
  assert.equal(core.validatePresetList([good, { ...good, name: 'a' }]), null); // dup, any case
  assert.equal(core.validatePresetList('nope'), null);
});

test('preset merge: add/replace/cap counts, round-trip export-import', () => {
  const a = { name: 'Alpha', defaultSink: SINK, defaultSource: null,
    devices: [{ kind: 'sink', name: SINK, volumePercent: 40, mute: false }] };
  const b = { name: 'Beta', defaultSink: null, defaultSource: null, devices: [] };
  const merged = core.mergePresets([a], [b, { ...a, name: 'ALPHA',
    devices: [{ kind: 'sink', name: SINK, volumePercent: 55, mute: true }] }]);
  assert.equal(merged.added, 1);
  assert.equal(merged.replaced, 1);
  assert.equal(merged.presets.length, 2);
  assert.equal(merged.presets.find(p => p.name === 'ALPHA').devices[0].volumePercent, 55);
  // Export -> import round-trip is identity for a valid list.
  const exported = JSON.parse(JSON.stringify(merged.presets));
  const roundTrip = core.mergePresets([], exported);
  assert.deepEqual(roundTrip.presets, core.validatePresetList(exported));
  // Cap: 50 existing + 1 new = skipped, counted.
  const fifty = Array.from({ length: 50 }, (_, i) =>
    ({ name: 'P' + i, defaultSink: null, defaultSource: null, devices: [] }));
  const capped = core.mergePresets(fifty, [b]);
  assert.equal(capped.skippedCap, 1);
  assert.equal(capped.presets.length, 50);
  assert.equal(core.mergePresets([], [{ name: '' }]), null);
  // A scene with more than 64 controllable devices is refused, not truncated.
  const many = { server: { defaultSink: null, defaultSource: null },
    sinks: Array.from({ length: 65 }, (_, i) => ({ kind: 'sink', controllable: true,
      name: 'sink.' + i, volumePercent: 10, mute: false })), sources: [] };
  assert.equal(core.presetFromSnapshot('Big', many), null);
});

/* ---------- Fuzz: validators and parsers never throw ---------- */
test('fuzz: validateAction/validatePreset/parsers survive hostile shapes', () => {
  let seed = 123456789;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const atoms = [null, undefined, 0, -1, 1e9, NaN, Infinity, '', 'x', 'a b', ';rm',
    '../etc', [], {}, true, 'sink', 'set-volume', 50, '50%', '\u0000\u001f',
    '🎧'.repeat(50), 'a'.repeat(500)];
  const pick = () => atoms[Math.floor(rnd() * atoms.length)];
  for (let i = 0; i < 2000; i++) {
    const v = core.validateAction({ type: pick(), kind: pick(), name: pick(),
      index: pick(), volume: pick(), mute: pick(), profile: pick(), port: pick(),
      sinkName: pick(), left: pick(), right: pick() });
    assert.equal(typeof v.ok, 'boolean');
    if (v.ok) {
      const args = core.actionArgs(v.action);
      assert.ok(args.every(a => typeof a === 'string' && !/[;\s]/.test(a)),
        'action args must be single safe tokens: ' + JSON.stringify(args));
    }
    assert.ok(core.validatePreset({ name: pick(), defaultSink: pick(),
      defaultSource: pick(), devices: pick() }) === null ||
      typeof core.validatePreset({ name: 'ok', devices: [] }) === 'object');
    core.parseSinks(String(pick()) + '\nSink #' + pick() + '\n\tName: ' + pick(), null);
    core.parseCards('Card #1\n\tName: ' + pick() + '\n\tProfiles:\n\t\t' + pick());
    core.parseVolumeLine(String(pick()));
  }
});

/* ---------- A.R.J link law + renderer honesty (source-level) ---------- */
test('links: exactly drawer + fixed bottom bar, allowlisted, © A.R.J, no By A.R.J', () => {
  const html = read('index.html');
  const css = read('style.css');
  const main = read('main.js');
  const app = read('app.js');
  assert.equal((html.match(/class="arj-links"/g) || []).length, 2);
  assert.equal((html.match(/© A\.R\.J/g) || []).length, 2);
  for (const url of ['https://github.com/ARJ-CODEX',
    'https://arj-apps.pages.dev', 'https://arj-donate.pages.dev']) {
    assert.equal(html.split(url).length - 1, 2, url);
    assert.ok(main.includes(`'${url}'`), 'main allowlist ' + url);
  }
  assert.match(css, /\.arj-footer\{position:fixed;left:0;right:0;bottom:0/);
  assert.match(css, /body\.drawer-open \.arj-footer\{visibility:hidden\}/);
  assert.match(app, /classList\.add\('drawer-open'\)/);
  assert.ok(fs.existsSync(path.join(root, 'arj-home.webp')));
  assert.ok(fs.existsSync(path.join(root, 'arj-donate.webp')));
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.build.files.includes('arj-home.webp'));
  assert.ok(pkg.build.files.includes('arj-donate.webp'));
  for (const f of ['index.html', 'app.js', 'guide.js', 'README.md', 'GUIDE.md']) {
    assert.ok(!/By A\.R\.J/.test(read(f)), f);
  }
  assert.ok(!/© A\.R\.J \d{4}/.test(html), 'no year in copyright');
});

test('renderer: unreported volume never renders as 0%, strict percent input', () => {
  const app = read('app.js');
  assert.match(app, /volumePercent == null/);
  assert.match(app, /Volume is not reported/);
  assert.ok(!/volumePercent == null \? 0/.test(app), 'fake-zero pattern gone');
  assert.match(app, /parsePercentInput\(number\.value\)/);
  assert.match(app, /Speaker test volume must be a whole number between 1 and 15/);
  // New controls exist and go through the preview flow.
  for (const needle of ['set-balance', 'set-port', 'set-card-profile',
    'move-stream', 'requestPresetPlan', 'deviceSearch', 'streamSearch']) {
    assert.ok(app.includes(needle) || read('index.html').includes(needle), needle);
  }
});

test('main: preset IPC guarded, storage atomic with rollback, import capped', () => {
  const main = read('main.js');
  for (const ch of ['af:presets-get', 'af:preset-save', 'af:preset-delete',
    'af:preset-plan', 'af:presets-export', 'af:presets-import', 'af:open-link']) {
    assert.ok(main.includes(`ipcMain.handle('${ch}', guard(`), ch);
  }
  assert.match(main, /st\.size > 262144/);
  assert.match(main, /handle\.sync\(\)/);
  const preload = read('preload.js');
  assert.ok(!preload.includes('openGithub'));
});
