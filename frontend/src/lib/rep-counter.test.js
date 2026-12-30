import { describe, expect, it } from 'vitest'
import { createRepCounter, DEFAULTS } from './rep-counter.ts'
import { trackingConfig } from './tracking-exercises.ts'

const SQUAT = trackingConfig('squat')
const PUSH_UP = trackingConfig('push-up')
const CURL = trackingConfig('bicep-curl')
const JACK = trackingConfig('jumping-jack')
const PLANK = trackingConfig('plank')

// The state-machine tests run with the time constant made tiny, so the filtered angle tracks the
// fixture almost exactly and the sequences read like raw angles. The filter itself is pinned in
// pose-tracking.test.js, and the frame-rate test below runs the real default (0.15 s) over long
// holds — that pairing is what keeps these tests about the machine, not the smoothing.
const FAST = { smoothTau: 0.001 }

// A hip–knee–ankle triple (MediaPipe order: proximal → middle → distal) whose pixel-space angle
// at the middle is exactly `deg`, mid-frame on 1280×720. Built in pixels and then normalised the
// way MediaPipe emits, so the counter's toPixels recovers the angle exactly — the pixel-space bug
// (pose-tracking.test.js) cannot skew these fixtures.
const joint = (deg, vis = 0.9) => {
  const rad = (deg * Math.PI) / 180
  const px = (x, y) => ({ x: x / 1280, y: y / 720, visibility: vis })
  return [px(640 + 200 * Math.cos(rad), 360 - 200 * Math.sin(rad)), px(640, 360), px(840, 360)]
}

// One frame. `left`/`right` are the two sides' angles (the same unless told otherwise);
// `visLeft`/`visRight` the visibility scores; `omit*` drops a side out of the frame entirely.
const frame = ({ dt = 1 / 30, left = 165, right = 165, vis = 0.9, visLeft = vis, visRight = vis, omitLeft = false, omitRight = false } = {}) => ({
  dt,
  frameW: 1280,
  frameH: 720,
  ...(omitLeft ? {} : { left: joint(left, visLeft) }),
  ...(omitRight ? {} : { right: joint(right, visRight) }),
})

const hold = (angle, n, o = {}) => Array.from({ length: n }, () => frame({ left: angle, right: angle, ...o }))
// Per-side angles and visibilities, for tests where the two sides must move independently.
const sides = (l, r, n, o = {}) => Array.from({ length: n }, () => frame({ left: l, right: r, ...o }))
const alternate = (a, b, cycles, o = {}) => {
  const out = []
  for (let i = 0; i < cycles; i++) out.push(frame({ left: a, right: a, ...o }), frame({ left: b, right: b, ...o }))
  return out
}

const run = (cfg, frames, opts = FAST) => {
  const counter = createRepCounter(cfg, opts)
  const events = []
  for (const f of frames) events.push(...counter.update(f))
  return { counter, events, snap: counter.snapshot() }
}
const of = (events, type) => events.filter(e => e.type === type)
describe('clean reps count exactly once each', () => {
  // A squat rep: rest held, down through the dead band into active, held, back up through the
  // dead band to rest. The counter sits idle until rest is seen, so the first hold establishes
  // the phase — and is not itself a rep.
  const squatRep = () => [...hold(165, 5), ...hold(150, 2), ...hold(120, 2), ...hold(95, 5), ...hold(140, 2), ...hold(165, 5)]

  it('counts one squat per full cycle, three times over, with nothing in between', () => {
    const frames = [...squatRep(), ...squatRep(), ...squatRep()]
    const { events, snap } = run(SQUAT, frames)
    expect(snap.reps).toBe(3)
    expect(of(events, 'rep')).toHaveLength(3)
    // One idle→rest to establish, then rest→active→rest per rep.
    expect(of(events, 'phase').map(e => e.phase)).toEqual(['rest', 'active', 'rest', 'active', 'rest', 'active', 'rest'])
    expect(of(events, 'cue')).toHaveLength(0)
  })

  it('does not count again while the rest position is simply held', () => {
    const { events, snap } = run(SQUAT, [...squatRep(), ...hold(165, 30)])
    expect(snap.reps).toBe(1)
    expect(of(events, 'rep')).toHaveLength(1)
  })

  it('counts a push-up on its own thresholds', () => {
    // The zones are inclusive (rest >= 155, active <= 95); the holds sit inside them, the way
    // real angles do — a held angle converges on its target asymptotically, so a hold parked
    // exactly on a threshold edge would never quite register.
    const { events, snap } = run(PUSH_UP, [...hold(160, 5), ...hold(90, 5), ...hold(160, 5), ...hold(156, 4), ...hold(94, 4), ...hold(156, 4)])
    expect(snap.reps).toBe(2)
    expect(of(events, 'rep')).toHaveLength(2)
  })
})

