/* AudioForge mock pactl by A.R.J. Stateful in-memory fixture: tests and
   simulation exercise the real engine against this runner, so no real
   audio device is ever touched. */
export function initialState() {
  return {
    defaultSink: 'alsa_output.pci-0000_00_1f.3.analog-stereo',
    defaultSource: 'alsa_input.pci-0000_00_1f.3.analog-stereo',
    sinks: [
      { index: 52, name: 'alsa_output.pci-0000_00_1f.3.analog-stereo',
        description: 'Built-in Audio Analog Stereo', state: 'RUNNING',
        mute: false, volume: 65, spec: 's16le 2ch 48000Hz', port: 'analog-output-speaker' },
      { index: 53, name: 'bluez_output.AA_BB_CC_DD_EE_FF.1',
        description: 'Wireless Headphones', state: 'SUSPENDED',
        mute: true, volume: 40, spec: 's16le 2ch 44100Hz', port: null },
      { index: 54, name: 'alsa_output.usb-Dock-00.analog-stereo',
        description: 'USB Dock <script>alert(1)</script> Speakers', state: 'IDLE',
        mute: false, volume: 110, spec: 's24le 2ch 96000Hz', port: 'analog-output' },
    ],
    sources: [
      { index: 51, name: 'alsa_input.pci-0000_00_1f.3.analog-stereo',
        description: 'Built-in Audio Analog Stereo', state: 'RUNNING',
        mute: false, volume: 80, spec: 's16le 2ch 48000Hz', port: 'analog-input-internal-mic' },
      { index: 52, name: 'alsa_output.pci-0000_00_1f.3.analog-stereo.monitor',
        description: 'Monitor of Built-in Audio Analog Stereo', state: 'IDLE',
        mute: false, volume: 100, spec: 's16le 2ch 48000Hz', port: null,
        monitorOf: 'alsa_output.pci-0000_00_1f.3.analog-stereo' },
    ],
    sinkInputs: [
      { index: 101, app: 'Music Player', media: 'Song One', pid: 4242, sink: 52,
        mute: false, corked: false, volume: 75, spec: 'float32le 2ch 48000Hz' },
      { index: 102, app: 'Browser <img src=x onerror=alert(1)>', media: 'Video', pid: 5151, sink: 52,
        mute: true, corked: true, volume: 30, spec: 'float32le 2ch 44100Hz' },
    ],
    cards: [
      { index: 50, name: 'alsa_card.pci-0000_00_1f.3', description: 'Built-in Audio',
        activeProfile: 'output:analog-stereo+input:analog-stereo' },
    ],
  };
}

