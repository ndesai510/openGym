// The browser glue's testable parts (camera-pose.ts): the error words, the timestamp clock, and
// the detection loop driven by a fake video, a fake detector and an injected scheduler — the
// camera hardware itself is task 1.6's on-device gate, and these tests do not pretend otherwise.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cameraBlock, classifyCameraError, FIRST_FRAME_TIMEOUT_MS, nextTimestamp, openCamera, runPoseLoop, stopCamera, waitForCameraRelease } from './camera-pose.ts'

const domError = name => Object.assign(new Error(name), { name })

// A video element with pixels to give, and the seams the loop takes.
const video = (extra = {}) => ({ readyState: 2, videoWidth: 1280, videoHeight: 720, srcObject: null, play: vi.fn(async () => {}), ...extra })
const fakeStream = facing => {
  const track = { stop: vi.fn(), getSettings: () => ({ facingMode: facing }) }
  return { track, stream: { getTracks: () => [track], getVideoTracks: () => [track] } }
}

// The loop's scheduler, stepped by hand: queue the frame callbacks, run them when told to.
const pump = () => {
  let queued = []
  return {
    schedule: cb => { queued.push(cb); return queued.length },
    cancel: () => { queued = [] },
    step: () => { const run = queued; queued = []; for (const cb of run) cb() },
    pending: () => queued.length,
  }
}

const sessionSpy = () => {
  const calls = []
  return { calls, session: { feed: (...args) => { calls.push(args); return [] }, snapshot: () => ({}) } }
}

describe('the error words', () => {
  it('a refusal is denied, a missing device is no-camera, anything else is failed', () => {
    expect(classifyCameraError(domError('NotAllowedError'))).toBe('denied')
    expect(classifyCameraError(domError('SecurityError'))).toBe('denied')
    expect(classifyCameraError(domError('NotFoundError'))).toBe('no-camera')
    expect(classifyCameraError(domError('DevicesNotFoundError'))).toBe('no-camera')
    expect(classifyCameraError(domError('NotReadableError'))).toBe('failed')
    expect(classifyCameraError(new Error('plain'))).toBe('failed')
    expect(classifyCameraError(null)).toBe('failed')
    expect(classifyCameraError(undefined)).toBe('failed')
  })

  it('a plain-HTTP page is told so before the camera is ever asked', () => {
    vi.stubGlobal('window', { isSecureContext: false })
    expect(cameraBlock()).toBe('insecure')
    vi.stubGlobal('window', { isSecureContext: true })
    vi.stubGlobal('navigator', {})
    expect(cameraBlock()).toBe('no-camera')
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn() } })
    expect(cameraBlock()).toBe(null)
    vi.unstubAllGlobals()
  })
})

describe('the timestamp clock', () => {
  it('never repeats or goes backwards, even inside one millisecond', () => {
    expect(nextTimestamp(0, 1000)).toBe(1000)
    expect(nextTimestamp(1000, 1000)).toBe(1001)
    expect(nextTimestamp(1000, 999)).toBe(1001)
    expect(nextTimestamp(5, 10.4)).toBe(10)
  })
})

