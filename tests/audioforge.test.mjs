/* AudioForge tests by A.R.J. Mock pactl only: real audio is never touched. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createMockPactl, initialState, missingPactlRun } from './mock-pactl.mjs';

const require = createRequire(import.meta.url);
const core = require('../core.js');
const { createEngine } = require('../engine.js');

const SINK = 'alsa_output.pci-0000_00_1f.3.analog-stereo';
const SOURCE = 'alsa_input.pci-0000_00_1f.3.analog-stereo';
const BT = 'bluez_output.AA_BB_CC_DD_EE_FF.1';

function engineWithMock(state) {
  const mock = createMockPactl(state);
  return { mock, engine: createEngine({ runImpl: mock.run }) };
}

/* ---------- Parsers ---------- */
test('parsePactlInfo extracts server, defaults, sample rate', async () => {
  const { engine } = engineWithMock();
  const snap = await engine.snapshot();
  assert.equal(snap.available, true);
  assert.match(snap.server.serverName, /PipeWire/);
  assert.equal(snap.server.defaultSink, SINK);
  assert.equal(snap.server.defaultSource, SOURCE);
  assert.equal(snap.server.defaultSampleSpec.sampleRateHz, 48000);
  assert.equal(snap.server.defaultSampleSpec.channels, 2);
  assert.equal(snap.server.isLocal, true);
});

test('snapshot parses sinks with volume, mute, state, port, defaults', async () => {
  const { engine } = engineWithMock();
  const snap = await engine.snapshot();
  assert.equal(snap.sinks.length, 3);
  const main = snap.sinks[0];
  assert.equal(main.volumePercent, 65);
  assert.equal(main.mute, false);
  assert.equal(main.state, 'RUNNING');
  assert.equal(main.isDefault, true);
  assert.equal(main.activePort, 'analog-output-speaker');
  assert.equal(main.sampleSpec.sampleRateHz, 48000);
  assert.equal(main.channels.length, 2);
  assert.equal(snap.sinks[1].mute, true);
  assert.equal(snap.sinks[1].sampleSpec.sampleRateHz, 44100);
  // Over-amplified value from another tool is reported honestly.
  assert.equal(snap.sinks[2].volumePercent, 110);
  assert.equal(snap.sinks[2].sampleSpec.sampleRateHz, 96000);
});

test('snapshot parses sources and flags monitor sources', async () => {
  const { engine } = engineWithMock();
  const snap = await engine.snapshot();
  assert.equal(snap.sources.length, 2);
  assert.equal(snap.sources[0].isDefault, true);
  assert.equal(snap.sources[0].isMonitor, false);
  assert.equal(snap.sources[1].isMonitor, true);
  assert.equal(snap.sources[1].monitorOf, SINK);
});

test('snapshot parses sink inputs with app, media, volume, corked', async () => {
  const { engine } = engineWithMock();
  const snap = await engine.snapshot();
  assert.equal(snap.sinkInputs.length, 2);
  assert.equal(snap.sinkInputs[0].appName, 'Music Player');
  assert.equal(snap.sinkInputs[0].mediaName, 'Song One');
  assert.equal(snap.sinkInputs[0].volumePercent, 75);
  assert.equal(snap.sinkInputs[0].processId, 4242);
  assert.equal(snap.sinkInputs[1].mute, true);
  assert.equal(snap.sinkInputs[1].corked, true);
});

test('snapshot parses cards with profiles and ports', async () => {
  const { engine } = engineWithMock();
  const snap = await engine.snapshot();
  assert.equal(snap.cards.length, 1);
  assert.equal(snap.cards[0].description, 'Built-in Audio');
  assert.equal(snap.cards[0].activeProfile, 'output:analog-stereo+input:analog-stereo');
  assert.equal(snap.cards[0].profiles.length, 3);
  assert.equal(snap.cards[0].profiles[0].sinks, 1);
  assert.equal(snap.cards[0].ports.length, 2);
  assert.equal(snap.cards[0].ports[0].type, 'Speaker');
});

