'use strict';
/* AudioForge UI-smoke stub preload — A.R.J. Seeded data, including
   hostile strings that must render escaped, never as markup. The stub
   plan flow mirrors the real preview/confirm contract in memory. */
const { contextBridge } = require('electron');
const hostile = '<script>alert(1)</script>';
const LONG = 'X'.repeat(90); // overflow-audit hostile unbroken token
const SINK = 'alsa_output.pci-0000_00_1f.3.analog-stereo';
const BT = 'bluez_output.AA_BB_CC_DD_EE_FF.1';
const SOURCE = 'alsa_input.pci-0000_00_1f.3.analog-stereo';

const state = {
  defaultSink: SINK, defaultSource: SOURCE,
  sinks: [
    { kind: 'sink', index: 52, name: SINK, controllable: true, description: 'Built-in Audio Analog Stereo ' + LONG,
      state: 'RUNNING', mute: false, volumePercent: 65, latency: '0 usec', driver: 'module-alsa-card.c',
      channels: [{channel:'front-left',percent:70},{channel:'front-right',percent:60}],
      ports: [{name:'analog-output-speaker',description:'Speakers '+LONG,type:'Speaker',available:true},{name:'analog-output-headphones',description:'Headphones',type:'Headphones',available:false}],
      sampleSpec: { format: 's16le', channels: 2, sampleRateHz: 48000, raw: 's16le 2ch 48000Hz' },
      channelMap: 'front-left,front-right,' + LONG, activePort: 'analog-output-speaker-' + LONG, isMonitor: false },
    { kind: 'sink', index: 53, name: BT, controllable: true, description: 'Headphones ' + hostile + ' ' + LONG,
      state: 'SUSPENDED', mute: true, volumePercent: 40, channels: [{channel:'front-left',percent:40},{channel:'front-right',percent:40}], ports: [],
      sampleSpec: { format: 's16le', channels: 2, sampleRateHz: 44100, raw: 's16le 2ch 44100Hz' },
      channelMap: 'front-left,front-right', activePort: null, isMonitor: false },
  ],
  sources: [
    { kind: 'source', index: 51, name: SOURCE, controllable: true, description: 'Built-in Microphone',
      state: 'RUNNING', mute: false, volumePercent: 80, channels: [{channel:'front-left',percent:80},{channel:'front-right',percent:80}], ports: [{name:'analog-input-internal-mic',description:'Internal Microphone',type:'Mic',available:true}],
      sampleSpec: { format: 's16le', channels: 128, sampleRateHz: 768000, raw: 's16le 128ch 768000Hz' },
      channelMap: 'front-left,front-right', activePort: 'analog-input-internal-mic', isMonitor: false },
    { kind: 'source', index: 52, name: SINK + '.monitor', controllable: true,
      description: 'Monitor of Built-in Audio', state: 'IDLE', mute: false, volumePercent: 100, channels: [],
      sampleSpec: { format: 's16le', channels: 2, sampleRateHz: 48000, raw: 's16le 2ch 48000Hz' },
      channelMap: 'front-left,front-right', activePort: null, isMonitor: true },
  ],
  sinkInputs: [
    { kind: 'sink-input', index: 101, controllable: true, appName: 'Music Player ' + hostile + ' ' + LONG,
      mediaName: 'Song One ' + LONG, processId: 123456789, sinkIndex: 52, mute: false, corked: false,
      volumePercent: 75, channels: [{channel:'front-left',percent:75},{channel:'front-right',percent:75}],
      sampleSpec: { format: 'float32le', channels: 2, sampleRateHz: 48000, raw: 'float32le 2ch 48000Hz' } },
  ],
  cards: [
    { index: 123456, controllable: false, name: 'alsa_card.pci-0000_00_1f.3.' + LONG, description: 'Built-in Audio ' + LONG,
      driver: 'module-alsa-card.c', activeProfile: 'output:analog-stereo+input:analog-stereo+' + LONG,
      profiles: [{ name: 'output:analog-stereo+input:analog-stereo', description: 'Analog Stereo Duplex',
        sinks: 1, sources: 1, priority: 123456789, available: true }],
      ports: [{ name: 'analog-output-speaker-' + LONG, description: 'Speakers ' + LONG, type: 'Speaker', priority: 123456789, available: true }] },
  ],
};
function snapshot() {
  return {
    at: Date.now(), available: true, error: null, warnings: [],
    server: { serverName: 'PulseAudio (on PipeWire 1.0.5) ' + LONG, serverVersion: '15.0.0-' + LONG,
      defaultSink: state.defaultSink, defaultSource: state.defaultSource,
      defaultSampleSpec: { format: 's16le', channels: 2, sampleRateHz: 48000, raw: 's16le 2ch 48000Hz' } },
    sinks: state.sinks.map(d => ({ ...d, isDefault: d.name === state.defaultSink })),
    sources: state.sources.map(d => ({ ...d, isDefault: d.name === state.defaultSource })),
    cards: state.cards, sinkInputs: state.sinkInputs,
  };
}
let presets = [];
let settings = { reducedMotion: false, showMonitorSources: false, autoRefresh: false, toneVolumePercent: 10 };
let planSeq = 0;
const plans = new Map();
contextBridge.exposeInMainWorld('audioForge', {
  snapshot: async () => snapshot(),
  settingsGet: async () => settings,
  settingsSet: async s => { settings = { ...settings, ...s }; return settings; },
  plan: async action => {
    if (action.type === 'set-volume' && (action.volume < 0 || action.volume > 100)) {
      return { ok: false, error: 'Volume must be a whole number between 0 and 100 percent.' };
    }
    const token = 'a'.repeat(47) + (++planSeq % 10);
    const summary = action.type === 'set-volume' ? `Set volume to ${action.volume}%`
      : action.type === 'set-mute' ? (action.mute ? 'Mute device' : 'Unmute device')
      : action.type === 'set-balance' ? `Set balance ${action.left}% / ${action.right}%`
      : action.type === 'set-port' ? `Set port ${action.port}`
      : action.type === 'set-card-profile' ? `Set profile ${action.profile}`
      : action.type === 'move-stream' ? `Move stream to ${action.sinkName}`
      : 'Make device the default';
    plans.set(token, action);
    return { ok: true, token, summary, from: 65, command: 'pactl stub-command' };
  },
  planConfirm: async token => {
    const action = plans.get(token);
    if (!action) return { ok: false, error: 'This preview was already used or cancelled.' };
    plans.delete(token);
    if (action.type === 'apply-preset') {
      return { ok: true, summary: 'Stub preset applied', snapshot: snapshot() };
    }
    const list = action.kind === 'sink' ? state.sinks : action.kind === 'source' ? state.sources : state.sinkInputs;
    const target = list.find(d => action.kind === 'sink-input' ? d.index === action.index : d.name === action.name);
    if (target && action.type === 'set-volume') target.volumePercent = action.volume;
    if (target && action.type === 'set-mute') target.mute = action.mute;
    if (action.type === 'set-default' && action.kind === 'sink') state.defaultSink = action.name;
    if (action.type === 'set-default' && action.kind === 'source') state.defaultSource = action.name;
    return { ok: true, summary: 'Stub change applied', snapshot: snapshot() };
  },
  planCancel: async token => ({ ok: plans.delete(token) }),
  exportReport: async () => ({ ok: true, filePath: '/tmp/audioforge-report.txt' }),
  openLink: async () => ({ ok: true }),
  presetsGet: async () => presets,
  presetSave: async name => {
    const replaced = presets.some(p => p.name.toLowerCase() === name.toLowerCase());
    presets = presets.filter(p => p.name.toLowerCase() !== name.toLowerCase());
    presets.push({ name, createdAt: new Date().toISOString(), defaultSink: state.defaultSink,
      defaultSource: state.defaultSource,
      devices: [{ kind: 'sink', name: SINK, volumePercent: 65, mute: false }] });
    return { ok: true, presets, replaced };
  },
  presetDelete: async name => {
    presets = presets.filter(p => p.name !== name);
    return { ok: true, presets };
  },
  presetPlan: async name => {
    const token = 'b'.repeat(47) + (++planSeq % 10);
    plans.set(token, { type: 'apply-preset', name });
    return { ok: true, token, summary: `Apply preset "${name}" (1 change)`, from: '1 change(s)',
      command: 'pactl set-sink-volume ' + SINK + ' 65%', detail: 'Stub preset detail.' };
  },
  presetsExport: async () => ({ ok: true, filePath: '/tmp/audioforge-presets.json', count: presets.length }),
  presetsImport: async () => ({ ok: true, presets, added: 0, replaced: 0, skippedCap: 0 }),
});