describe('the dead band keeps jitter from double-counting', () => {
  it('stays put while the angle hovers across the rest threshold', () => {
    // 163/157 straddles the rest boundary (160) inside the dead band (100..160): no state change,
    // no rep, and no cue — the excursions are a few percent of the range, jitter not form.
    const { events, snap } = run(SQUAT, [...hold(165, 5), ...alternate(163, 157, 15)])
    expect(snap.reps).toBe(0)
    expect(of(events, 'rep')).toHaveLength(0)
    expect(of(events, 'cue')).toHaveLength(0)
    expect(of(events, 'phase').map(e => e.phase)).toEqual(['rest'])
    expect(snap.channels.left.phase).toBe('rest')
  })

  it('stays put through full-range jitter that never holds a zone for the dwell', () => {
    // Alternating one frame at a time between 165 and 95 — the whole range, crossing everything —
    // still changes no state: a zone must hold THREE consecutive frames.
    const { events, snap } = run(SQUAT, [...hold(165, 5), ...alternate(165, 95, 20)])
    expect(snap.reps).toBe(0)
    expect(of(events, 'rep')).toHaveLength(0)
    expect(of(events, 'cue')).toHaveLength(0)
    expect(of(events, 'phase').map(e => e.phase)).toEqual(['rest'])
  })

  it('resets the dwell when the angle blinks back through the dead band', () => {
    // Two frames in the active zone, out, two again, out — the consecutive count never reaches
    // three, so no phase change; a clean three-frame hold at the end does transition and count.
    const { events, snap } = run(SQUAT, [...hold(165, 5), ...hold(95, 2), ...hold(165, 1), ...hold(95, 2), ...hold(165, 1), ...hold(95, 3), ...hold(165, 5)])
    expect(of(events, 'phase').map(e => e.phase)).toEqual(['rest', 'active', 'rest'])
    expect(snap.reps).toBe(1)
  })

  it('never leaves rest while the angle hovers just inside the dead band', () => {
    const { events, snap } = run(SQUAT, [...hold(165, 5), ...hold(101, 10)])
    expect(snap.channels.left.phase).toBe('rest')
    expect(of(events, 'phase')).toHaveLength(1)
    expect(of(events, 'cue')).toHaveLength(0)
  })
})

