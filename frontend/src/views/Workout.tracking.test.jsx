// @vitest-environment happy-dom
// Camera-tracked exercises inside the workout session (FORK_PLAN 1.5): the tracker's place in the
// block follows the camera module, a counted set logs through the session's own tick (the row's
// done flag, the rest and the high-water mark all run as they do for any set), the hand tick moves
// the counter along, the plank previews without a counter, and a track that ends mid-set stops the
// panel with words. The camera hardware is task 1.6's gate: lib/camera-pose.ts is mocked here and
// the loop's frames are driven by hand — the session doing the counting is the real one, so what
// these pin is the wiring from core events to the session's log.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Workout from './Workout.jsx'
import { DEF, useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'

vi.mock('../lib/sound.js', () => ({ prepareAudio: vi.fn(), beep: vi.fn(), vibrate: vi.fn(), alertBuzz: vi.fn(), unlock: vi.fn(), restOver: vi.fn(), queueTones: vi.fn(() => () => {}) }))
vi.mock('../lib/api.js', () => ({ api: vi.fn(() => Promise.resolve({})) }))

const mocks = vi.hoisted(() => ({
  blocked: null,
  openCamera: async () => ({ ok: false, code: 'failed' }),
  loadDetector: async () => ({ detectForVideo: () => null }),
  loop: null,
  loopStops: 0,
  stoppedStreams: [],
  releaseCamera: async () => {},
}))
vi.mock('../lib/camera-pose.ts', () => ({
  cameraBlock: () => mocks.blocked,
  openCamera: (...a) => mocks.openCamera(...a),
  loadPoseDetector: () => mocks.loadDetector(),
  runPoseLoop: opts => { mocks.loop = opts; return () => { mocks.loopStops += 1 } },
  // Faithful to the real stopCamera: a stream that is not there is nothing to record — a panel
  // that never started (or is already down) coming down across a test boundary must not leak a
  // null into the next test's window.
  stopCamera: s => {
    if (!s) return
    mocks.stoppedStreams.push(s)
    for (const track of (s.getTracks ? s.getTracks() : [])) if (track.stop) track.stop()
  },
  waitForCameraRelease: (...a) => mocks.releaseCamera(...a),
}))

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const clone = value => JSON.parse(JSON.stringify(value))
// The catalogue links the tracker resolves through (lib/tracking-exercises.ts): the bodyweight
// squat and the front plank — the hold openGym's timed-exercise path runs.
const SQUAT = '1197'
const PLANK = '0463'
// A barbell squat is a planned exercise the module does not count: no link, no panel.
const BARBELLSQUAT = '0043'

const W = 1280
const H = 720
const lm = (px, py) => ({ x: px / W, y: py / H, z: 0, visibility: 0.9 })
// One MediaPipe-shaped 33-point frame with the squat's knee triples at `deg`, built the way
// CameraTracking.test.jsx builds them.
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
// Drive one held position of the loop: the real session counts it, the panel refreshes on it.
const frame = (deg, n = 30) => {
  for (let i = 0; i < n; i++) {
    const person = squatPerson(deg)
    const events = mocks.loop.session.feed([person], W, H, 1 / 30)
    act(() => mocks.loop.onEvents(events, [person]))
  }
}
// One full squat: rest, down into active, back up — the count goes up on the RETURN to rest.
const rep = () => { frame(165); frame(95); frame(165) }

const squatEntry = (sets = [{ w: 0, r: 2, done: false }]) =>
  ({ id: SQUAT, target: { mode: 'reps', reps: 2, bodyweight: true }, sets })
const plankEntry = (sets = [{ sec: 45, done: false }]) =>
  ({ id: PLANK, target: { mode: 'time', sets: 1, sec: 45, bodyweight: true }, sets })

let root, container
beforeEach(() => {
  useUI.setState({ sheets: [], toastMsg: '', timer: null, work: null })
  mocks.blocked = null
  mocks.loop = null
  mocks.loopStops = 0
  mocks.stoppedStreams = []
  mocks.releaseCamera = async () => {}
  mocks.openCamera = async () => ({ ok: true, stream: { getTracks: () => [], getVideoTracks: () => [] }, facing: 'environment' })
  mocks.loadDetector = async () => ({ detectForVideo: () => null })
})
afterEach(() => {
  if (root) act(() => root.unmount())
  container?.remove()
  root = container = null
})

function mount(entries, modules, activeOverrides = {}) {
  const S = clone(DEF)
  Object.assign(S, { unit: 'kg', workoutView: 'list', modules })
  S.active = { id: 'a', d: '2026-10-09', start: Date.now(), routineId: null, name: 'Tracked', bw: null, cur: 0, workoutView: 'list', entries, ...activeOverrides }
  useStore.setState({ S, user: null })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<MemoryRouter><Workout /></MemoryRouter>))
}

