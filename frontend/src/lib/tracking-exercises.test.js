import { describe, expect, it } from 'vitest'
import { TRACKING_EXERCISES, trackingConfig, trackingForExercise } from './tracking-exercises.ts'

const reps = TRACKING_EXERCISES.filter(e => e.kind === 'reps')
const holds = TRACKING_EXERCISES.filter(e => e.kind === 'hold')

describe('the tracking catalogue', () => {
  it('holds the five exercises FORK_PLAN 1.3 names, four counted and one timed', () => {
    expect(TRACKING_EXERCISES.map(e => e.id)).toEqual(['squat', 'push-up', 'bicep-curl', 'jumping-jack', 'plank'])
    expect(reps).toHaveLength(4)
    expect(holds).toHaveLength(1)
    expect(holds[0].id).toBe('plank')
  })

  it('routes the plank through the timed-exercise path, with the reason written down', () => {
    // A hold has no rest→active→rest cycle to count; openGym's set timer runs it (FORK_PLAN 1.5).
    expect(holds[0].note).toMatch(/timed/i)
    expect(holds[0].note).toMatch(/1\.5/)
  })

  it('is found by id, and nothing else is', () => {
    for (const e of TRACKING_EXERCISES) expect(trackingConfig(e.id)).toBe(e)
    expect(trackingConfig('no-such-exercise')).toBeUndefined()
  })
})

describe('catalogue links (FORK_PLAN 1.5)', () => {
  // The ids are data — the exercise catalogue (lib/exercises.ts) is never imported by the core.
  // These pin the five links the workout session resolves planned entries through.
  const LINKS = { squat: '1197', 'push-up': '0662', 'bicep-curl': '0294', 'jumping-jack': '3094', plank: '0463' }

  it('every config names the catalogue entry it counts, and resolves back to its config', () => {
    for (const e of TRACKING_EXERCISES) {
      expect(e.catalogue, e.id).toBeTruthy()
      expect(e.catalogue, e.id).toContain(LINKS[e.id])
      expect(trackingForExercise(LINKS[e.id]), e.id).toBe(e)
    }
  })

  it('resolves only what the links carry, and nothing else', () => {
    // A barbell squat is a planned exercise the camera does not claim: manual logging stays.
    expect(trackingForExercise('0043')).toBeUndefined()
    expect(trackingForExercise('no-such-id')).toBeUndefined()
    expect(trackingForExercise('')).toBeUndefined()
  })
})

describe('zone sanity', () => {
  // The rest and active zones must not overlap and must leave a dead band between them: an angle
  // in that band changes no state, which is what keeps threshold jitter from double-counting.
  const gapBetween = (rest, active) => {
    if (rest.side === 'above' && active.side === 'below') return rest.angle - active.angle
    if (rest.side === 'below' && active.side === 'above') return active.angle - rest.angle
    return -1 // same-side zones would overlap by definition
  }

  it('orders rest outside active on every counted exercise, with a real dead band', () => {
    for (const e of reps) {
      expect(gapBetween(e.rest, e.active), e.id).toBeGreaterThan(0)
      expect(e.rest.angle).toBeGreaterThanOrEqual(0)
      expect(e.rest.angle).toBeLessThanOrEqual(180)
      expect(e.active.angle).toBeGreaterThanOrEqual(0)
      expect(e.active.angle).toBeLessThanOrEqual(180)
    }
  })

  it('keeps FORK_PLAN 1.3\'s starting thresholds — tunable, but these are the plan\'s numbers', () => {
    const at = Object.fromEntries(reps.map(e => [e.id, e]))
    expect([at['squat'].rest.angle, at['squat'].active.angle]).toEqual([160, 100])
    expect([at['push-up'].rest.angle, at['push-up'].active.angle]).toEqual([155, 95])
    expect([at['bicep-curl'].rest.angle, at['bicep-curl'].active.angle]).toEqual([150, 55])
    expect([at['jumping-jack'].rest.angle, at['jumping-jack'].active.angle]).toEqual([45, 120])
    // and the sides each exercise combines on
    expect(at['squat'].sides).toBe('select')
    expect(at['push-up'].sides).toBe('select')
    expect(at['bicep-curl'].sides).toBe('each')
    expect(at['jumping-jack'].sides).toBe('mean')
  })
})

describe('joint specs', () => {
  it('names three MediaPipe landmarks per side, in range and distinct within a side', () => {
    for (const e of reps) {
      expect(e.joint.name).toBeTruthy()
      expect(e.joint.landmarks.left).toHaveLength(3)
      expect(e.joint.landmarks.right).toHaveLength(3)
      for (const side of ['left', 'right']) {
        const idx = e.joint.landmarks[side]
        for (const i of idx) expect(i).toBeGreaterThanOrEqual(0)
        for (const i of idx) expect(i).toBeLessThanOrEqual(32)
        expect(new Set(idx).size, `${e.id} ${side}`).toBe(3)
      }
    }
  })

  it('points the squat at the knee chain and the jumping jack at hip→shoulder→elbow', () => {
    // MediaPipe Pose 33-point indices: 11/12 shoulders, 13/14 elbows, 23/24 hips, 25/26 knees,
    // 27/28 ankles. The configs are data the task 1.4 wrapper reads; these pin the mapping.
    const squat = trackingConfig('squat')
    expect(squat.joint.landmarks.left).toEqual([23, 25, 27])
    expect(squat.joint.landmarks.right).toEqual([24, 26, 28])
    const jj = trackingConfig('jumping-jack')
    expect(jj.joint.landmarks.left).toEqual([23, 11, 13])
    expect(jj.joint.landmarks.right).toEqual([24, 12, 14])
  })
})

describe('copy', () => {
  it('gives every exercise a title and a camera tip', () => {
    for (const e of TRACKING_EXERCISES) {
      expect(e.title, e.id).toBeTruthy()
      expect(e.tip, e.id).toBeTruthy()
    }
  })
})