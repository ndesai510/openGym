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
import { cameraBlock, loadPoseDetector, openCamera, runPoseLoop, stopCamera } from '../lib/camera-pose.ts'
import './CameraTracking.css'

// The configs carry development labels; the screen localises from the id, each string written
// inside t() so scripts/check-source-strings.mjs sees it (the modules-copy.js rule).
const EXERCISE_COPY = {
  'squat': { title: () => t('Squat'), tip: () => t('Side-on camera, whole body in frame') },
  'push-up': { title: () => t('Push-up'), tip: () => t('Side-on camera, whole body in frame') },
  'bicep-curl': { title: () => t('Bicep curl'), tip: () => t('Facing the camera, upper body in frame') },
  'jumping-jack': { title: () => t('Jumping jack'), tip: () => t('Facing the camera, whole body in frame') },
  'plank': { title: () => t('Plank'), tip: () => t('Side-on camera, whole body in frame') },
}
const CUE_COPY = {
  'go-deeper': () => t('Go deeper'),
  'lock-out': () => t('Lock out at the top'),
  'step-back-into-frame': () => t('Step back into frame'),
}
const PHASE_COPY = { rest: () => t('Rest'), active: () => t('Active'), between: () => t('Between') }
const ERROR_COPY = {
  'insecure': () => t('The camera needs a secure connection. Open openGym over HTTPS (or on localhost) and try again.'),
  'denied': () => t('Camera access was denied. Allow it in your browser and try again.'),
  'no-camera': () => t('No camera available here.'),
  'failed': () => t('The camera could not start. Try again.'),
}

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
  const stopLoopRef = useRef(null)
  const cueTimerRef = useRef(0)
  const mirrorTouchedRef = useRef(false)

  // A page the camera cannot run on at all (plain HTTP, no camera API) is answered before Start
  // is ever pressed; the same words stand in for a failed start.
  const blocked = hold ? null : cameraBlock()
  const showError = errCode ?? blocked

  // Loop, camera and session down together: the screen closing takes the camera light with it.
  const tearDown = () => {
    if (stopLoopRef.current) { stopLoopRef.current(); stopLoopRef.current = null }
    stopCamera(streamRef.current)
    streamRef.current = null
    sessionRef.current = null
    clearTimeout(cueTimerRef.current)
    const canvas = canvasRef.current
    const ctx = canvas && canvas.getContext('2d')
    if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height)
  }
  useEffect(() => () => {
    tearDown()
    if (detectorRef.current && detectorRef.current.close) detectorRef.current.close()
    detectorRef.current = null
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
      if (!detectorRef.current) detectorRef.current = await loadPoseDetector()
      const opened = await openCamera(videoRef.current)
      if (!opened.ok) { setErrCode(opened.code); setStatus('error'); return }
      streamRef.current = opened.stream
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
    tearDown()
    setReadout(null)
    setCue(null)
    setStatus('idle')
  }

  const pickExercise = id => {
    if (id === exId) return
    if (status === 'live') stop()
    setExId(id)
    setErrCode(null)
    setStatus('idle')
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