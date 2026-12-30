// The readout's zone naming (tracking-readout.ts): the same zones the counter reads, asked the
// simpler question the screen shows. Inclusive edges included — the zones are, by the counter's
// own rule (rep-counter.test.js pins it).
import { describe, expect, it } from 'vitest'
import { bandOf } from './tracking-readout.ts'
import { trackingConfig } from './tracking-exercises.ts'

const SQUAT = trackingConfig('squat') // rest >= 160, active <= 100
const JACK = trackingConfig('jumping-jack') // rest <= 45, active >= 120 — the inverse

describe('bandOf', () => {
  it('names the zone the angle sits in, dead band included', () => {
    expect(bandOf(SQUAT, 165)).toBe('rest')
    expect(bandOf(SQUAT, 95)).toBe('active')
    expect(bandOf(SQUAT, 130)).toBe('between')
  })

  it('counts the zone edges as inside, the way the counter does', () => {
    expect(bandOf(SQUAT, 160)).toBe('rest')
    expect(bandOf(SQUAT, 100)).toBe('active')
    expect(bandOf(SQUAT, 159.9)).toBe('between')
    expect(bandOf(SQUAT, 100.1)).toBe('between')
  })

  it('inverts for the exercise whose rest sits low', () => {
    expect(bandOf(JACK, 40)).toBe('rest')
    expect(bandOf(JACK, 130)).toBe('active')
    expect(bandOf(JACK, 80)).toBe('between')
  })

  it('says nothing until there is an angle', () => {
    expect(bandOf(SQUAT, null)).toBe(null)
    expect(bandOf(SQUAT, undefined)).toBe(null)
    expect(bandOf(SQUAT, NaN)).toBe(null)
  })
})