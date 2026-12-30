// The MediaPipe → core adapter (pose-mapping.ts), fed known MediaPipe-shaped arrays: the joint
// triples the config's indices name, the frame the counter reads, and the skeleton's fade. The
// fixtures are built the way PoseLandmarker emits them — normalised by frame width/height — so the
// normalised → pixel conversion (pose-tracking.ts) is exercised on the way through, on a true 16:9
// frame where the two axes scale differently.
import { describe, expect, it } from 'vitest'
import { POSE_CONNECTIONS, POSE_LANDMARK_COUNT, jointTriples, overlayAlpha, overlayFrame, toTrackingFrame } from './pose-mapping.ts'
import { trackingConfig } from './tracking-exercises.ts'

const W = 1280
const H = 720
const SQUAT = trackingConfig('squat')
const JACK = trackingConfig('jumping-jack')

// One landmark, normalised the way MediaPipe emits it: x by width, y by height.
const lm = (px, py, visibility = 0.9) => ({ x: px / W, y: py / H, z: 0, visibility })

// A 33-point frame with one joint's triple placed at `deg` (the interior angle at the middle
// point, in pixels) and every other landmark a plausible filler at `vis`. The geometry is the
// rep-counter tests' joint(): middle at (640, 360), distal 200 px to the right, proximal on the
// circle of radius 200 — the angle at the middle is exactly `deg` for 0..180.
const person = (indices, deg, { vis = 0.9 } = {}) => {
  const pts = Array.from({ length: POSE_LANDMARK_COUNT }, (_, i) => lm(100 + i * 10, 100 + (i % 7) * 10, vis))
  const rad = (deg * Math.PI) / 180
  pts[indices[0]] = lm(640 + 200 * Math.cos(rad), 360 - 200 * Math.sin(rad), vis)
  pts[indices[1]] = lm(640, 360, vis)
  pts[indices[2]] = lm(840, 360, vis)
  return pts
}

describe('jointTriples', () => {
  it('pulls the config\'s indices out in proximal → middle → distal order, scores and all', () => {
    const p = person(SQUAT.joint.landmarks.left, 95)
    const trip = jointTriples(p, SQUAT.joint.landmarks.left)
    expect(trip).toHaveLength(3)
    expect(trip.map(l => p.indexOf(l))).toEqual([-1, -1, -1]) // copies, not references into the frame
    expect(trip[0].x).toBeCloseTo(p[23].x)
    expect(trip[1].x).toBeCloseTo(p[25].x)
    expect(trip[2].x).toBeCloseTo(p[27].x)
    expect(trip[0].visibility).toBe(0.9)
    // The middle landmark is the joint the angle is measured at: 95° in the fixture above.
    expect(trip[1]).toEqual({ x: 640 / W, y: 360 / H, z: 0, visibility: 0.9 })
  })

  it('reads a frame that is not a pose — short, null, or junk — as no side at all', () => {
    expect(jointTriples(null, [23, 25, 27])).toBe(null)
    expect(jointTriples(undefined, [23, 25, 27])).toBe(null)
    expect(jointTriples(Array.from({ length: 32 }, () => lm(1, 1)), [23, 25, 27])).toBe(null)
    const junk = person([23, 25, 27], 95)
    junk[25] = { x: NaN, y: 0.5, visibility: 0.9 }
    expect(jointTriples(junk, [23, 25, 27])).toBe(null)
    junk[27] = null
    expect(jointTriples(person([23, 25, 27], 95), [23, 25, 27])).not.toBe(null)
  })

  it('leaves the visibility score absent when MediaPipe did not send one, so gating reads 0', () => {
    const p = person([23, 25, 27], 95)
    for (const i of [23, 25, 27]) delete p[i].visibility
    const trip = jointTriples(p, [23, 25, 27])
    expect(trip.every(l => l.visibility === undefined)).toBe(true)
  })

  it('works for the inverse joint too: the jumping jack\'s hip → shoulder → elbow', () => {
    const trip = jointTriples(person(JACK.joint.landmarks.left, 130), JACK.joint.landmarks.left)
    expect(trip).toHaveLength(3)
    expect(trip[1].y).toBeCloseTo(360 / H) // the shoulder, the middle of the triple
  })
})

