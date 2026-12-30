// The browser glue for camera rep tracking (task 1.4): webcam frames → PoseLandmarker → the pure
// session, and the camera's lifecycle around them. This is the only file in the tracking stack
// that touches the browser or MediaPipe; the maths stays in pose-tracking.ts / rep-counter.ts and
// the mapping in pose-mapping.ts, and nothing here re-implements any of it — the loop feeds the
// session and hands its events back.
//
// Offline-first assets (NOTICE.md carries the attribution), vendored under frontend/public and
// loaded from the app's own origin — no runtime CDN fetches anywhere:
//   - mediapipe/wasm/vision_wasm_internal.js + .wasm — copied out of @mediapipe/tasks-vision
//     1.5.0 (345,233 + 13,793,926 bytes). The package's default fileset points at gstatic.com;
//     forVisionTasks is always handed the local base below instead.
//   - mediapipe/pose_landmarker_lite.task — the Pose Landmarker LITE float16 model (5,777,746
//     bytes), downloaded once at dev time from the official MediaPipe model storage.
// Both ride the service worker's network-first cache, so counting works offline after the first
// fetch on a given build.
//
// Privacy (AGENTS rule 6): frames are decoded on the device; only landmark coordinates reach the
// session. Nothing here uploads, stores or logs video.

import type { TrackingEvent } from './rep-counter.ts'
import type { PoseSession } from './pose-session.ts'
import type { Landmark } from './pose-tracking.ts'

/**
 * What the loop needs from a loaded PoseLandmarker, structurally: the real class from
 * @mediapipe/tasks-vision satisfies it, and so does a test fake. The package's own types are not
 * imported — the library is loaded at runtime in the browser only, and the shape used here is the
 * whole of it.
 */
export interface PoseDetector {
  detectForVideo(
    video: HTMLVideoElement,
    timestamp: number,
  ): { landmarks?: readonly (readonly Landmark[] | null | undefined)[] | null | undefined } | null | undefined
}

/** Where the camera could not open, in the words the screen has copy for. */
export type CameraErrorCode = 'insecure' | 'denied' | 'no-camera' | 'failed'

/**
 * Why this browser cannot offer a camera at all, or null when it can try. The camera needs a
 * secure context — HTTPS, or localhost for development — so a plain-HTTP page gets the honest
 * answer before getUserMedia ever rejects with an opaque SecurityError.
 */
export function cameraBlock(): CameraErrorCode | null {
  if (typeof window !== 'undefined' && window.isSecureContext === false) return 'insecure'
  if (typeof navigator === 'undefined' || !navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') return 'no-camera'
  return null
}

/** A getUserMedia rejection, in the same words: refused, no device, or something else. */
export function classifyCameraError(e: unknown): CameraErrorCode {
  const name = e && typeof e === 'object' && 'name' in e ? String((e as { name?: unknown }).name) : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied'
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return 'no-camera'
  return 'failed'
}

export type CameraOpening =
  | { ok: true; stream: MediaStream; /** Which camera answered, for the mirror default. */ facing: 'user' | 'environment' }
  | { ok: false; code: CameraErrorCode }

/**
 * Open the camera into `video` and leave it playing: the front one by default, because the phone
 * workflow this tracking stack is built for is screen-visible self-tracking — the reader has to
 * see the preview, the skeleton overlay and the rep counter while they move (the 1.6 on-device
 * gate feedback: a rear-first default opens the camera away from the face). The rear one stays
 * one flip away for the quality-focused setups the exercise tips describe — the phone placed
 * blind, side-on or front-on, on a tripod. The stream's own report of which camera answered
 * decides the facing when it says, so the screen can mirror the way a camera app does without
 * asking.
 */
export async function openCamera(video: HTMLVideoElement, facing: 'user' | 'environment' = 'user'): Promise<CameraOpening> {
  const blocked = cameraBlock()
  if (blocked) return { ok: false, code: blocked }
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing } }, audio: false })
  } catch (e) {
    return { ok: false, code: classifyCameraError(e) }
  }
  // The camera is ON from here: every way out has to take it back off again. A video element
  // that is gone (the screen closed while the getUserMedia await was pending) or an assignment
  // that fails would otherwise leave the camera light burning for a screen that never shows it.
  try {
    if (!video) throw new Error('no video element')
    video.srcObject = stream
    // play() is a hint, not the gate: a stream that never delivers frames can leave it pending
    // forever, and awaiting it only delays the verdict the frame wait gives anyway.
    try { video.play()?.catch?.(() => {}) } catch { /* the frame wait still judges */ }
    // The first frame is what decides whether this camera is alive at all — an open that never
    // sends one comes back as a failure the screen can offer Start again from, never as a
    // live-looking dead stream (the Android zombie of the 1.6 gate).
    if (!(await awaitFirstFrame(video, FIRST_FRAME_TIMEOUT_MS))) {
      stopCamera(stream)
      return { ok: false, code: 'failed' }
    }
  } catch {
    stopCamera(stream)
    return { ok: false, code: 'failed' }
  }
  const reported = stream.getVideoTracks()[0]?.getSettings?.().facingMode
  return { ok: true, stream, facing: reported === 'user' || reported === 'environment' ? reported : facing }
}

