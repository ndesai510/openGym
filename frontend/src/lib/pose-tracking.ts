// Pose geometry for the camera rep counter: the landmark vocabulary the tracker shares with
// MediaPipe, the normalised → pixel conversion every angle measurement must pass through first,
// the joint angle itself, and the frame-interval-aware EMA smoother. Pure: no DOM, no MediaPipe,
// no imports — the Tasks Vision wrapper (task 1.4) feeds this, and rep-counter.ts builds on it.
//
// The one rule this file exists to enforce: MediaPipe normalises x by frame width and y by frame
// height, so an angle measured on normalised coordinates is wrong on any non-square frame — the
// classic bug. Convert to pixels (toPixels) BEFORE any angle math; jointAngle only ever sees
// pixel points.

/**
 * One joint as the tracker sees it. MediaPipe Tasks Vision's PoseLandmarker output drops straight
 * in: { x, y, z, visibility }, normalised by frame width/height. `toPixels` turns that into screen
 * space; until then x/y are normalised, so the interface carries whichever space it is told to.
 */
export interface Landmark {
  x: number
  y: number
  /** Depth on MediaPipe's scale; carried for the overlay, never used for angles. */
  z?: number
  /** Detection confidence 0..1. Absent reads as 0 (visibilityOf) — a joint with no score is not
   *  tracked, which is what the rep counter's gating relies on. */
  visibility?: number
}

/** A point in frame pixels — what jointAngle measures. */
export interface PixelPoint {
  x: number
  y: number
}

/** Visibility score, absent or junk reading as 0: no score means not visible. */
export const visibilityOf = (lm: Landmark | null | undefined): number =>
  lm && Number.isFinite(lm.visibility) ? (lm.visibility as number) : 0

/**
 * Normalised → pixels: x scales by the frame width, y by the frame height. Call this before any
 * angle math; on a non-square frame the two axes scale differently and skipping this step is the
 * classic wrong-angle bug (pose-tracking.test.js pins it with a true 90° on 16:9 and 1:1).
 */
export function toPixels(lm: Landmark, frameW: number, frameH: number): PixelPoint {
  return { x: lm.x * frameW, y: lm.y * frameH }
}

/**
 * Interior angle at the middle point `b` between the limb vectors b→a and b→c, in degrees,
 * 0–180. atan2(|cross|, dot) keeps the whole range readable: a folded joint near 0° and a locked
 * one near 180° stay distinct, where a plain normalised dot product would blur them together.
 * Coincident points read 0° (cross and dot are both zero); the caller's gating keeps that rare.
 */
export function jointAngle(a: PixelPoint, b: PixelPoint, c: PixelPoint): number {
  const abx = a.x - b.x
  const aby = a.y - b.y
  const cbx = c.x - b.x
  const cby = c.y - b.y
  const cross = abx * cby - aby * cbx
  const dot = abx * cbx + aby * cby
  return Math.atan2(Math.abs(cross), dot) * (180 / Math.PI)
}

/**
 * EMA blend factor for a frame of `dt` seconds against time constant `tau` seconds:
 * alpha = dt / (dt + tau) — the backward-Euler step of the continuous filter ẏ = (x − y)/tau.
 * Weighting by the real frame interval is what makes the smoothed signal — and so the rep
 * count — come out the same at 8, 15 and 30 fps: this discretisation keeps the filter's lag
 * against motion exactly tau·slope at any sampling rate (pinned in pose-tracking.test.js), where
 * the textbook 1 − e^(−dt/tau) does not. A bad interval or time constant gives 0 (hold the
 * previous value) rather than a jump.
 */
export function emaAlpha(dt: number, tau: number): number {
  if (!Number.isFinite(dt) || dt <= 0 || !Number.isFinite(tau) || tau <= 0) return 0
  return dt / (dt + tau)
}

/** One EMA step. `prev === null` seeds the filter with the first sample; a bad alpha holds. */
export function emaStep(prev: number | null, next: number, alpha: number): number {
  if (prev === null) return next
  if (!Number.isFinite(alpha) || alpha <= 0) return prev
  return prev + (next - prev) * alpha
}