describe('partial reps cue, never count', () => {
  it('cues "go deeper" with the depth reached when a dip stops short of active', () => {
    // Down to 130° — half the 160→100 range — and back up: a cue at 50%, no rep, still rest.
    const { events, snap } = run(SQUAT, [...hold(165, 5), ...hold(130, 3), ...hold(165, 5)])
    const cues = of(events, 'cue')
    expect(cues).toHaveLength(1)
    expect(cues[0].cue).toBe('go-deeper')
    expect(cues[0].depthPct).toBe(50)
    expect(snap.reps).toBe(0)
    expect(snap.channels.left.phase).toBe('rest')
  })

  it('says nothing about a dip shallower than a quarter of the range — that is jitter', () => {
    const { events } = run(SQUAT, [...hold(165, 5), ...hold(150, 3), ...hold(165, 5)])
    expect(of(events, 'cue')).toHaveLength(0)
    expect(of(events, 'rep')).toHaveLength(0)
  })

  it('cues once the dip passes a quarter of the range, and says nothing below it', () => {
    // 144° is 27% of the way from 160 to 100 — over the quarter mark, a cue. 146° is 23% — under.
    expect(of(run(SQUAT, [...hold(165, 5), ...hold(144, 4), ...hold(165, 5)]).events, 'cue')).toHaveLength(1)
    expect(of(run(SQUAT, [...hold(165, 5), ...hold(146, 4), ...hold(165, 5)]).events, 'cue')).toHaveLength(0)
  })

  it('does not cue a dip that reached active but did not hold it', () => {
    // Two frames at 95° then back up: the dip went deep enough — failing to hold is the lifter's
    // business, not a depth cue. A full dip afterwards still counts.
    const { events, snap } = run(SQUAT, [...hold(165, 5), ...hold(95, 2), ...hold(165, 5), ...hold(95, 5), ...hold(165, 5)])
    expect(of(events, 'cue')).toHaveLength(0)
    expect(snap.reps).toBe(1)
  })

  it('cues "lock out at the top" when a rise stops short of rest, then counts the real rep', () => {
    // At the bottom (active), up to 140° — two thirds of the range, short of the 160° rest —
    // then back down: a lock-out cue at 67%, no count. The completed rise then counts.
    const { events, snap } = run(SQUAT, [
      ...hold(165, 5), ...hold(95, 5),   // down: active
      ...hold(140, 4), ...hold(95, 3),  // partial rise, back down: cue
      ...hold(165, 5),                  // the real return: rep
    ])
    const cues = of(events, 'cue')
    expect(cues).toHaveLength(1)
    expect(cues[0].cue).toBe('lock-out')
    expect(cues[0].depthPct).toBe(67)
    expect(snap.reps).toBe(1)
    expect(of(events, 'rep')).toHaveLength(1)
  })

  it('counts five repeated partial dips as five cues and zero reps', () => {
    const frames = [...hold(165, 5)]
    for (let i = 0; i < 5; i++) frames.push(...hold(130, 2), ...hold(165, 4))
    const { events, snap } = run(SQUAT, frames)
    expect(of(events, 'cue')).toHaveLength(5)
    expect(snap.reps).toBe(0)
  })
})

