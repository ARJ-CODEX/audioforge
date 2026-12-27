/* Self-hunt regression tests by A.R.J (2026-12-25): every bug below was
   verified against the old code with a probe before fixing. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const { createEngine, resolvePactl, childEnv } = require('../engine.js');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const tmpScript = body => {
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'af-')), 's.js');
  fs.writeFileSync(p, body);
  return p;
};

test('utf8: multi-byte characters split across pipe chunks are not corrupted', async () => {
  const script = tmpScript(
    `const b=Buffer.from('Kopfhörer 🎧 Gerät','utf8');` +
    `process.stdout.write(b.subarray(0,12));` +
    `setTimeout(()=>{process.stdout.write(b.subarray(12));` +
    `process.stderr.write(b.subarray(0,12));` +
    `setTimeout(()=>process.stderr.write(b.subarray(12)),30);},30);`);
  const engine = createEngine({ pactlPath: process.execPath });
  const r = await engine._run([script]);
  assert.equal(r.out, 'Kopfhörer 🎧 Gerät');
  assert.equal(r.err, 'Kopfhörer 🎧 Gerät');
});

test('env: LD_PRELOAD/DYLD stripped and PATH fixed for pactl children', async () => {
  process.env.LD_PRELOAD = '/tmp/evil.so';
  process.env.DYLD_INSERT_LIBRARIES = '/tmp/evil.dylib';
  try {
    const env = childEnv();
    assert.equal(env.LD_PRELOAD, undefined);
    assert.equal(env.DYLD_INSERT_LIBRARIES, undefined);
    assert.equal(env.PATH, '/usr/sbin:/sbin:/usr/bin:/bin:/usr/local/sbin:/usr/local/bin');
    const script = tmpScript(
      `console.log(process.env.LD_PRELOAD||'none', process.env.PATH)`);
    const engine = createEngine({ pactlPath: process.execPath });
    const r = await engine._run([script]);
    assert.match(r.out, /^none \/usr\/sbin:/);
  } finally {
    delete process.env.LD_PRELOAD;
    delete process.env.DYLD_INSERT_LIBRARIES;
  }
});

test('resolvePactl: bare name never resolves through inherited PATH', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'af-path-'));
  const fake = path.join(dir, 'pactl');
  fs.writeFileSync(fake, '#!/bin/sh\necho fake\n', { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = dir + ':' + oldPath;
  try {
    const resolved = resolvePactl('pactl');
    assert.notEqual(resolved, fake);
    if (resolved) assert.ok(!resolved.startsWith(dir));
    assert.equal(resolvePactl('/bin/sh'), '/bin/sh'); // explicit absolute (tests)
  } finally { process.env.PATH = oldPath; }
});

test('output cap: byte-counted, exact, and flagged truncated', async () => {
  const script = tmpScript(`process.stdout.write('x'.repeat(3000000))`);
  const engine = createEngine({ pactlPath: process.execPath });
  const r = await engine._run([script]);
  assert.equal(r.out.length, 2000000);
  assert.equal(r.truncatedOut, true);
});

/* --- plan identity / read-back harness --- */
const INFO = 'Server Name: PulseAudio\nDefault Sink: sink.a\n' +
  'Default Source: src.a\nDefault Sample Specification: s16le 2ch 48000Hz\n';
const SINK = 'Sink #1\n\tState: RUNNING\n\tName: sink.a\n\tDescription: Sink A\n' +
  '\tMute: no\n\tVolume: front-left: 32768 /  50% / -18.06 dB,   ' +
  'front-right: 32768 /  50% / -18.06 dB\n\tSample Specification: s16le 2ch 48000Hz\n';
const SRC = 'Source #2\n\tState: IDLE\n\tName: src.a\n\tDescription: Src A\n' +
  '\tMute: no\n\tVolume: mono: 32768 /  50% / -18.06 dB\n' +
  '\tSample Specification: s16le 1ch 48000Hz\n';
function harness() {
  const state = { app: 'Firefox', pid: 111, vol: 50, channels: null, applied: null };
  const inputs = () => {
    const [l, r] = state.channels || [state.vol, state.vol];
    return `Sink Input #42\n\tSink: 1\n\tMute: no\n` +
      `\tVolume: front-left: 1 /  ${l}% / -1.00 dB,   front-right: 1 /  ${r}% / -1.00 dB\n` +
      `\tSample Specification: s16le 2ch 48000Hz\n\tProperties:\n` +
      `\t\tapplication.name = "${state.app}"\n\t\tapplication.process.id = "${state.pid}"\n`;
  };
  const runImpl = async args => {
    if (args[0] === 'info') return { code: 0, out: INFO, err: '' };
    if (args[1] === 'sinks') return { code: 0, out: SINK, err: '' };
    if (args[1] === 'sources') return { code: 0, out: SRC, err: '' };
    if (args[1] === 'cards') return { code: 0, out: '', err: '' };
    if (args[1] === 'sink-inputs') return { code: 0, out: inputs(), err: '' };
    state.applied = args;
    if (state.afterApply) state.afterApply();
    else if (!state.channels) state.vol = 80;
    return { code: 0, out: '', err: '' };
  };
  return { state, engine: createEngine({ runImpl }) };
}

