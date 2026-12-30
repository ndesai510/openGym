/* Rules any tracking session must satisfy, for any frame sequence (fast-check). rep-counter.test.js
 * has the worked examples; these are the invariants the counter rests on whatever the input looks
 * like: joint angles live in [0, 180] and do not care which way the limbs point, the EMA never
 * overshoots its inputs, a rep is exactly one active→rest phase change and nothing else, zone
 * visits shorter than the dwell change no state at all, and the gap rules fire per maximal gap run
 * — a cue exactly when a run is longer than the bridge limit, a gap event exactly when the run
 * resolves.
 */
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { emaAlpha, emaStep, jointAngle } from './pose-tracking.ts'
import { createRepCounter } from './rep-counter.ts'
import { trackingConfig } from './tracking-exercises.ts'

const RUNS = { numRuns: Number(process.env.PROPERTY_RUNS) || 300 }
const SQUAT = trackingConfig('squat')

// Finite points, negative and positive, built from integers so no Infinity sneaks in.
const point = fc.record({ x: fc.integer({ min: -100000, max: 100000 }).map(v => v / 100), y: fc.integer({ min: -100000, max: 100000 }).map(v => v / 100) })

describe('joint angles', () => {
  it('always land in [0, 180] degrees', () => {
    fc.assert(fc.property(point, point, point, (a, b, c) => {
      const angle = jointAngle(a, b, c)
      expect(angle).toBeGreaterThanOrEqual(0)
      expect(angle).toBeLessThanOrEqual(180)
    }), RUNS)
  })

  it('do not care which way the limbs point: swapping the ends changes nothing', () => {
    fc.assert(fc.property(point, point, point, (a, b, c) => {
      expect(jointAngle(a, b, c)).toBe(jointAngle(c, b, a))
    }), RUNS)
  })
})

