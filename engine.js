'use strict';
/* AudioForge engine by A.R.J. All system access for the main process.
   Audio state is read and changed only through pactl, always via
   execFile-style spawn with fixed argument arrays: never a shell, never
   string-built commands. Every child is tracked, time-bounded,
   output-capped, and killed on quit. If pactl is missing the engine
   fails closed: it reports unavailability and changes nothing.
   Changes require a two-step plan: createPlan validates the request
   against a fresh snapshot and issues a single-use, expiring token;
   confirmPlan re-checks that the world still matches the preview before
   running exactly one pactl command. */
const crypto = require('crypto');
const { spawn } = require('child_process');
const core = require('./core');

const OUTPUT_CAP = 2_000_000;
const PLAN_TTL_MS = 120_000;
const MAX_PLANS = 32;

function createEngine({ runImpl = null, pactlPath = 'pactl', now = Date.now } = {}) {
  const children = new Set();
  const plans = new Map(); // token -> {action, summary, from, expiresAt}

  function defaultRun(args, { timeoutMs = 8000 } = {}) {
    return new Promise(resolve => {
      let out = '', err = '', done = false, child = null, timedOut = false;
      try {
        child = spawn(pactlPath, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false });
      } catch (e) { return resolve({ code: -1, out, err: String(e && e.message || e), timedOut, spawnError: e }); }
      children.add(child);
      const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL'); } catch {} }, timeoutMs);
      child.stdout.on('data', d => { if (out.length < OUTPUT_CAP) out += d; });
      child.stderr.on('data', d => { if (err.length < 100_000) err += d; });
      child.on('error', e => finish(-1, String(e && e.message || e), e));
      child.on('close', code => finish(code == null ? -1 : code));
      function finish(code, e, spawnError) {
        if (done) return; done = true;
        clearTimeout(timer); children.delete(child);
        resolve({ code, out, err: e || err, timedOut, spawnError: spawnError || null });
      }
    });
  }
  const run = runImpl || defaultRun;

  function killAllChildren() {
    for (const c of children) { try { c.kill('SIGKILL'); } catch {} }
    children.clear();
    plans.clear();
  }
  function activeChildCount() { return children.size; }

  async function snapshot() {
    const at = now();
    const info = await run(['info']);
    if (info.spawnError && info.spawnError.code === 'ENOENT') {
      return { at, available: false,
        error: 'pactl was not found. Install the PulseAudio utilities (which also drive PipeWire) to use AudioForge. Nothing was changed.',
        server: null, sinks: [], sources: [], cards: [], sinkInputs: [] };
    }
    if (info.code !== 0) {
      return { at, available: false,
        error: `The audio server did not answer pactl info${info.timedOut ? ' (timed out)' : ''}: ${core.cleanText(info.err, 200) || 'unknown error'}. Nothing was changed.`,
        server: null, sinks: [], sources: [], cards: [], sinkInputs: [] };
    }
    const server = core.parsePactlInfo(info.out);
    const [sinksR, sourcesR, cardsR, inputsR] = await Promise.all([
      run(['list', 'sinks']), run(['list', 'sources']),
      run(['list', 'cards']), run(['list', 'sink-inputs']),
    ]);
    const warnings = [];
    const grab = (r, label) => {
      if (r.code !== 0) { warnings.push(`Could not list ${label}: ${core.cleanText(r.err, 160) || 'pactl error'}`); return ''; }
      return r.out;
    };
    return {
      at, available: true, error: null, warnings, server,
      sinks: core.parseSinks(grab(sinksR, 'sinks'), server.defaultSink),
      sources: core.parseSources(grab(sourcesR, 'sources'), server.defaultSource),
      cards: core.parseCards(grab(cardsR, 'cards')),
      sinkInputs: core.parseSinkInputs(grab(inputsR, 'sink inputs')),
    };
  }

  function findTarget(snap, action) {
    if (action.kind === 'sink') return snap.sinks.find(d => d.name === action.name) || null;
    if (action.kind === 'source') return snap.sources.find(d => d.name === action.name) || null;
    return snap.sinkInputs.find(d => d.index === action.index) || null;
  }
  function currentValue(snap, action, target) {
    if (action.type === 'set-volume') return target.volumePercent;
    if (action.type === 'set-mute') return target.mute;
    return action.kind === 'sink' ? snap.server.defaultSink : snap.server.defaultSource;
  }
  function targetLabel(action, target) {
    if (action.kind === 'sink-input') return `${target.appName} (stream #${target.index})`;
    return target.description || target.name;
  }

  /* Step 1: preview. Validates against a fresh snapshot; changes nothing. */
  async function createPlan(input) {
    const v = core.validateAction(input);
    if (!v.ok) return { ok: false, error: v.error };
    const action = v.action;
    const snap = await snapshot();
    if (!snap.available) return { ok: false, error: snap.error };
    const target = findTarget(snap, action);
    if (!target) return { ok: false, error: 'That device or stream no longer exists. Refresh and try again.' };
    if (action.kind !== 'sink-input' && !target.controllable) {
      return { ok: false, error: 'That device name is not safe to control, so AudioForge will not change it.' };
    }
    const from = currentValue(snap, action, target);
    if (action.type === 'set-default' && from === action.name) {
      return { ok: false, error: 'That device is already the default.' };
    }
    if (action.type === 'set-volume' && from === action.volume) {
      return { ok: false, error: `Volume is already ${action.volume}%.` };
    }
    if (action.type === 'set-mute' && from === action.mute) {
      return { ok: false, error: action.mute ? 'Already muted.' : 'Already unmuted.' };
    }
    // Bound stored plans; drop expired ones first.
    for (const [token, p] of plans) if (p.expiresAt <= now()) plans.delete(token);
    while (plans.size >= MAX_PLANS) plans.delete(plans.keys().next().value);
    const token = crypto.randomBytes(24).toString('hex');
    const summary = core.describeAction(action, targetLabel(action, target));
    const plan = { action, summary, from, expiresAt: now() + PLAN_TTL_MS };
    plans.set(token, plan);
    return { ok: true, token, summary, from, expiresAt: plan.expiresAt,
      command: ['pactl', ...core.actionArgs(action)].join(' ') };
  }

  function cancelPlan(token) {
    return { ok: typeof token === 'string' && plans.delete(token) };
  }

  /* Step 2: confirm. Single-use token, expiry, and a staleness re-check
     against a fresh snapshot before exactly one pactl command runs. */
  async function confirmPlan(token) {
    if (typeof token !== 'string' || !/^[0-9a-f]{48}$/.test(token)) {
      return { ok: false, error: 'Invalid confirmation token. Preview the change again.' };
    }
    const plan = plans.get(token);
    if (!plan) return { ok: false, error: 'This preview was already used, cancelled, or never existed. Preview the change again.' };
    plans.delete(token); // single-use, whatever happens next
    if (plan.expiresAt <= now()) {
      return { ok: false, error: 'This preview expired. Preview the change again.' };
    }
    const snap = await snapshot();
    if (!snap.available) return { ok: false, error: snap.error };
    const target = findTarget(snap, plan.action);
    if (!target) return { ok: false, error: 'That device or stream no longer exists. Nothing was changed.' };
    const current = currentValue(snap, plan.action, target);
    if (current !== plan.from) {
      return { ok: false, stale: true,
        error: `The current value changed since the preview (${plan.summary}). Nothing was changed; preview again to confirm the new state.` };
    }
    const args = core.actionArgs(plan.action);
    const r = await run(args);
    if (r.code !== 0) {
      return { ok: false, error: `pactl refused the change: ${core.cleanText(r.err, 200) || 'unknown error'}` };
    }
    return { ok: true, summary: plan.summary, snapshot: await snapshot() };
  }

  return { snapshot, createPlan, confirmPlan, cancelPlan, killAllChildren, activeChildCount,
    buildReport: core.buildReport, _plans: plans };
}

const engine = createEngine();
module.exports = { createEngine, PLAN_TTL_MS, ...engine };