test('parsers tolerate empty and garbage input', () => {
  assert.deepEqual(core.parseSinks('', null), []);
  assert.deepEqual(core.parseSources('nonsense\nmore', null), []);
  assert.deepEqual(core.parseSinkInputs(''), []);
  assert.deepEqual(core.parseCards('Card #x\n\tName: y'), []);
  const info = core.parsePactlInfo('');
  assert.equal(info.defaultSink, null);
  assert.equal(info.serverName, null);
});

test('parseVolumeLine handles mono, zero, and over-amplification', () => {
  assert.equal(core.parseVolumeLine('mono: 32768 / 50% / -18.06 dB').percent, 50);
  assert.equal(core.parseVolumeLine('front-left: 0 / 0% / -inf dB').percent, 0);
  assert.equal(core.parseVolumeLine('front-left: 98304 / 150% / 10.57 dB').percent, 150);
  assert.equal(core.parseVolumeLine('').percent, null);
  assert.equal(core.parseVolumeLine('garbage').percent, null);
});

test('parseSampleSpec and formatSampleRate', () => {
  assert.deepEqual(core.parseSampleSpec('s16le 2ch 48000Hz'),
    { format: 's16le', channels: 2, sampleRateHz: 48000, raw: 's16le 2ch 48000Hz' });
  assert.equal(core.formatSampleRate(48000), '48 kHz');
  assert.equal(core.formatSampleRate(44100), '44.1 kHz');
  assert.equal(core.formatSampleRate(null), 'not reported');
  assert.equal(core.parseSampleSpec('weird').sampleRateHz, null);
});

test('hostile device names are display-only, never controllable', () => {
  const text = [
    'Sink #1', '\tName: evil; rm -rf /', '\tDescription: Evil', '\tMute: no',
    '\tVolume: front-left: 65536 / 100% / 0.00 dB', '',
    'Sink #2', '\tName: -rf', '\tDescription: Dash', '\tMute: no',
    '\tVolume: front-left: 65536 / 100% / 0.00 dB', '',
    'Sink #3', '\tName: good.name-1_2', '\tDescription: Good', '\tMute: no',
    '\tVolume: front-left: 65536 / 100% / 0.00 dB',
  ].join('\n');
  const sinks = core.parseSinks(text, null);
  assert.equal(sinks[0].controllable, false);
  assert.equal(sinks[1].controllable, false);
  assert.equal(sinks[2].controllable, true);
  for (const bad of ['a b', 'a;b', 'a|b', 'a$b', 'a`b', 'a"b', "a'b", 'a/b', 'a\\b',
    '-x', '..', 'a..b', '', 'a'.repeat(300), 'a\nb', '$(id)', '@DEFAULT_SINK@']) {
    assert.equal(core.isDeviceName(bad), false, `should reject ${JSON.stringify(bad)}`);
  }
  for (const good of [SINK, BT, 'a', 'alsa_output.usb-Dock-00.analog-stereo']) {
    assert.equal(core.isDeviceName(good), true, `should accept ${good}`);
  }
});

/* ---------- Action validation ---------- */
test('validateAction bounds volume to whole 0-100, no over-amplify', () => {
  for (const volume of [-1, 101, 150, 50.5, NaN, 'loud', null]) {
    const v = core.validateAction({ type: 'set-volume', kind: 'sink', name: SINK, volume });
    assert.equal(v.ok, false, `volume ${volume} must be rejected`);
  }
  for (const volume of [0, 1, 50, 100]) {
    assert.equal(core.validateAction({ type: 'set-volume', kind: 'sink', name: SINK, volume }).ok, true);
  }
});

test('validateAction rejects hostile targets and bad shapes', () => {
  const bad = [
    null, 'x', {}, { type: 'explode', kind: 'sink', name: SINK },
    { type: 'set-mute', kind: 'card', name: SINK, mute: true },
    { type: 'set-default', kind: 'sink-input', index: 1 },
    { type: 'set-mute', kind: 'sink', name: 'a; id', mute: true },
    { type: 'set-mute', kind: 'sink', name: SINK, mute: 'yes' },
    { type: 'set-volume', kind: 'sink-input', index: -1, volume: 10 },
    { type: 'set-volume', kind: 'sink-input', index: 1.5, volume: 10 },
    { type: 'set-volume', kind: 'sink-input', index: '1;id', volume: 10 },
  ];
  for (const input of bad) assert.equal(core.validateAction(input).ok, false, JSON.stringify(input));
});