test('stale plan: reused stream index pointing at another app is refused', async () => {
  const { state, engine } = harness();
  const plan = await engine.createPlan(
    { type: 'set-volume', kind: 'sink-input', index: 42, volume: 80 });
  assert.equal(plan.ok, true);
  state.app = 'Spotify'; state.pid = 222; // same index, same volume, new app
  const conf = await engine.confirmPlan(plan.token);
  assert.equal(conf.ok, false);
  assert.equal(conf.stale, true);
  assert.equal(state.applied, null);
});

test('stale plan: unbalanced channel change with same average is refused', async () => {
  const { state, engine } = harness();
  const plan = await engine.createPlan(
    { type: 'set-volume', kind: 'sink-input', index: 42, volume: 80 });
  state.channels = [0, 100]; // average still 50
  const conf = await engine.confirmPlan(plan.token);
  assert.equal(conf.ok, false);
  assert.equal(state.applied, null);
});

test('read-back: per-channel mismatch is failure even when average matches', async () => {
  const { state, engine } = harness();
  const plan = await engine.createPlan(
    { type: 'set-volume', kind: 'sink-input', index: 42, volume: 80 });
  // pactl "succeeds" but leaves channels at 60/100 (average 80).
  state.afterApply = () => { state.channels = [60, 100]; };
  const conf = await engine.confirmPlan(plan.token);
  assert.equal(conf.ok, false);
  assert.equal(conf.verified, false);
});

test('cards: available unknown profiles/ports are kept, caps flagged', () => {
  const card = 'Card #0\n\tName: alsa_card.x\n\tDriver: module-alsa-card.c\n' +
    '\tProfiles:\n' +
    '\t\toutput:analog-stereo: Analog Stereo Output (sinks: 1, sources: 0, priority: 6500, available: unknown)\n' +
    '\tActive Profile: output:analog-stereo\n\tPorts:\n' +
    '\t\tanalog-output: Analog Output (type: Analog, priority: 9900, availability group: Legacy 1, available: unknown)\n';
  const [c] = core.parseCards(card);
  assert.equal(c.profiles.length, 1);
  assert.equal(c.profiles[0].available, null);
  assert.equal(c.ports.length, 1);
  assert.equal(c.ports[0].available, null);
  const many = 'Card #0\n\tName: alsa_card.x\n\tProfiles:\n' +
    Array.from({ length: 70 }, (_, i) =>
      `\t\tp${i}: Profile ${i} (sinks: 1, sources: 0, priority: 1, available: yes)`).join('\n') + '\n';
  const [big] = core.parseCards(many);
  assert.equal(big.profiles.length, 64);
  assert.equal(big.profilesTruncated, true);
});

test('report: warnings and truncation survive into JSON and text export', () => {
  const rep = core.buildReport({ at: Date.now(), available: true,
    warnings: ['sinks list truncated: showing first 128 of 999.'],
    truncated: { sinks: true }, totals: { sinks: 999 },
    server: {}, sinks: [], sources: [], cards: [], sinkInputs: [] });
  assert.deepEqual(rep.warnings.length, 1);
  assert.equal(rep.truncated.sinks, true);
  assert.match(core.buildReportText(rep), /Warning: sinks list truncated/);
});

test('cleanText: cap never leaves a lone surrogate', () => {
  const s = core.cleanText('a'.repeat(299) + '🎧b', 300);
  assert.ok(!/[\uD800-\uDBFF]$/.test(s));
});

test('main: IPC sender guard, settings rollback, atomic export, load cap', () => {
  const main = read('main.js');
  assert.match(main, /isOwnFrame\(event\.sender, event\.senderFrame\)/);
  assert.match(main, /will-attach-webview/);
  // In-memory settings change only after the rename succeeds.
  assert.ok(main.indexOf('await fsp.rename(tmp, settingsPath())') <
    main.indexOf('settings = validated'));
  assert.match(main, /settingsSaveQueue/);
  assert.match(main, /st\.size > 65536/);
  assert.match(main, /writeFileAtomic\(filePath, body\)/);
  assert.ok(!/fsp\.writeFile\(filePath/.test(main));
});

test('renderer: refresh/plan/mic races, busy restore, focus trap, dirty preserve', () => {
  const app = read('app.js');
  assert.match(app, /if \(seq !== refreshSeq\) return;/);
  assert.match(app, /planRequestSeq/);
  assert.match(app, /result\.busy/);
  assert.match(app, /pendingPlan = plan;/);
  assert.match(app, /generation !== micGeneration/);
  assert.match(app, /stream\.getTracks\(\)\.forEach\(t => t\.stop\(\)\)/);
  assert.match(app, /preservedDirty/);
  assert.match(app, /e\.key === 'Tab' && !\$\('#modalWrap'\)\.hidden/);
  assert.match(app, /toneCtx\.state !== 'running'/);
});
