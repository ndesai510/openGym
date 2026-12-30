// @vitest-environment happy-dom
// The camera practice screen (FORK_PLAN 1.4): the exercise chips and tips, the start/stop flow,
// the readouts fed by the real pure session, the cues, the error words, the mirror toggle, and
// the timed hold (plank) the screen refuses to count. The camera hardware is task 1.6's gate:
// lib/camera-pose.ts is mocked here, and the loop's frame is driven by hand — the session doing
// the counting is the real one, so the wiring from core events to screen is what these pin.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  blocked: null,
  openCamera: async () => ({ ok: false, code: 'failed' }),
  loadDetector: async () => ({ detectForVideo: () => null }),
  loop: null,
  loopStops: 0,
  stoppedStreams: [],
}))
vi.mock('../lib/camera-pose.ts', () => ({
  cameraBlock: () => mocks.blocked,
  openCamera: (...a) => mocks.openCamera(...a),
  loadPoseDetector: () => mocks.loadDetector(),
  runPoseLoop: opts => { mocks.loop = opts; return () => { mocks.loopStops += 1 } },
  stopCamera: s => { mocks.stoppedStreams.push(s) },
}))
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }))

import CameraTracking from './CameraTracking.jsx'
import { TRACKING_EXERCISES } from '../lib/tracking-exercises.ts'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const W = 1280
const H = 720
const lm = (px, py) => ({ x: px / W, y: py / H, z: 0, visibility: 0.9 })

// One MediaPipe-shaped 33-point frame with the squat's knee triples at `deg` (the joint's
// interior angle in pixels), built the way pose-session.test.js builds them.
const squatPerson = deg => {
  const pts = Array.from({ length: 33 }, (_, i) => lm(100 + i * 10, 100 + (i % 7) * 10))
  const rad = (deg * Math.PI) / 180
  for (const [hip, knee, ankle] of [[23, 25, 27], [24, 26, 28]]) {
    pts[hip] = lm(640 + 200 * Math.cos(rad), 360 - 200 * Math.sin(rad))
    pts[knee] = lm(640, 360)
    pts[ankle] = lm(840, 360)
  }
  return pts
}

const fakeStream = () => {
  const track = { stop: vi.fn() }
  return { track, stream: { getTracks: () => [track], getVideoTracks: () => [track] } }
}

// Drive one frame of the mocked loop: the real session counts it, the screen refreshes on it.
// Long holds so the smoothed angle settles inside the zones the way real reps do.
const frame = (deg, n = 30) => {
  for (let i = 0; i < n; i++) {
    const person = squatPerson(deg)
    const events = mocks.loop.session.feed([person], W, H, 1 / 30)
    act(() => mocks.loop.onEvents(events, [person]))
  }
}

