// The rep counter: a pure state machine over landmark frames (FORK_PLAN 1.2). Feed it one frame
// at a time and it emits a structured event stream — phase changes, rep counts, form cues, gaps,
// side switches — and keeps a snapshot for the live UI. No DOM, no MediaPipe, no timers of its
// own: the frame interval rides in on the frame (dt), the angles come from pose-tracking.ts, and
// the exercises come from tracking-exercises.ts as data. Which side drives the count is the
// exercise's `sides` mode; the machine itself knows no exercise ids.
//
// The event stream, for the UI layer (task 1.4/1.5) to consume:
//
//   { type: 'phase',       t, frame, channel, phase, angle }        a state change: idle→rest,
//                                                                    rest→active, active→rest
//   { type: 'rep',         t, frame, channel, angle }               a completed rep: the count
//                                                                    goes up on the RETURN to rest
//   { type: 'cue',         t, frame, channel, cue, depthPct? }      form guidance — 'go-deeper'
//                                                                    or 'lock-out' carry the depth
//                                                                    reached, as a percentage of
//                                                                    the rest→active range;
//                                                                    'step-back-into-frame' fires
//                                                                    when a gap too long to bridge
//                                                                    abandons the rep in progress
//   { type: 'gap',         t, frame, channel, frames, bridged }     a visibility gap resolved:
//                                                                    how many frames long, and
//                                                                    whether it was bridged
//   { type: 'side-switch', t, frame, from, to, visibility }         'select' mode only: the side
//                                                                    driving the reading changed
//
//   t is seconds since the first frame (feed it dt 0 there), frame is the 1-based frame index,
//   channel is 'left', 'right' or 'mean'. Cue keys are stable strings, not copy: the core holds
//   no i18n (the same rule history.ts follows, which mcp/ loads under plain Node) — the UI maps
//   keys to localised strings. update() returns the events a frame produced; nothing accumulates.
//
// Counting rules, all of them pinned in rep-counter.test.js:
//   - idle until rest has been seen: standing up from the bottom when tracking starts is not a
//     rep (idle only ever listens for the rest zone);
//   - a rep counts on the return to rest (rest → active → rest), never on the way down;
//   - the dead band between the zones changes no state, so jitter hovering on a threshold never
//     double-counts — and a zone must hold `dwellFrames` consecutive frames before a phase
//     change, so a blink through a zone does not either;
//   - partial reps (a dip that never reaches active, a return that never reaches rest) emit a cue
//     with the depth reached and never count; excursions shallower than `cueMinDepth` of the
//     range are jitter, not form, and say nothing;
//   - a frame whose joint landmarks are under `minVisibility` or outside the frame is a gap: gaps
//     up to `maxBridgeFrames` are bridged (counters hold — that is what bridging means), longer
//     ones abandon the rep in progress and cue 'step-back-into-frame'.

import { emaAlpha, emaStep, jointAngle, toPixels, visibilityOf } from './pose-tracking.ts'
import type { Landmark } from './pose-tracking.ts'
import type { ExerciseTracking, RepExerciseTracking, Zone } from './tracking-exercises.ts'

export type Side = 'left' | 'right'
/** What a counter tracks: one channel per side, or the single averaged 'mean' channel. */
export type Channel = Side | 'mean'
export type Phase = 'idle' | 'rest' | 'active'
export type CueKey = 'go-deeper' | 'lock-out' | 'step-back-into-frame'

/** One frame of tracking input: the interval since the last frame, the frame size, and the
 *  joint's three landmarks per side (proximal → middle → distal) as MediaPipe emits them. The
 *  task 1.4 wrapper pulls the triples out of the 33-point array with the config's landmark
 *  indices; a side that is not there (or is junk) reads as a gap for that side. */
export interface TrackingFrame {
  /** Seconds since the previous frame — the real frame interval, which is what keeps the
   *  smoothing (and so the count) frame-rate independent. Feed 0 on the first frame. */
  dt: number
  frameW: number
  frameH: number
  left?: readonly Landmark[]
  right?: readonly Landmark[]
}

export type TrackingEvent =
  | { type: 'phase'; t: number; frame: number; channel: Channel; phase: Phase; angle: number }
  | { type: 'rep'; t: number; frame: number; channel: Channel; angle: number }
  | { type: 'cue'; t: number; frame: number; channel: Channel; cue: CueKey; depthPct?: number }
  | { type: 'gap'; t: number; frame: number; channel: Channel; frames: number; bridged: boolean }
  | { type: 'side-switch'; t: number; frame: number; from: Channel; to: Channel; visibility: number }

/** Starting points for every tunable (FORK_PLAN 1.3: thresholds are a first guess, not measured
 *  form research). Override per counter with RepCounterOptions. */
