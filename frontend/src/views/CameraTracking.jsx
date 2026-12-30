// The camera rep-tracking practice screen (FORK_PLAN 1.4): the first surface of the camera module,
// reached from Home and routed only while the module is on (App.jsx gates it, the way /checkin is
// gated). Pick one of the five tracked exercises, put the phone where the tip says, press Start:
// the camera opens, the pose wrapper feeds the pure session frame by frame, and the screen shows
// what the core emits — the count, the angle, the phase, the set clock, and the form cues.
//
// This file is the browser's half only: the camera lifecycle and the detection loop live in
// lib/camera-pose.ts, the mapping in lib/pose-mapping.ts, the counting in lib/rep-counter.ts, and
// the zone naming in lib/tracking-readout.ts. Nothing here measures an angle or runs a state
// machine; it draws what the core says. A timed hold (plank) has no cycle to count: the screen
// says so and leaves the clock to the workout path (task 1.5) rather than pretending.
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { t } from '../lib/i18n.js'
import { fmtClock } from '../lib/calculators.js'
import Icon from '../components/Icon.jsx'
import { Button } from '../components/ui.jsx'
import { TRACKING_EXERCISES, trackingConfig } from '../lib/tracking-exercises.ts'
import { overlayFrame } from '../lib/pose-mapping.ts'
import { createPoseSession } from '../lib/pose-session.ts'
import { bandOf } from '../lib/tracking-readout.ts'
import { cameraBlock, loadPoseDetector, openCamera, runPoseLoop, stopCamera, waitForCameraRelease } from '../lib/camera-pose.ts'
import { EXERCISE_COPY, CUE_COPY, ERROR_COPY } from '../lib/tracking-copy.js'
import './CameraTracking.css'

// The titles, tips, cues and error words live in lib/tracking-copy.js, shared with the workout
// session's tracker (FORK_PLAN 1.5); the phase labels are this screen's own, read off the gauge.
const PHASE_COPY = { rest: () => t('Rest'), active: () => t('Active'), between: () => t('Between') }

const fmtAngle = angle => (angle == null || !Number.isFinite(angle) ? '–' : `${Math.round(angle)}°`)
/** A cue stays long enough to read and is replaced by the next one; five seconds, no more. */
const CUE_MS = 5000