describe('the detection loop', () => {
  it('feeds the session once per frame, dt 0 first and the real interval after', () => {
    const { calls, session } = sessionSpy()
    const p = pump()
    let t = 1000
    const events = []
    const seen = []
    const person = [{ x: 0.5, y: 0.5, visibility: 0.9 }]
    const stop = runPoseLoop({
      video: video(), detector: { detectForVideo: () => ({ landmarks: [person] }) },
      session, onEvents: (es, people) => { events.push(es); seen.push(people) }, schedule: p.schedule, cancel: p.cancel, now: () => t,
    })
    p.step()
    expect(calls).toHaveLength(1)
    expect(calls[0][1]).toBe(1280) // the video's own pixel size rides along
    expect(calls[0][3]).toBe(0)
    t = 1033
    p.step()
    expect(calls[1][3]).toBeCloseTo(0.033)
    expect(events).toHaveLength(2) // every frame reports, empty arrays included
    expect(seen).toEqual([[person], [person]]) // ...and the landmarks ride along for the overlay
    stop()
    expect(p.pending()).toBe(0)
  })

  it('waits for pixels, feeds a choked frame through empty, and really stops', () => {
    const { calls, session } = sessionSpy()
    const p = pump()
    const v = video({ readyState: 0 })
    let calls0 = 0
    const stop = runPoseLoop({
      video: v,
      detector: { detectForVideo: () => { calls0 += 1; if (calls0 === 1) throw domError('boom'); return null } },
      session, onEvents: () => {}, schedule: p.schedule, cancel: p.cancel, now: () => 1000,
    })
    p.step() // no pixels yet
    expect(calls).toHaveLength(0)
    v.readyState = 2
    p.step() // the detector's first frame throws: the frame is fed through as nobody-in-frame…
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toBe(null)
    p.step() // …and the next frame is fed for what it is
    expect(calls).toHaveLength(2)
    stop()
    p.step()
    expect(calls).toHaveLength(2)
  })
})

describe('the camera lifecycle', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('opens into the video element, asking the front camera by default', async () => {
    // The default is the one the reader tracks themselves on (1.6 gate feedback): front first,
    // so the preview, the overlay and the counter are on screen when Start is pressed.
    const { track, stream } = fakeStream('user')
    const gUM = vi.fn(async () => stream)
    vi.stubGlobal('window', { isSecureContext: true })
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: gUM } })
    const v = video()
    const opened = await openCamera(v)
    expect(opened.ok).toBe(true)
    expect(gUM).toHaveBeenCalledWith({ video: { facingMode: { ideal: 'user' } }, audio: false })
    expect(v.srcObject).toBe(stream)
    expect(v.play).toHaveBeenCalled()
    expect(opened.facing).toBe('user')
    expect(track.stop).not.toHaveBeenCalled()
    stopCamera(stream)
    expect(track.stop).toHaveBeenCalled()
  })

  it('asks for the facing it is given, and reports the camera that answered', async () => {
    // The flip control's path: rear on request for the tripod setups — and the stream's own
    // report still decides what the screen believes answered.
    const { stream } = fakeStream('environment')
    const gUM = vi.fn(async () => stream)
    vi.stubGlobal('window', { isSecureContext: true })
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: gUM } })
    const opened = await openCamera(video(), 'environment')
    expect(gUM).toHaveBeenCalledWith({ video: { facingMode: { ideal: 'environment' } }, audio: false })
    expect(opened.facing).toBe('environment')
  })

  it('a refusal comes back as the denied code, with nothing attached', async () => {
    vi.stubGlobal('window', { isSecureContext: true })
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => { throw domError('NotAllowedError') }) } })
    const v = video()
    expect(await openCamera(v)).toEqual({ ok: false, code: 'denied' })
    expect(v.srcObject).toBe(null)
  })

  it('a video element that is gone takes the camera back off, not leaves it on', async () => {
    // The screen closed while the getUserMedia await was pending: the stream arrived for an
    // element that no longer exists. The camera light must not stay on for it.
    const { track, stream } = fakeStream('environment')
    vi.stubGlobal('window', { isSecureContext: true })
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => stream) } })
    expect(await openCamera(null)).toEqual({ ok: false, code: 'failed' })
    expect(track.stop).toHaveBeenCalled()
  })

  it('a failing srcObject assignment takes the camera back off too', async () => {
    const { track, stream } = fakeStream('environment')
    vi.stubGlobal('window', { isSecureContext: true })
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => stream) } })
    const v = { readyState: 0, play: vi.fn() }
    Object.defineProperty(v, 'srcObject', { set() { throw new Error('detached') } })
    expect(await openCamera(v)).toEqual({ ok: false, code: 'failed' })
    expect(track.stop).toHaveBeenCalled()
    expect(v.play).not.toHaveBeenCalled()
  })

  it('a page the camera cannot run on is answered before getUserMedia is asked', async () => {
    vi.stubGlobal('window', { isSecureContext: false })
    const gUM = vi.fn()
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: gUM } })
    expect(await openCamera(video())).toEqual({ ok: false, code: 'insecure' })
    expect(gUM).not.toHaveBeenCalled()
  })

  it('stopping a stream that is not there does nothing', () => {
    expect(() => stopCamera(null)).not.toThrow()
    expect(() => stopCamera(undefined)).not.toThrow()
  })

  it('a stream that never delivers a frame comes back as a failure, camera off', async () => {
    // The Android zombie of the 1.6 gate: getUserMedia answers and the element attaches, but the
    // camera was still releasing from the previous session, so no frame ever flows. Without the
    // first-frame gate the screen would sit live-looking over this dead stream.
    vi.useFakeTimers()
    const { track, stream } = fakeStream('user')
    vi.stubGlobal('window', { isSecureContext: true })
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => stream) } })
    const v = video({ readyState: 0, videoWidth: 0, videoHeight: 0 })
    const opened = openCamera(v)
    await vi.advanceTimersByTimeAsync(FIRST_FRAME_TIMEOUT_MS + 100)
    expect(await opened).toEqual({ ok: false, code: 'failed' })
    expect(track.stop).toHaveBeenCalled()
    vi.useRealTimers()
  })

  it('a camera whose first frame arrives late still opens', async () => {
    // The bound is generous, not impatient: pixels that show up after a beat are pixels.
    vi.useFakeTimers()
    const { stream } = fakeStream('user')
    vi.stubGlobal('window', { isSecureContext: true })
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => stream) } })
    const v = video({ readyState: 0, videoWidth: 0, videoHeight: 0 })
    const opened = openCamera(v)
    await vi.advanceTimersByTimeAsync(100)
    v.readyState = 2
    v.videoWidth = 1280
    v.videoHeight = 720
    await vi.advanceTimersByTimeAsync(50)
    expect((await opened).ok).toBe(true)
    vi.useRealTimers()
  })
})

