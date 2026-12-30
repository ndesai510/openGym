// The practice screen's readout question (task 1.4): where does the joint sit RIGHT NOW, relative
// to the exercise's zones? Pure, and deliberately smaller than the counter's phase machine — the
// counter decides phases with dwell, gaps and excursions; the screen only names the zone the
// smoothed angle is in, so the dead band the counter deliberately ignores still shows on the
// gauge. It reads the zones as data from tracking-exercises.ts and computes no angles of its own.

import type { RepExerciseTracking } from './tracking-exercises.ts'

/** 'rest' or 'active' inside a zone, 'between' in the dead band, null until there is an angle. */
export function bandOf(config: RepExerciseTracking, angle: number | null | undefined): 'rest' | 'active' | 'between' | null {
  if (angle == null || !Number.isFinite(angle)) return null
  const inZone = (zone: { angle: number; side: 'above' | 'below' }) =>
    zone.side === 'above' ? angle >= zone.angle : angle <= zone.angle
  if (inZone(config.rest)) return 'rest'
  if (inZone(config.active)) return 'active'
  return 'between'
}