export default function CameraTracking() {
  const nav = useNavigate()
  const [exId, setExId] = useState('squat')
  const cfg = trackingConfig(exId)
  const hold = cfg.kind === 'hold'
  // idle → loading → live; error carries the code the copy below speaks.
  const [status, setStatus] = useState('idle')
  const [errCode, setErrCode] = useState(null)
  const [mirror, setMirror] = useState(false)
  const [readout, setReadout] = useState(null)
  const [cue, setCue] = useState(null)
  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const detectorRef = useRef(null)   // the loaded model, kept between starts: loading it twice is seconds wasted
  const sessionRef = useRef(null)
  const streamRef = useRef(null)
  // A camera release still in flight (track.stop() is asynchronous on Android): the next Start
  // waits it out rather than racing it with an open that can fail, or come back a stream that
  // never delivers a frame — the frozen preview of the 1.6 gate.
  const releaseRef = useRef(null)
  const stopLoopRef = useRef(null)
  const cueTimerRef = useRef(0)
  const mirrorTouchedRef = useRef(false)
  // The camera the next Start — or a flip — asks for: front by default, the way the reader tracks
  // themselves on screen (1.6 gate feedback); the flip control switches it, and the choice waits
  // for the next Start while the camera is idle.
  const facingRef = useRef('user')
  const trackRef = useRef(null)
  // Flipped false by the unmount cleanup and checked after every await in start(): a screen that
  // closed mid-start answers to whatever is still in flight and takes it back off, instead of
  // leaving a detector unclosed or a camera on (the two 1B holes). Set true by the mount effect
  // below, so a StrictMode remount — cleanup then mount on the same refs — is alive again.
  const aliveRef = useRef(false)

  // A page the camera cannot run on at all (plain HTTP, no camera API) is answered before Start
  // is ever pressed; the same words stand in for a failed start.
  const blocked = hold ? null : cameraBlock()
  const showError = errCode ?? blocked

  // The stream's video track, watched for an end mid-session: a device unplugged or taken over
  // would otherwise freeze the readouts without a cue (FORK_PLAN 1B carry-forward). The listener
  // keeps ONE identity for the screen's whole life — removeEventListener only takes it off when
  // handed the very function addEventListener got, and a render must not swap it out from under
  // it; the work it does is the latest one, through the ref below. The two guards — the screen is
  // alive, the stream is still ours — make an ended event that lands after a stop (by hand or by
  // unmount) a no-op instead of an error.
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

  // Loop, camera and session down together: the screen closing takes the camera light with it.
  // The video element lets go of the stream at the same time — a stopped stream left attached is
  // a frozen last frame on the stage, the visible half of the 1.6 exercise-switch freeze.
  const tearDown = () => {
    if (stopLoopRef.current) { stopLoopRef.current(); stopLoopRef.current = null }
    unwatchTrack()
    stopCamera(streamRef.current)
    streamRef.current = null
    sessionRef.current = null
    const video = videoRef.current
    if (video) video.srcObject = null
    clearTimeout(cueTimerRef.current)
    const canvas = canvasRef.current
    const ctx = canvas && canvas.getContext('2d')
    if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height)
  }

  /** Bring a live camera fully down — loop, listener, tracks, the element's grip — and wait for
   *  the hardware to actually release before anything opens it again. Resolves false when the
   *  screen closed mid-wait: the caller then does nothing further. */
  const releaseLiveCamera = async () => {
    const stream = streamRef.current
    tearDown()
    if (stream) await waitForCameraRelease(stream)
    return aliveRef.current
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

  /** One frame of the loop: the readouts refresh on the core's snapshot, the skeleton redraws,
   *  and the newest cue of the frame is surfaced. */
  const handleFrame = (events, people) => {
    const session = sessionRef.current
    if (!session) return
    setReadout(session.snapshot())
    drawOverlay(people)
    let lastCue = null
    for (const e of events) if (e.type === 'cue') lastCue = e
    if (lastCue) {
      setCue({ key: lastCue.cue, depthPct: lastCue.depthPct ?? null })
      clearTimeout(cueTimerRef.current)
      cueTimerRef.current = setTimeout(() => setCue(null), CUE_MS)
    }
  }

  /** The skeleton over the video: the canvas keeps the video's own pixel size, so the mapper's
   *  pixel points land where the joints are; CSS scales both together, and a mirrored preview
   *  mirrors the canvas with it (the transform is on the stage, not in the drawing). */
  const drawOverlay = people => {
    const canvas = canvasRef.current
    const video = videoRef.current
    if (!canvas || !video) return
    const w = video.videoWidth
    const h = video.videoHeight
    if (!w || !h) return
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, w, h)
    const frame = overlayFrame(Array.isArray(people) ? people[0] : null, w, h)
    if (!frame) return
    const lw = Math.max(2, Math.round(w / 320))
    ctx.lineWidth = lw
    ctx.lineCap = 'round'
    ctx.strokeStyle = '#fff'
    ctx.fillStyle = '#fff'
    for (const { a, b, alpha } of frame.links) {
      const pa = frame.pts[a]
      const pb = frame.pts[b]
      if (!pa || !pb) continue
      ctx.globalAlpha = alpha
      ctx.beginPath()
      ctx.moveTo(pa.x, pa.y)
      ctx.lineTo(pb.x, pb.y)
      ctx.stroke()
    }
    for (const p of frame.pts) {
      if (!p || p.alpha <= 0) continue
      ctx.globalAlpha = p.alpha
      ctx.beginPath()
      ctx.arc(p.x, p.y, lw * 1.6, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1
  }

  const start = async () => {
    if (hold) return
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
        // The screen closed while the release was awaited: nothing was opened for it to answer to.
        if (!aliveRef.current) return
      }
      if (!detectorRef.current) {
        const detector = await loadPoseDetector()
        // Hole 1 (1B): the screen closed while the model was loading. The detector that just
        // arrived is closed on the spot — never assigned to a ref nobody reads, never left open.
        if (!aliveRef.current) { if (detector && detector.close) detector.close(); return }
        detectorRef.current = detector
      }
      const opened = await openCamera(videoRef.current, facingRef.current)
      // Hole 2 (1B): the screen closed while the camera was opening. The stream that just
      // arrived is stopped on the spot, so leaving the screen takes the camera light with it.
      if (!aliveRef.current) { if (opened.ok) stopCamera(opened.stream); return }
      if (!opened.ok) { setErrCode(opened.code); setStatus('error'); return }
      streamRef.current = opened.stream
      watchTrack(opened.stream)
      // The front camera previews mirrored, the way every camera app does it — until the reader
      // says otherwise with the Mirror toggle.
      if (!mirrorTouchedRef.current) setMirror(opened.facing === 'user')
      const session = createPoseSession(cfg)
      sessionRef.current = session
      setReadout(session.snapshot())
      setCue(null)
      setStatus('live')
      stopLoopRef.current = runPoseLoop({ video: videoRef.current, detector: detectorRef.current, session, onEvents: handleFrame })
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
    setCue(null)
    setStatus('idle')
    // The hardware's release runs on; the next Start waits it out rather than racing it.
    if (stream) releaseRef.current = waitForCameraRelease(stream)
  }

  /** Front ↔ rear. Live: the current stream comes fully down, the hardware's release is awaited
   *  (the same serialized path an exercise switch takes — an immediate reopen can race Android's
   *  async camera release), and start() reopens on the other camera through the same guarded
   *  path, so the mirror default re-evaluates on the way (a front reopen mirrors again unless the
   *  reader touched the toggle). Idle: the selection just waits for the next Start. The count
   *  starts over with the reopened session — a camera switch is a new set, not a paused one. */
  const flipFacing = () => {
    facingRef.current = facingRef.current === 'user' ? 'environment' : 'user'
    if (status !== 'live') return
    setStatus('loading')
    releaseLiveCamera().then(ok => { if (ok) start() })
  }

  /** The exercise chips. Switching while live is serialized, never a silent camera dance: the
   *  stream, loop and listener come down at once and the hardware's release is awaited while the
   *  screen shows Loading — chips, flip and Start all disabled, so no second switch and no open
   *  can race the release — and then the screen sits idle on the new exercise. The reopen is a
   *  deliberate Start: a new exercise is a new set, and its count should start when the reader
   *  starts, not on the chip tap; and keeping every open user-initiated means the Android release
   *  race can only ever surface as a visible error with a working Start, never a frozen live
   *  state (the 1.6 gate freeze). */
  const pickExercise = id => {
    if (id === exId || status === 'loading') return
    const wasLive = status === 'live'
    setExId(id)
    setErrCode(null)
    if (!wasLive) { setStatus('idle'); return }
    setStatus('loading')
    releaseLiveCamera().then(ok => { if (ok) setStatus('idle') })
  }

  const channelKey = cfg.sides === 'select' ? (readout?.selected ?? 'left') : 'mean'
  const chSnap = hold || !readout ? null : readout.channels[channelKey]
  const phaseOf = angle => (angle == null ? t('Get ready') : PHASE_COPY[bandOf(cfg, angle)]())

  return <>
    <div className="hdr">
      <button className="iconbtn" data-back="/home" onClick={() => nav('/home')} aria-label={t('Home')}><Icon name="chevronLeft" /></button>
      <div style={{ flex: 1, marginInlineStart: 12 }}>
        <h1>{t('Camera tracking')}</h1>
        <div className="sub">{t('Count reps and get form cues from your phone camera.')}</div>
      </div>
    </div>

    <div className="chips cam-exercises" role="group" aria-label={t('Exercise')}>
      {TRACKING_EXERCISES.map(ex => {
        const copy = EXERCISE_COPY[ex.id]
        return <button key={ex.id} type="button" className={'chip nocap' + (ex.id === exId ? ' on' : '')}
          aria-pressed={ex.id === exId} disabled={status === 'loading'} onClick={() => pickExercise(ex.id)}>
          {copy ? copy.title() : ex.title}
        </button>
      })}
    </div>

    {/* Every config shows its camera-position tip, the timed hold included: the reader still
        needs to know where the phone goes, even where there is nothing to count. */}
    <div className="cam-tip small dim"><Icon name="camera" /><span>{EXERCISE_COPY[cfg.id] ? EXERCISE_COPY[cfg.id].tip() : cfg.tip}</span></div>

    {!hold && <>
      <div className={'cam-stage' + (mirror ? ' mirrored' : '')}>
        <video ref={videoRef} className="cam-video" playsInline muted autoPlay aria-hidden="true" />
        <canvas ref={canvasRef} className="cam-overlay" aria-hidden="true" />
        {status !== 'live' && <div className="cam-stage-idle" aria-hidden="true"><Icon name="camera" /></div>}
      </div>

      {status === 'live' && readout && <div className="cam-readouts">
        <div className="cam-fig"><span className="cam-num">{readout.reps}</span><span className="lbl2">{t('Reps')}</span></div>
        {cfg.sides === 'each' ? ['left', 'right'].map(side =>
          <div className="cam-fig" key={side}>
            <span className="cam-num">{fmtAngle(readout.channels[side]?.angle)}</span>
            <span className="cam-phase">{phaseOf(readout.channels[side]?.angle)}</span>
            <span className="lbl2">{side === 'left' ? t('Left') : t('Right')}</span>
          </div>)
          : <div className="cam-fig">
            <span className="cam-num">{fmtAngle(chSnap?.angle)}</span>
            <span className="cam-phase">{phaseOf(chSnap?.angle)}</span>
            <span className="lbl2">{cfg.joint.name === 'knee' ? t('Knee') : cfg.joint.name === 'elbow' ? t('Elbow') : t('Shoulder')}</span>
          </div>}
        <div className="cam-fig"><span className="cam-num">{fmtClock(readout.t)}</span><span className="lbl2">{t('Time')}</span></div>
      </div>}

      {cue && <div className="cam-cue" role="status">
        {CUE_COPY[cue.key] ? CUE_COPY[cue.key]() : cue.key}
        {cue.depthPct != null && <span className="cam-cue-depth dim">{cue.depthPct}%</span>}
      </div>}

      {showError && <div className="cam-error" role="alert">{ERROR_COPY[showError] ? ERROR_COPY[showError]() : showError}</div>}

      <div className="cam-controls">
        <button type="button" className={'chip cam-mirror' + (mirror ? ' on' : '')} aria-pressed={mirror}
          onClick={() => { mirrorTouchedRef.current = true; setMirror(m => !m) }}>
          <Icon name="repeat" /><span>{t('Mirror')}</span>
        </button>
        <button type="button" className="chip cam-flip" disabled={status === 'loading'}
          aria-label={t('Flip camera')} onClick={flipFacing}>
          <Icon name="swap" /><span>{t('Flip camera')}</span>
        </button>
        {status === 'live'
          ? <Button className="cam-go" icon="stop" onClick={stop}>{t('Stop')}</Button>
          : <Button className="cam-go" icon="play" onClick={start} disabled={status === 'loading' || !!blocked}>
            {status === 'loading' ? t('Loading…') : t('Start')}
          </Button>}
      </div>
    </>}

    {hold && <div className="cam-note small dim">{t('This is a timed hold, not a rep cycle. Its clock comes with workout logging.')}</div>}
  </>
}