test('actionArgs builds exact pactl argument arrays', () => {
  assert.deepEqual(core.actionArgs({ type: 'set-volume', kind: 'sink', name: SINK, volume: 75 }),
    ['set-sink-volume', SINK, '75%']);
  assert.deepEqual(core.actionArgs({ type: 'set-volume', kind: 'source', name: SOURCE, volume: 0 }),
    ['set-source-volume', SOURCE, '0%']);
  assert.deepEqual(core.actionArgs({ type: 'set-volume', kind: 'sink-input', index: 101, volume: 30 }),
    ['set-sink-input-volume', '101', '30%']);
  assert.deepEqual(core.actionArgs({ type: 'set-mute', kind: 'sink', name: SINK, mute: true }),
    ['set-sink-mute', SINK, '1']);
  assert.deepEqual(core.actionArgs({ type: 'set-mute', kind: 'source', name: SOURCE, mute: false }),
    ['set-source-mute', SOURCE, '0']);
  assert.deepEqual(core.actionArgs({ type: 'set-mute', kind: 'sink-input', index: 7, mute: true }),
    ['set-sink-input-mute', '7', '1']);
  assert.deepEqual(core.actionArgs({ type: 'set-default', kind: 'sink', name: BT }),
    ['set-default-sink', BT]);
  assert.deepEqual(core.actionArgs({ type: 'set-default', kind: 'source', name: SOURCE }),
    ['set-default-source', SOURCE]);
});

/* ---------- Plan / confirm lifecycle (mock) ---------- */
test('volume plan previews without changing, confirm applies once', async () => {
  const { mock, engine } = engineWithMock();
  const plan = await engine.createPlan({ type: 'set-volume', kind: 'sink', name: SINK, volume: 80 });
  assert.equal(plan.ok, true);
  assert.match(plan.token, /^[0-9a-f]{48}$/);
  assert.match(plan.summary, /80%/);
  assert.equal(mock.state.sinks[0].volume, 65, 'preview must not change audio');
  const result = await engine.confirmPlan(plan.token);
  assert.equal(result.ok, true);
  assert.equal(mock.state.sinks[0].volume, 80);
  assert.equal(result.snapshot.sinks[0].volumePercent, 80);
  // Single-use: replaying the token fails and changes nothing.
  const replay = await engine.confirmPlan(plan.token);
  assert.equal(replay.ok, false);
  assert.equal(mock.state.sinks[0].volume, 80);
  const writes = mock.calls.filter(c => c[0].startsWith('set-'));
  assert.deepEqual(writes, [['set-sink-volume', SINK, '80%']]);
});

test('cancelled plan cannot be confirmed and changes nothing', async () => {
  const { mock, engine } = engineWithMock();
  const plan = await engine.createPlan({ type: 'set-mute', kind: 'sink', name: SINK, mute: true });
  assert.equal(plan.ok, true);
  assert.deepEqual(engine.cancelPlan(plan.token), { ok: true });
  const result = await engine.confirmPlan(plan.token);
  assert.equal(result.ok, false);
  assert.equal(mock.state.sinks[0].mute, false);
  assert.equal(mock.calls.filter(c => c[0].startsWith('set-')).length, 0);
});

test('mute and unmute plans for sink, source, and stream', async () => {
  const { mock, engine } = engineWithMock();
  for (const action of [
    { type: 'set-mute', kind: 'sink', name: SINK, mute: true },
    { type: 'set-mute', kind: 'source', name: SOURCE, mute: true },
    { type: 'set-mute', kind: 'sink-input', index: 101, mute: true },
    { type: 'set-mute', kind: 'sink', name: BT, mute: false },
  ]) {
    const plan = await engine.createPlan(action);
    assert.equal(plan.ok, true, JSON.stringify(action));
    assert.equal((await engine.confirmPlan(plan.token)).ok, true);
  }
  assert.equal(mock.state.sinks[0].mute, true);
  assert.equal(mock.state.sources[0].mute, true);
  assert.equal(mock.state.sinkInputs[0].mute, true);
  assert.equal(mock.state.sinks[1].mute, false);
});

