// The workout session's camera tracker (FORK_PLAN 1.5): a planned exercise the camera module
// counts gets a live counter right inside its block — the pose session fed by the browser glue,
// the core's event stream surfaced as the count and as cue toasts, and the set logged through the
// session's own tick: the parent's onLogSet writes the count into the row and runs the ordinary
// toggle, so rest, progression, history and the muscle map read a camera-set exactly as they read
// any logged set. Manual logging stays: the row's checkbox works at any time, and when it ticks
// the set being counted, this counter starts the next one fresh.
//
// The design decisions, kept here because a verifier reads them:
//   - exercise ↔ config mapping: the tracking configs carry optional catalogue links
//     (lib/tracking-exercises.ts); the parent resolves the entry's id through trackingForExercise.
//     The pure core imports no catalogue — ids are data, resolved in this view layer.
//   - detector lifecycle: per panel mount, the practice screen's rule — loaded on the first Start,
//     cached across Stop/Start, closed on unmount. The session's panels are short-lived and the
//     model + wasm ride the service-worker cache, so a new mount re-inits the delegate, it does not
//     re-download; an app-wide detector would hold GPU/wasm memory after the last session with no
//     clean release point in an SPA.
//   - one camera at a time: the module-level owner below — starting a tracker stops the one
//     running in another block, so two panels never fight over the device.
//   - unmount safety and a track that ends mid-session: the same alive-flag and ended-listener
//     pattern as the practice screen (the 1B holes and carry-forward), written here once more
//     because this panel is a second surface with its own mount life.
//   - camera facing (1.6 gate feedback): front by default, and the practice screen's flip control
//     on the same guarded path — live, the stream comes fully down, the hardware's release is
//     awaited (waitForCameraRelease: Android's stop() is asynchronous, and an immediate reopen can
//     race it), and start() reopens on the other camera; idle, the selection waits for the next
//     Start. The panel has no mirror toggle of its own, so a reopen's reported facing simply
//     re-decides the mirror.
//   - no in-panel exercise switch: a block's panel counts one planned exercise — the config is a
//     prop, and moving to another block is a new panel — so the practice screen's switch-while-live
//     freeze (1.6 gate) has no here-analog; what the panel shares is the serialized stop path and
//     the first-frame gate on every open, so a Start after a Stop or a flip cannot race a release.
//     One camera at a time still hands the device over on open-before-owner-stop: when the other
//     panel's stream is live, this panel's open can be refused by the device — the panel says so
//     and the reader stops the other one; reordering would trade that for killing the live panel
//     before knowing the new open succeeds, which is the worse failure.
//   - a timed hold (plank) gets no rep counter: openGym's timed-exercise path logs the hold — the
//     row's play button runs the clock and the seconds held are what lands in the row. The panel
//     is the camera preview plus the tip, so the form is watched while the hold runs.
//   - RepCounterOptions ride through createPoseSession(config, options): the panel takes them as a
//     prop for per-workout tuning; nothing tunes them yet, so the defaults stand.
//   - bandOf is display-only and is not read here at all: the logged count is the core's surfaced
//     reps (snapshot.reps), never a zone reading.
import { useEffect, useRef, useState } from 'react'
import { t } from '../lib/i18n.js'
import { fmtClock } from '../lib/calculators.js'
import { useUI } from '../store/useUI.js'
import Icon from './Icon.jsx'
import { Button } from './ui.jsx'
import { createPoseSession } from '../lib/pose-session.ts'
import { cameraBlock, loadPoseDetector, openCamera, runPoseLoop, stopCamera, waitForCameraRelease } from '../lib/camera-pose.ts'
import { CUE_COPY, ERROR_COPY, EXERCISE_COPY } from '../lib/tracking-copy.js'
import { isWarmupRow, isSideSet } from '../lib/workout-model.ts'
import '../views/CameraTracking.css'

// One camera at a time in the session: the block whose tracker is live owns it, and starting
// another stops the first. Module state on purpose — the panels are siblings, not parent/child.
let liveOwner = null

/** The first set this tracker would count and log: the first open work set, per-side rows and
 *  warm-ups out (a per-side row's two halves are two ticks, not one counted set). */
const firstOpenWorkSet = sets =>
  sets.findIndex((s, i) => !s.done && !isWarmupRow(s) && !isSideSet(s))

