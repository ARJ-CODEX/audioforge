'use strict';
/* AudioForge engine — A.R.J. All system access for the main process.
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
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');
const core = require('./core');

/* pactl is resolved ONLY in fixed system directories, never through the
   inherited PATH: a user-writable PATH entry could substitute a fake
   pactl. The directory and resolved file must be root-owned and not
   group/world-writable. Children get a fixed PATH and no LD_/DYLD_
   loader variables (an inherited LD_PRELOAD must never reach pactl);
   the rest of the session environment (XDG_RUNTIME_DIR, PULSE_SERVER)
   is kept so pactl can reach the user's audio server. An explicit
   absolute pactlPath (tests only; the renderer can never set it) is
   used as given. */
const TRUSTED_TOOL_DIRS = ['/usr/sbin', '/sbin', '/usr/bin', '/bin',
  '/usr/local/sbin', '/usr/local/bin'];
function isTrustedSystemPath(p) {
  try {
    const real = fs.realpathSync(p);
    const st = fs.statSync(real);
    const dirSt = fs.statSync(path.dirname(real));
    return st.isFile() && st.uid === 0 && dirSt.uid === 0 &&
      (st.mode & 0o022) === 0 && (dirSt.mode & 0o022) === 0;
  } catch { return false; }
}
function resolvePactl(pactlPath) {
  if (path.isAbsolute(pactlPath)) return pactlPath;
  for (const dir of TRUSTED_TOOL_DIRS) {
    const candidate = path.join(dir, pactlPath);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (isTrustedSystemPath(candidate)) return candidate;
    } catch { /* keep looking */ }
  }
  return null;
}
function childEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(LD_|DYLD_|ELECTRON_RUN_AS_NODE$)/.test(k)) continue;
    env[k] = v;
  }
  env.PATH = TRUSTED_TOOL_DIRS.join(':');
  return env;
}

const OUTPUT_CAP = 2_000_000;
const PLAN_TTL_MS = 120_000;
const MAX_PLANS = 32;

