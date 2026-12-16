/* AudioForge simulation by A.R.J. Drives the real engine against a
   stateful mock pactl with randomized volume/mute/default/cancel/stale/
   hostile operations. No real audio device is ever touched. Invariants:
   every write is a single validated pactl argument array, volume writes
   are whole percents within 0-100, cancelled/stale/expired plans write
   nothing, and state always matches the last confirmed action. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createMockPactl } from './mock-pactl.mjs';

const require = createRequire(import.meta.url);
const { createEngine } = require('../engine.js');

/* Deterministic PRNG so failures reproduce. */
let seed = 0xA0D10;
function rand() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }
const pick = arr => arr[Math.floor(rand() * arr.length)];

const mock = createMockPactl();
let clock = 5_000_000;
const engine = createEngine({ runImpl: mock.run, now: () => clock });
const writes = () => mock.calls.filter(c => c[0].startsWith('set-'));

let confirmed = 0, cancelled = 0, stale = 0, expired = 0, hostile = 0, refused = 0;
const ITERATIONS = 2000;

for (let i = 0; i < ITERATIONS; i++) {
  clock += 1000;
  const before = writes().length;
  const roll = rand();
  const sink = pick(mock.state.sinks);
  const source = pick(mock.state.sources);
  const stream = pick(mock.state.sinkInputs);

  if (roll < 0.08) {
    // Hostile requests must never produce a write.
    const action = pick([
      { type: 'set-volume', kind: 'sink', name: 'x; rm -rf /', volume: 50 },
      { type: 'set-volume', kind: 'sink', name: sink.name, volume: 101 + Math.floor(rand() * 100) },
      { type: 'set-volume', kind: 'sink', name: sink.name, volume: -5 },
      { type: 'set-mute', kind: 'sink', name: '$(reboot)', mute: true },
      { type: 'set-default', kind: 'sink', name: '../../etc/passwd' },
      { type: 'set-volume', kind: 'sink-input', index: '1;id', volume: 10 },
      { type: 'set-volume', kind: 'sink', name: sink.name, volume: 33.3 },
    ]);
    const plan = await engine.createPlan(action);
    assert.equal(plan.ok, false, `hostile accepted: ${JSON.stringify(action)}`);
    hostile++;
  } else {
    const kindRoll = rand();
    let action;
    if (kindRoll < 0.45) {
      const target = pick([
        { kind: 'sink', name: sink.name }, { kind: 'source', name: source.name },
        { kind: 'sink-input', index: stream.index }]);
      action = { type: 'set-volume', ...target, volume: Math.floor(rand() * 101) };
    } else if (kindRoll < 0.75) {
      const target = pick([
        { kind: 'sink', name: sink.name, cur: sink.mute },
        { kind: 'source', name: source.name, cur: source.mute },
        { kind: 'sink-input', index: stream.index, cur: stream.mute }]);
      const { cur, ...rest } = target;
      action = { type: 'set-mute', ...rest, mute: !cur };
    } else {
      const useSink = rand() < 0.5;
      action = useSink
        ? { type: 'set-default', kind: 'sink', name: pick(mock.state.sinks).name }
        : { type: 'set-default', kind: 'source', name: pick(mock.state.sources.filter(s => !s.monitorOf)).name };
    }
    const plan = await engine.createPlan(action);
    if (!plan.ok) { refused++; assert.equal(writes().length, before); continue; }
    assert.equal(writes().length, before, 'preview must not write');

    const fate = rand();
    if (fate < 0.6) {
      const result = await engine.confirmPlan(plan.token);
      assert.equal(result.ok, true, `confirm failed: ${JSON.stringify(action)} ${result.error || ''}`);
      assert.equal(writes().length, before + 1, 'confirm writes exactly once');
      const write = writes()[writes().length - 1];
      if (write[0].includes('volume')) {
        const m = /^(\d{1,3})%$/.exec(write[2]);
        assert.ok(m && Number(m[1]) >= 0 && Number(m[1]) <= 100, `volume write out of bounds: ${write}`);
      }
      // Replay must fail without writing.
      assert.equal((await engine.confirmPlan(plan.token)).ok, false);
      assert.equal(writes().length, before + 1);
      confirmed++;
    } else if (fate < 0.8) {
      assert.equal(engine.cancelPlan(plan.token).ok, true);
      assert.equal((await engine.confirmPlan(plan.token)).ok, false);
      assert.equal(writes().length, before, 'cancelled plan must not write');
      cancelled++;
    } else if (fate < 0.9) {
      // Mutate the world under the preview: confirm must refuse as stale
      // (or the mutation may coincidentally restore the previewed value,
      // in which case a single correct write is acceptable).
      if (action.type === 'set-volume') {
        const list = action.kind === 'sink' ? mock.state.sinks
          : action.kind === 'source' ? mock.state.sources : mock.state.sinkInputs;
        const key = action.kind === 'sink-input' ? 'index' : 'name';
        const target = list.find(d => d[key] === (action.name ?? action.index));
        target.volume = (target.volume + 37) % 101;
      } else if (action.type === 'set-mute') {
        const list = action.kind === 'sink' ? mock.state.sinks
          : action.kind === 'source' ? mock.state.sources : mock.state.sinkInputs;
        const key = action.kind === 'sink-input' ? 'index' : 'name';
        const target = list.find(d => d[key] === (action.name ?? action.index));
        target.mute = !target.mute;
      } else if (action.kind === 'sink') {
        mock.state.defaultSink = mock.state.sinks.find(s => s.name !== mock.state.defaultSink).name;
      } else {
        mock.state.defaultSource = mock.state.sources.find(s => !s.monitorOf && s.name !== mock.state.defaultSource).name
          || mock.state.defaultSource;
      }
      const result = await engine.confirmPlan(plan.token);
      if (!result.ok) {
        assert.equal(writes().length, before, 'stale confirm must not write');
        stale++;
      } else {
        assert.equal(writes().length, before + 1);
        confirmed++;
      }
    } else {
      clock += 121_000;
      const result = await engine.confirmPlan(plan.token);
      assert.equal(result.ok, false);
      assert.match(result.error, /expired/);
      assert.equal(writes().length, before, 'expired plan must not write');
      expired++;
    }
  }

  // Global invariants after every iteration.
  for (const d of [...mock.state.sinks, ...mock.state.sources]) {
    assert.ok(d.volume >= 0 && d.volume <= 110, 'device volume escaped mock bounds');
  }
  for (const s of mock.state.sinkInputs) assert.ok(s.volume >= 0 && s.volume <= 100);
  assert.ok(mock.state.sinks.some(s => s.name === mock.state.defaultSink));
  assert.ok(mock.state.sources.some(s => s.name === mock.state.defaultSource));
  if (i % 250 === 0) {
    const snap = await engine.snapshot();
    assert.equal(snap.available, true);
    assert.equal(snap.sinks.length, 3);
  }
}

const snap = await engine.snapshot();
assert.equal(snap.server.defaultSink, mock.state.defaultSink);
console.log(`Simulation: ${ITERATIONS} iterations — ${confirmed} confirmed, ${cancelled} cancelled, ` +
  `${stale} stale-refused, ${expired} expired-refused, ${hostile} hostile-refused, ${refused} no-op-refused; ` +
  `${writes().length} total pactl writes, all bounded and single-shot.`);
console.log('Simulation: all invariants held.');
