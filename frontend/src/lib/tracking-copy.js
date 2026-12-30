// The camera tracking screen's words, in one place (FORK_PLAN 1.4/1.5): the exercise titles and
// camera tips, the form cues, and the error paths. Each string sits inside t() so
// scripts/check-source-strings.mjs sees it (the modules-copy.js rule). Two surfaces read this map
// and neither re-derives it: the practice screen (views/CameraTracking.jsx) and the workout
// session's tracker (components/CameraSetTracker.jsx) — a cue says the same words wherever it
// surfaces (the 1B carry-forward). The phase labels stay with the practice screen: only it names
// the zones on its gauge.
import { t } from './i18n.js'

export const EXERCISE_COPY = {
  'squat': { title: () => t('Squat'), tip: () => t('Side-on camera, whole body in frame') },
  'push-up': { title: () => t('Push-up'), tip: () => t('Side-on camera, whole body in frame') },
  'bicep-curl': { title: () => t('Bicep curl'), tip: () => t('Facing the camera, upper body in frame') },
  'jumping-jack': { title: () => t('Jumping jack'), tip: () => t('Facing the camera, whole body in frame') },
  'plank': { title: () => t('Plank'), tip: () => t('Side-on camera, whole body in frame') },
}

export const CUE_COPY = {
  'go-deeper': () => t('Go deeper'),
  'lock-out': () => t('Lock out at the top'),
  'step-back-into-frame': () => t('Step back into frame'),
}

export const ERROR_COPY = {
  'insecure': () => t('The camera needs a secure connection. Open openGym over HTTPS (or on localhost) and try again.'),
  'denied': () => t('Camera access was denied. Allow it in your browser and try again.'),
  'no-camera': () => t('No camera available here.'),
  'failed': () => t('The camera could not start. Try again.'),
  // A track that ends mid-session (device unplugged, taken over by another app): the readouts
  // would freeze without a cue, so the screen stops and says this instead (FORK_PLAN 1B).
  'track-ended': () => t('The camera stopped sending video. Check the camera and press Start again.'),
}