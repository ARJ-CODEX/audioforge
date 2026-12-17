/* Permanent-test audit regression tests by A.R.J (2026-12-17, group D):
   main-process job claim, read-back verification, truncated flags,
   focus-preservation signature guard (static, E1; behaviour in ui-smoke). */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { createMockPactl, initialState } from './mock-pactl.mjs';
const require = createRequire(import.meta.url);
const { createEngine } = require('../engine.js');
const core = require('../core.js');
const SINK = 'alsa_output.pci-0000_00_1f.3.analog-stereo';
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('snapshot caps are flagged truncated with totals and warning', async () => {
  const state = initialState();
  for (let i = 0; i < core.MAX_DEVICES + 2; i++) {
    state.sinks.push({ index: 1000 + i, name: `sink.extra.${i}`, description: `Extra ${i}`,
      state: 'IDLE', mute: false, volume: 10, spec: 's16le 2ch 48000Hz', port: null });
  }
  const mock = createMockPactl(state);
  const engine = createEngine({ runImpl: mock.run });
  const snap = await engine.snapshot();
  assert.equal(snap.sinks.length, core.MAX_DEVICES);
  assert.equal(snap.truncated.sinks, true);
  assert.equal(snap.totals.sinks, core.MAX_DEVICES + 5);
  assert.ok(snap.warnings.some(w => /truncated/.test(w)));
});

test('concurrent confirm: one wins, busy refusal keeps the other plan', async () => {
  const mock = createMockPactl();
  let release; const gate = new Promise(r => { release = r; });
  let gated = false;
  const runImpl = async args => {
    if (!gated && args[0] === 'set-sink-volume') { gated = true; await gate; }
    return mock.run(args);
  };
  const engine = createEngine({ runImpl });
  const p1 = await engine.createPlan({ type: 'set-volume', kind: 'sink', name: SINK, volume: 80 });
  const p2 = await engine.createPlan({ type: 'set-mute', kind: 'sink', name: SINK, mute: true });
  const first = engine.confirmPlan(p1.token);
  await sleep(30);
  const busy = await engine.confirmPlan(p2.token);
  assert.equal(busy.ok, false);
  assert.equal(busy.busy, true);
  release();
  const r1 = await first;
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(r1.verified, true);
  const r2 = await engine.confirmPlan(p2.token);
  assert.equal(r2.ok, true, JSON.stringify(r2));
  assert.equal(mock.state.sinks[0].mute, true);
});

test('read-back mismatch is failure, not success', async () => {
  const mock = createMockPactl();
  // pactl exits 0 but the value never changes (firmware/server clamp).
  const runImpl = async args => {
    if (args[0] === 'set-sink-volume') return { code: 0, out: '', err: '', timedOut: false, spawnError: null };
    return mock.run(args);
  };
  const engine = createEngine({ runImpl });
  const plan = await engine.createPlan({ type: 'set-volume', kind: 'sink', name: SINK, volume: 80 });
  const r = await engine.confirmPlan(plan.token);
  assert.equal(r.ok, false);
  assert.equal(r.verified, false);
  assert.match(r.error, /read-back shows 65 instead of 80/);
});

test('focus preservation: signature guard + auto-refresh focus check', () => {
  const app = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  assert.match(app, /listSignature === render\._listSignature/);
  assert.match(app, /focusInLists/);
});
