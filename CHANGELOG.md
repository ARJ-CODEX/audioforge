# Changelog

## 1.0.3 — December 28, 2026

- Card profile switching, per-device port selection, move-stream routing
  to another output, and stereo left/right balance — all through the
  preview-and-confirm flow with read-back verification.
- Presets (scenes): default devices plus every volume/mute stored locally,
  applied as one previewed plan with honest partial-failure reporting,
  JSON export/import with merge counts.
- Search in Devices and App Streams, including right-to-left names.
- Unreported volume is shown as unreported instead of 0%; invalid percent
  and speaker-test volume input is refused instead of silently corrected.
- A.R.J link icons in the menu and in a fixed bottom bar above © A.R.J.

## 1.0.2 — December 18, 2026

- Scrollability audit fix (2026-12-18): the navigation drawer now scrolls internally (`overflow-y: auto`), so menu items below the window height are reachable at short window heights and larger font sizes. The confirmation modal now caps its height at 88vh and scrolls internally, so a tall dialog can no longer clip its buttons off-screen.
- Guide and version references updated. Native Linux AppImage and `.deb` rebuilt, unsigned, with SHA256SUMS. Real Ubuntu desktop hardware testing is still pending.

## 1.0.1 — December 17, 2026

- Back/close law: closing the window now asks Stay/Exit first (Stay is the default), with stronger wording naming anything unsaved or still running (volume sliders you changed but have not applied — manual Refresh also asks before discarding them). Cleanup runs only after Exit is confirmed, leaving no zombie or orphaned processes.
- Internal navigation stays immediate unless unsaved data or a running operation would be affected.
- Hardening in this build: pactl commands now run in their own process group and are terminated as a group on timeout or exit, so no helper process can hang or outlive the app; the settings file write can no longer be redirected through a planted symlink.
- Permanent-test audit: audio changes now run one at a time in the main process and are verified by read-back, device/stream caps report truncation, and auto-refresh no longer rebuilds controls under keyboard focus.
- Guide updated in the app and in GUIDE.md. Native Linux AppImage and `.deb` rebuilt, unsigned, with SHA256SUMS.


Owner: A.R.J.

## 1.0.0

- Initial Linux release: devices, cards, app streams, preview-and-confirm
  volume/mute/default control, speaker and microphone tests, report
  export, in-app guide, AppImage and deb assets.