function volumeLine(percent, rightPercent) {
  const one = (name, v) => {
    const raw = Math.round(65536 * v / 100);
    const db = v === 0 ? '-inf' : (20 * Math.log10(v / 100)).toFixed(2);
    return `${name}: ${raw} /  ${v}% / ${db} dB`;
  };
  return `${one('front-left', percent)},   ${one('front-right', rightPercent == null ? percent : rightPercent)}`;
}
function devicePorts(d) {
  if (d.ports) return d.ports;
  if (!d.port) return [];
  // Cache: the offered port list must not rename itself when the active
  // port changes.
  d.ports = [{ name: d.port, description: 'Port', type: 'Speaker', available: true },
    { name: d.port + '-alt', description: 'Alternate Port', type: 'Line', available: true },
    { name: d.port + '-gone', description: 'Unplugged Port', type: 'Line', available: false }];
  return d.ports;
}
function deviceBlock(kind, d, state) {
  const lines = [
    `${kind === 'sink' ? 'Sink' : 'Source'} #${d.index}`,
    `\tState: ${d.state}`,
    `\tName: ${d.name}`,
    `\tDescription: ${d.description}`,
    `\tDriver: module-alsa-card.c`,
    `\tSample Specification: ${d.spec}`,
    `\tChannel Map: front-left,front-right`,
    `\tOwner Module: 24`,
    `\tMute: ${d.mute ? 'yes' : 'no'}`,
    `\tVolume: ${volumeLine(d.volume, d.volumeRight)}`,
    `\t        balance 0.00`,
    `\tBase Volume: 65536 / 100% / 0.00 dB`,
  ];
  if (kind === 'sink') lines.push(`\tMonitor Source: ${d.name}.monitor`);
  if (d.monitorOf) lines.push(`\tMonitor of Sink: ${d.monitorOf}`);
  lines.push(`\tLatency: 0 usec, configured 0 usec`, `\tFlags: HARDWARE DECIBEL_VOLUME LATENCY`,
    `\tProperties:`, `\t\tdevice.description = "${d.description}"`,
    `\t\tdevice.class = "sound"`, `\t\tdevice.bus = "pci"`);
  const ports = devicePorts(d);
  if (ports.length) {
    lines.push(`\tPorts:`);
    for (const po of ports) lines.push(
      `\t\t${po.name}: ${po.description} (type: ${po.type}, priority: 10000, availability group: Legacy 1, ${po.available === false ? 'not available' : po.available === null ? 'available: unknown' : 'available'})`);
    if (d.port) lines.push(`\tActive Port: ${d.port}`);
  }
  lines.push(`\tFormats:`, `\t\tpcm`);
  return lines.join('\n');
}
function infoText(state) {
  return [
    'Server String: /run/user/1000/pulse/native',
    'Library Protocol Version: 35',
    'Server Protocol Version: 35',
    'Is Local: yes',
    'Client Index: 99',
    'Tile Size: 65472',
    'User Name: tester',
    'Host Name: testbox',
    'Server Name: PulseAudio (on PipeWire 1.0.5)',
    'Server Version: 15.0.0',
    'Default Sample Specification: s16le 2ch 48000Hz',
    'Default Channel Map: front-left,front-right',
    `Default Sink: ${state.defaultSink}`,
    `Default Source: ${state.defaultSource}`,
    'Cookie: 0123:4567',
  ].join('\n') + '\n';
}
function sinkInputBlock(s) {
  return [
    `Sink Input #${s.index}`,
    `\tDriver: protocol-native.c`,
    `\tOwner Module: 9`,
    `\tClient: 88`,
    `\tSink: ${s.sink}`,
    `\tSample Specification: ${s.spec}`,
    `\tChannel Map: front-left,front-right`,
    `\tFormat: pcm, format.sample_format = "\\"float32le\\""`,
    `\tCorked: ${s.corked ? 'yes' : 'no'}`,
    `\tMute: ${s.mute ? 'yes' : 'no'}`,
    `\tVolume: ${volumeLine(s.volume, s.volumeRight)}`,
    `\t        balance 0.00`,
    `\tBuffer Latency: 50000 usec`,
    `\tSink Latency: 10000 usec`,
    `\tResample method: soxr-vhq`,
    `\tProperties:`,
    `\t\tmedia.name = "${s.media}"`,
    `\t\tapplication.name = "${s.app}"`,
    `\t\tapplication.process.id = "${s.pid}"`,
    `\t\tapplication.id = "org.example.player"`,
  ].join('\n');
}
function cardBlock(c) {
  return [
    `Card #${c.index}`,
    `\tName: ${c.name}`,
    `\tDriver: module-alsa-card.c`,
    `\tOwner Module: 24`,
    `\tProperties:`,
    `\t\tdevice.description = "${c.description}"`,
    `\t\tdevice.bus = "pci"`,
    `\tProfiles:`,
    `\t\toutput:analog-stereo+input:analog-stereo: Analog Stereo Duplex (sinks: 1, sources: 1, priority: 6565, available: yes)`,
    `\t\toutput:analog-stereo: Analog Stereo Output (sinks: 1, sources: 0, priority: 6500, available: yes)`,
    `\t\toff: Off (sinks: 0, sources: 0, priority: 0, available: yes)`,
    `\tActive Profile: ${c.activeProfile}`,
    `\tPorts:`,
    `\t\tanalog-output-speaker: Speakers (type: Speaker, priority: 10000, availability group: Legacy 1, available: yes)`,
    `\t\tanalog-input-internal-mic: Internal Microphone (type: Mic, priority: 8900, availability group: Legacy 2, available: yes)`,
  ].join('\n');
}