describe('visibility gaps: bridge the short ones, abandon the long ones', () => {
  // A gap is a frame whose joint landmarks are missing, under the visibility floor, or outside
  // the frame. Gaps up to 15 frames are bridged — every counter holds, that is what bridging
  // means. Longer ones abandon the rep in progress and cue "step back into frame".
  const downIntoActive = () => [...hold(165, 5), ...hold(95, 5)]

  it('bridges a 10-frame gap mid-rep: the rep still counts', () => {
    const frames = [...downIntoActive(), ...hold(95, 10, { omitLeft: true }), ...hold(140, 2), ...hold(165, 5)]
    const { events, snap } = run(SQUAT, frames)
    const gaps = of(events, 'gap')
    expect(gaps).toHaveLength(1)
    expect(gaps[0]).toMatchObject({ channel: 'left', frames: 10, bridged: true })
    // Nothing else fired during the gap; the phase held at active and the return counted.
    expect(of(events, 'cue')).toHaveLength(0)
    expect(snap.reps).toBe(1)
    expect(snap.channels.left.phase).toBe('rest')
  })

  it('bridges exactly 15 frames and abandons at 16', () => {
    // Both sides out of frame: the test is about the gap rule, not about the other side taking
    // over (the per-side tests cover that).
    const bridged = run(SQUAT, [...downIntoActive(), ...hold(95, 15, { omitLeft: true, omitRight: true }), ...hold(95, 2)])
    expect(of(bridged.events, 'gap')[0]).toMatchObject({ frames: 15, bridged: true })
    expect(of(bridged.events, 'cue')).toHaveLength(0)

    const abandoned = run(SQUAT, [...downIntoActive(), ...hold(95, 16, { omitLeft: true, omitRight: true }), ...hold(95, 2)])
    const cues = of(abandoned.events, 'cue')
    expect(cues).toHaveLength(1)
    expect(cues[0].cue).toBe('step-back-into-frame')
    expect(of(abandoned.events, 'gap')[0]).toMatchObject({ frames: 16, bridged: false })
  })

  it('abandons the rep in progress, goes back to idle, and counts only the next full rep', () => {
    // Down into active (no rep yet), out of frame for 20 frames, back: the abandoned rep is
    // gone. Rest must be seen again before anything counts — so the next rep counts as one.
    const frames = [
      ...downIntoActive(),
      ...hold(95, 20, { omitLeft: true, omitRight: true }),
      ...hold(95, 3),                    // back at the bottom: idle now, and idle ignores active
      ...hold(165, 5),                   // rest re-established — not a rep
      ...hold(95, 5), ...hold(165, 5),  // the next real rep
    ]
    const { events, snap } = run(SQUAT, frames)
    expect(of(events, 'cue')).toHaveLength(1)
    expect(of(events, 'cue')[0].cue).toBe('step-back-into-frame')
    expect(of(events, 'gap')[0]).toMatchObject({ frames: 20, bridged: false })
    expect(snap.reps).toBe(1)
    expect(of(events, 'rep')).toHaveLength(1)
  })

  it('reads a low-visibility joint as a gap just like a missing one', () => {
    const { events, snap } = run(SQUAT, [...downIntoActive(), ...hold(95, 10, { vis: 0.3 }), ...hold(140, 2), ...hold(165, 5)])
    expect(of(events, 'gap')[0]).toMatchObject({ frames: 10, bridged: true })
    expect(snap.reps).toBe(1)
  })

  it('tracks a landmark right at the visibility floor (0.5) and gaps one below it', () => {
    const at = run(SQUAT, [...hold(165, 5, { vis: 0.5 }), ...hold(95, 5, { vis: 0.5 }), ...hold(165, 5, { vis: 0.5 })])
    expect(at.snap.reps).toBe(1) // 0.5 is >= the floor: tracked, the rep counts
    const below = run(SQUAT, [...hold(165, 5, { vis: 0.49 }), ...hold(165, 5)])
    // The first five frames were gaps — bridged, never abandoned — and resolved with one gap
    // event. Rest is only established after they return, so nothing counts yet.
    expect(of(below.events, 'gap')).toHaveLength(1)
    expect(of(below.events, 'gap')[0]).toMatchObject({ frames: 5, bridged: true })
    expect(below.snap.channels.left.gap).toBe(0)
    expect(below.snap.reps).toBe(0)
  })

  it('gaps a joint outside the frame and accepts one exactly on the edge', () => {
    // The hip sits at x = -1.3 px: outside, so the frame is a gap.
    const outside = [{ x: -0.001, y: 0.5, visibility: 0.9 }, { x: 0.5, y: 0.5, visibility: 0.9 }, { x: 0.7, y: 0.5, visibility: 0.9 }]
    const bad = run(SQUAT, [{ dt: 1 / 30, frameW: 1280, frameH: 720, left: outside, right: joint(165) }])
    expect(bad.snap.channels.left.gap).toBe(1)
    // Exactly on the edges (x = 0 and x = frameW): inside — bounds are inclusive — and the three
    // points are collinear, so the angle reads 180°.
    const onEdge = [{ x: 0, y: 0, visibility: 0.9 }, { x: 0.5, y: 0.5, visibility: 0.9 }, { x: 1, y: 1, visibility: 0.9 }]
    const good = run(SQUAT, [{ dt: 1 / 30, frameW: 1280, frameH: 720, left: onEdge, right: joint(165) }])
    expect(good.snap.channels.left.gap).toBe(0)
    expect(good.snap.channels.left.angle).toBeCloseTo(180, 6)
  })
})