function createEngine({ runImpl = null, pactlPath = 'pactl', now = Date.now } = {}) {
  const children = new Set();
  const plans = new Map(); // token -> {action, summary, from, expiresAt}
  let mutating = false; // main-process single-active-job claim

  /* Kill the child's whole process group (spawned detached, so it leads
     its own group): killing only the direct child would leave
     grandchildren orphaned and holding the output pipes. */
  function killGroup(child, signal) {
    if (!child || child.pid == null) return;
    try { process.kill(-child.pid, signal); return; } catch { /* no group */ }
    try { child.kill(signal); } catch { /* already gone */ }
  }

  /* Settles on 'exit' (with a short drain grace), not only on 'close': a
     grandchild inheriting the pipes must not hang the wrapper after the
     direct child is gone. Timeout terminates the whole process group
     (SIGTERM, then SIGKILL, then a hard settle). */
  function defaultRun(args, { timeoutMs = 8000 } = {}) {
    return new Promise(resolve => {
      let out = '', err = '', done = false, child = null, timedOut = false;
      let outBytes = 0, errBytes = 0, truncatedOut = false, truncatedErr = false;
      // StringDecoder: a multi-byte UTF-8 character split across pipe
      // chunks must not corrupt into replacement characters.
      const outDecoder = new StringDecoder('utf8');
      const errDecoder = new StringDecoder('utf8');
      let killTimer = null, hardTimer = null, drainTimer = null;
      function finish(code, e, spawnError) {
        if (done) return; done = true;
        clearTimeout(timer); clearTimeout(killTimer);
        clearTimeout(hardTimer); clearTimeout(drainTimer);
        out += outDecoder.end(); err += errDecoder.end();
        if (child) {
          children.delete(child);
          killGroup(child, 'SIGKILL'); // no orphaned grandchildren
          try { child.stdout.destroy(); } catch { /* gone */ }
          try { child.stderr.destroy(); } catch { /* gone */ }
        }
        resolve({ code, out, err: e || err, timedOut,
          truncatedOut, truncatedErr, spawnError: spawnError || null });
      }
      function terminate() {
        killGroup(child, 'SIGTERM');
        clearTimeout(killTimer); clearTimeout(hardTimer);
        killTimer = setTimeout(() => killGroup(child, 'SIGKILL'), 800);
        hardTimer = setTimeout(() => finish(-1), 2000);
      }
      const exe = resolvePactl(pactlPath);
      if (!exe) {
        const e = new Error('pactl was not found in a trusted system directory.');
        e.code = 'ENOENT';
        return resolve({ code: -1, out, err: e.message, timedOut,
          truncatedOut, truncatedErr, spawnError: e });
      }
      try {
        child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false,
          detached: true, env: childEnv() });
      } catch (e) { return resolve({ code: -1, out, err: String(e && e.message || e), timedOut, truncatedOut, truncatedErr, spawnError: e }); }
      children.add(child);
      const timer = setTimeout(() => { timedOut = true; terminate(); }, timeoutMs);
      // Byte-counted caps, flagged when hit: silently truncated pactl
      // output must never parse as a complete device list.
      child.stdout.on('data', d => {
        if (outBytes >= OUTPUT_CAP) { truncatedOut = true; return; }
        const room = OUTPUT_CAP - outBytes;
        if (d.length > room) { truncatedOut = true; d = d.subarray(0, room); }
        outBytes += d.length; out += outDecoder.write(d);
      });
      child.stderr.on('data', d => {
        if (errBytes >= 100_000) { truncatedErr = true; return; }
        const room = 100_000 - errBytes;
        if (d.length > room) { truncatedErr = true; d = d.subarray(0, room); }
        errBytes += d.length; err += errDecoder.write(d);
      });
      child.on('error', e => finish(-1, String(e && e.message || e), e));
      child.on('exit', code => {
        killGroup(child, 'SIGKILL'); // leader gone: reap pipe-holding grandchildren
        drainTimer = setTimeout(() => finish(code == null ? -1 : code), 75);
      });
      child.on('close', code => finish(code == null ? -1 : code));
    });
  }
  const run = runImpl || defaultRun;

  function killAllChildren() {
    for (const c of children) killGroup(c, 'SIGKILL');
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
    const texts = { sinks: grab(sinksR, 'sinks'), sources: grab(sourcesR, 'sources'),
      cards: grab(cardsR, 'cards'), sinkInputs: grab(inputsR, 'sink inputs') };
    const totals = core.blockCounts(texts);
    const truncated = {
      sinks: totals.sinks > core.MAX_DEVICES, sources: totals.sources > core.MAX_DEVICES,
      cards: totals.cards > core.MAX_CARDS, sinkInputs: totals.sinkInputs > core.MAX_STREAMS,
      output: !!(info.truncatedOut || sinksR.truncatedOut || sourcesR.truncatedOut ||
        cardsR.truncatedOut || inputsR.truncatedOut),
    };
    if (truncated.output) {
      warnings.push('pactl output exceeded the size cap and was truncated; the lists below may be incomplete.');
    }
    for (const [label, key, cap] of [['sinks', 'sinks', core.MAX_DEVICES],
      ['sources', 'sources', core.MAX_DEVICES], ['cards', 'cards', core.MAX_CARDS],
      ['application streams', 'sinkInputs', core.MAX_STREAMS]]) {
      if (truncated[key]) warnings.push(`${label} list truncated: showing first ${cap} of ${totals[key]}.`);
    }
    return {
      at, available: true, error: null, warnings, server, truncated, totals,
      sinks: core.parseSinks(texts.sinks, server.defaultSink),
      sources: core.parseSources(texts.sources, server.defaultSource),
      cards: core.parseCards(texts.cards),
      sinkInputs: core.parseSinkInputs(texts.sinkInputs),
    };
  }

  function findTarget(snap, action) {
    if (action.kind === 'sink') return snap.sinks.find(d => d.name === action.name) || null;
    if (action.kind === 'source') return snap.sources.find(d => d.name === action.name) || null;
    if (action.kind === 'card') return snap.cards.find(d => d.name === action.name) || null;
    return snap.sinkInputs.find(d => d.index === action.index) || null;
  }
  function currentValue(snap, action, target) {
    if (action.type === 'set-volume') return target.volumePercent;
    if (action.type === 'set-balance') {
      const b = core.balanceFromChannels(target.channels);
      return b ? `${b.left}% / ${b.right}%` : null;
    }
    if (action.type === 'set-mute') return target.mute;
    if (action.type === 'set-card-profile') return target.activeProfile;
    if (action.type === 'set-port') return target.activePort;
    if (action.type === 'move-stream') {
      const sink = snap.sinks.find(d => d.index === target.sinkIndex);
      return sink ? sink.name : null;
    }
    return action.kind === 'sink' ? snap.server.defaultSink : snap.server.defaultSource;
  }
  function intendedValue(action) {
    if (action.type === 'set-volume') return action.volume;
    if (action.type === 'set-balance') return `${action.left}% / ${action.right}%`;
    if (action.type === 'set-mute') return action.mute;
    if (action.type === 'set-card-profile') return action.profile;
    if (action.type === 'set-port') return action.port;
    if (action.type === 'move-stream') return action.sinkName;
    return action.name;
  }
  function targetLabel(action, target) {
    if (action.kind === 'sink-input') return `${target.appName} (stream #${target.index})`;
    return target.description || target.name;
  }
  /* Identity fingerprint pinned at preview time. A sink-input index is
     reused by the server after a stream closes, so the index alone can
     point at a different application by confirm time; the application
     identity must still match. For volume, the per-channel percents are
     pinned too: an unbalanced change that keeps the same average is
     still a change since the preview. */
  function targetFingerprint(action, target) {
    const fp = { channels: (target.channels || []).map(c => c.percent) };
    if (action.kind === 'sink-input') {
      fp.appName = target.appName; fp.mediaName = target.mediaName;
      fp.processId = target.processId; fp.sinkIndex = target.sinkIndex;
    } else fp.name = target.name;
    return fp;
  }
  function fingerprintMatches(action, fp, target) {
    const nowFp = targetFingerprint(action, target);
    if (!action._afterMove && ['set-volume', 'set-balance'].includes(action.type) &&
        JSON.stringify(nowFp.channels) !== JSON.stringify(fp.channels)) return false;
    if (action.kind === 'sink-input') {
      // After a move the sink index legitimately changes; identity for
      // the read-back check must not require the old destination.
      const sinkOk = action.type === 'move-stream' && action._afterMove
        ? true : nowFp.sinkIndex === fp.sinkIndex;
      return nowFp.appName === fp.appName && nowFp.mediaName === fp.mediaName &&
        nowFp.processId === fp.processId && sinkOk;
    }
    return nowFp.name === fp.name;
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
    if (action.type === 'set-card-profile') {
      const profile = (target.profiles || []).find(pr => pr.name === action.profile);
      if (!profile) return { ok: false, error: 'That profile is not offered by this card. Refresh and try again.' };
      if (profile.available === false) return { ok: false, error: 'That profile is currently unavailable on this card.' };
    }
    if (action.type === 'set-port') {
      const port = (target.ports || []).find(po => po.name === action.port);
      if (!port) return { ok: false, error: 'That port is not offered by this device. Refresh and try again.' };
      if (port.available === false) return { ok: false, error: 'That port is currently unavailable (nothing plugged in?).' };
    }
    if (action.type === 'move-stream') {
      const dest = snap.sinks.find(d => d.name === action.sinkName);
      if (!dest) return { ok: false, error: 'That destination output no longer exists. Refresh and try again.' };
      if (!dest.controllable) return { ok: false, error: 'That destination output name is not safe to control.' };
      if (dest.index === target.sinkIndex) return { ok: false, error: 'That stream already plays on that output.' };
    }
    if (action.type === 'set-balance' && !core.balanceFromChannels(target.channels)) {
      return { ok: false, error: 'Left/right balance needs a stereo (2-channel) target with reported channel volumes.' };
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
    if (['set-card-profile', 'set-port', 'move-stream', 'set-balance'].includes(action.type) &&
        from === intendedValue(action)) {
      return { ok: false, error: 'That is already the current value.' };
    }
    // Bound stored plans; drop expired ones first.
    for (const [token, p] of plans) if (p.expiresAt <= now()) plans.delete(token);
    while (plans.size >= MAX_PLANS) plans.delete(plans.keys().next().value);
    const token = crypto.randomBytes(24).toString('hex');
    const summary = core.describeAction(action, targetLabel(action, target));
    const plan = { action, summary, from, fingerprint: targetFingerprint(action, target),
      expiresAt: now() + PLAN_TTL_MS };
    plans.set(token, plan);
    return { ok: true, token, summary, from, expiresAt: plan.expiresAt,
      command: ['pactl', ...core.actionArgs(action)].join(' ') };
  }


  /* Preset (scene) plan: the exact step list is computed from a fresh
     snapshot at preview time and recomputed at confirm time; if the
     world changed so the steps differ, the plan is stale and nothing
     runs. Missing devices are named, never silently skipped. */
  function presetSteps(snap, preset) {
    const steps = [];
    const missing = [];
    const addDefault = (kind, name) => {
      if (!name) return;
      const list = kind === 'sink' ? snap.sinks : snap.sources;
      const device = list.find(d => d.name === name);
      if (!device || !device.controllable) { missing.push(name); return; }
      const current = kind === 'sink' ? snap.server.defaultSink : snap.server.defaultSource;
      if (current !== name) steps.push({ type: 'set-default', kind, name });
    };
    addDefault('sink', preset.defaultSink);
    addDefault('source', preset.defaultSource);
    for (const entry of preset.devices) {
      const list = entry.kind === 'sink' ? snap.sinks : snap.sources;
      const device = list.find(d => d.name === entry.name);
      if (!device || !device.controllable) { missing.push(entry.name); continue; }
      if (entry.volumePercent !== null && device.volumePercent !== entry.volumePercent) {
        steps.push({ type: 'set-volume', kind: entry.kind, name: entry.name, volume: entry.volumePercent });
      }
      if (device.mute !== entry.mute) {
        steps.push({ type: 'set-mute', kind: entry.kind, name: entry.name, mute: entry.mute });
      }
    }
    return { steps, missing };
  }
  function storePlan(plan) {
    for (const [token, p] of plans) if (p.expiresAt <= now()) plans.delete(token);
    while (plans.size >= MAX_PLANS) plans.delete(plans.keys().next().value);
    const token = crypto.randomBytes(24).toString('hex');
    plans.set(token, plan);
    return token;
  }
  /* Starting values pinned at preview: a volume that moved 65 -> 33
     produces the same step list as 65 -> 20 target, but it is not the
     state the user previewed, so it must still count as stale. */
  function presetFromValues(snap, preset) {
    const values = { defaultSink: snap.server.defaultSink,
      defaultSource: snap.server.defaultSource, devices: {} };
    for (const entry of preset.devices) {
      const list = entry.kind === 'sink' ? snap.sinks : snap.sources;
      const device = list.find(d => d.name === entry.name);
      values.devices[entry.kind + ':' + entry.name] = device
        ? { volumePercent: device.volumePercent, mute: device.mute } : null;
    }
    return values;
  }
  async function createPresetPlan(input) {
    const preset = core.validatePreset(input);
    if (!preset) return { ok: false, error: 'That preset is not valid.' };
    const snap = await snapshot();
    if (!snap.available) return { ok: false, error: snap.error };
    const { steps, missing } = presetSteps(snap, preset);
    if (!steps.length) {
      return { ok: false, error: missing.length
        ? `None of the devices in preset "${preset.name}" are present right now; nothing to apply.`
        : `Preset "${preset.name}" already matches the current audio state.` };
    }
    const summary = `Apply preset "${preset.name}" (${steps.length} change${steps.length === 1 ? '' : 's'})`;
    const plan = { preset, steps, summary, from: `${steps.length} change(s)`,
      fromValues: presetFromValues(snap, preset),
      expiresAt: now() + PLAN_TTL_MS };
    const token = storePlan(plan);
    return { ok: true, token, summary, from: plan.from, expiresAt: plan.expiresAt,
      command: steps.map(a => ['pactl', ...core.actionArgs(a)].join(' ')).join('\n'),
      detail: (missing.length ? `Not present, will be skipped: ${missing.join(', ')}. ` : '') +
        'Each change is verified by reading the state back; any failure is reported, never hidden.' };
  }
  async function confirmPresetPlan(plan) {
    const snap = await snapshot();
    if (!snap.available) return { ok: false, error: snap.error };
    const { steps } = presetSteps(snap, plan.preset);
    if (JSON.stringify(steps) !== JSON.stringify(plan.steps) ||
        JSON.stringify(presetFromValues(snap, plan.preset)) !==
          JSON.stringify(plan.fromValues)) {
      return { ok: false, stale: true,
        error: `The audio state changed since the preview (${plan.summary}). Nothing was changed; preview again.` };
    }
    const failures = [];
    for (const action of steps) {
      const r = await run(core.actionArgs(action));
      if (r.code !== 0) {
        failures.push(`${core.describeAction(action)}: ${core.cleanText(r.err, 160) || 'pactl error'}`);
      }
    }
    const after = await snapshot();
    if (after.available) {
      for (const action of steps) {
        const target = findTarget(after, action);
        const actual = target ? currentValue(after, action, target) : null;
        if (!target || actual !== intendedValue(action)) {
          failures.push(`${core.describeAction(action)}: read-back shows ${actual === null ? 'unknown' : actual}`);
        }
      }
    } else failures.push('Could not read the audio state back after applying the preset.');
    if (failures.length) {
      return { ok: false, verified: false, partial: true, summary: plan.summary,
        snapshot: after, error: `Preset "${plan.preset.name}" did not fully apply: ${failures.join('; ')}` };
    }
    return { ok: true, verified: true, summary: plan.summary, snapshot: after };
  }

  function cancelPlan(token) {
    return { ok: typeof token === 'string' && plans.delete(token) };
  }

  /* Step 2: confirm. Single-use token, expiry, and a staleness re-check
     against a fresh snapshot before exactly one pactl command runs. */
  async function confirmPlan(token) {
    // Claim synchronously before consuming the token: busy refusal keeps
    // the preview usable; concurrent confirms cannot both pass the
    // staleness check against the same starting value.
    if (mutating) return { ok: false, busy: true,
      error: 'Another audio change is in progress. Wait for it to finish, then confirm again (your preview is kept).' };
    mutating = true;
    try { return await confirmPlanInner(token); }
    finally { mutating = false; }
  }
  async function confirmPlanInner(token) {
    if (typeof token !== 'string' || !/^[0-9a-f]{48}$/.test(token)) {
      return { ok: false, error: 'Invalid confirmation token. Preview the change again.' };
    }
    const plan = plans.get(token);
    if (!plan) return { ok: false, error: 'This preview was already used, cancelled, or never existed. Preview the change again.' };
    plans.delete(token); // single-use, whatever happens next
    if (plan.expiresAt <= now()) {
      return { ok: false, error: 'This preview expired. Preview the change again.' };
    }
    if (plan.preset) return confirmPresetPlan(plan);
    const snap = await snapshot();
    if (!snap.available) return { ok: false, error: snap.error };
    const target = findTarget(snap, plan.action);
    if (!target) return { ok: false, error: 'That device or stream no longer exists. Nothing was changed.' };
    const current = currentValue(snap, plan.action, target);
    if (!fingerprintMatches(plan.action, plan.fingerprint, target)) {
      return { ok: false, stale: true,
        error: `That device or stream changed identity since the preview (${plan.summary}). Nothing was changed; preview again to confirm the new state.` };
    }
    if (current !== plan.from) {
      return { ok: false, stale: true,
        error: `The current value changed since the preview (${plan.summary}). Nothing was changed; preview again to confirm the new state.` };
    }
    const args = core.actionArgs(plan.action);
    const r = await run(args);
    if (r.code !== 0) {
      return { ok: false, error: `pactl refused the change: ${core.cleanText(r.err, 200) || 'unknown error'}` };
    }
    const after = await snapshot();
    const targetAfter = after.available ? findTarget(after, plan.action) : null;
    const intended = intendedValue(plan.action);
    const actual = targetAfter ? currentValue(after, plan.action, targetAfter) : null;
    // Volume read-back must hold per channel, not only on average
    // (0% + 100% averages to a false 50%), and a stream must still be
    // the same application that was previewed.
    const channelsOk = !targetAfter ||
      (plan.action.type === 'set-volume'
        ? ((targetAfter.channels || []).length > 0 &&
           targetAfter.channels.every(c => c.percent === intended))
        : plan.action.type === 'set-balance'
          ? JSON.stringify((targetAfter.channels || []).map(c => c.percent)) ===
            JSON.stringify([plan.action.left, plan.action.right])
          : true);
    const identityOk = !targetAfter || plan.action.kind !== 'sink-input' ||
      fingerprintMatches({ ...plan.action, _afterMove: true },
        plan.fingerprint, targetAfter);
    if (!targetAfter || actual !== intended || !channelsOk || !identityOk) {
      return { ok: false, verified: false, summary: plan.summary, snapshot: after,
        error: `pactl reported success but read-back shows ${actual === null ? 'unknown' : actual} instead of ${intended}. Refresh and check before trying again.` };
    }
    return { ok: true, verified: true, summary: plan.summary, snapshot: after };
  }

  return { snapshot, createPlan, createPresetPlan, confirmPlan, cancelPlan, killAllChildren, activeChildCount,
    buildReport: core.buildReport, _plans: plans, _run: defaultRun };
}

const engine = createEngine();
module.exports = { createEngine, PLAN_TTL_MS, resolvePactl, childEnv,
  TRUSTED_TOOL_DIRS, ...engine };
