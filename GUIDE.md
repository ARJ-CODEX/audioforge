# AudioForge Guide

Owner: A.R.J. AudioForge 1.0.3 for Linux x86_64 (AppImage and deb,
unsigned). English (en-US) throughout.

## Setup

1. Make sure PipeWire or PulseAudio is running in your user session and
   `pactl` is installed (`pulseaudio-utils` package on Ubuntu; the deb
   declares this dependency).
2. Verify the download against `SHA256SUMS`, then run the AppImage or
   install the deb.
3. Open AudioForge. The Overview shows your default output and input,
   sample rate, device counts, and playing application streams. If the
   audio server cannot be reached, AudioForge says so and changes
   nothing; install `pactl` or start your audio session, then press
   Try again.

## Overview

Cards summarise the default output and input volume, the default sample
rate, device and stream counts, and the server name. Export report
(text or JSON) writes a full snapshot of server, devices, cards, and
streams to a file you choose.

## Devices

Output devices (sinks) and input devices (sources) list state,
description, device name, sample specification and rate, channel map,
active port, volume, and mute. Move a slider or type a percent, then
press Apply volume. Mute/Unmute and Make default work the same way:
a preview dialog shows exactly what will happen and the `pactl` command
that will run. Apply change executes it once; Cancel discards it.
Volume is bounded to a whole 0-100%; AudioForge never over-amplifies,
although it reports higher values set by other tools honestly.
Monitor sources (loopbacks of an output) are hidden unless enabled in
Settings. Devices with ports (speakers, headphones, line out) have a
port selector; unplugged ports are shown unavailable and cannot be
chosen. Stereo devices have left/right balance controls, each bounded
to 0-100%. The search box filters devices by name, port, or state,
including right-to-left names. A device whose volume is not reported
says so instead of showing a guessed 0%.

## App Streams

Each playing application appears as a sink input with its media name,
target sink, sample rate, volume, and mute. Corked streams are paused
by the server. Volume and mute changes use the same preview-and-confirm
flow as devices.

## Cards

Sound cards show the active profile, available profiles, and ports.
Switch a card profile from the Profile selector with the usual
preview-and-confirm flow; unavailable profiles cannot be chosen.
Switching a profile can remove and recreate that card's devices, and
AudioForge verifies the new profile by reading it back. Ports are
switched per device in Devices.

## Presets

A preset remembers your default output and input plus every device
volume and mute, stored only on this device (up to 50 presets). Save
current state captures the setup you have now under a name you choose.
Apply preset previews every change first, verifies each one by reading
the state back, names devices that are not present instead of silently
skipping them, and reports any failure honestly — a preset that only
partly applied is never reported as success. If the audio state changed
since the preview, applying is refused and you preview again. Presets
export and import as JSON; importing replaces a preset with the same
name and reports how many were added, replaced, or skipped at the
limit. Invalid or oversized import files change nothing.

## Speaker & Mic Test

Speaker test plays a generated sine tone (220, 440, 880, 1000, or
4000 Hz; left, right, or both channels) for three seconds. Gain is
hard-capped at 15% (configurable lower in Settings) and Stop ends the
tone immediately.

Microphone test shows a live level meter. The microphone is requested
only when you press Start microphone test. Audio is analysed locally,
never recorded, never saved, and never sent anywhere. Stop releases the
microphone immediately; leaving the view or closing the app also stops
it.

## Settings

Reduce motion, show monitor sources, automatic refresh every five
seconds (paused while you edit a slider or a preview is open), and the
speaker-test volume cap. Settings are stored only on this device.

## Data safety

AudioForge works fully offline with no telemetry. It runs `pactl` with
fixed argument arrays, never a shell. Device names outside a strict
safe pattern are display-only. `pactl` is resolved only from trusted
system directories, never through the inherited PATH, and loader
variables such as LD_PRELOAD are stripped before it runs. Changes
require a preview plan with a single-use, two-minute token; if the
current value or the target identity changed since the preview, the
change is refused, and every applied change is verified by reading the
state back. Report exports are written atomically and disclose any
truncated lists. If `pactl` is missing or the server
does not answer, AudioForge fails closed and changes nothing.

## Troubleshooting

- "Audio server unavailable": install `pulseaudio-utils` so `pactl`
  exists, and confirm PipeWire or PulseAudio runs for your user.
- A device is missing: check its card profile in Cards, its hardware
  mute switch, and whether it is a monitor source hidden by Settings.
- A preview is refused as stale: another tool changed the value;
  refresh and preview again.
- No sound from the tone: check the default output, its mute state,
  and the channel selection; the tone is intentionally quiet (15% cap).
- Microphone meter stays at zero: confirm the default input, unmute
  it, and grant microphone permission when asked.

## Platform notes

Linux x86_64 only in this release. Bluetooth and USB devices appear as
ordinary sinks and sources when the server exposes them. Builds are
unsigned; verify `SHA256SUMS` before running.

## Pro & Sponsor

This release is fully usable. A Pro tier and sponsorship path are
planned architecture only: no checkout and no wallet address exist yet.
Only trust Pro or sponsor details published in the A.R.J project
repository.

## Closing the app

Closing AudioForge always asks first: choose Stay to keep using the app, or Exit to close it. If something could be lost or interrupted — for example volume sliders you changed but have not applied — manual Refresh also asks before discarding them — the dialog says exactly what will happen before you decide. Stay is the safe default. Cleanup runs only after you confirm Exit, so no helper processes, timers, or half-finished operations are left behind. Moving between views inside the app stays immediate unless unsaved data or a running operation would be affected.