describe('the EMA smoother', () => {
  it('blends within [0, 1) for any positive interval and time constant', () => {
    fc.assert(fc.property(fc.double({ min: 0.001, max: 10, noNaN: true }), fc.double({ min: 0.001, max: 10, noNaN: true }), (dt, tau) => {
      const alpha = emaAlpha(dt, tau)
      expect(alpha).toBeGreaterThanOrEqual(0)
      expect(alpha).toBeLessThan(1)
    }), RUNS)
  })

  it('never overshoots: a step stays between the previous value and the sample', () => {
    fc.assert(fc.property(fc.double({ min: -200, max: 200, noNaN: true }), fc.double({ min: -200, max: 200, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), (prev, next, alpha) => {
      const step = emaStep(prev, next, alpha)
      const lo = Math.min(prev, next)
      const hi = Math.max(prev, next)
      // Convexity, up to what float rounding explains: at extreme magnitudes (subnormals near
      // 1e-323) the two-stage update prev + (next − prev)·alpha can land an ulp outside the
      // interval. Angles live at 0–180°, where the slack below is invisible.
      const slack = 1e-9 * Math.max(1, Math.abs(prev), Math.abs(next))
      expect(step).toBeGreaterThanOrEqual(lo - slack)
      expect(step).toBeLessThanOrEqual(hi + slack)
    }), RUNS)
  })

  it('holds on a bad interval or time constant rather than jumping', () => {
    fc.assert(fc.property(fc.double({ min: -200, max: 200, noNaN: true }), (prev) => {
      expect(emaStep(prev, 999, emaAlpha(0, 0.15))).toBe(prev)
      expect(emaStep(prev, 999, emaAlpha(-1, 0.15))).toBe(prev)
      expect(emaStep(prev, 999, emaAlpha(0.1, 0))).toBe(prev)
    }), RUNS)
  })
})

describe('the rep machine', () => {
  // A random walk of holds: rest-zone, dead-band and active-zone angles for 1..12 frames each.
  // Neighbouring holds never share an angle, so no zone visit is longer than its segment.
  // Both sides see the same angle at the same visibility, so the counter never switches sides and
  // every event belongs to the selected (left) channel.
  const ORDER = [165, 130, 95]
  const holdWalk = fc.array(fc.record({
    angle: fc.constantFrom(165, 155, 130, 110, 95, 90, 80),
    len: fc.integer({ min: 1, max: 12 }),
  }), { minLength: 1, maxLength: 14 }).map(holds => {
    let prev = null
    const fixed = holds.map(h => {
      let angle = h.angle
      if (angle === prev) angle = ORDER[(ORDER.indexOf(prev) + 1) % ORDER.length]
      prev = angle
      return { angle, len: h.len }
    })
    const frames = []
    for (const h of fixed) for (let i = 0; i < h.len; i++) frames.push({ dt: 1 / 30, frameW: 1280, frameH: 720, left: sqJoint(h.angle), right: sqJoint(h.angle) })
    return frames
  })

  it('count a rep exactly when the phase changes active→rest — never otherwise', () => {
    fc.assert(fc.property(holdWalk, frames => {
      const counter = createRepCounter(SQUAT)
      const events = []
      for (const f of frames) events.push(...counter.update(f))
      const phases = events.filter(e => e.type === 'phase').map(e => e.phase)
      let transitions = 0
      for (let i = 1; i < phases.length; i++) if (phases[i] === 'rest' && phases[i - 1] === 'active') transitions++
      const repEvents = events.filter(e => e.type === 'rep').length
      expect(repEvents).toBe(transitions)
      expect(counter.snapshot().reps).toBe(repEvents)
    }), RUNS)
  })

  it('change no state at all while every zone visit is shorter than the dwell', () => {
    fc.assert(fc.property(fc.array(fc.record({
      angle: fc.constantFrom(165, 130, 95),
      len: fc.integer({ min: 1, max: 2 }), // below the default dwell of 3
    }), { minLength: 1, maxLength: 30 }), holds => {
      // Neighbouring holds never share an angle — the three angles sit in three different zones,
      // so no zone visit is longer than its segment.
      let prev = null
      const counter = createRepCounter(SQUAT)
      const events = []
      for (const h of holds) {
        const safe = h.angle === prev ? (prev === 165 ? 130 : 165) : h.angle
        prev = safe
        for (let i = 0; i < h.len; i++) {
          const joint = sqJoint(safe)
          events.push(...counter.update({ dt: 1 / 30, frameW: 1280, frameH: 720, left: joint, right: joint }))
        }
      }
      expect(events.filter(e => e.type === 'phase')).toHaveLength(0)
      expect(counter.snapshot().reps).toBe(0)
      // Cues may fire (a short dip is still a partial rep worth coaching) — state may not.
    }), RUNS)
  })

  // An alternating pattern of tracked and gapped segments: each gap segment is one maximal gap
  // run (the alternation forces it), and the right side is out of frame throughout, so left is
  // never handed over and every prediction below is exact.
  const gapPattern = fc.integer({ min: 1, max: 8 }).chain(n =>
    fc.tuple(fc.boolean(), ...Array.from({ length: n }, () => fc.record({ len: fc.integer({ min: 1, max: 25 }), angle: fc.constantFrom(165, 130, 95) })))
      .map(([firstGap, ...segs]) => {
        const out = []
        let gap = firstGap
        for (const s of segs) {
          out.push({ gap, len: s.len, angle: s.angle })
          gap = !gap
        }
        return out
      }))

  const gapFrames = pattern => {
    const frames = []
    for (const seg of pattern) {
      for (let i = 0; i < seg.len; i++) {
        frames.push(seg.gap
          ? { dt: 1 / 30, frameW: 1280, frameH: 720, omitLeft: true, omitRight: true }
          : { dt: 1 / 30, frameW: 1280, frameH: 720, left: sqJoint(seg.angle), right: sqJoint(seg.angle) })
      }
    }
    return frames
  }

  it('cue exactly once per gap run over the bridge limit, and report every resolved run exactly', () => {
    fc.assert(fc.property(gapPattern, pattern => {
      const counter = createRepCounter(SQUAT)
      const events = []
      for (const f of gapFrames(pattern)) events.push(...counter.update(f))
      const cues = events.filter(e => e.type === 'cue' && e.cue === 'step-back-into-frame')
      const gaps = events.filter(e => e.type === 'gap')
      // A run reports itself when it resolves: a gap segment followed by a tracked one.
      const resolved = (i) => i < pattern.length - 1
      const runs = pattern.map((s, i) => ({ ...s, i })).filter(s => s.gap)
      const longRuns = runs.filter(s => s.len >= 16)
      const shortRuns = runs.filter(s => s.len <= 15)
      // One "step back into frame" cue per over-long run — fired at the 16th frame, whether or
      // not the run ever resolves.
      expect(cues).toHaveLength(longRuns.length)
      // Every resolved run reports itself once, with its true length and the right verdict.
      const expectedBridged = shortRuns.filter(s => resolved(s.i)).map(s => s.len)
      const expectedAbandoned = longRuns.filter(s => resolved(s.i)).map(s => s.len)
      expect(gaps.filter(g => g.bridged).map(g => g.frames)).toEqual(expectedBridged)
      expect(gaps.filter(g => !g.bridged).map(g => g.frames)).toEqual(expectedAbandoned)
      expect(gaps).toHaveLength(expectedBridged.length + expectedAbandoned.length)
    }), RUNS)
  })
})

// The squat's hip–knee–ankle at `deg`, mid-frame on 1280×720, normalised the way MediaPipe emits.
function sqJoint(deg) {
  const rad = (deg * Math.PI) / 180
  const px = (x, y) => ({ x: x / 1280, y: y / 720, visibility: 0.9 })
  return [px(640 + 200 * Math.cos(rad), 360 - 200 * Math.sin(rad)), px(640, 360), px(840, 360)]
}