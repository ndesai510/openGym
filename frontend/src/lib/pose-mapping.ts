// The adapter between MediaPipe's pose output and the pure tracking core (task 1.4): the
// 33-point array PoseLandmarker emits becomes the landmark triples the rep counter reads, the
// joint's indices come from the exercise config as data, and the skeleton overlay gets pixel
// points faded by each landmark's confidence. Pure: no DOM, no MediaPipe import, no timers —
// the browser glue (lib/camera-pose.ts) calls this, and the tests feed it known MediaPipe-shaped
// arrays. The angle maths and the state machine stay in pose-tracking.ts / rep-counter.ts; this
// file only moves points between the two shapes, so nothing here can drift from them.
//
// MediaPipe normalises x by frame width and y by frame height; the core's toPixels turns that
// back into pixels before any angle math (the classic bug pose-tracking.ts exists to prevent).
// The overlay converts the same way, on the same frame size the counter was fed.

import { toPixels } from './pose-tracking.ts'
import type { Landmark, PixelPoint } from './pose-tracking.ts'
import type { TrackingFrame } from './rep-counter.ts'

/** MediaPipe Pose is a 33-landmark model; anything shorter is not a pose frame. */
export const POSE_LANDMARK_COUNT = 33

/**
 * The skeleton the overlay draws: pairs of landmark indices, MediaPipe's pose topology (the same
 * connections the reference implementation ships). Data, so the overlay is one constant away from
 * a different skeleton; the drawing itself lives in the view's canvas.
 */
export const POSE_CONNECTIONS: readonly (readonly [number, number])[] = [
  [0, 1], [1, 2], [2, 3], [3, 7], [0, 4], [4, 5], [5, 6], [6, 8], [9, 10],
  [11, 12], [11, 13], [13, 15], [15, 17], [15, 19], [15, 21], [17, 19],
  [12, 14], [14, 16], [16, 18], [16, 20], [16, 22], [18, 20],
  [11, 23], [12, 24], [23, 24], [23, 25], [24, 26], [25, 27], [26, 28],
  [27, 29], [28, 31], [29, 31], [30, 32], [27, 31], [28, 32],
]

/** One landmark as the mapper sees it: the core's vocabulary, which is MediaPipe's shape too. */
export type MappedLandmark = Landmark

/**
 * One joint's three landmarks (proximal → middle → distal, the order the config's indices are
 * in), copied out of a person's 33-point array — or null when the array is not a pose frame or
 * any of the three is missing, junk, or carries no finite coordinates. A null side reads as a
 * gap for that side in the counter; it is never a wrong angle.
 */
export function jointTriples(
  person: readonly MappedLandmark[] | null | undefined,
  indices: readonly [number, number, number],
): MappedLandmark[] | null {
  if (!Array.isArray(person) || person.length < POSE_LANDMARK_COUNT) return null
  const out: MappedLandmark[] = []
  for (const i of indices) {
    const lm = person[i]
    if (!lm || !Number.isFinite(lm.x) || !Number.isFinite(lm.y)) return null
    out.push({ x: lm.x, y: lm.y, z: lm.z, visibility: Number.isFinite(lm.visibility) ? lm.visibility : undefined })
  }
  return out
}

/**
 * One PoseLandmarker result — the array-of-people its `landmarks` field holds — plus the video's
 * pixel size and the interval since the last frame, as the frame the rep counter reads. The first
 * person is the tracked lifter (the wrapper asks for numPoses 1); nobody in frame, or a frame that
 * is not a pose, comes through with neither side, which is a gap the counter bridges or abandons.
 */
export function toTrackingFrame(
  people: readonly (readonly MappedLandmark[] | null | undefined)[] | null | undefined,
  joint: { left: readonly [number, number, number]; right: readonly [number, number, number] },
  frameW: number,
  frameH: number,
  dt: number,
): TrackingFrame {
  const person = Array.isArray(people) ? people[0] : null
  const frame: TrackingFrame = { dt, frameW, frameH }
  const left = jointTriples(person, joint.left)
  const right = jointTriples(person, joint.right)
  if (left) frame.left = left
  if (right) frame.right = right
  return frame
}

/**
 * The overlay's fade: a landmark's visibility, clamped to 0..1, and 0 when there is no score —
 * the same reading the counter's gating relies on (visibilityOf), so a joint the skeleton draws
 * faintly is a joint the counter does not trust. Linear on purpose: the confidence is already a
 * probability, and a curve would only make the two disagree.
 */
export const overlayAlpha = (visibility: number | undefined | null): number =>
  Number.isFinite(visibility) ? Math.max(0, Math.min(1, visibility as number)) : 0

/** One skeleton point in frame pixels, with the alpha its landmark's confidence earns. */
export interface OverlayPoint extends PixelPoint {
  alpha: number
}

/** One skeleton bone, faded by its weaker end: the line is only as solid as its least-trusted joint. */
export interface OverlayLink {
  a: number
  b: number
  alpha: number
}

/**
 * The whole skeleton for one frame: every landmark that has finite coordinates, in pixels, with
 * its faded alpha, and every connection whose two ends are both there. null when the array is not
 * a pose frame. The view draws these on a canvas over the video; nothing here knows about canvas.
 */
export function overlayFrame(
  person: readonly MappedLandmark[] | null | undefined,
  frameW: number,
  frameH: number,
): { pts: (OverlayPoint | null)[]; links: OverlayLink[] } | null {
  if (!Array.isArray(person) || person.length < POSE_LANDMARK_COUNT) return null
  const pts: (OverlayPoint | null)[] = person.map(lm => {
    if (!lm || !Number.isFinite(lm.x) || !Number.isFinite(lm.y)) return null
    const alpha = overlayAlpha(lm.visibility)
    return { ...toPixels(lm, frameW, frameH), alpha }
  })
  const links: OverlayLink[] = []
  for (const [a, b] of POSE_CONNECTIONS) {
    const pa = pts[a]
    const pb = pts[b]
    if (pa && pb) links.push({ a, b, alpha: Math.min(pa.alpha, pb.alpha) })
  }
  return { pts, links }
}