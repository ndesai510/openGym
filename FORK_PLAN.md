# FORK_PLAN — openGym fork: camera tracking + machine metrics

## What this fork is

Fork of openGym (AGPL-3.0) adding: (1) camera-based rep counting and form cues
for strength work, (2) live machine metrics for an Echelon EX-series bike and a
Concept2 PM5 rower, (3) a YouTube video layer for cardio sessions.

Runtime target: PWA in Chrome on an Android phone (on a tripod for strength;
BLE to the machines for cardio). Capacitor APK later — Web Bluetooth requires
Chrome, not a WebView.

Git discipline: main tracks upstream; feature branches per task
(phase<N>/task-<n>-<slug>); verifier sign-off before merge; minimal,
module-gated diffs so upstream rebases stay easy (endgame: upstream PR).

## Hardware & constraints

- Echelon EX-series (motorized): proprietary BLE, NOT FTMS. Decoder references:
  just-believe-fitness (MIT; EX-series + Connect Sport; offline 0xF0 0xE0
  unlock) and Telo Ride. Power is ESTIMATED from cadence x resistance (lookup
  + flywheel curve) — fine for zones, not lab-grade. Motorized = resistance
  control possible → ERG-style auto intervals. Fallback: QZ bridge.
- Concept2 PM5: ergarcade/pm5-base — dependency-free JS, BLE + USB HID +
  mock transport (mock replays recorded workouts → build without the rower
  present). True watts/pace/stroke rate/distance/HR. Verify its licence before
  vendoring.
- Web Bluetooth: Chrome/Edge on desktop + Android only (no iOS/Firefox).
- getUserMedia + Web Bluetooth both require a secure context (HTTPS/localhost)
  → phone access needs LAN HTTPS or Tailscale (openGym docs cover both).
- Machines take one app connection at a time: close Echelon app / ErgData.

## Licences & ToS

- Fork stays AGPL-3.0. Gym Visual exercise media: non-commercial forks may keep
  it unmodified with notice; commercial would need a separate licence.
- MediaPipe: Apache 2.0 (compatible). just-believe-fitness: MIT (attribute).
- YouTube: official IFrame embeds only — no downloading/re-hosting; embeds need
  no API key; Data API curation is quota-bound (10k units/day, search = 100).

## Feature placement

New functionality lands as openGym modules via the documented path:
frontend/src/lib/modules.js (MODULES + presets), modules-copy.js + locales,
MODULE_KW, gated by isOn() in views. Planned modules: "camera" (Phase 1),
"machines" (Phase 2), video attach rides on sessions (Phase 3). Module off =
zero behaviour change. Counting/decoding cores stay pure TypeScript (no DOM /
MediaPipe / BLE imports) so they are unit-testable and run in openGym CI.

## Phases & tasks

### Phase 0 — Fork & scaffold

- 0.1 GitHub fork; clone; remotes (origin = fork, upstream = openGym)
- 0.2 AGENTS.md + this file committed
- 0.3 Dev env: docker compose up; frontend dev server; existing test suites
      (frontend, api, mcp) green as baseline
- 0.4 "Camera tracking" module stub: toggle in Settings → Modules, defaults
      follow the repo convention (missing choice = on; excluded from the
      minimal presets), no surfaces yet
- Acceptance: stack runs, tests green, toggle present, zero change when off.

### Phase 1 — Camera rep counting (strength)

(Orchestrator regrouping: 1.1's pure parts + 1.2 + 1.3 ship as one developer
task, "Phase 1A — tracking core": coordinate conversion, angle math, EMA, the
state machine, gating and per-side choice, and the five exercise configs — all
pure TS/JS with synthetic fixtures, no browser and no MediaPipe imports. The
MediaPipe Tasks Vision wrapper and webcam glue move into 1.4.)

(Phase 1A merged — verifier APPROVE, carry-forward notes: dwell is
frame-counted by spec, so its latency is rate-dependent; plank must route to
openGym's timed-exercise path in 1.5; a mid-rep side handover intentionally
orphans the old side's in-progress rep from the surfaced count.)

(Phase 1B merged — verifier APPROVE. Carry-forwards for 1.5:
- Event contract: views consume the core's stream as-is (phase/rep/cue/gap/
  side-switch); cue keys are stable (go-deeper, lock-out, step-back-into-frame
  + depthPct); CUE_COPY in CameraTracking.jsx is the key→t() map toasts should
  reuse, not re-derive.
- Log sets from snapshot.reps (the surfaced count; per-side totals live in
  channels[side].reps). createPoseSession(config, options?) takes
  RepCounterOptions for per-workout tuning.
- Detector lifecycle is per screen-mount (cached across Start/Stop, closed on
  unmount). 1.5 decides shared-app-wide vs per-mount for the workout screen.
- Two narrow async-after-unmount leaks in CameraTracking.jsx start()
  (verifier-approved, non-blocking): unmount during the first model load leaves
  the detector unclosed; unmount while openCamera is pending leaves the camera
  on. Fix with an alive flag checked after each await + openCamera stopping the
  tracks when the srcObject assignment fails; pin both with tests.
- Plank (kind 'hold') routes through openGym's timed-exercise path. bandOf is
  display-only — never for logging decisions.
- A video track ending mid-set currently freezes the readouts without a cue —
  add a track-ended listener → stop + error state.
- The ~20 MB mediapipe assets ride in the PWA and future APKs; an upstream PR
  would want git-lfs or a build-time fetch (NOTICE + offline loader survive
  that switch).)