test('default sink/source plans apply and update snapshot', async () => {
  const { mock, engine } = engineWithMock();
  const plan = await engine.createPlan({ type: 'set-default', kind: 'sink', name: BT });
  assert.equal(plan.ok, true);
  assert.equal(plan.from, SINK);
  const result = await engine.confirmPlan(plan.token);
  assert.equal(result.ok, true);
  assert.equal(mock.state.defaultSink, BT);
  assert.equal(result.snapshot.sinks.find(s => s.name === BT).isDefault, true);
  // Already-default is refused at preview.
  const again = await engine.createPlan({ type: 'set-default', kind: 'sink', name: BT });
  assert.equal(again.ok, false);
  assert.match(again.error, /already the default/);
});

test('stream volume plan applies to the right sink input only', async () => {
  const { mock, engine } = engineWithMock();
  const plan = await engine.createPlan({ type: 'set-volume', kind: 'sink-input', index: 102, volume: 55 });
  assert.equal(plan.ok, true);
  assert.match(plan.summary, /stream #102/);
  assert.equal((await engine.confirmPlan(plan.token)).ok, true);
  assert.equal(mock.state.sinkInputs[1].volume, 55);
  assert.equal(mock.state.sinkInputs[0].volume, 75);
});

test('stale plan is refused when the value changed after preview', async () => {
  const { mock, engine } = engineWithMock();
  const plan = await engine.createPlan({ type: 'set-volume', kind: 'sink', name: SINK, volume: 80 });
  mock.state.sinks[0].volume = 20; // someone else changed it
  const result = await engine.confirmPlan(plan.token);
  assert.equal(result.ok, false);
  assert.equal(result.stale, true);
  assert.equal(mock.state.sinks[0].volume, 20, 'stale confirm must not write');
  assert.equal(mock.calls.filter(c => c[0].startsWith('set-')).length, 0);
});

test('expired plan is refused', async () => {
  const mock = createMockPactl();
  let clock = 1_000_000;
  const engine = createEngine({ runImpl: mock.run, now: () => clock });
  const plan = await engine.createPlan({ type: 'set-volume', kind: 'sink', name: SINK, volume: 80 });
  clock += 121_000;
  const result = await engine.confirmPlan(plan.token);
  assert.equal(result.ok, false);
  assert.match(result.error, /expired/);
  assert.equal(mock.state.sinks[0].volume, 65);
});

test('plan for missing or hostile target is refused', async () => {
  const { engine } = engineWithMock();
  for (const action of [
    { type: 'set-volume', kind: 'sink', name: 'no.such.device', volume: 10 },
    { type: 'set-volume', kind: 'sink-input', index: 999, volume: 10 },
    { type: 'set-mute', kind: 'sink', name: 'x; reboot', mute: true },
    { type: 'set-volume', kind: 'sink', name: SINK, volume: 101 },
  ]) {
    const plan = await engine.createPlan(action);
    assert.equal(plan.ok, false, JSON.stringify(action));
  }
});

test('no-op plans are refused at preview', async () => {
  const { engine } = engineWithMock();
  assert.equal((await engine.createPlan({ type: 'set-volume', kind: 'sink', name: SINK, volume: 65 })).ok, false);
  assert.equal((await engine.createPlan({ type: 'set-mute', kind: 'sink', name: SINK, mute: false })).ok, false);
});

test('confirm rejects malformed tokens', async () => {
  const { engine } = engineWithMock();
  for (const token of [null, '', 'xyz', 'A'.repeat(48), 42, {}]) {
    assert.equal((await engine.confirmPlan(token)).ok, false);
  }
});

/* ---------- Fail-closed behaviour ---------- */
test('missing pactl fails closed for snapshot and plans', async () => {
  const engine = createEngine({ runImpl: missingPactlRun() });
  const snap = await engine.snapshot();
  assert.equal(snap.available, false);
  assert.match(snap.error, /pactl was not found/);
  assert.deepEqual(snap.sinks, []);
  const plan = await engine.createPlan({ type: 'set-volume', kind: 'sink', name: SINK, volume: 10 });
  assert.equal(plan.ok, false);
});

test('server error fails closed with the pactl message', async () => {
  const engine = createEngine({ runImpl: async () =>
    ({ code: 1, out: '', err: 'Connection failure: Connection refused', timedOut: false, spawnError: null }) });
  const snap = await engine.snapshot();
  assert.equal(snap.available, false);
  assert.match(snap.error, /Connection refused/);
});

test('partial list failure keeps other data and warns', async () => {
  const mock = createMockPactl();
  const run = async args => (args[0] === 'list' && args[1] === 'cards')
    ? { code: 1, out: '', err: 'card list failed', timedOut: false, spawnError: null }
    : mock.run(args);
  const engine = createEngine({ runImpl: run });
  const snap = await engine.snapshot();
  assert.equal(snap.available, true);
  assert.equal(snap.sinks.length, 3);
  assert.deepEqual(snap.cards, []);
  assert.match(snap.warnings.join(' '), /cards/);
});

/* ---------- Settings, tone, meter, report ---------- */
test('validateSettings clamps tone volume to the 15% cap', () => {
  assert.equal(core.validateSettings(null).toneVolumePercent, 10);
  assert.equal(core.validateSettings({ toneVolumePercent: 100 }).toneVolumePercent, 15);
  assert.equal(core.validateSettings({ toneVolumePercent: 0 }).toneVolumePercent, 1);
  assert.equal(core.validateSettings({ reducedMotion: 'yes' }).reducedMotion, false);
  assert.equal(core.validateSettings({ autoRefresh: false }).autoRefresh, false);
});

test('validateTone enforces frequency list and gain cap', () => {
  assert.equal(core.validateTone({ frequency: 440, channel: 'left', volumePercent: 10 }).gain, 0.1);
  assert.equal(core.validateTone({ frequency: 440, volumePercent: 100 }).gain, 0.15);
  assert.equal(core.validateTone({ frequency: 12345 }).ok, false);
  assert.equal(core.validateTone({ frequency: 440, channel: 'sideways' }).channel, 'both');
});

test('levelFromSamples maps silence, sine, and clipping', () => {
  assert.equal(core.levelFromSamples(new Float32Array(1024)).percent, 0);
  const sine = Float32Array.from({ length: 4096 }, (_, i) => 0.5 * Math.sin(i / 10));
  const level = core.levelFromSamples(sine);
  assert.ok(level.percent > 60 && level.percent < 95, `percent ${level.percent}`);
  assert.ok(level.peak <= 0.51);
  const clipped = core.levelFromSamples(new Float32Array(256).fill(2));
  assert.equal(clipped.peak, 1);
  assert.equal(core.levelFromSamples([]).percent, 0);
});

test('report text and JSON cover server, devices, cards, streams', async () => {
  const { engine } = engineWithMock();
  const report = core.buildReport(await engine.snapshot());
  const text = core.buildReportText(report);
  assert.match(text, /AudioForge audio report/);
  assert.match(text, /Default sink: alsa_output/);
  assert.match(text, /Built-in Audio Analog Stereo/);
  assert.match(text, /Music Player/);
  assert.match(text, /Cards: 1/);
  const roundTrip = JSON.parse(JSON.stringify(report));
  assert.equal(roundTrip.sinks.length, 3);
  const down = core.buildReportText(core.buildReport(
    { at: Date.now(), available: false, error: 'pactl was not found.' }));
  assert.match(down, /unavailable/);
});

test('cleanText strips control characters and caps length', () => {
  assert.equal(core.cleanText('a\x00b\x1fc\nd'), 'a b c d');
  assert.equal(core.cleanText('x'.repeat(500), 10).length, 10);
  assert.equal(core.cleanText(null), '');
});
