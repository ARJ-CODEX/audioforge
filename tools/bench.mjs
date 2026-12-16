/* AudioForge Rust benchmark by A.R.J. Compares the shipped JavaScript
   pactl sink parser against the Rust helper in rust/, identical input,
   identical output required. Rust timing includes process spawn and
   stdin transfer, because that is how a helper would actually be used. */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const core = require('../core.js');
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const rustBin = path.join(root, 'rust', 'target', 'release', 'audioforge-pactl');

function sinkText(n) {
  const blocks = [];
  for (let i = 0; i < n; i++) {
    const volume = (i * 37) % 101;
    const raw = Math.round(65536 * volume / 100);
    blocks.push([
      `Sink #${i}`,
      `\tState: RUNNING`,
      `\tName: alsa_output.device-${i}.analog-stereo`,
      `\tDescription: Device ${i}`,
      `\tDriver: module-alsa-card.c`,
      `\tSample Specification: s16le 2ch 48000Hz`,
      `\tChannel Map: front-left,front-right`,
      `\tMute: no`,
      `\tVolume: front-left: ${raw} /  ${volume}% / -6.00 dB,   front-right: ${raw} /  ${volume}% / -6.00 dB`,
      `\tProperties:`,
      `\t\tdevice.description = "Device ${i}"`,
    ].join('\n'));
  }
  return blocks.join('\n\n') + '\n';
}
function jsParse(text) {
  const sinks = core.parseSinks(text, null);
  let sum = 0, checksum = 0;
  sinks.forEach((s, i) => {
    sum += s.volumePercent || 0;
    checksum += (s.volumePercent || 0) * (i + 1);
    for (const ch of s.name || '') checksum += ch.charCodeAt(0);
  });
  return `${sinks.length} ${sum} ${checksum}`;
}
function timeIt(fn, reps) {
  let best = Infinity;
  for (let i = 0; i < reps; i++) {
    const t0 = performance.now();
    fn();
    best = Math.min(best, performance.now() - t0);
  }
  return best;
}

for (const [label, n, reps] of [
  ['Realistic desktop, 3 sinks', 3, 200],
  ['Busy desktop, 32 sinks', 32, 100],
  ['Synthetic large list, 5000 sinks (capped at 128)', 5000, 20],
]) {
  const text = sinkText(n);
  const jsOut = jsParse(text);
  const rustOut = execFileSync(rustBin, [], { input: text, encoding: 'utf8' }).trim();
  if (jsOut !== rustOut) {
    console.error(`MISMATCH at ${label}: JS "${jsOut}" vs Rust "${rustOut}"`);
    process.exit(1);
  }
  const jsMs = timeIt(() => jsParse(text), reps);
  const rustMs = timeIt(() => execFileSync(rustBin, [], { input: text, encoding: 'utf8' }), Math.min(reps, 30));
  console.log(`${label}: JS ${jsMs.toFixed(3)} ms, Rust (incl. spawn) ${rustMs.toFixed(3)} ms, ` +
    `speedup ${(jsMs / rustMs).toFixed(2)}x, output "${jsOut}"`);
}
console.log('Benchmark outputs identical.');
