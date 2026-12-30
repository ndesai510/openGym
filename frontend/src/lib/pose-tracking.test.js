import { describe, expect, it } from 'vitest'
import { emaAlpha, emaStep, jointAngle, toPixels, visibilityOf } from './pose-tracking.ts'

const pt = (x, y) => ({ x, y })

describe('toPixels', () => {
  it('scales x by the frame width and y by the frame height', () => {
    expect(toPixels({ x: 0.5, y: 0.5 }, 1280, 720)).toEqual({ x: 640, y: 360 })
    expect(toPixels({ x: 0, y: 0 }, 1280, 720)).toEqual({ x: 0, y: 0 })
    expect(toPixels({ x: 1, y: 1 }, 640, 480)).toEqual({ x: 640, y: 480 })
  })
})

describe('visibilityOf', () => {
  it('reads a score, and reads junk and absence as 0 — no score means not visible', () => {
    expect(visibilityOf({ x: 0, y: 0, visibility: 0.9 })).toBe(0.9)
    expect(visibilityOf({ x: 0, y: 0 })).toBe(0)
    expect(visibilityOf({ x: 0, y: 0, visibility: Number.NaN })).toBe(0)
    expect(visibilityOf(null)).toBe(0)
    expect(visibilityOf(undefined)).toBe(0)
  })
})

describe('jointAngle', () => {
  it('reads a right angle, a straight limb and a folded one, in degrees', () => {
    // b→a is up, b→c is right: 90°.
    expect(jointAngle(pt(0, -100), pt(0, 0), pt(100, 0))).toBeCloseTo(90, 9)
    // Both limbs along the same line: locked at 180°.
    expect(jointAngle(pt(-100, 0), pt(0, 0), pt(100, 0))).toBeCloseTo(180, 9)
    // b→a right, b→c at 45° down-right.
    expect(jointAngle(pt(100, 0), pt(0, 0), pt(70.71067811865476, 70.71067811865476))).toBeCloseTo(45, 9)
  })

  it('never reads past 180° and does not care which way the limbs point', () => {
    // The same three points mirrored: the interior angle is the same.
    expect(jointAngle(pt(0, -100), pt(0, 0), pt(100, 0))).toBe(jointAngle(pt(0, 100), pt(0, 0), pt(-100, 0)))
    expect(jointAngle(pt(-100, -100), pt(0, 0), pt(100, -100))).toBeLessThanOrEqual(180)
  })

  it('reads coincident points as 0° rather than NaN', () => {
    expect(jointAngle(pt(10, 10), pt(10, 10), pt(50, 50))).toBe(0)
  })
})

describe('the normalised-coordinate bug', () => {
  // A true 90° knee on a 16:9 frame: hip (440,160), knee (640,360), ankle (840,160). Both limb
  // vectors are diagonal, so the frame's two different scales show up in the angle — which is
  // exactly when the normalisation bites.
  const hip = { x: 440 / 1280, y: 160 / 720 }
  const knee = { x: 640 / 1280, y: 360 / 720 }
  const ankle = { x: 840 / 1280, y: 160 / 720 }

  it('reads 90° on a 16:9 frame once converted to pixels', () => {
    expect(jointAngle(toPixels(hip, 1280, 720), toPixels(knee, 1280, 720), toPixels(ankle, 1280, 720))).toBeCloseTo(90, 9)
  })

  it('reads 90° on a 1:1 frame too', () => {
    // The same construction on a square frame: hip (180,180), knee (360,360), ankle (540,180).
    expect(jointAngle(toPixels({ x: 0.25, y: 0.25 }, 720, 720), toPixels({ x: 0.5, y: 0.5 }, 720, 720), toPixels({ x: 0.75, y: 0.25 }, 720, 720))).toBeCloseTo(90, 9)
  })

  it('is badly wrong on the raw normalised coordinates — 58.7°, not 90 — which is why the conversion comes first', () => {
    expect(jointAngle(hip, knee, ankle)).toBeCloseTo(58.7, 1)
  })

  it('is wrong again when the frame is 16:9 but the conversion assumes a square one', () => {
    // Denormalising with 720×720 scales x by 0.5625 and y by 1: the angle shears to the same 58.7°.
    expect(jointAngle(toPixels(hip, 720, 720), toPixels(knee, 720, 720), toPixels(ankle, 720, 720))).toBeCloseTo(58.7, 1)
  })
})

