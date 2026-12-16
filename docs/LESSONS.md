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