let host, root, liveStream
beforeEach(() => {
  mocks.blocked = null
  mocks.loop = null
  mocks.loopStops = 0
  mocks.stoppedStreams = []
  liveStream = fakeStream().stream
  mocks.openCamera = async () => ({ ok: true, stream: liveStream, facing: 'environment' })
  mocks.loadDetector = async () => ({ detectForVideo: () => null })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const mount = () => act(async () => { root.render(<CameraTracking />) })
const button = text => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === text)
const chip = text => [...host.querySelectorAll('.cam-exercises .chip')].find(b => b.textContent.trim() === text)
const click = async el => { await act(async () => { el.click() }) }

describe('the practice screen', () => {
  it('opens on the five tracked exercises, the squat tip, and Start', async () => {
    await mount()
    expect(host.querySelector('h1').textContent).toBe('Camera tracking')
    const TITLES = { squat: 'Squat', 'push-up': 'Push-up', 'bicep-curl': 'Bicep curl', 'jumping-jack': 'Jumping jack', plank: 'Plank' }
    for (const ex of TRACKING_EXERCISES) expect(chip(TITLES[ex.id]), ex.id).toBeTruthy()
    expect(host.textContent).toContain('Side-on camera, whole body in frame')
    expect(button('Start').disabled).toBe(false)
    expect(button('Stop')).toBeUndefined()
  })

  it('start opens the camera, and the readouts count what the core emits', async () => {
    await mount()
    await click(button('Start'))
    expect(button('Stop')).toBeTruthy()
    expect(mocks.loop).toBeTruthy()
    // One full squat: rest, down into active, back up — the count goes up on the RETURN to rest.
    // The holds are long because the screen's session runs the real smoothing time constant:
    // thirty frames at 30 fps settle the filtered angle inside the zone, as a real hold does.
    frame(165); frame(95); frame(165)
    expect(host.textContent).toContain('Reps')
    const reps = host.querySelector('.cam-readouts .cam-fig .cam-num')
    expect(reps.textContent).toBe('1')
    // Settled back at rest: the phase names the zone, and the angle is a degree reading.
    expect(host.textContent).toContain('Rest')
    expect(host.textContent).toMatch(/\d+°/)
    expect(host.textContent).toContain('Knee')
    // The set clock runs on the core's own seconds.
    expect(host.textContent).toMatch(/\d+:\d\d/)
  })

  it('a partial rep surfaces the cue with the depth reached, never a count', async () => {
    await mount()
    await click(button('Start'))
    frame(165)
    frame(120) // a dip into the dead band: 75% of the rest→active range, past the cue floor
    frame(165)
    const cue = host.querySelector('.cam-cue')
    expect(cue?.textContent).toContain('Go deeper')
    expect(cue?.textContent).toMatch(/\d+%/)
    const reps = host.querySelector('.cam-readouts .cam-fig .cam-num')
    expect(reps.textContent).toBe('0')
  })

  it('stop releases the camera and clears the screen back to Start', async () => {
    await mount()
    await click(button('Start'))
    await click(button('Stop'))
    expect(mocks.loopStops).toBe(1)
    expect(mocks.stoppedStreams).toEqual([liveStream])
    expect(button('Start')).toBeTruthy()
    expect(button('Stop')).toBeUndefined()
    expect(host.querySelector('.cam-readouts')).toBeNull()
  })

  it('each mode (the curl) reads both arms on their own', async () => {
    await mount()
    await click(chip('Bicep curl'))
    expect(host.textContent).toContain('Facing the camera, upper body in frame')
    await click(button('Start'))
    // Each arm reads on its own: its angle, its phase, its side. The joint is the exercise's.
    expect(host.textContent).toContain('Left')
    expect(host.textContent).toContain('Right')
    expect(host.textContent).toContain('Get ready')
  })

  it('the mirror toggle flips the preview and stays flipped', async () => {
    await mount()
    const stage = host.querySelector('.cam-stage')
    expect(stage.classList.contains('mirrored')).toBe(false)
    await click(button('Mirror'))
    expect(host.querySelector('.cam-stage').classList.contains('mirrored')).toBe(true)
    expect(button('Mirror').getAttribute('aria-pressed')).toBe('true')
  })
})

describe('the camera flip', () => {
  // An openCamera that answers with the facing it was asked for, the way a phone's two cameras
  // do, and keeps the streams it handed out so a test can watch them come down.
  const answering = () => {
    const streams = []
    const open = vi.fn(async (video, facing = 'user') => {
      const { stream } = fakeStream()
      streams.push(stream)
      return { ok: true, stream, facing }
    })
    mocks.openCamera = open
    return { open, streams }
  }
  const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })
  const mirrored = () => host.querySelector('.cam-stage').classList.contains('mirrored')

  it('asks for the front camera by default', async () => {
    // The 1.6 gate feedback: the reader tracks themselves on screen, so Start opens the front.
    const { open } = answering()
    await mount()
    await click(button('Start'))
    expect(open.mock.calls[0][1]).toBe('user')
  })

  it('flip while idle waits for the next Start', async () => {
    const { open } = answering()
    await mount()
    await click(button('Flip camera'))
    expect(open).not.toHaveBeenCalled()
    await click(button('Start'))
    expect(open.mock.calls[0][1]).toBe('environment')
  })

  it('flip while live stops the current stream and reopens on the other camera', async () => {
    const { open, streams } = answering()
    await mount()
    await click(button('Start'))
    expect(button('Stop')).toBeTruthy()
    await click(button('Flip camera'))
    // The first stream came fully down — light included — and the loop with it.
    expect(mocks.loopStops).toBe(1)
    expect(mocks.stoppedStreams).toEqual([streams[0]])
    expect(open).toHaveBeenCalledTimes(2)
    expect(open.mock.calls[1][1]).toBe('environment')
    // Live again on the new camera: Stop is offered, the loop runs.
    expect(button('Stop')).toBeTruthy()
    expect(mocks.loop).toBeTruthy()
  })

  it('the mirror default follows the flip: front mirrored, rear not', async () => {
    answering()
    await mount()
    await click(button('Start'))
    expect(mirrored()).toBe(true)
    await click(button('Flip camera'))
    expect(mirrored()).toBe(false)
    await click(button('Flip camera'))
    expect(mirrored()).toBe(true)
  })

  it('a mirror the reader touched stays put through flips', async () => {
    answering()
    await mount()
    await click(button('Start'))
    await click(button('Mirror')) // off, on the front camera
    expect(mirrored()).toBe(false)
    await click(button('Flip camera')) // rear: still not mirrored
    expect(mirrored()).toBe(false)
    await click(button('Flip camera')) // front again: still the reader's call
    expect(mirrored()).toBe(false)
  })

  it('flip waits out a start in flight', async () => {
    let release
    mocks.openCamera = () => new Promise(r => { release = r })
    await mount()
    await click(button('Start'))
    // The camera is opening: a second open over the first would leak the first stream, so the
    // button waits the start out.
    expect(button('Flip camera').disabled).toBe(true)
    release({ ok: false, code: 'denied' })
    await flush()
    expect(button('Flip camera').disabled).toBe(false)
  })

  it('a screen closed during a flip’s reopen stops the stream that arrives after', async () => {
    let second
    const streams = []
    mocks.openCamera = vi.fn((video, facing = 'user') => {
      const { stream } = fakeStream()
      streams.push(stream)
      if (streams.length === 1) return Promise.resolve({ ok: true, stream, facing })
      return new Promise(r => { second = r })
    })
    await mount()
    await click(button('Start'))
    expect(button('Stop')).toBeTruthy()
    await click(button('Flip camera')) // teardown done; the reopen suspends on the camera
    act(() => root.unmount())
    second({ ok: true, stream: streams[1], facing: 'environment' })
    await flush()
    // The arriving stream is stopped on the spot — hole 2's guard holds on the flip's path too —
    // and the first one went down with the flip's stop().
    expect(mocks.stoppedStreams).toContain(streams[0])
    expect(mocks.stoppedStreams).toContain(streams[1])
  })
})