describe('emaAlpha', () => {
  it('is one half when the frame is as long as the time constant', () => {
    expect(emaAlpha(0.15, 0.15)).toBeCloseTo(0.5, 12)
  })

  it('shrinks with shorter frames and approaches 1 with long ones', () => {
    expect(emaAlpha(1 / 30, 0.15)).toBeLessThan(emaAlpha(0.15, 0.15))
    expect(emaAlpha(0.15, 0.15)).toBeLessThan(emaAlpha(0.5, 0.15))
    expect(emaAlpha(10, 0.15)).toBeGreaterThan(0.98)
    expect(emaAlpha(10, 0.15)).toBeLessThan(1)
  })

  it('holds (alpha 0) on a bad interval or time constant rather than jumping', () => {
    expect(emaAlpha(0, 0.15)).toBe(0)
    expect(emaAlpha(-1, 0.15)).toBe(0)
    expect(emaAlpha(Number.NaN, 0.15)).toBe(0)
    expect(emaAlpha(0.1, 0)).toBe(0)
    expect(emaAlpha(0.1, -2)).toBe(0)
  })
})

describe('emaStep', () => {
  it('seeds on the first sample, then blends', () => {
    expect(emaStep(null, 40, 0.5)).toBe(40)
    expect(emaStep(40, 60, 0.5)).toBe(50)
    expect(emaStep(40, 60, 0)).toBe(40)
    expect(emaStep(40, 60, 1)).toBe(60)
  })
})

describe('the time constant, not the frame rate, sets the filter', () => {
  // The backward-Euler EMA lags a ramp by exactly tau·slope at ANY sampling rate — 4.5° here at
  // 8, 15 and 30 fps alike (the textbook 1 − e^(−dt/tau) does not: it lags 2.9° at 8 fps and
  // 4.0° at 30). That frame-rate independence is what "identical motion counts identically at any
  // fps" rests on; rep-counter.test.js drives whole rep sequences through it.
  const lagAt = (fps, tau = 0.15, slope = 30, seconds = 5) => {
    const dt = 1 / fps
    let y = null
    for (let i = 0; i <= Math.round(seconds * fps); i++) y = emaStep(y, slope * (i * dt), emaAlpha(dt, tau))
    return slope * seconds - y
  }

  it('lags a 30°/s ramp by tau·slope = 4.5° at 8, 15 and 30 fps alike', () => {
    for (const fps of [8, 15, 30]) expect(lagAt(fps)).toBeCloseTo(4.5, 9)
  })

  it('tracks the same squat-like motion within a couple of degrees at any fps', () => {
    // One smoothstep squat cycle per 3 s: 162° down to 96°, hold, back up, hold.
    const smooth = u => u * u * (3 - 2 * u)
    const profile = t => {
      const c = t % 3
      if (c < 1) return 162 - 66 * smooth(c)
      if (c < 1.5) return 96
      if (c < 2.5) return 96 + 66 * smooth(c - 1.5)
      return 162
    }
    const at = (fps, t) => {
      const dt = 1 / fps
      let y = null
      for (let i = 0; i <= Math.round(t * fps); i++) y = emaStep(y, profile(i * dt), emaAlpha(dt, 0.15))
      return y
    }
    // At whole seconds all three rates share samples; the filtered signals must agree closely.
    for (const t of [3, 6, 9]) {
      const v = [8, 15, 30].map(fps => at(fps, t))
      expect(Math.max(...v) - Math.min(...v)).toBeLessThan(3)
    }
  })
})