- 1.1 Pose engine: MediaPipe Tasks Vision PoseLandmarker (lite), webcam mode,
      landmarks converted to PIXEL space before any angle math (MediaPipe
      normalises x by width, y by height — the classic bug), visibility scores.
      Fixture-based unit tests.
- 1.2 Rep-counter core (pure TS): joint angle atan2(|cross|, dot); EMA
      smoothing weighted by real frame interval; hysteresis FSM with dead band;
      3-frame dwell; visibility gating (>= 0.5, bridge gaps <= 15 frames,
      abandon longer); per-side choice with 0.15 switch margin; rep counts on
      return to rest; partial reps produce a cue, never a count. Synthetic
      angle-sequence tests (highest-value suite).
- 1.3 Exercise configs (starting thresholds, tunable later): squat (knee,
      rest >= 160 / active <= 100), push-up (elbow, >= 155 / <= 95), bicep
      curl (elbow, >= 150 / <= 55, per arm), jumping jack (shoulder, <= 45 /
      >= 120, both arms), plank (timed hold via openGym's timed-exercise path).
      Per-exercise camera-position tips.
- 1.4 Camera UI: getUserMedia with permission + secure-context handling;
      mirrored preview; skeleton overlay faded by confidence; live angle gauge,
      phase, rep count, set timer; "step back into frame" guidance.
- 1.5 Workout integration: camera-tracked exercises count reps live and log
      sets into the normal session flow (progression, history, muscle map
      untouched); form cues as toasts; manual logging still available.
- 1.6 On-device acceptance (manual): phone on tripod, Chrome PWA over HTTPS;
      all five exercises count correctly in real sets; verify no frame leaves
      the device. Watch list (1C verifier): the session panel's single-camera
      owner means another app that opened the camera first can "steal" it
      mid-session; focus mode has no tracking panel; the practice screen's
      plank note is stale now that workout logging exists (bundle a small copy
      fix with 1.6 feedback). Freeze-fix verifier findings (same batch): a
      stale cue toast can linger after a live exercise switch (one-line
      setCue(null)); unmount-during-release-wait is unpinned by tests; the dev
      log shows a React duplicate-key console error worth chasing.

### Phase 2 — Machine metrics (cardio)

- 2.1 PM5 integration: vendor pm5-base; connect flow; parse distance/pace/
      watts/stroke rate/HR; develop against PM5Mock first; rowing tiles.
- 2.2 Echelon integration: port just-believe-fitness decoder (MIT, attribute);
      EX-series auth (offline unlock); cadence/resistance/speed; power
      estimation tables; verify on the real bike.
- 2.3 "Machines" module: connect + live HUD during cardio sessions (cadence,
      est. power, HR if a strap is present, distance, pace); one-connection
      guidance in UI; sessions log metrics into openGym history.
- 2.4 Resistance control (EX motorized, opt-in): ERG-style auto intervals from
      the session plan; safety limits, manual override always available.
- 2.5 Export: Strava path already exists in openGym (#478); TCX/FIT later.
- Acceptance: HUD + logging on real PM5 and real Echelon; ERG opt-in and safe.

### Phase 3 — YouTube video layer

- 3.1 Attach curated videos (ID + optional segments/timestamps) to cardio
      sessions/routines; hand-picked list first, Data API search later.
- 3.2 IFrame API player in the workout screen; play/pause/seek synced to the
      session timer; drift resync (> 2 s → seekTo); graceful fallback for
      embed-disabled videos.
- 3.3 Interval overlay: video + openGym interval structure (time/AMRAP/EMOM);
      segment-locked advancement as a later option.

### Phase 4 — Camera for cardio (optional, later)

- Cadence fallback from ankle-orbit tracking (angular velocity of ankle about
  the bottom bracket, filtered); bike-fit posture (knee extension, torso angle
  from side video); rowing form research later.

## Workflow

Orchestrator breaks each phase into tasks with acceptance criteria → developer
implements on a feature branch (code + unit tests + docs, small commits) →
verifier reviews the diff against acceptance criteria, coverage and openGym
conventions → issues bounce to developer; approved merges to main → phase gate
is a real-device test. Phase 1's gate is the phone-tripod acceptance (1.6).

## Open items

- ~~Public fork vs private repo~~ — resolved: public fork at
  github.com/ndesai510/openGym (`origin`); `upstream` tracks DuarteSantos8.
- pm5-base licence check before vendoring.
- Phone HTTPS method: LAN cert vs Tailscale (decide by Phase 1.6).