/** Every track of a stream off: the camera light goes out with the screen. */
export function stopCamera(stream: MediaStream | null | undefined): void {
  if (!stream) return
  for (const track of stream.getTracks()) track.stop()
}

/** How long a camera release gets before the next open asks for the device anyway, and how long
 *  a stream gets to deliver its first frame before the open counts as dead. Both bounds are
 *  generous: a real release completes in a few hundred milliseconds, and a real camera's first
 *  frame is well under a second. The waits exist because Android breaks the two assumptions the
 *  happy path makes — see waitForCameraRelease and awaitFirstFrame. */
export const CAMERA_RELEASE_TIMEOUT_MS = 2500
export const FIRST_FRAME_TIMEOUT_MS = 3000

/**
 * Wait for a stream's tracks to actually report ended. Android releases the camera asynchronously
 * after track.stop(), and a getUserMedia that races the release can fail (NotReadableError) or
 * come back as a stream that never delivers a frame — the frozen preview of the 1.6 gate, where
 * switching exercise while live left the screen live-looking over a dead stream. The wait is
 * bounded: when a release never completes (a stuck device), the bound expires and the open tries
 * anyway — openCamera's first-frame gate is the backstop that turns the tail case into a visible
 * error with a working Start instead of a dead live screen.
 */
export function waitForCameraRelease(stream: MediaStream | null | undefined, timeoutMs: number = CAMERA_RELEASE_TIMEOUT_MS): Promise<void> {
  const tracks = stream ? stream.getTracks() : []
  const allEnded = () => tracks.every(track => track.readyState === 'ended')
  if (!tracks.length || allEnded()) return Promise.resolve()
  const deadline = Date.now() + timeoutMs
  return new Promise(resolve => {
    const tick = () => {
      if (allEnded() || Date.now() >= deadline) resolve()
      else setTimeout(tick, 50)
    }
    tick()
  })
}

/** The element reports pixels to draw: enough state for a frame, and a frame's own size. */
const hasPixels = (video: HTMLVideoElement): boolean =>
  video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0

/**
 * Wait for the element's first frame, bounded. A zombie stream — the camera answered, but it was
 * still releasing when getUserMedia was asked, so no frame ever flows — attaches and plays like
 * a live one: without this gate the screen would sit in a live-looking state over a dead stream,
 * the readouts frozen and the only way out a page reload. Resolves false at the bound; the caller
 * takes the camera back off and reports the failure.
 */
function awaitFirstFrame(video: HTMLVideoElement, timeoutMs: number): Promise<boolean> {
  if (hasPixels(video)) return Promise.resolve(true)
  const deadline = Date.now() + timeoutMs
  return new Promise(resolve => {
    const tick = () => {
      if (hasPixels(video)) resolve(true)
      else if (Date.now() >= deadline) resolve(false)
      else setTimeout(tick, 50)
    }
    tick()
  })
}