describe('per-side mode: the better-visible side wins, and never flips on jitter', () => {
  it('keeps the selected side through a rep when the other side is only a little better', () => {
    // Left drives (it starts selected); right creeps up to 0.1 better — under the 0.15 margin —
    // while left completes a rep. No switch, no lost count.
    const { events, snap } = run(SQUAT, [
      ...sides(165, 165, 5, { visLeft: 0.9, visRight: 0.85 }),
      ...sides(95, 95, 5, { visLeft: 0.9, visRight: 1.0 }),
      ...sides(165, 165, 5, { visLeft: 0.9, visRight: 1.0 }),
    ])
    expect(of(events, 'side-switch')).toHaveLength(0)
    expect(snap.selected).toBe('left')
    expect(snap.reps).toBe(1)
  })

  it('follows the other side once it is better by the margin — and only the new side counts', () => {
    const { events, snap } = run(SQUAT, [
      // Left drives (selected from the start, right only 0.1 behind): one rep on it.
      ...sides(165, 165, 5, { visLeft: 0.9, visRight: 0.8 }),
      ...sides(95, 165, 5, { visLeft: 0.9, visRight: 0.8 }),
      ...sides(165, 165, 5, { visLeft: 0.9, visRight: 0.8 }), // rep 1, on left
      // Right becomes clearly better: 0.96 vs 0.8 — over the margin.
      ...sides(165, 165, 3, { visLeft: 0.8, visRight: 0.96 }),
      // Left runs a full cycle now: tracked, but not surfaced — the count must not move.
      ...sides(95, 165, 5, { visLeft: 0.8, visRight: 0.96 }),
      ...sides(165, 165, 5, { visLeft: 0.8, visRight: 0.96 }),
      // Right runs its own cycle: that counts.
      ...sides(165, 95, 5, { visLeft: 0.8, visRight: 0.96 }),
      ...sides(165, 165, 5, { visLeft: 0.8, visRight: 0.96 }),
    ])
    const switches = of(events, 'side-switch')
    expect(switches).toHaveLength(1)
    expect(switches[0]).toMatchObject({ from: 'left', to: 'right' })
    expect(snap.selected).toBe('right')
    expect(snap.reps).toBe(2) // left's first + right's last; left's hidden cycle does not count
    expect(snap.channels.left.reps).toBe(2) // both sides tracked independently all along
    expect(snap.channels.right.reps).toBe(1)
    expect(of(events, 'rep').map(e => e.channel)).toEqual(['left', 'right'])
  })

  it('hands over when the selected side is abandoned out of frame', () => {
    // Left selected at 0.9; right visible at 0.7 throughout. Left disappears for 20 frames:
    // abandoned at 16 (visibility 0), which makes right the better side by the margin. The
    // "step back" cue stays suppressed — the counter handed over to a visible side, so the
    // lifter is still being tracked and has nowhere to step back to.
    const { events, snap } = run(SQUAT, [
      ...sides(165, 165, 5, { visLeft: 0.9, visRight: 0.7 }),
      ...sides(95, 95, 20, { omitLeft: true, visRight: 0.7 }),
      // Right is driving now: a full cycle on it counts.
      ...sides(95, 95, 5, { visLeft: 0.1, visRight: 0.7 }),
      ...sides(165, 165, 5, { visLeft: 0.1, visRight: 0.7 }),
    ])
    expect(of(events, 'cue')).toHaveLength(0)
    expect(of(events, 'side-switch')[0]).toMatchObject({ from: 'left', to: 'right' })
    expect(snap.selected).toBe('right')
    expect(snap.reps).toBe(1)
  })

  it('picks the visible side from the start when only one side is ever in frame', () => {
    // Side-on squat: the right leg is the only one in frame. The counter starts on left by
    // default, sees right is the only side with a claim, and follows it.
    const { events, snap } = run(SQUAT, [
      ...hold(165, 5, { omitLeft: true }),
      ...hold(95, 5, { omitLeft: true }),
      ...hold(165, 5, { omitLeft: true }),
    ])
    expect(of(events, 'side-switch')[0]).toMatchObject({ from: 'left', to: 'right' })
    expect(snap.selected).toBe('right')
    expect(snap.reps).toBe(1)
    expect(snap.channels.left.phase).toBe('idle') // never tracked
  })
})

