# AudioForge 1.0.3 — Release Notes

Release date: December 28, 2026
Owner and author: A.R.J

- Card profile switching, per-device port selection, move-stream routing to another output, and stereo left/right balance, all through the preview-and-confirm flow with read-back verification.
- Presets (scenes): default devices plus every volume/mute stored locally, applied as one previewed plan with honest partial-failure reporting, with JSON export/import and merge counts.
- Search in Devices and App Streams, including right-to-left names.
- Unreported volume is shown as unreported instead of 0%; invalid percent and speaker-test volume input is refused instead of silently corrected.
- A.R.J link icons in the menu and in a fixed bottom bar above © A.R.J.

Assets: `AudioForge-1.0.3-linux-x86_64.AppImage`, `AudioForge-1.0.3-linux-amd64.deb`, and `SHA256SUMS`. Builds are **unsigned**; verify the checksums before running. Existing settings and user data are preserved.

---

# AudioForge 1.0.2 — Release Notes

Release date: December 18, 2026
Owner and author: A.R.J

Scrollability audit fix: the navigation drawer now scrolls internally (`overflow-y: auto`), so menu items below the window height are reachable at short window heights and larger font sizes. The confirmation modal now caps its height at 88vh and scrolls internally, so a tall dialog can no longer clip its buttons off-screen. No other behaviour changed in this release.

Assets: `AudioForge-1.0.2-linux-x86_64.AppImage`, `AudioForge-1.0.2-linux-amd64.deb`, and `SHA256SUMS`. Builds are **unsigned**; verify the checksums before running. Existing settings and user data are preserved.

Honest limits: this build was tested with the automated test suite and packaged-build verification in the build environment; real Ubuntu desktop hardware testing is still pending.

---

# AudioForge 1.0.1 — Release Notes

Release date: December 17, 2026
Owner and author: A.R.J

Back/close law update: closing the window now asks Stay/Exit first (Stay is the default), with stronger wording naming anything unsaved or still running (volume sliders you changed but have not applied — manual Refresh also asks before discarding them). Cleanup runs only after Exit is confirmed, so no zombie or orphaned processes are left behind. Internal navigation stays immediate unless unsaved data or a running operation would be affected.

Hardening in this build: pactl commands now run in their own process group and are terminated as a group on timeout or exit, so no helper process can hang or outlive the app; the settings file write can no longer be redirected through a planted symlink.

Permanent-test audit: audio changes now run one at a time in the main process and are verified by read-back, device/stream caps report truncation, and auto-refresh no longer rebuilds controls under keyboard focus.

Assets: `AudioForge-1.0.1-linux-x86_64.AppImage`, `AudioForge-1.0.1-linux-amd64.deb`, and `SHA256SUMS`. Builds are **unsigned**; verify the checksums before running. Existing settings and user data are preserved.

---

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