describe('the camera cannot run here', () => {
  it('a plain-HTTP page is told so before Start is ever pressed', async () => {
    mocks.blocked = 'insecure'
    const open = vi.fn(mocks.openCamera)
    mocks.openCamera = open
    await mount()
    expect(host.textContent).toContain('The camera needs a secure connection. Open openGym over HTTPS (or on localhost) and try again.')
    expect(button('Start').disabled).toBe(true)
    expect(open).not.toHaveBeenCalled()
  })

  it('a refusal is answered with the app’s own words, and Start is offered again', async () => {
    mocks.openCamera = async () => ({ ok: false, code: 'denied' })
    await mount()
    await click(button('Start'))
    expect(host.textContent).toContain('Camera access was denied. Allow it in your browser and try again.')
    expect(button('Start')).toBeTruthy()
    expect(button('Start').disabled).toBe(false)
  })

  it('a failing start says it could not start', async () => {
    mocks.openCamera = async () => { throw new Error('boom') }
    await mount()
    await click(button('Start'))
    expect(host.textContent).toContain('The camera could not start. Try again.')
  })
})

describe('the timed hold', () => {
  it('plank is refused as a hold: the note stands in for the counter', async () => {
    await mount()
    await click(chip('Plank'))
    expect(host.textContent).toContain('This is a timed hold, not a rep cycle. Its clock comes with workout logging.')
    expect(button('Start')).toBeUndefined()
    expect(host.querySelector('.cam-stage')).toBeNull()
    expect(host.textContent).toContain('Side-on camera, whole body in frame')
  })
})

