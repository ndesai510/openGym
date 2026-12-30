// The five camera-tracked exercises as data (FORK_PLAN 1.3): which joint is measured, where the
// rest and active zones sit, how the two sides combine, and the camera tip each exercise wants.
// The rep counter (rep-counter.ts) reads this shape and knows none of these ids — a sixth exercise
// is an entry here, never a code change. The thresholds are FORK_PLAN's starting points: tunable,
// and a first guess from the plan rather than measured form research.
//
// Plank is the odd one out and deliberately so: a timed hold has no rest→active→rest cycle for the
// state machine to count, and FORK_PLAN routes it through openGym's timed-exercise path (the set
// timer in 1.5) instead. It lives here as a `hold` entry so the catalogue is complete and the
// counter can refuse it loudly (createRepCounter throws) rather than count nothing quietly.

/** A zone reads off one threshold and the side of it the zone sits on. */
export interface Zone {
  /** Boundary angle in degrees. */
  angle: number
  /** 'above': the zone is angle >= boundary. 'below': angle <= boundary. */
  side: 'above' | 'below'
}

/**
 * How an exercise's two sides become the angle(s) the counter watches:
 *   'select' — each side is tracked on its own; the better-visible side drives the reading and
 *              the count, and the counter follows the other only when it is better by the switch
 *              margin (0.15), so the reading never flips mid-rep. Squat and push-up: side-on
 *              camera, one side clearly in view.
 *   'each'   — each side gets its own counter and its own reps; the set's count is the total
 *              across both. Bicep curl: per-arm independent, facing camera.
 *   'mean'   — one counter on the mean of both sides' angles. Jumping jack: both arms together.
 */
export type SideMode = 'select' | 'each' | 'mean'

export interface RepExerciseTracking {
  kind: 'reps'
  id: string
  /** Development label; the UI localises from the id (task 1.4/1.5). */
  title: string
  /**
   * The exercise-catalogue ids (lib/exercises.ts) this config counts, so a planned session entry
   * resolves to it (FORK_PLAN 1.5). Ids are data, never an import: the pure core reads no
   * catalogue — the glue and the views match a session's exercise id against these lists. A
   * dataset refresh that renames or drops an id simply lets the link lapse to manual logging.
   */
  catalogue?: readonly string[]
  joint: {
    /** What the joint is, for docs and cues. */
    name: string
    /**
     * MediaPipe Pose (33-point) landmark indices, proximal → middle → distal, per side. Data,
     * not an import: the Tasks Vision wrapper in task 1.4 reads these to pull the joint out of
     * the 33-point array.
     */
    landmarks: { left: readonly [number, number, number]; right: readonly [number, number, number] }
  }
  sides: SideMode
  /** The starting position: the counter sits idle until it has seen rest, so standing up from
   *  the bottom when tracking starts is not a rep. */
  rest: Zone
  /** The working position: a rep counts on the RETURN to rest, never on the way down. */
  active: Zone
  /** Where to put the camera — starting-point copy, shown by the UI (task 1.4). */
  tip: string
}

export interface HoldExerciseTracking {
  kind: 'hold'
  id: string
  title: string
  /** The catalogue ids this hold's session entry resolves to, as on a rep config (FORK_PLAN 1.5). */
  catalogue?: readonly string[]
  tip: string
  /** Why the rep counter has no cycle for it. */
  note: string
}

export type ExerciseTracking = RepExerciseTracking | HoldExerciseTracking

export const TRACKING_EXERCISES: readonly ExerciseTracking[] = [
  {
    kind: 'reps',
    id: 'squat',
    title: 'Squat',
    // The bodyweight "squat" entry; the barbell variants stay manual logging (the list is data —
    // widening a link is an edit here, never a code change).
    catalogue: ['1197'],
    joint: { name: 'knee', landmarks: { left: [23, 25, 27], right: [24, 26, 28] } },
    sides: 'select',
    rest: { angle: 160, side: 'above' },
    active: { angle: 100, side: 'below' },
    tip: 'Side-on camera, whole body in frame',
  },
  {
    kind: 'reps',
    id: 'push-up',
    title: 'Push-up',
    catalogue: ['0662'],
    joint: { name: 'elbow', landmarks: { left: [11, 13, 15], right: [12, 14, 16] } },
    sides: 'select',
    rest: { angle: 155, side: 'above' },
    active: { angle: 95, side: 'below' },
    tip: 'Side-on camera, whole body in frame',
  },
  {
    kind: 'reps',
    id: 'bicep-curl',
    title: 'Bicep curl',
    // The catalogue's canonical curl ("dumbbell biceps curl", what "bicep curl" resolves to);
    // the camera sees the elbow cycle whatever the load.
    catalogue: ['0294'],
    joint: { name: 'elbow', landmarks: { left: [11, 13, 15], right: [12, 14, 16] } },
    sides: 'each',
    rest: { angle: 150, side: 'above' },
    active: { angle: 55, side: 'below' },
    tip: 'Facing the camera, upper body in frame',
  },
  {
    kind: 'reps',
    id: 'jumping-jack',
    title: 'Jumping jack',
    catalogue: ['3094'],
    // The angle runs hip → shoulder → elbow: the arm swinging up past the shoulder line is the
    // "active" position, arms down at the thighs is rest — the inverse of the limb exercises.
    joint: { name: 'shoulder', landmarks: { left: [23, 11, 13], right: [24, 12, 14] } },
    sides: 'mean',
    rest: { angle: 45, side: 'below' },
    active: { angle: 120, side: 'above' },
    tip: 'Facing the camera, whole body in frame',
  },
  {
    kind: 'hold',
    id: 'plank',
    title: 'Plank',
    // "Front plank", the catalogue's plain hold (hd: openGym's timed-exercise path runs it).
    catalogue: ['0463'],
    tip: 'Side-on camera, whole body in frame',
    note: 'A timed hold, not a rep cycle: openGym\'s timed-exercise path runs the clock (FORK_PLAN 1.5). The rep counter has nothing to count here — it refuses this entry rather than pretending.',
  },
]

/** The config for an id, or undefined for anything the catalogue does not track. */
export const trackingConfig = (id: string): ExerciseTracking | undefined =>
  TRACKING_EXERCISES.find(e => e.id === id)

/**
 * The tracking config a catalogue exercise id resolves to (FORK_PLAN 1.5): the entry whose
 * `catalogue` list carries the id, else undefined. Pure string matching — the catalogue itself
 * is never imported here; the workout session resolves its entries' ids through this in the
 * glue/view layer and decides what (if anything) a match means for the session.
 */
export const trackingForExercise = (exId: string): ExerciseTracking | undefined =>
  TRACKING_EXERCISES.find(e => e.catalogue?.includes(exId))