export const DEFAULTS = {
  /** A zone must hold this many consecutive frames before a phase change. */
  dwellFrames: 3,
  /** A joint's landmarks need this visibility score, and the frame bounds, to count as tracked. */
  minVisibility: 0.5,
  /** Gaps up to this many frames are bridged; longer ones abandon the rep in progress. */
  maxBridgeFrames: 15,
  /** The other side must be this much better visible before a 'select' counter follows it. */
  sideSwitchMargin: 0.15,
  /** EMA time constant, seconds — the filter's memory, independent of the frame rate. */
  smoothTau: 0.15,
  /** An excursion must reach this fraction of the rest→active range before it earns a partial-rep
   *  cue; shallower wiggles are jitter, not form. */
  cueMinDepth: 0.25,
} as const

export type RepCounterOptions = Partial<typeof DEFAULTS>

export interface ChannelSnapshot {
  phase: Phase
  /** Smoothed angle in degrees, null until the first tracked frame. */
  angle: number | null
  /** Mean landmark visibility of the last tracked frame; 0 once never tracked or abandoned.
   *  Frozen across a bridged gap — the side keeps its claim until it is abandoned. */
  visibility: number
  /** Consecutive gap frames so far (0 while tracking). */
  gap: number
  /** Reps this channel has completed, surfaced or not ('select' hides the unselected side's). */
  reps: number
}

export interface RepCounterSnapshot {
  /** Seconds since the first frame fed. */
  t: number
  /** Frames fed so far. */
  frame: number
  /** The count the UI shows: 'select' follows the selected side, 'each' sums both, 'mean' the
   *  one channel. */
  reps: number
  /** 'select' mode: the side driving the reading. Null for 'each' (both count) and 'mean'. */
  selected: Channel | null
  channels: Partial<Record<Channel, ChannelSnapshot>>
}

export interface RepCounter {
  /** Feed one frame; returns the events it produced, already gated by the exercise's side mode. */
  update(frame: TrackingFrame): TrackingEvent[]
  /** Live state for the UI: count, phase and smoothed angle per channel, the selected side. */
  snapshot(): RepCounterSnapshot
}

interface ChannelState {
  key: Channel
  angle: number | null
  phase: Phase
  /** Consecutive frames the angle has held the zone a phase change is pending toward. */
  hold: number
  /** Extreme angle of the excursion in progress — a dip from rest or a rise from active — null
   *  when the channel sits in its phase's zone. */
  excursion: number | null
  /** Consecutive gap frames (0 while tracking). */
  gap: number
  visibility: number
  reps: number
}

const inZone = (zone: Zone, angle: number): boolean => (zone.side === 'above' ? angle >= zone.angle : angle <= zone.angle)

/** One side's read of a frame: the joint angle in pixels and the mean visibility, or null when
 *  the side is not trackable this frame (missing, junk, under the visibility floor, or outside
 *  the frame) — which is what makes the frame a gap for that side. */
function readSide(lms: readonly Landmark[] | undefined | null, frameW: number, frameH: number, minVisibility: number): { angle: number; visibility: number } | null {
  if (!Array.isArray(lms) || lms.length < 3) return null
  const [a, b, c] = lms
  if (!a || !b || !c) return null
  for (const lm of [a, b, c]) {
    if (!lm || !Number.isFinite(lm.x) || !Number.isFinite(lm.y) || visibilityOf(lm) < minVisibility) return null
  }
  const pa = toPixels(a, frameW, frameH)
  const pb = toPixels(b, frameW, frameH)
  const pc = toPixels(c, frameW, frameH)
  for (const p of [pa, pb, pc]) {
    if (p.x < 0 || p.x > frameW || p.y < 0 || p.y > frameH) return null
  }
  return { angle: jointAngle(pa, pb, pc), visibility: (visibilityOf(a) + visibilityOf(b) + visibilityOf(c)) / 3 }
}