const buttons = () => [...container.querySelectorAll('button')]
const byText = text => buttons().find(b => b.textContent.trim() === text)
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })
const startTracking = async () => {
  const btn = byText('Track with camera')
  expect(btn, 'the tracker offers its Start').toBeTruthy()
  await act(async () => { btn.click() })
  await settle()
}
const repsShown = () => container.querySelector('.camset .cam-readouts .cam-num')?.textContent

describe('the tracker follows the camera module', () => {
  it('module off: no panel in the block, and the session flows exactly as before', () => {
    mount([squatEntry()], { camera: false })
    expect(container.querySelector('.camset')).toBeNull()
    expect(byText('Track with camera')).toBeUndefined()
    // The row ticks as it always did: the set logs, manual logging intact.
    act(() => { container.querySelectorAll('[role="checkbox"]')[0].click() })
    expect(useStore.getState().S.active.entries[0].sets[0].done).toBe(true)
  })

  it('module on: the planned squat gets the counter, and the plank the hold panel', () => {
    mount([squatEntry(), plankEntry()], {})
    expect(container.querySelectorAll('.camset')).toHaveLength(2)
    expect(byText('Track with camera')).toBeTruthy()
    // The hold says where its clock comes from: the row's own timed path, not a counter.
    expect(container.textContent).toContain('This is a timed hold.')
  })

  it('an exercise the module does not count gets no panel', () => {
    mount([{ id: BARBELLSQUAT, target: { mode: 'reps', reps: 5 }, sets: [{ w: 60, r: 5, done: false }] }], {})
    expect(container.querySelector('.camset')).toBeNull()
  })

  it('a saved workout being edited, or logged into the past, gets no panel', () => {
    mount([squatEntry()], {}, { editingWorkoutId: 'w1' })
    expect(container.querySelector('.camset')).toBeNull()
    mount([squatEntry()], {}, { backfill: true })
    expect(container.querySelector('.camset')).toBeNull()
  })
})

describe('a counted set logs through the session', () => {
  it('counts live, suggests the set at its planned target, and logs it through the tick', async () => {
    mount([squatEntry([{ w: 0, r: 2, done: false }])], {})
    await startTracking()
    expect(mocks.loop).toBeTruthy()
    expect(repsShown()).toBe('0')
    rep()
    expect(repsShown()).toBe('1')
    // Below the target: no suggestion yet.
    expect(byText('Log set')).toBeUndefined()
    rep()
    expect(repsShown()).toBe('2')
    // The planned target is reached: the set is suggested, and tapping it logs the counted reps
    // through the session's own tick — done, the time, and the row the rest and the high-water
    // mark all read.
    const log = byText('Log set')
    expect(log).toBeTruthy()
    await act(async () => { log.click() })
    const row = useStore.getState().S.active.entries[0].sets[0]
    expect(row.done).toBe(true)
    expect(row.r).toBe(2)
    expect(Number.isFinite(row.at)).toBe(true)
  })

  it('a hand-ticked set moves the counter to the next one, fresh', async () => {
    mount([squatEntry([{ w: 0, r: 9, done: false }, { w: 0, r: 9, done: false }])], {})
    await startTracking()
    rep()
    expect(repsShown()).toBe('1')
    // The row's own checkbox, mid-count: manual logging stays available, and the counter follows.
    act(() => { container.querySelectorAll('[role="checkbox"]')[0].click() })
    expect(useStore.getState().S.active.entries[0].sets[0].done).toBe(true)
    frame(165)
    expect(repsShown()).toBe('0')
    expect(byText('Log set')).toBeUndefined()
  })

  it('the cues surface as toasts through the shared copy, never re-derived', async () => {
    mount([squatEntry([{ w: 0, r: 9, done: false }])], {})
    await startTracking()
    // A dip into the dead band and back: a partial rep, the go-deeper cue, no count.
    frame(165)
    frame(120)
    frame(165)
    expect(useUI.getState().toastMsg).toContain('Go deeper')
    expect(repsShown()).toBe('0')
  })
})

