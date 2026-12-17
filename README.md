# AudioForge

FORGE brand. Owner and author: A.R.J. Official GitHub: https://github.com/ARJ-CODEX — repository: https://github.com/ARJ-CODEX/audioforge

AudioForge by A.R.J is an Ubuntu audio control app for PipeWire and
PulseAudio, driven through `pactl`. It shows output devices (sinks),
input devices (sources), sound cards, and per-application streams, and
changes volume, mute, and default devices through a preview-and-confirm
flow. It works fully offline.

## Features

- Sinks and sources with state, description, sample specification and
  sample rate, channel map, active port, volume, and mute.
- Default sink/source selection; monitor sources hidden unless enabled.
- Per-application streams (sink inputs) with their own volume and mute.
- Sound cards with active profile, profiles, and ports (read-only).
- Every change is previewed first and applied only after confirmation,
  using a single-use, expiring plan token. Volume is bounded to a whole
  0-100%; AudioForge never over-amplifies.
- Speaker test tones (220-4000 Hz, left/right/both), generated locally,
  gain hard-capped at 15%, with a stop button and three-second limit.
- Microphone level meter that requests the microphone only after an
  explicit click, analyses audio locally, and never records or saves it.
- Audio report export as text or JSON, generated in the main process.
- Hamburger navigation with Back/Close, animations with reduced-motion
  support, and layouts tested from phone to desktop widths.

## Safety model

- Sandboxed renderer (`contextIsolation`, no Node integration), a narrow
  preload bridge, validated IPC, and a Content Security Policy with
  `connect-src 'none'`. AudioForge makes no network connections.
- `pactl` runs through `execFile`-style spawn with fixed argument
  arrays: never a shell, never string-built commands. Device names that
  do not match a strict safe pattern are display-only.
- If `pactl` is missing or the audio server does not answer, AudioForge
  fails closed: it explains the problem and changes nothing.
- Single-instance, tracked child processes killed on quit, no zombie
  processes, timers, or audio nodes left behind.

## Requirements

- Linux x86_64 with a PipeWire or PulseAudio user session.
- `pactl` on PATH (the `pulseaudio-utils` package; the deb declares it).

## Install

Download the AppImage or deb from the release assets, verify it against
`SHA256SUMS`, then run the AppImage or install the deb with your package
manager. Builds are unsigned; verify the checksum before running.

## Development

```sh
npm install
npm test        # unit tests against a mock pactl (real audio untouched)
npm run simulate
npm start
npm run dist:linux
```

See [GUIDE.md](GUIDE.md) for the user guide and
[docs/LESSONS.md](docs/LESSONS.md) for engineering notes.

## License

Proprietary A.R.J license. See [LICENSE](LICENSE). Copyright (c) A.R.J.
All rights reserved.

## Download

AudioForge 1.0.1 for Linux x86-64 (AppImage and `.deb`, unsigned) is published by
A.R.J at https://github.com/ARJ-CODEX/audioforge/releases — download the
`AudioForge-1.0.1-linux-x86_64.AppImage` or `AudioForge-1.0.1-linux-amd64.deb` asset
and verify it against the release `SHA256SUMS` file before running.

## Closing the app

Closing the AudioForge window always asks first: choose **Stay** to keep using
the app, or **Exit** to close it. Stay is the safe default. If unsaved data
or a running operation could be affected, the dialog says exactly what will
happen before you decide, and cleanup runs only after you confirm Exit, so
no helper processes or timers are left behind.