export function createRepCounter(config: ExerciseTracking, options: RepCounterOptions = {}): RepCounter {
  if (config.kind !== 'reps') {
    // A hold has no cycle to count; FORK_PLAN routes it through openGym's timed-exercise path.
    // Refuse loudly rather than count nothing quietly.
    throw new Error(`${config.id} is a timed hold, not a rep cycle — openGym's timed-exercise path runs its clock (FORK_PLAN 1.5)`)
  }
  const cfg: RepExerciseTracking = config
  // The dead band, the excursions and the dwell all rely on rest and active being disjoint zones
  // on opposite sides of the range; a config that overlaps them is a programming error.
  if (cfg.rest.side === cfg.active.side) throw new Error(`${cfg.id}: rest and active zones sit on the same side — the dead band would be empty`)
  const range = cfg.rest.side === 'above' ? cfg.rest.angle - cfg.active.angle : cfg.active.angle - cfg.rest.angle
  if (range <= 0) throw new Error(`${cfg.id}: rest and active zones overlap — no dead band between them`)

  const opts: Required<RepCounterOptions> = {
    dwellFrames: options.dwellFrames ?? DEFAULTS.dwellFrames,
    minVisibility: options.minVisibility ?? DEFAULTS.minVisibility,
    maxBridgeFrames: options.maxBridgeFrames ?? DEFAULTS.maxBridgeFrames,
    sideSwitchMargin: options.sideSwitchMargin ?? DEFAULTS.sideSwitchMargin,
    smoothTau: options.smoothTau ?? DEFAULTS.smoothTau,
    cueMinDepth: options.cueMinDepth ?? DEFAULTS.cueMinDepth,
  }

  const chans: { key: Channel; state: ChannelState }[] = (cfg.sides === 'mean' ? (['mean'] as Channel[]) : (['left', 'right'] as Channel[])).map(key => ({
    key,
    state: { key, angle: null, phase: 'idle', hold: 0, excursion: null, gap: 0, visibility: 0, reps: 0 },
  }))
  const byKey = new Map(chans.map(c => [c.key, c.state]))
  const stateOf = (key: Channel): ChannelState => {
    const s = byKey.get(key)
    if (!s) throw new Error(`rep counter: no ${key} channel`) // unreachable: channels come from the config
    return s
  }
  let selected: Side = 'left'
  let elapsed = 0
  let frames = 0
  let reps = 0

  // The direction an excursion's extreme moves: rest 'above' means rest sits at high angles, so a
  // dip from rest goes down (min) and the rise back to rest goes up (max); 'below' inverts it.
  const dipToward = (prev: number | null, angle: number) => (cfg.rest.side === 'above' ? Math.min(prev ?? angle, angle) : Math.max(prev ?? angle, angle))
  const riseToward = (prev: number | null, angle: number) => (cfg.rest.side === 'above' ? Math.max(prev ?? angle, angle) : Math.min(prev ?? angle, angle))
  /** How far an excursion got from `origin` toward the far zone, as a fraction of the range. */
  const depthOf = (origin: number, extreme: number) => Math.abs(extreme - origin) / range

  /** One channel, one frame: gate on visibility, bridge or abandon the gap, smooth, then run the
   *  phase machine on the smoothed angle. */
  const stepChannel = (ch: ChannelState, data: { angle: number; visibility: number } | null, dt: number): TrackingEvent[] => {
    const out: TrackingEvent[] = []
    if (data === null) {
      ch.gap += 1
      if (ch.gap === opts.maxBridgeFrames + 1) {
        // Too long to bridge: the rep in progress is abandoned, the channel goes back to idle
        // (rest must be seen again before anything counts), and it stops being a candidate for
        // the side selector. Frames past the threshold stay silent until the side comes back —
        // the gap event then reports the whole episode.
        ch.phase = 'idle'
        ch.hold = 0
        ch.excursion = null
        ch.visibility = 0
        out.push({ type: 'cue', t: elapsed, frame: frames, channel: ch.key, cue: 'step-back-into-frame' })
      }
      return out
    }
    if (ch.gap > 0) {
      out.push({ type: 'gap', t: elapsed, frame: frames, channel: ch.key, frames: ch.gap, bridged: ch.gap <= opts.maxBridgeFrames })
      ch.gap = 0
    }
    ch.visibility = data.visibility
    ch.angle = emaStep(ch.angle, data.angle, emaAlpha(dt, opts.smoothTau))
    const angle = ch.angle

    switch (ch.phase) {
      case 'idle': {
        // Idle only ever listens for rest: however the tracking started, the first rest hold is
        // not a rep — standing up from the bottom counts nothing.
        ch.hold = inZone(cfg.rest, angle) ? ch.hold + 1 : 0
        if (ch.hold >= opts.dwellFrames) {
          ch.phase = 'rest'
          ch.hold = 0
          out.push({ type: 'phase', t: elapsed, frame: frames, channel: ch.key, phase: 'rest', angle })
        }
        break
      }
      case 'rest': {
        if (inZone(cfg.rest, angle)) {
          // Back at rest: an excursion that never reached active is a partial rep — cue it with
          // the depth reached, never count it. One that did reach active but did not hold is the
          // lifter's business, not a depth cue.
          if (ch.excursion !== null) {
            const depth = depthOf(cfg.rest.angle, ch.excursion)
            if (!inZone(cfg.active, ch.excursion) && depth >= opts.cueMinDepth) {
              out.push({ type: 'cue', t: elapsed, frame: frames, channel: ch.key, cue: 'go-deeper', depthPct: Math.round(depth * 100) })
            }
            ch.excursion = null
          }
          ch.hold = 0
        } else {
          ch.excursion = dipToward(ch.excursion, angle)
          if (inZone(cfg.active, angle)) {
            ch.hold += 1
            if (ch.hold >= opts.dwellFrames) {
              ch.phase = 'active'
              ch.hold = 0
              ch.excursion = null
              out.push({ type: 'phase', t: elapsed, frame: frames, channel: ch.key, phase: 'active', angle })
            }
          } else {
            // Dead band: the zone must hold CONSECUTIVE frames — a blink through resets the count.
            ch.hold = 0
          }
        }
        break
      }
      case 'active': {
        if (inZone(cfg.active, angle)) {
          // Back at the bottom: a rise that never reached rest is a partial rep — 'lock-out',
          // with the height reached, and never a count.
          if (ch.excursion !== null) {
            const depth = depthOf(cfg.active.angle, ch.excursion)
            if (!inZone(cfg.rest, ch.excursion) && depth >= opts.cueMinDepth) {
              out.push({ type: 'cue', t: elapsed, frame: frames, channel: ch.key, cue: 'lock-out', depthPct: Math.round(depth * 100) })
            }
            ch.excursion = null
          }
          ch.hold = 0
        } else {
          ch.excursion = riseToward(ch.excursion, angle)
          if (inZone(cfg.rest, angle)) {
            ch.hold += 1
            if (ch.hold >= opts.dwellFrames) {
              // The rep counts HERE, on the return to rest — never on the way down.
              ch.phase = 'rest'
              ch.hold = 0
              ch.excursion = null
              ch.reps += 1
              out.push({ type: 'phase', t: elapsed, frame: frames, channel: ch.key, phase: 'rest', angle })
              out.push({ type: 'rep', t: elapsed, frame: frames, channel: ch.key, angle })
            }
          } else {
            ch.hold = 0
          }
        }
        break
      }
    }
    return out
  }

  const update = (frame: TrackingFrame): TrackingEvent[] => {
    elapsed += Number.isFinite(frame.dt) && frame.dt > 0 ? frame.dt : 0
    frames += 1
    const frameOk = Number.isFinite(frame.frameW) && frame.frameW > 0 && Number.isFinite(frame.frameH) && frame.frameH > 0
    const read = (lms: readonly Landmark[] | undefined) => (frameOk ? readSide(lms, frame.frameW, frame.frameH, opts.minVisibility) : null)
    const out: TrackingEvent[] = []

    if (cfg.sides === 'mean') {
      // One channel on the mean of the sides that are trackable this frame; a frame where
      // neither is is a gap for the channel.
      const valid = [read(frame.left), read(frame.right)].filter((d): d is { angle: number; visibility: number } => d !== null)
      const data = valid.length === 0
        ? null
        : {
            angle: valid.reduce((s, d) => s + d.angle, 0) / valid.length,
            visibility: valid.reduce((s, d) => s + d.visibility, 0) / valid.length,
          }
      out.push(...stepChannel(stateOf('mean'), data, frame.dt))
    } else {
      out.push(...stepChannel(stateOf('left'), read(frame.left), frame.dt))
      out.push(...stepChannel(stateOf('right'), read(frame.right), frame.dt))
      if (cfg.sides === 'select') {
        // The better-visible side drives the reading and the count; the other only takes over
        // when it is better by the margin, so jitter never flips the side mid-rep. A gapped side
        // keeps its last claim (frozen visibility) until it is abandoned, so a short blink does
        // not hand the reading over either.
        const other: Side = selected === 'left' ? 'right' : 'left'
        const vSel = stateOf(selected)
        const vOth = stateOf(other)
        if (vOth.visibility - vSel.visibility >= opts.sideSwitchMargin) {
          const from = selected
          selected = other
          out.push({ type: 'side-switch', t: elapsed, frame: frames, from, to: other, visibility: vOth.visibility })
        }
      }
    }

    // 'select' surfaces only the selected side's events (the unselected side still tracks — its
    // state waits in case the sides swap back); 'each' and 'mean' surface everything they have.
    const surfaced = cfg.sides === 'select' ? out.filter(e => e.type === 'side-switch' || e.channel === selected) : out
    reps += surfaced.filter(e => e.type === 'rep').length
    return surfaced
  }

  const snapshot = (): RepCounterSnapshot => {
    const channels: Partial<Record<Channel, ChannelSnapshot>> = {}
    for (const { key, state } of chans) {
      channels[key] = { phase: state.phase, angle: state.angle, visibility: state.visibility, gap: state.gap, reps: state.reps }
    }
    return { t: elapsed, frame: frames, reps, selected: cfg.sides === 'select' ? selected : null, channels }
  }

  return { update, snapshot }
}