/**
 * MediaPipe wants strictly increasing timestamps in milliseconds, and two frames can land in the
 * same one: the clock never goes backwards or repeats, whatever the device reports.
 */
export const nextTimestamp = (prev: number, now: number): number => Math.max(prev + 1, Math.round(now))

export interface PoseLoopOptions {
  video: HTMLVideoElement
  detector: PoseDetector
  session: PoseSession
  /**
   * Called with every frame's events — an empty array on a frame that changed nothing, which is
   * what lets the screen refresh its readouts on the same beat as the counting — and with the
   * frame's landmarks, so the screen can draw the skeleton overlay on the same beat too.
   */
  onEvents: (
    events: TrackingEvent[],
    people: readonly (readonly Landmark[] | null | undefined)[] | null | undefined,
  ) => void
  /** Test seams: the frame scheduler and the clock. The browser default is requestAnimationFrame
   *  and performance.now(). */
  schedule?: (cb: () => void) => number
  cancel?: (id: number) => void
  now?: () => number
}

/**
 * Run the detection loop: one frame per animation frame, as long as the video has pixels to give.
 * Returns the stop function — call it when the screen closes or counting stops; the loop never
 * runs twice for one stop. A frame the detector chokes on is skipped (the counter reads it as the
 * gap it is), not fatal: one bad frame must not end a set.
 */
export function runPoseLoop(opts: PoseLoopOptions): () => void {
  const schedule = opts.schedule ?? (cb => requestAnimationFrame(cb))
  const cancel = opts.cancel ?? (id => cancelAnimationFrame(id))
  const now = opts.now ?? (() => performance.now())
  let last = 0
  let stopped = false
  let id = 0
  const tick = () => {
    if (stopped) return
    const v = opts.video
    if (v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
      const ts = nextTimestamp(last, now())
      const dt = last === 0 ? 0 : (ts - last) / 1000
      last = ts
      try {
        const result = opts.detector.detectForVideo(v, ts)
        const people = result?.landmarks
        opts.onEvents(opts.session.feed(people, v.videoWidth, v.videoHeight, dt), people)
      } catch {
        // A frame the detector chokes on is a frame nobody saw: fed through empty, the counter
        // bridges it like any short gap — and if the choking never stops, its gap rules abandon
        // the rep and cue the reader back into frame, instead of the readouts freezing silently.
        opts.onEvents(opts.session.feed(null, v.videoWidth, v.videoHeight, dt), null)
      }
    }
    id = schedule(tick)
  }
  id = schedule(tick)
  return () => { stopped = true; cancel(id) }
}

const MODEL_SHA256 = '59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a'

/** A vendored asset's absolute URL, resolved against the document: a subpath deployment (the app
 *  served under /myGym/, #238) keeps working, and the fileset never falls back to the CDN. */
export function assetURL(path: string): string {
  return new URL(path, document.baseURI).href
}

/**
 * Load the Pose Landmarker: the wasm runtime and the model from the app's own origin, one pose at
 * a time, in video mode. GPU first — it is what keeps a 30 fps set smooth on a phone — and CPU
 * when the GPU delegate is not there (an old GL stack, a blocked backend): slower, still counting.
 */
export async function loadPoseDetector(): Promise<PoseDetector> {
  const { FilesetResolver, PoseLandmarker } = await import('@mediapipe/tasks-vision')
  const fileset = await FilesetResolver.forVisionTasks(assetURL('mediapipe/wasm'))
  const options = (delegate: 'GPU' | 'CPU') => ({
    baseOptions: {
      modelAssetPath: assetURL('mediapipe/pose_landmarker_lite.task'),
      modelAssetSha256: MODEL_SHA256,
      delegate,
    },
    runningMode: 'VIDEO' as const,
    numPoses: 1,
  })
  try {
    return await PoseLandmarker.createFromOptions(fileset, options('GPU'))
  } catch (e) {
    return await PoseLandmarker.createFromOptions(fileset, options('CPU'))
  }
}