describe('frame-rate independence: the same motion counts the same at any fps', () => {
  // One smoothstep squat cycle per 4 s: 1 s hold at the top (162°), 1 s down to 96°, 1 s hold at
  // the bottom, 1 s back up. Starting on a rest hold lets every rate establish idle→rest before
  // the first descent; the 1 s holds let the 3-frame dwell be satisfied at 8 fps (0.375 s) as
  // well as at 30. This runs the real default time constant (0.15 s): the dt-weighted EMA
  // (pose-tracking.ts) keeps the filtered signal — and so the zone crossings — on the same
  // continuous timeline at every rate.
  const smooth = u => u * u * (3 - 2 * u)
  const profile = t => {
    const c = t % 4
    if (c < 1) return 162
    if (c < 2) return 162 - 66 * smooth(c - 1)
    if (c < 3) return 96
    return 96 + 66 * smooth(c - 3)
  }
  const at = fps => {
    const counter = createRepCounter(SQUAT)
    const dt = 1 / fps
    const events = []
    let t = 0
    while (t < 13 - 1e-9) { // three full cycles plus the start of the fourth
      const a = profile(t)
      events.push(...counter.update({ dt: t === 0 ? 0 : dt, frameW: 1280, frameH: 720, left: joint(a), right: joint(a) }))
      t += dt
    }
    return { reps: counter.snapshot().reps, repEvents: of(events, 'rep').length, phaseEvents: of(events, 'phase').length, cues: of(events, 'cue').length }
  }

  it('counts the same three reps — and the same phase changes — at 8, 15 and 30 fps', () => {
    const r8 = at(8)
    const r15 = at(15)
    const r30 = at(30)
    expect(r8.reps).toBe(3)
    expect(r15.reps).toBe(r8.reps)
    expect(r30.reps).toBe(r8.reps)
    expect(r8.repEvents).toBe(3)
    expect(r15.repEvents).toBe(r8.repEvents)
    expect(r30.repEvents).toBe(r8.repEvents)
    expect(r15.phaseEvents).toBe(r8.phaseEvents)
    expect(r30.phaseEvents).toBe(r8.phaseEvents)
    expect(r8.phaseEvents).toBe(7) // one idle→rest, then rest→active→rest per rep
    expect(r8.cues + r15.cues + r30.cues).toBe(0)
  })
})

describe('idle until rest has been seen', () => {
  it('does not count standing up from the bottom when tracking starts there', () => {
    // The classic false rep: tracking switches on while the lifter is already at the bottom.
    // Standing up establishes rest — and is not a rep.
    const first = run(SQUAT, [...hold(95, 10), ...hold(165, 5)])
    expect(of(first.events, 'rep')).toHaveLength(0)
    expect(first.snap.channels.left.phase).toBe('rest')
    // A full cycle after that counts as exactly one.
    const again = run(SQUAT, [...hold(95, 10), ...hold(165, 5), ...hold(95, 5), ...hold(165, 5)])
    expect(again.snap.reps).toBe(1)
  })

  it('stays idle through a dead-band start and only wakes on rest', () => {
    const { events, snap } = run(SQUAT, [...hold(130, 5), ...hold(95, 5), ...hold(165, 5)])
    expect(of(events, 'phase').map(e => e.phase)).toEqual(['rest'])
    expect(snap.reps).toBe(0)
  })

  it('never counts a lifter who stays at the bottom', () => {
    const { events, snap } = run(SQUAT, hold(95, 60))
    expect(snap.reps).toBe(0)
    expect(events).toHaveLength(0)
    expect(snap.channels.left.phase).toBe('idle')
  })
})

describe('a rep counts on the return to rest, at the dwell frame', () => {
  it('emits nothing at the bottom and counts on the third frame back at rest', () => {
    const counter = createRepCounter(SQUAT, FAST)
    const all = []
    // Frames 1–5 at 165 (rest on frame 3), 6–10 at 95 (active on frame 8), 11–15 at 165.
    for (let i = 1; i <= 15; i++) {
      const angle = i <= 5 ? 165 : i <= 10 ? 95 : 165
      all.push(...counter.update(frame({ dt: i === 1 ? 0 : 0.1, left: angle, right: angle })))
    }
    const repEvents = all.filter(e => e.type === 'rep')
    expect(repEvents).toHaveLength(1)
    expect(repEvents[0].frame).toBe(13) // the third consecutive frame at rest
    expect(repEvents[0].t).toBeCloseTo(1.2, 9) // seconds since the first frame
    expect(counter.snapshot().reps).toBe(1)
  })
})

