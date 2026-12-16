# Research — AudioForge

Owner: A.R.J. Summary of the standards and platform behaviour the 1.0.0
design follows. No external text or code was copied.

## Platform audio model

- PipeWire and PulseAudio both expose the PulseAudio client API;
  `pactl` is the stable command-line surface for sinks (outputs),
  sources (inputs), cards, and sink inputs (per-application streams).
  Using `pactl` covers both servers without linking native libraries.
- `pactl info` reports the server name/version, default sink/source,
  and the default sample specification; `pactl list sinks|sources|
  cards|sink-inputs` reports state, volume per channel, mute, sample
  specification, ports, and profiles in long format.
- Volume in `pactl` is a percentage where 100% is 0 dB; values above
  100% are software over-amplification. AudioForge bounds writes to
  0-100% to protect hearing and hardware.
- Monitor sources are loopbacks of a sink; hiding them by default
  matches user expectations for "microphone" lists.
- Setting the default sink/source affects newly started streams;
  existing streams keep their sink unless moved, which this release
  deliberately does not do silently.

## Safety and privacy standards applied

- Least-privilege Electron: sandboxed renderer, context isolation, no
  Node integration, narrow preload bridge, validated IPC, CSP with
  `connect-src 'none'`, navigation and window-open denied.
- Microphone capture only after an explicit user action, audio-only
  permission grant in the main process, local analysis, no recording,
  immediate track release on stop.
- Test tones generated locally with a hard gain cap, short duration,
  and a stop control, following hearing-safety practice for test signals.
- Confirm-before-apply for system changes, with staleness detection,
  following the principle that the user confirms the exact state change
  they previewed.

## Performance

- A snapshot is five short-lived `pactl` invocations with timeouts and
  output caps; parsing is linear with device/stream/card caps. Refresh
  is five-second polling that pauses during edits, hidden windows, and
  open previews. See RUST_ASSESSMENT.md for the native-helper decision.