/* Returns {run, calls, state}. run(args) mimics the engine runner:
   resolves {code,out,err,timedOut,spawnError}. */
export function createMockPactl(state = initialState()) {
  const calls = [];
  const ok = out => ({ code: 0, out: out || '', err: '', timedOut: false, spawnError: null });
  const fail = err => ({ code: 1, out: '', err, timedOut: false, spawnError: null });
  async function run(args) {
    calls.push([...args]);
    const [cmd, a, b, c] = args;
    if (cmd === 'info') return ok(infoText(state));
    if (cmd === 'list' && a === 'sinks') return ok(state.sinks.map(d => deviceBlock('sink', d, state)).join('\n\n') + '\n');
    if (cmd === 'list' && a === 'sources') return ok(state.sources.map(d => deviceBlock('source', d, state)).join('\n\n') + '\n');
    if (cmd === 'list' && a === 'cards') return ok(state.cards.map(cardBlock).join('\n\n') + '\n');
    if (cmd === 'list' && a === 'sink-inputs') return ok(state.sinkInputs.map(sinkInputBlock).join('\n\n') + '\n');
    const setVolume = (list, key) => {
      const m = /^(\d{1,3})%$/.exec(b || '');
      if (!m) return fail('Invalid volume specification');
      const target = list.find(d => String(d[key]) === String(a));
      if (!target) return fail('No such entity');
      if (c != null) {
        const m2 = /^(\d{1,3})%$/.exec(c);
        if (!m2) return fail('Invalid volume specification');
        target.volume = Number(m[1]);
        target.volumeRight = Number(m2[1]);
      } else {
        target.volume = Number(m[1]);
        delete target.volumeRight;
      }
      return ok('');
    };
    const setMute = (list, key) => {
      const target = list.find(d => String(d[key]) === String(a));
      if (!target || !['0', '1'].includes(b)) return fail('No such entity');
      target.mute = b === '1';
      return ok('');
    };
    if (cmd === 'set-sink-volume') return setVolume(state.sinks, 'name');
    if (cmd === 'set-source-volume') return setVolume(state.sources, 'name');
    if (cmd === 'set-sink-input-volume') return setVolume(state.sinkInputs, 'index');
    if (cmd === 'set-sink-mute') return setMute(state.sinks, 'name');
    if (cmd === 'set-source-mute') return setMute(state.sources, 'name');
    if (cmd === 'set-sink-input-mute') return setMute(state.sinkInputs, 'index');
    if (cmd === 'set-default-sink') {
      if (!state.sinks.some(d => d.name === a)) return fail('No such entity');
      state.defaultSink = a; return ok('');
    }
    if (cmd === 'set-default-source') {
      if (!state.sources.some(d => d.name === a)) return fail('No such entity');
      state.defaultSource = a; return ok('');
    }
    if (cmd === 'set-card-profile') {
      const card = state.cards.find(x => x.name === a);
      if (!card) return fail('No such entity');
      card.activeProfile = b; return ok('');
    }
    if (cmd === 'set-sink-port' || cmd === 'set-source-port') {
      const list = cmd === 'set-sink-port' ? state.sinks : state.sources;
      const target = list.find(d => d.name === a);
      if (!target) return fail('No such entity');
      target.port = b; return ok('');
    }
    if (cmd === 'move-sink-input') {
      const stream = state.sinkInputs.find(x => String(x.index) === String(a));
      const sink = state.sinks.find(d => d.name === b);
      if (!stream || !sink) return fail('No such entity');
      stream.sink = sink.index; return ok('');
    }
    return fail(`Unknown command: ${args.join(' ')}`);
  }
  return { run, calls, state };
}

export function missingPactlRun() {
  const err = new Error('spawn pactl ENOENT');
  err.code = 'ENOENT';
  return async () => ({ code: -1, out: '', err: err.message, timedOut: false, spawnError: err });
}