describe('the camera release wait', () => {
  afterEach(() => vi.useRealTimers())

  // A track whose readyState the test flips by hand: Android's stop() is asynchronous, so the
  // track is not ended until the hardware says so — stop() alone is not a release.
  const endedTrack = () => ({ readyState: 'live', stop: vi.fn() })

  it('waits for the tracks to report ended, not just for stop() to have been called', async () => {
    vi.useFakeTimers()
    const track = endedTrack()
    let released = false
    const waiting = waitForCameraRelease({ getTracks: () => [track] }).then(() => { released = true })
    await vi.advanceTimersByTimeAsync(100)
    expect(released).toBe(false)
    track.readyState = 'ended'
    await vi.advanceTimersByTimeAsync(50)
    await waiting
    expect(released).toBe(true)
  })

  it('resolves at once when the tracks are already ended or there is nothing to wait for', async () => {
    vi.useFakeTimers()
    const ended = endedTrack()
    ended.readyState = 'ended'
    await waitForCameraRelease(null)
    await waitForCameraRelease({ getTracks: () => [] })
    await waitForCameraRelease({ getTracks: () => [ended] })
    // No polling was scheduled: every wait had nothing left to wait for.
    expect(vi.getTimerCount()).toBe(0)
  })

  it('gives up at the bound when a release never completes, so the open can still try', async () => {
    // A stuck device must not wedge the screen: the bound expires and the reopen tries anyway —
    // openCamera's first-frame gate is the backstop for the tail case.
    vi.useFakeTimers()
    const track = endedTrack()
    let released = false
    const waiting = waitForCameraRelease({ getTracks: () => [track] }, 500).then(() => { released = true })
    await vi.advanceTimersByTimeAsync(450)
    expect(released).toBe(false)
    await vi.advanceTimersByTimeAsync(100)
    await waiting
    expect(released).toBe(true)
  })
})