# Rust Assessment — AudioForge

Owner: A.R.J. Rule: Rust only where a measured benefit exists, with a
safe fallback.

## Hot path assessed

Parsing `pactl list sinks` long-format text into device count, volume
sum, and a name/volume checksum, mirroring the JavaScript parser rules
in `core.js` (128-device cap, per-channel percent averaged and rounded).
The other paths are not hot: `pactl info` is about fifteen lines, card
and stream lists are bounded by hardware and playing applications, and
the level-meter math runs on one 2048-sample buffer per animation
frame.

## Measurement

`cargo build --release --manifest-path rust/Cargo.toml`, then
`node tools/bench.mjs`. Identical input for both implementations,
identical output required (the benchmark fails on any mismatch,
including the shared 128-device cap). Rust timing includes process
spawn and stdin transfer, because that is how a helper would actually
be used. Best of repeated runs on the build machine.

| Workload | JavaScript | Rust helper (incl. spawn) | Speedup |
|---|---|---|---|
| Realistic desktop, 3 sinks | 0.038 ms | 3.467 ms | 0.01x |
| Busy desktop, 32 sinks | 0.321 ms | 2.674 ms | 0.12x |
| Synthetic large list, 5,000 sinks (capped at 128) | 7.717 ms | 11.914 ms | 0.65x |

## Decision

Defer Rust; do not ship a helper. Process spawn alone costs roughly
3 ms, about ninety times the entire JavaScript parse at realistic
device counts, and the Rust helper is still slower even on a synthetic
5,000-sink list that the safety cap truncates. The JavaScript parser in
`core.js` is therefore the shipped path, with device caps, output caps,
and timeouts as its safety bounds.

The benchmark source is kept in `rust/` so the decision can be
re-measured if device counts or the refresh model change. Revisit if a
future feature processes sustained high-volume audio data, where a
long-lived Rust process could amortise spawn cost.