describe('unmount mid-start (the two 1B holes)', () => {
  // A promise the test resolves by hand: start() suspends on it, the screen goes, and the
  // continuation answers to a screen that is gone.
  const deferred = () => {
    let resolve
    const promise = new Promise(r => { resolve = r })
    return { promise, resolve }
  }
  const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

  it('a screen closed during the first model load closes the detector that arrives after', async () => {
    const load = deferred()
    mocks.loadDetector = () => load.promise
    const open = vi.fn(mocks.openCamera)
    mocks.openCamera = open
    await mount()
    await click(button('Start'))
    act(() => root.unmount())
    // The model arrives for a screen that is gone: closed on the spot, never assigned, and the
    // camera is never opened for it.
    const detector = { detectForVideo: () => null, close: vi.fn() }
    load.resolve(detector)
    await flush()
    expect(detector.close).toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    expect(mocks.loop).toBe(null)
  })

  it('a screen closed while the camera is opening stops the stream that arrives after', async () => {
    const open = deferred()
    mocks.openCamera = () => open.promise
    await mount()
    await click(button('Start'))
    await flush()   // the model loads; start() now suspends on the camera
    act(() => root.unmount())
    const stream = fakeStream().stream
    open.resolve({ ok: true, stream, facing: 'environment' })
    await flush()
    // The camera light goes out with the screen, and no loop runs for it.
    expect(mocks.stoppedStreams).toContain(stream)
    expect(mocks.loop).toBe(null)
  })
})

describe('the track ending mid-session', () => {
  // A video track that ends (device unplugged, taken over by another app) carries its own little
  // event system: the screen listens, and answers with a stop and words instead of frozen readouts.
  const eventTrack = () => {
    const listeners = {}
    return {
      stop: vi.fn(),
      addEventListener: (name, fn) => { (listeners[name] = listeners[name] || []).push(fn) },
      removeEventListener: (name, fn) => { listeners[name] = (listeners[name] || []).filter(f => f !== fn) },
      emit: name => { for (const fn of (listeners[name] || []).slice()) fn({ type: name }) },
    }
  }
  const withTrack = track => {
    const stream = { getTracks: () => [track], getVideoTracks: () => [track] }
    mocks.openCamera = async () => ({ ok: true, stream, facing: 'environment' })
    return stream
  }

  it('stops cleanly and shows the error instead of freezing the readouts', async () => {
    const track = eventTrack()
    const stream = withTrack(track)
    await mount()
    await click(button('Start'))
    expect(button('Stop')).toBeTruthy()
    act(() => track.emit('ended'))
    expect(host.textContent).toContain('The camera stopped sending video. Check the camera and try again.')
    expect(mocks.loopStops).toBe(1)
    expect(mocks.stoppedStreams).toContain(stream)
    // Start is offered again: the error stands in for a frozen screen, not a dead end.
    expect(button('Start')).toBeTruthy()
    expect(button('Stop')).toBeUndefined()
  })

  it('a Stop by hand ends the track too, but surfaces no error', async () => {
    const track = eventTrack()
    withTrack(track)
    await mount()
    await click(button('Start'))
    await click(button('Stop'))
    // Stopping the tracks ends them, and the ended event arrives after the listener is gone:
    // the screen is back at idle, not in an error state.
    act(() => track.emit('ended'))
    expect(host.querySelector('.cam-error')).toBeNull()
    expect(button('Start')).toBeTruthy()
  })
})