export default function CameraSetTracker({ sets, config, options = {}, onLogSet }) {
  const hold = config.kind === 'hold'
  // idle → loading → live; error carries the code the shared copy speaks.
  const [status, setStatus] = useState('idle')
  const [errCode, setErrCode] = useState(null)
  const [mirror, setMirror] = useState(false)
  const [readout, setReadout] = useState(null)
  const [countFor, setCountFor] = useState(null)
  const videoRef = useRef(null)
  const detectorRef = useRef(null)   // loaded on the first Start, kept across Stop/Start, closed on unmount
  const sessionRef = useRef(null)
  const streamRef = useRef(null)
  // A camera release still in flight (track.stop() is asynchronous on Android): the next Start
  // waits it out rather than racing it with an open that can fail, or come back a stream that
  // never delivers frames — the frozen preview of the 1.6 gate.
  const releaseRef = useRef(null)
  const stopLoopRef = useRef(null)
  const trackRef = useRef(null)
  const aliveRef = useRef(false)
  // The camera the next Start — or a flip — asks for: front by default, the way the reader tracks
  // themselves on screen (1.6 gate feedback).
  const facingRef = useRef('user')
  // This panel's identity for the single-camera owner, with its stop hung on it so another panel
  // taking the camera can bring this one down through its own latest stop().
  const selfRef = useRef(null)
  if (!selfRef.current) selfRef.current = { stop: null }
  selfRef.current.stop = () => stop()

  // The loop holds one session reference for its life; this proxy routes every feed and snapshot
  // to the session of the set being counted, so logging a set swaps the counter over without
  // restarting the camera or the loop.
  const proxyRef = useRef(null)
  if (!proxyRef.current) {
    proxyRef.current = {
      feed: (...a) => (sessionRef.current ? sessionRef.current.feed(...a) : []),
      snapshot: () => (sessionRef.current ? sessionRef.current.snapshot() : null),
    }
  }

  // The set being counted is logged — by this panel or by the row's own checkbox: the next open
  // work set takes over with a fresh session, so its count starts at zero, not at the last set's
  // total. A hold has no set being counted; nothing to follow here.
  useEffect(() => {
    if (hold || status !== 'live') return
    const row = countFor != null ? sets[countFor] : null
    if (row && row.done) {
      const next = firstOpenWorkSet(sets)
      setCountFor(next >= 0 ? next : null)
      sessionRef.current = createPoseSession(config, options)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sets, status, countFor])

  // The track's ended listener: one stable identity for the panel's whole life —
  // removeEventListener only takes it off when handed the very function addEventListener got —
  // doing the latest work through the ref below. The guards (the panel is alive, the stream is
  // still ours) make an ended event that lands after a stop a no-op, not an error.
  const endedNowRef = useRef(null)
  endedNowRef.current = () => {
    if (!aliveRef.current || !streamRef.current) return
    unwatchTrack()
    tearDown()
    setErrCode('track-ended')
    setStatus('error')
  }
  const endedListenerRef = useRef(null)
  if (!endedListenerRef.current) endedListenerRef.current = () => endedNowRef.current()
  const watchTrack = stream => {
    unwatchTrack()
    const track = stream.getVideoTracks()[0]
    if (!track || typeof track.addEventListener !== 'function') return
    trackRef.current = track
    track.addEventListener('ended', endedListenerRef.current)
  }
  const unwatchTrack = () => {
    if (trackRef.current) { trackRef.current.removeEventListener('ended', endedListenerRef.current); trackRef.current = null }
  }

  // Loop, camera, session and the ownership down together: stopping (or the panel going away with
  // the block) takes the camera light with it and hands the device to nobody. The video element
  // lets go of the stream at the same time — a stopped stream left attached is a frozen last frame
  // on the stage, the visible half of the 1.6 exercise-switch freeze.
  const tearDown = () => {
    if (stopLoopRef.current) { stopLoopRef.current(); stopLoopRef.current = null }
    unwatchTrack()
    stopCamera(streamRef.current)
    streamRef.current = null
    sessionRef.current = null
    const video = videoRef.current
    if (video) video.srcObject = null
    if (liveOwner === selfRef.current) liveOwner = null
  }
  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      tearDown()
      if (detectorRef.current && detectorRef.current.close) detectorRef.current.close()
      detectorRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** One frame: the readouts refresh on the core's snapshot, and the newest cue of the frame is
   *  toasted through the shared CUE_COPY — the practice screen's words, never re-derived here. */
  const handleFrame = events => {
    const session = sessionRef.current
    if (!session) return
    setReadout(session.snapshot())
    let lastCue = null
    for (const e of events) if (e.type === 'cue') lastCue = e
    if (lastCue) {
      const say = CUE_COPY[lastCue.cue] ? CUE_COPY[lastCue.cue]() : lastCue.cue
      useUI.getState().toast(lastCue.depthPct != null ? `${say} · ${lastCue.depthPct}%` : say)
    }
  }

  const start = async () => {
    const block = cameraBlock()
    if (block) { setErrCode(block); setStatus('error'); return }
    setStatus('loading')
    setErrCode(null)
    try {
      // A camera release still in flight (a Stop, or a flip, a moment ago) is waited out first:
      // an open that races Android's async release can fail, or come back a stream that never
      // delivers frames. The wait is bounded, and openCamera's first-frame gate is the backstop.
      const pending = releaseRef.current
      if (pending) {
        releaseRef.current = null
        await pending
        // The panel went away while the release was awaited: nothing was opened for it to answer to.
        if (!aliveRef.current) return
      }
      // A hold previews only: no model, no loop, no session — the row's play button runs the clock.
      if (!hold && !detectorRef.current) {
        const detector = await loadPoseDetector()
        // The panel went away while the model loaded: the detector that just arrived is closed on
        // the spot, never assigned to a ref nobody reads (the practice screen's hole 1).
        if (!aliveRef.current) { if (detector && detector.close) detector.close(); return }
        detectorRef.current = detector
      }
      const opened = await openCamera(videoRef.current, facingRef.current)
      // The panel went away while the camera opened: the stream that just arrived is stopped on
      // the spot, so the camera light never outlives the block (hole 2).
      if (!aliveRef.current) { if (opened.ok) stopCamera(opened.stream); return }
      if (!opened.ok) { setErrCode(opened.code); setStatus('error'); return }
      streamRef.current = opened.stream
      watchTrack(opened.stream)
      // One camera at a time: whoever starts now owns it; the panel that had it comes down.
      if (liveOwner && liveOwner !== selfRef.current) liveOwner.stop()
      liveOwner = selfRef.current
      // The front camera previews mirrored, the way every camera app does it.
      setMirror(opened.facing === 'user')
      if (!hold) {
        const first = firstOpenWorkSet(sets)
        setCountFor(first >= 0 ? first : null)
        sessionRef.current = createPoseSession(config, options)
        setReadout(sessionRef.current.snapshot())
        setStatus('live')
        stopLoopRef.current = runPoseLoop({ video: videoRef.current, detector: detectorRef.current, session: proxyRef.current, onEvents: handleFrame })
      } else {
        setStatus('live')
      }
    } catch {
      // The model or the camera failed on the way in: nothing half-open is left behind.
      tearDown()
      setErrCode('failed')
      setStatus('error')
    }
  }

  const stop = () => {
    const stream = streamRef.current
    tearDown()
    setReadout(null)
    setCountFor(null)
    setStatus('idle')
    // The hardware's release runs on; the next Start waits it out rather than racing it.
    if (stream) releaseRef.current = waitForCameraRelease(stream)
  }

  /** Front ↔ rear, the practice screen's flip on this panel's own guarded path: live, the stream
   *  comes fully down, the hardware's release is awaited, and start() reopens on the other camera
   *  (the single-camera owner goes with it and comes back with the reopen) — the same serialized
   *  path the practice screen takes, because an immediate reopen can race Android's async camera
   *  release. Idle: the selection waits for the next Start. A flip starts the count over — a
   *  camera switch is a new set, not a paused one. */
  const flipFacing = () => {
    facingRef.current = facingRef.current === 'user' ? 'environment' : 'user'
    if (status !== 'live') return
    setStatus('loading')
    const stream = streamRef.current
    tearDown()
    waitForCameraRelease(stream).then(() => { if (aliveRef.current) start() })
  }

  const blocked = cameraBlock()
  const showError = errCode ?? blocked
  const copy = EXERCISE_COPY[config.id]
  // The suggestion: the set being counted has a planned rep target, and the surfaced count has
  // reached it. Tapping logs the count through the session's own tick (onLogSet); the row's own
  // checkbox stays available all the same.
  const row = !hold && countFor != null ? sets[countFor] : null
  const target = row && !row.done ? Math.round(Number(row.r) || 0) : 0
  const reached = status === 'live' && readout && target > 0 && readout.reps >= target

  return <div className="camset">
    <div className="cam-tip small dim"><Icon name="camera" /><span>{copy ? copy.tip() : config.tip}</span></div>
    <div className={'cam-stage' + (mirror ? ' mirrored' : '')}>
      <video ref={videoRef} className="cam-video" playsInline muted autoPlay aria-hidden="true" />
      {status !== 'live' && <div className="cam-stage-idle" aria-hidden="true"><Icon name="camera" /></div>}
    </div>

    {status === 'live' && !hold && readout && <div className="cam-readouts">
      <div className="cam-fig"><span className="cam-num">{readout.reps}</span><span className="lbl2">{t('Reps')}</span></div>
      <div className="cam-fig"><span className="cam-num">{fmtClock(readout.t)}</span><span className="lbl2">{t('Time')}</span></div>
    </div>}

    {/* The hold's clock is openGym's own: said here, because the practice screen's note — "its
        clock comes with workout logging" — is now the row's play button. */}
    {hold && <div className="cam-note small dim">{t('This is a timed hold. The row’s play button runs its clock and logs the seconds you held. The camera only watches your form.')}</div>}

    {showError && <div className="cam-error" role="alert">{ERROR_COPY[showError] ? ERROR_COPY[showError]() : showError}</div>}

    <div className="cam-controls">
      <button type="button" className="chip cam-flip" disabled={status === 'loading'}
        aria-label={t('Flip camera')} onClick={flipFacing}>
        <Icon name="swap" /><span>{t('Flip camera')}</span>
      </button>
      {status === 'live'
        ? <Button className="cam-go" icon="stop" onClick={stop}>{t('Stop')}</Button>
        : <Button className="cam-go" icon="play" onClick={start} disabled={status === 'loading' || !!blocked}>
          {status === 'loading' ? t('Loading…') : t('Track with camera')}
        </Button>}
    </div>

    {reached && <Button className="camset-log" icon="check"
      onClick={() => onLogSet(countFor, readout.reps)}>{t('Log set')}</Button>}
  </div>
}