describe('the other exercises run on the same machine', () => {
  it('counts each arm of a bicep curl independently ("each" mode)', () => {
    // Left curls first: one rep, attributed to the left channel. Then the right arm: its own rep.
    // The set's count is the total across both arms — per-arm independent, as the config says.
    // (Rest holds sit at 152, inside the >= 150 zone: an angle converges on its target
    // asymptotically, so a hold parked exactly on the edge would never quite register.)
    const { events, snap } = run(CURL, [
      ...sides(152, 152, 5), // both arms establish rest
      ...sides(50, 152, 5), ...sides(152, 152, 5), // left curls and returns
      ...sides(152, 50, 5), ...sides(152, 152, 5), // right curls and returns
    ])
    expect(snap.reps).toBe(2)
    expect(snap.selected).toBeNull() // "each" mode has no selected side — both count
    expect(of(events, 'rep').map(e => e.channel)).toEqual(['left', 'right'])
    expect(snap.channels.left.reps).toBe(1)
    expect(snap.channels.right.reps).toBe(1)
  })

  it('counts a jumping jack on the mean of both arms, with rest and active inverted', () => {
    // Rest is <= 45 (arms down), active >= 120 (arms up) — the inverse of the limb exercises.
    const { events, snap } = run(JACK, [...hold(40, 5), ...hold(125, 5), ...hold(40, 5)])
    expect(snap.reps).toBe(1)
    expect(of(events, 'rep')[0].channel).toBe('mean')
    expect(Object.keys(snap.channels)).toEqual(['mean']) // one channel, no sides
  })

  it('averages the arms, and reads one gapped arm as the mean of the one that is visible', () => {
    // 130/100 averages to 115 — inside the dead band (45..120): no state change.
    const dead = run(JACK, [...hold(40, 5), ...sides(130, 100, 10)])
    expect(dead.snap.channels.mean.phase).toBe('rest')
    expect(of(dead.events, 'phase')).toHaveLength(1)
    // 130/125 averages to 127.5 — active.
    const up = run(JACK, [...hold(40, 5), ...sides(130, 125, 8)])
    expect(of(up.events, 'phase').map(e => e.phase)).toEqual(['rest', 'active'])
    // One arm out of frame: the mean falls back to the visible arm alone, and still counts.
    const oneArm = run(JACK, [...hold(40, 5, { omitRight: true }), ...hold(125, 20, { omitRight: true }), ...hold(40, 20, { omitRight: true })])
    expect(oneArm.snap.reps).toBe(1)
  })

  it('cues the inverted direction too: a jack that rises but never reaches active says "go deeper"', () => {
    // Up to 90° — 60% of the 45→120 range, short of active — then back down: a cue, no count.
    const { events, snap } = run(JACK, [...hold(40, 5), ...hold(90, 3), ...hold(40, 5)])
    const cues = of(events, 'cue')
    expect(cues).toHaveLength(1)
    expect(cues[0].cue).toBe('go-deeper')
    expect(cues[0].depthPct).toBe(60)
    expect(snap.reps).toBe(0)
  })

  it('refuses the plank: a timed hold has no cycle to count', () => {
    // FORK_PLAN routes the plank through openGym's timed-exercise path (1.5). The counter says so
    // loudly rather than counting nothing quietly.
    expect(() => createRepCounter(PLANK)).toThrow(/timed hold/)
  })
})

