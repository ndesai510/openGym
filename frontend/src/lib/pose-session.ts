// One exercise's tracking session (task 1.4): the MediaPipe-shaped output of a PoseLandmarker
// frame and the rep counter, wired together so the browser glue has exactly one thing to drive —
// feed it what the camera saw, get the core's event stream back. Pure like the core it wraps: no
// DOM, no MediaPipe, no timers. The mapping lives in pose-mapping.ts, the counting in
// rep-counter.ts; a session holds no state of its own beyond the counter's, so it adds no rules
// the core does not already have — which side drives, when a rep counts, what a cue means.
//
// A timed hold (plank, kind 'hold') has no cycle to count: createRepCounter refuses it loudly and
// the session passes that refusal on. The practice screen checks the kind before it builds one
// (FORK_PLAN routes holds through openGym's timed-exercise path, task 1.5).

import { createRepCounter } from './rep-counter.ts'
import type { RepCounterOptions, RepCounterSnapshot, TrackingEvent } from './rep-counter.ts'
import { toTrackingFrame } from './pose-mapping.ts'
import type { MappedLandmark } from './pose-mapping.ts'
import type { ExerciseTracking } from './tracking-exercises.ts'

export interface PoseSession {
  /**
   * One frame: what PoseLandmarker returned (its `landmarks` field, the array of people), the
   * video's pixel size, and the seconds since the previous frame (0 on the first). Returns the
   * events this frame produced — phase changes, rep counts, cues, gaps, side switches — exactly
   * as the counter emits them, gated by the exercise's side mode.
   */
  feed(
    people: readonly (readonly MappedLandmark[] | null | undefined)[] | null | undefined,
    videoW: number,
    videoH: number,
    dt: number,
  ): TrackingEvent[]
  /** The live state for the UI: count, phase and smoothed angle per channel, the selected side. */
  snapshot(): RepCounterSnapshot
}

export function createPoseSession(config: ExerciseTracking, options: RepCounterOptions = {}): PoseSession {
  // createRepCounter refuses a timed hold here, loudly, with the FORK_PLAN reason — a hold never
  // gets a session to feed. The kind check below only narrows the type for the joint indices; it
  // is unreachable for a hold, because the counter has already thrown by then.
  const counter = createRepCounter(config, options)
  if (config.kind !== 'reps') throw new Error('unreachable: createRepCounter refuses timed holds first')
  const joints = config.joint.landmarks
  return {
    feed(people, videoW, videoH, dt) {
      return counter.update(toTrackingFrame(people, joints, videoW, videoH, dt))
    },
    snapshot: () => counter.snapshot(),
  }
}