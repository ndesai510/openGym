// The session wiring (pose-session.ts): known MediaPipe-shaped 33-point arrays in, the rep
// counter's event stream out. This is the seam the browser glue drives, so it is tested here
// rather than against hardware: a full rep through the mapper, a nobody-in-frame gap, the per-side
// and mean modes, and the timed hold the session must refuse. The counting rules themselves are
// pinned in rep-counter.test.js; nothing here re-checks them, only that the wiring delivers.
import { describe, expect, it } from 'vitest'
import { createPoseSession } from './pose-session.ts'
import { POSE_LANDMARK_COUNT } from './pose-mapping.ts'
import { trackingConfig } from './tracking-exercises.ts'

const W = 1280
const H = 720
const SQUAT = trackingConfig('squat')
const CURL = trackingConfig('bicep-curl')
const JACK = trackingConfig('jumping-jack')
const PLANK = trackingConfig('plank')

// The state machine reads like raw angles with the time constant made tiny, as in
// rep-counter.test.js — these tests are about the wiring, not the filter.
const FAST = { smoothTau: 0.001 }

const lm = (px, py, visibility = 0.9) => ({ x: px / W, y: py / H, z: 0, visibility })

// One person, both of a joint's triples placed at their angles (or `null` for a side out of
// frame, its landmarks gone), the rest filler.
const person = (joint, degLeft, degRight = degLeft) => {
  const pts = Array.from({ length: POSE_LANDMARK_COUNT }, (_, i) => lm(100 + i * 10, 100 + (i % 7) * 10))
  const place = (indices, deg) => {
    const rad = (deg * Math.PI) / 180
    pts[indices[0]] = lm(640 + 200 * Math.cos(rad), 360 - 200 * Math.sin(rad))
    pts[indices[1]] = lm(640, 360)
    pts[indices[2]] = lm(840, 360)
  }
  place(joint.left, degLeft)
  if (degRight === null) for (const i of joint.right) pts[i] = null
  else place(joint.right, degRight)
  return pts
}

const hold = (deg, n, joint = SQUAT.joint.landmarks) => Array.from({ length: n }, () => person(joint, deg, deg))

const of = (events, type) => events.filter(e => e.type === type)

describe('a rep through the wiring', () => {
  it('counts one squat from MediaPipe-shaped frames, phase changes and all', () => {
    const session = createPoseSession(SQUAT, FAST)
    const events = []
    // rest held, down through the dead band into active, held, back up — one full cycle.
    for (const f of [...hold(165, 5), ...hold(150, 2), ...hold(120, 2), ...hold(95, 5), ...hold(140, 2), ...hold(165, 5)]) {
      events.push(...session.feed([f], W, H, 1 / 30))
    }
    const snap = session.snapshot()
    expect(snap.reps).toBe(1)
    expect(of(events, 'rep')).toHaveLength(1)
    expect(of(events, 'phase').map(e => e.phase)).toEqual(['rest', 'active', 'rest'])
    // 'select' mode: the reading follows the better-visible side; both are equal here, so left.
    expect(snap.selected).toBe('left')
    expect(snap.channels.left.angle).not.toBe(null)
  })

  it('carries the interval through: the counter\'s clock is the sum of the dt values fed', () => {
    const session = createPoseSession(SQUAT, FAST)
    session.feed([person(SQUAT.joint.landmarks, 165)], W, H, 0)
    session.feed([person(SQUAT.joint.landmarks, 165)], W, H, 0.5)
    session.feed([person(SQUAT.joint.landmarks, 165)], W, H, 0.25)
    expect(session.snapshot().t).toBeCloseTo(0.75)
  })

  it('counts each arm of a curl on its own, and the mean of a jumping jack across both', () => {
    // Curl is 'each': one arm down and back is a rep; the other arm's absence is its own gap,
    // not the set's.
    const curl = createPoseSession(CURL, FAST)
    let reps = 0
    const oneArm = (deg, n) => { for (let i = 0; i < n; i++) reps += of(curl.feed([person(CURL.joint.landmarks, deg, null)], W, H, 1 / 30), 'rep').length }
    oneArm(155, 5); oneArm(50, 5); oneArm(155, 5)
    expect(curl.snapshot().reps).toBe(1)
    // Jack is 'mean': both arms together, one channel.
    const jack = createPoseSession(JACK, FAST)
    let jreps = 0
    for (const f of [...hold(40, 5, JACK.joint.landmarks), ...hold(130, 5, JACK.joint.landmarks), ...hold(40, 5, JACK.joint.landmarks)]) {
      jreps += of(jack.feed([f], W, H, 1 / 30), 'rep').length
    }
    expect(jreps).toBe(1)
    expect(jack.snapshot().channels.mean.phase).toBe('rest')
  })
})

describe('nobody in frame', () => {
  it('bridges a short blink and abandons a long one with the step-back cue', () => {
    const session = createPoseSession(SQUAT, { ...FAST, maxBridgeFrames: 3 })
    let events = []
    for (let i = 0; i < 5; i++) events.push(...session.feed([person(SQUAT.joint.landmarks, 165)], W, H, 1 / 30))
    expect(of(events, 'phase').map(e => e.phase)).toEqual(['rest'])
    events = []
    for (let i = 0; i < 3; i++) events.push(...session.feed(null, W, H, 1 / 30)) // a blink: bridged
    expect(of(events, 'cue')).toHaveLength(0)
    for (let i = 0; i < 1; i++) events.push(...session.feed(undefined, W, H, 1 / 30)) // one too many
    expect(of(events, 'cue').map(e => e.cue)).toContain('step-back-into-frame')
    expect(session.snapshot().channels.left.phase).toBe('idle')
  })

  it('a frame the model could not read is the same as nobody: no crash, no count', () => {
    const session = createPoseSession(SQUAT, FAST)
    const junk = [{ x: NaN, y: NaN, visibility: 0 }]
    expect(() => session.feed([junk], W, H, 1 / 30)).not.toThrow()
    expect(session.snapshot().reps).toBe(0)
  })
})

describe('the timed hold', () => {
  it('is refused loudly, with the FORK_PLAN reason, rather than counted as nothing', () => {
    expect(() => createPoseSession(PLANK)).toThrow(/timed hold/)
  })
})