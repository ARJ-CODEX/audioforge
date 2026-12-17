# Lessons — AudioForge

Owner: A.R.J. Recorded during the 1.0.0 build and reused in later apps.

## Audio control safety

- Preview-then-confirm with a single-use, expiring plan token is the
  right shape for system changes: the preview validates against a fresh
  snapshot, and confirmation re-reads state and refuses when the value
  moved since the preview (stale), so a slider drag can never apply a
  change the user did not see.
- Bound volume to a whole 0-100% in the validator, not the UI. A UI-only
  bound is bypassable through IPC; `Number(null) === 0` also slipped a
  null volume through until the validator required a real number type.
  Caught by unit tests; fixed in `core.js`.
- Report over-amplified values (>100%) honestly but never set them.
  Other tools can raise a device above 100%; hiding that would mislead,
  and matching it would break the no-over-amplify rule.
- Device names from `pactl` are untrusted text. A strict charset
  (letters, digits, dot, dash, underscore, colon; no leading dash, no
  `..`) decides controllability; anything else renders read-only.
  Argument arrays via spawn, never a shell, remove the injection class
  entirely.
- Fail closed when `pactl` is missing: an explicit unavailable state
  with recovery steps beats empty lists that look like "no devices".

## Microphone and tone testing

- Request the microphone only from the click handler, audio-only, and
  stop every track on stop, view change, and unload. In the main
  process, grant only `media` permission requests whose media types are
  exclusively audio; deny everything else.
- Connect the mic source to an analyser only, never to the destination
  and never to a recorder: the level meter cannot echo or save audio
  by construction.
- Cap test-tone gain in settings validation (15%) and again at playback,
  ramp gain in and out to avoid clicks, auto-stop after three seconds,
  and keep a visible Stop button.

## Parsing pactl

- Long-format `pactl list` blocks mix top-level keys, a `Properties:`
  section, and nested `Ports:`/`Profiles:` sections. Anchoring
  top-level keys to at most one leading tab keeps nested lines from
  overwriting fields such as `Active Port`.
- Profile and port names contain colons and plus signs
  (`output:analog-stereo+input:analog-stereo`); the parser regex must
  allow those characters and anchor on the trailing parenthesised
  counts instead of the first colon.

## Testing

- A stateful mock `pactl` runner injected into the engine exercises the
  real plan/confirm code paths with zero risk to real audio. The
  simulation drives 2,000 randomized volume/mute/default/cancel/stale/
  expired/hostile operations and asserts write counts and bounds after
  every step.
- Hostile seeded names (`<script>...`) in the UI smoke prove rendering
  uses textContent; the literal string must appear and no script node
  may exist.
- Auto-refresh must pause while a slider is dirty or a preview modal is
  open, otherwise re-rendering yanks controls away mid-edit.

## Icon

- Inset the glossy black frame to about 75% of the canvas with
  transparent margin so circle/squircle/rounded launcher masks never
  crop it; verify with mask and small-size checks (96/64/48/32 px) and
  a no-white-pixel scan. Composite the gloss sheen with alpha multiply;
  pasting with a mask would erase the frame fill.

## Packaging

- The first deb build failed after about thirty minutes: fpm stages the
  package in `/tmp`, which is a 512 MB tmpfs shared with parallel builds,
  and `tar` died when it filled. Rebuilding the deb with `TMPDIR` inside
  the workspace fixed it. Set a workspace `TMPDIR` for electron-builder
  whenever other builds may be running.

## Back/close law (2026-12-17, 1.0.1)

- Root window close previously exited silently. The main process now intercepts `close` (`preventDefault`), asks the renderer for unsaved/running state via `window.__arjCloseState()`, merges main-process state, and shows a native Stay/Exit dialog with Stay as default/cancel. At-risk state for AudioForge: volume sliders you changed but have not applied — manual Refresh also asks before discarding them.
- Cleanup (child processes, timers, auto-revert/restore where applicable) runs only after Exit is confirmed; a second close attempt while the dialog is open is ignored, and a renderer that does not answer within 1.5 s still gets the plain Stay/Exit prompt.
- Lesson: never let `before-quit` cleanup double as the exit prompt — by then the window is already gone and the user had no choice. Prompt first, clean up second.

## Similar-bugs audit (2026-12-17, GameBoostForge MiniMax patterns)

- Spawn wrapper: the pactl runner settled only on `close`, so a
  grandchild inheriting the pipes could hang it after pactl exited, and
  the timeout/kill paths only signalled the direct child. Fix: `spawn`
  detached in its own process group, settle on `exit` with a short drain
  grace, terminate the whole group (SIGTERM, SIGKILL, hard settle) on
  timeout/quit, and reap leftover group members on exit. Real
  grandchild-pipe, stubborn-timeout, and kill-all tests added.
- CSP bars were already correct: volume and microphone bar widths are
  CSSOM assignments, which `style-src 'self'` allows; a regression test
  now bans inline style attributes so this cannot regress.
- Atomic settings write used a fixed `.tmp` path that a planted symlink
  could redirect; it now uses a unique tmp name opened with `wx`.
- Checked and absent: no crash-recovery journal exists to overwrite
  (plans are in-memory, single-use, expiring, staleness-rechecked); no
  auto-restore/revert timer (auto-refresh is a repeating interval that
  retries, not a one-shot); no renderer-supplied file path (export is
  dialog-only, kind is an enum); no first-item-only read-back (confirm
  returns a full fresh snapshot of every sink/source/stream).

- **Overflow audit 2026-12-17:** `.muted`/`.small` text (sample/channel line, stream media name, active profile) had no `overflow-wrap`, so long unbroken device/profile tokens overflowed devices/streams/cards at 800px and below. Fix: appended overflow guard to
  `style.css` (`overflow-wrap:anywhere` on headings/card values/muted text/kv
  labels, `word-break:normal` on card values, wrapping pills, `min-width:0`
  / `min-width:min(220px,100%)` on flex/grid children, `max-width:100%` on
  gauge name/media/controls). Regression: `tools/ui-smoke.js` now audits every
  view at 800x600, 1024x768 and 1280x800 at default root font and root
  font-size 22px with hostile long unbroken names/numbers in
  `tools/ui-stub-preload.js`, asserting document scrollWidth, visible element
  bounding boxes inside the viewport, text containers not overflowing
  (ellipsis/scroll wrappers allowed), and big numbers/gauges inside their
  cards; failures save screenshots to
  `~/workspace/desktop-overflow-audit-2026-12-17-shots/<app>/`. Also: xvfb
  `setSize` races (renderer briefly at innerWidth 0) caused false overflow
  failures; the smoke now polls `innerWidth` before measuring.

- **Permanent-test audit group D 2026-12-17:** no main-process claim
  (concurrent confirms could both pass the staleness check), confirm
  returned a snapshot but never verified the intended value, device/stream
  caps were silent, and 5s auto-refresh rebuilt interactive lists under
  keyboard focus. Fix: claim before token consumption, read-back verify
  intended volume/mute/default, truncated/totals + warnings, signature
  guard + focus-in-lists auto-refresh skip. Regression:
  `tests/permanent-audit.test.mjs`. Real PipeWire/PulseAudio untested.