describe('configs are data: a new exercise needs no machine change', () => {
  it('counts a throwaway exercise written inline in this test', () => {
    // The point of 1.3 being data: a sixth exercise is a config entry, never an FSM edit. This
    // one exists only here — hip joint, rest >= 170, active <= 90, side-on 'select'.
    const LEG_RAISE = {
      kind: 'reps',
      id: 'leg-raise',
      title: 'Leg raise (throwaway)',
      joint: { name: 'hip', landmarks: { left: [23, 25, 27], right: [24, 26, 28] } },
      sides: 'select',
      rest: { angle: 170, side: 'above' },
      active: { angle: 90, side: 'below' },
      tip: 'Side-on camera, whole body in frame',
    }
    const { events, snap } = run(LEG_RAISE, [...hold(175, 5), ...hold(120, 2), ...hold(85, 5), ...hold(175, 5)])
    expect(snap.reps).toBe(1)
    expect(of(events, 'rep')).toHaveLength(1)
    expect(of(events, 'cue')).toHaveLength(0)
  })

  it('refuses a config whose zones overlap or sit on the same side', () => {
    const bad = (rest, active) => ({
      kind: 'reps', id: 'bad', title: 'Bad', sides: 'select', rest, active, tip: '',
      joint: { name: 'knee', landmarks: { left: [23, 25, 27], right: [24, 26, 28] } },
    })
    // Rest above 160 and active below 170 overlap: there is no dead band between them.
    expect(() => createRepCounter(bad({ angle: 160, side: 'above' }, { angle: 170, side: 'below' }))).toThrow(/overlap/)
    // Both zones on the same side: one would swallow the other.
    expect(() => createRepCounter(bad({ angle: 160, side: 'above' }, { angle: 100, side: 'above' }))).toThrow(/same side/)
  })

  it('ships the documented starting constants', () => {
    expect(DEFAULTS).toMatchObject({ dwellFrames: 3, minVisibility: 0.5, maxBridgeFrames: 15, sideSwitchMargin: 0.15, smoothTau: 0.15, cueMinDepth: 0.25 })
  })
})

describe('the event stream and the snapshot', () => {
  it('returns each frame\'s events, and nothing accumulated', () => {
    const counter = createRepCounter(SQUAT, FAST)
    const first = []
    for (let i = 0; i < 5; i++) first.push(...counter.update(frame({ left: 165, right: 165 })))
    // The phase change fires on frame 3; frames 4–5 are silent, and so is the next frame.
    expect(first.filter(e => e.type === 'phase')).toHaveLength(1)
    expect(counter.update(frame({ left: 165, right: 165 }))).toHaveLength(0)
  })

  it('stamps every event with time, frame index and channel', () => {
    const counter = createRepCounter(SQUAT, FAST)
    const ev = []
    for (let i = 1; i <= 13; i++) {
      const angle = i <= 5 ? 165 : i <= 10 ? 95 : 165
      ev.push(...counter.update(frame({ dt: i === 1 ? 0 : 0.1, left: angle, right: angle })))
    }
    expect(ev.length).toBeGreaterThan(0)
    for (const e of ev) {
      expect(e.frame).toBeGreaterThan(0)
      expect(e.t).toBeGreaterThanOrEqual(0)
      expect(['left', 'right', 'mean']).toContain(e.channel)
    }
    const rep = ev.find(e => e.type === 'rep')
    expect(rep.frame).toBe(13)
    expect(rep.t).toBeCloseTo(1.2, 9)
    expect(rep.channel).toBe('left') // the selected side
  })

  it('starts with an empty snapshot: idle, no angle, nothing counted', () => {
    const snap = createRepCounter(SQUAT, FAST).snapshot()
    expect(snap).toMatchObject({ t: 0, frame: 0, reps: 0, selected: 'left' })
    expect(snap.channels.left).toMatchObject({ phase: 'idle', angle: null, visibility: 0, gap: 0, reps: 0 })
  })

  it('tracks the smoothed angle live, and holds it across a bridged gap', () => {
    const counter = createRepCounter(SQUAT, FAST)
    counter.update(frame({ left: 165, right: 165 }))
    expect(counter.snapshot().channels.left.angle).toBeCloseTo(165, 6)
    counter.update(frame({ left: 165, right: 165, omitLeft: true }))
    const mid = counter.snapshot()
    expect(mid.channels.left.gap).toBe(1)
    expect(mid.channels.left.angle).toBeCloseTo(165, 6) // the filter holds while the side is out
    expect(mid.channels.left.visibility).toBeCloseTo(0.9, 6) // the claim freezes with it
  })
})