describe('toTrackingFrame', () => {
  it('maps the first person onto both sides with the frame size and interval riding along', () => {
    const p = person(SQUAT.joint.landmarks.left, 165)
    for (const i of SQUAT.joint.landmarks.right) p[i] = p[i - 1] // a mirror leg, same angle
    const frame = toTrackingFrame([p], SQUAT.joint.landmarks, W, H, 1 / 30)
    expect(frame.dt).toBe(1 / 30)
    expect(frame.frameW).toBe(W)
    expect(frame.frameH).toBe(H)
    expect(frame.left).toHaveLength(3)
    expect(frame.right).toHaveLength(3)
  })

  it('sends nobody in frame, or a not-a-pose result, as a frame with neither side', () => {
    const empty = toTrackingFrame([], SQUAT.joint.landmarks, W, H, 0)
    expect(empty.left).toBeUndefined()
    expect(empty.right).toBeUndefined()
    expect(toTrackingFrame(null, SQUAT.joint.landmarks, W, H, 0).left).toBeUndefined()
    expect(toTrackingFrame([null], SQUAT.joint.landmarks, W, H, 0).right).toBeUndefined()
    expect(toTrackingFrame([person([23, 25, 27], 95).slice(0, 20)], SQUAT.joint.landmarks, W, H, 0).left).toBeUndefined()
  })

  it('keeps the sides apart: one leg out of frame is that side only', () => {
    const p = person(SQUAT.joint.landmarks.left, 165)
    p[26] = null // the right knee gone
    const frame = toTrackingFrame([p], SQUAT.joint.landmarks, W, H, 1 / 30)
    expect(frame.left).toHaveLength(3)
    expect(frame.right).toBeUndefined()
  })
})

describe('the overlay fade', () => {
  it('clamps a confidence to 0..1 and reads a missing score as invisible', () => {
    expect(overlayAlpha(0.9)).toBe(0.9)
    expect(overlayAlpha(1)).toBe(1)
    expect(overlayAlpha(1.4)).toBe(1)
    expect(overlayAlpha(-0.2)).toBe(0)
    expect(overlayAlpha(undefined)).toBe(0)
    expect(overlayAlpha(null)).toBe(0)
    expect(overlayAlpha(NaN)).toBe(0)
  })

  it('converts to pixels on the true frame size and fades each bone by its weaker end', () => {
    const p = person(SQUAT.joint.landmarks.left, 95, { vis: 0.9 })
    p[25].visibility = 0.3 // the knee itself, half trusted
    const { pts, links } = overlayFrame(p, W, H)
    expect(pts).toHaveLength(POSE_LANDMARK_COUNT)
    // The knee: x scaled by the width, y by the height — the conversion the angle core insists on.
    expect(pts[25].x).toBeCloseTo(640)
    expect(pts[25].y).toBeCloseTo(360)
    expect(pts[25].alpha).toBeCloseTo(0.3)
    const kneeLinks = links.filter(l => l.a === 25 || l.b === 25)
    expect(kneeLinks.length).toBeGreaterThan(0)
    for (const l of kneeLinks) expect(l.alpha).toBeLessThanOrEqual(0.3)
    // A bone between two well-seen landmarks keeps the full confidence.
    const hipShoulder = links.find(l => l.a === 11 && l.b === 23)
    expect(hipShoulder.alpha).toBeCloseTo(0.9)
  })

  it('drops the bones whose ends are not there, and a not-a-pose frame entirely', () => {
    const p = person(SQUAT.joint.landmarks.left, 95)
    p[27] = null // the right ankle gone takes its bones with it
    const { links } = overlayFrame(p, W, H)
    expect(links.some(l => l.a === 27 || l.b === 27)).toBe(false)
    expect(overlayFrame(null, W, H)).toBe(null)
    expect(overlayFrame(p.slice(0, 10), W, H)).toBe(null)
  })
})

describe('the connection data', () => {
  it('is a skeleton on the 33 landmarks: in range, no self pairs, the full pose topology', () => {
    expect(POSE_CONNECTIONS).toHaveLength(35)
    for (const [a, b] of POSE_CONNECTIONS) {
      expect(a).toBeGreaterThanOrEqual(0)
      expect(b).toBeLessThan(POSE_LANDMARK_COUNT)
      expect(a).not.toBe(b)
    }
  })
})