describe('the plank, and the track ending', () => {
  it('plank previews without a counter: the hold logs through the row’s timed path', async () => {
    const load = vi.fn(mocks.loadDetector)
    mocks.loadDetector = load
    mount([plankEntry()], {})
    await startTracking()
    // No model, no loop, no session for a hold — the camera is a preview, and the clock is the
    // row's play button (openGym's timed-exercise path).
    expect(load).not.toHaveBeenCalled()
    expect(mocks.loop).toBe(null)
    expect(container.querySelector('.camset .cam-readouts')).toBeNull()
    expect(container.textContent).toContain('This is a timed hold.')
    expect(byText('Stop')).toBeTruthy()
  })

  it('a track ending mid-set stops the panel cleanly and says so', async () => {
    const listeners = {}
    const track = {
      stop: vi.fn(),
      addEventListener: (name, fn) => { (listeners[name] = listeners[name] || []).push(fn) },
      removeEventListener: (name, fn) => { listeners[name] = (listeners[name] || []).filter(f => f !== fn) },
    }
    const stream = { getTracks: () => [track], getVideoTracks: () => [track] }
    mocks.openCamera = async () => ({ ok: true, stream, facing: 'environment' })
    mount([squatEntry()], {})
    await startTracking()
    act(() => { for (const fn of listeners.ended || []) fn({ type: 'ended' }) })
    expect(container.textContent).toContain('The camera stopped sending video.')
    expect(mocks.loopStops).toBe(1)
    expect(mocks.stoppedStreams).toContain(stream)
    // Start is offered again: the error stands in for a frozen panel, not a dead end.
    expect(byText('Track with camera')).toBeTruthy()
  })
})

describe('the panel camera flip', () => {
  // An openCamera that answers with the facing it was asked for, the way a phone's two cameras do,
  // and keeps the streams it handed out so a test can watch them come down.
  const answering = () => {
    const streams = []
    const open = vi.fn(async (video, facing = 'user') => {
      const track = { stop: vi.fn() }
      const stream = { getTracks: () => [track], getVideoTracks: () => [track] }
      streams.push(stream)
      return { ok: true, stream, facing }
    })
    mocks.openCamera = open
    return { open, streams }
  }

  it('asks for the front camera by default, and the flip reopens on the rear', async () => {
    const { open, streams } = answering()
    mount([squatEntry()], {})
    await startTracking()
    expect(open.mock.calls[0][1]).toBe('user')
    expect(byText('Stop')).toBeTruthy()
    await act(async () => { byText('Flip camera').click() })
    await settle()
    // The first stream came fully down — light included — and the panel is live on the second.
    expect(mocks.stoppedStreams).toEqual([streams[0]])
    expect(open).toHaveBeenCalledTimes(2)
    expect(open.mock.calls[1][1]).toBe('environment')
    expect(byText('Stop')).toBeTruthy()
  })

  it('the hold panel flips too: the preview reopens on the other camera', async () => {
    const { open } = answering()
    mount([plankEntry()], {})
    await startTracking()
    expect(open.mock.calls[0][1]).toBe('user')
    await act(async () => { byText('Flip camera').click() })
    await settle()
    expect(open).toHaveBeenCalledTimes(2)
    expect(open.mock.calls[1][1]).toBe('environment')
    expect(byText('Stop')).toBeTruthy()
  })

  it('the flip does not reopen before the hardware has released', async () => {
    // The panel's flip takes the practice screen's serialized path: the stream comes down at
    // once, and the reopen waits for the camera's release — an immediate reopen can race
    // Android's async stop() and come back a stream that never delivers frames.
    const { open } = answering()
    let release
    mocks.releaseCamera = () => new Promise(r => { release = r })
    mount([squatEntry()], {})
    await startTracking()
    expect(open).toHaveBeenCalledTimes(1)
    await act(async () => { byText('Flip camera').click() })
    // The old stream is down, and the reopen is held back by the pending release.
    expect(mocks.stoppedStreams).toHaveLength(1)
    expect(open).toHaveBeenCalledTimes(1)
    release()
    await settle()
    expect(open).toHaveBeenCalledTimes(2)
    expect(open.mock.calls[1][1]).toBe('environment')
    expect(byText('Stop')).toBeTruthy()
  })
})