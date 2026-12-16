# AudioForge 1.0.0 Release Notes

Owner: A.R.J. First Linux release.

## Highlights

- PipeWire/PulseAudio control through `pactl`: sinks, sources, cards,
  per-application streams, volume, mute, default devices, sample rates.
- Preview-and-confirm changes with single-use expiring plan tokens;
  volume bounded to 0-100%, never over-amplified.
- Speaker test tones with a hard 15% gain cap and stop button.
- Microphone level meter on explicit click only; local analysis, no
  recording saved.
- Audio report export (text and JSON).
- Offline, sandboxed, fail-closed when `pactl` is unavailable.

## Assets

- `AudioForge-1.0.0-linux-x86_64.AppImage`
- `AudioForge-1.0.0-linux-amd64.deb`
- `SHA256SUMS` checksums for both assets.

Builds are unsigned. Verify the checksum before running. Requires a
PipeWire or PulseAudio user session and `pactl` (`pulseaudio-utils`).
