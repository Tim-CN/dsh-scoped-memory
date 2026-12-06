import assert from 'node:assert/strict'
import test from 'node:test'

import { Config, readSetting, readRetentionDays, readSemanticTimeout, readCaptureStrength } from '../lib/config.js'

/** Replicate the Loader's own check, which is what decides activation. */
const isSchemastery = schema => schema?.['~standard']?.vendor === 'schemastery'

test('Config is recognised as a schemastery schema', () => {
  // The Loader calls Config['~standard'].validate before apply runs; a plain
  // object here is what produced "Cannot read properties of undefined".
  assert.equal(isSchemastery(Config), true)
  assert.equal(typeof Config['~standard'].validate, 'function')
  assert.equal(Config['~standard'].version, 1)
})

test('validation fills every default', () => {
  const { value, issues } = Config['~standard'].validate({})
  assert.equal(issues, undefined)
  assert.deepEqual(value, {
    root: '',
    capture: true,
    autoCapture: true,
    captureStrength: 'standard',
    extractTimeoutMs: 15000,
    retentionDays: 30,
    semanticRecall: false,
    semanticTimeoutMs: 8000,
    // The opening index is on unless the user turns it off: a stored memory
    // the model never hears about cannot be used.
    injectIndex: true,
    injectIndexLimit: 12,
  })
})

test('validation keeps valid values and drops unknown keys', () => {
  const { value } = Config['~standard'].validate({
    capture: false,
    retentionDays: 7,
    semanticRecall: true,
    semanticTimeoutMs: 4000,
    // A typo must not become a setting.
    retensionDays: 99,
  })
  assert.equal(value.capture, false)
  assert.equal(value.retentionDays, 7)
  assert.equal(value.semanticRecall, true)
  assert.equal(value.semanticTimeoutMs, 4000)
  assert.equal('retensionDays' in value, false)
})

test('out-of-range values fall back instead of throwing', () => {
  const { value } = Config['~standard'].validate({
    retentionDays: -3,
    semanticTimeoutMs: 10,
    capture: 'yes',
  })
  assert.equal(value.retentionDays, 30)
  assert.equal(value.semanticTimeoutMs, 8000)
  assert.equal(value.capture, true)
})

test('a non-object config reports an issue', () => {
  const result = Config['~standard'].validate('nope')
  assert.equal(result.value, undefined)
  assert.equal(Array.isArray(result.issues), true)
})

test('readSetting falls back when the profile omits a field', () => {
  assert.equal(readSetting({}, 'capture'), undefined)
  assert.equal(readSetting(undefined, 'retentionDays'), undefined)
})

test('readSetting accepts a plain value', () => {
  assert.equal(readSetting({ capture: false }, 'capture'), false)
  assert.equal(readSetting({ retentionDays: 7 }, 'retentionDays'), 7)
})

test('readSetting reads a live reference through get()', () => {
  // A volatile field arrives as an object with a getter, so a Settings write is
  // observed without re-running apply.
  const live = { current: 0, get() { return this.current } }
  const config = { retentionDays: live }
  assert.equal(readSetting(config, 'retentionDays'), 0)
  live.current = 14
  assert.equal(readSetting(config, 'retentionDays'), 14)
})

test('retentionDays accepts 0 (forever) and rejects garbage', () => {
  assert.equal(readRetentionDays({ retentionDays: 0 }), 0)
  assert.equal(readRetentionDays({ retentionDays: '14' }), 14)
  assert.equal(readRetentionDays({ retentionDays: -5 }), 30)
  assert.equal(readRetentionDays({ retentionDays: 'abc' }), 30)
  assert.equal(readRetentionDays({ retentionDays: 7.9 }), 7)
})

test('semanticTimeout stays above the floor', () => {
  assert.equal(readSemanticTimeout({ semanticTimeoutMs: 4000 }), 4000)
  assert.equal(readSemanticTimeout({ semanticTimeoutMs: 10 }), 8000)
  assert.equal(readSemanticTimeout({ semanticTimeoutMs: 'nope' }), 8000)
})

test('captureStrength accepts its three bands and rejects anything else', () => {
  assert.equal(readCaptureStrength({ captureStrength: 'loose' }), 'loose')
  assert.equal(readCaptureStrength({ captureStrength: 'strict' }), 'strict')
  assert.equal(readCaptureStrength({ captureStrength: 'standard' }), 'standard')
  // An unknown band falls back rather than disabling detection by accident.
  assert.equal(readCaptureStrength({ captureStrength: 'extreme' }), 'standard')
  assert.equal(readCaptureStrength({}), 'standard')
})

test('an unknown strength is dropped by the schema, not carried through', () => {
  const { value } = Config['~standard'].validate({ captureStrength: 'maximum' })
  assert.equal(value.captureStrength, 'standard')
  const kept = Config['~standard'].validate({ captureStrength: 'loose' })
  assert.equal(kept.value.captureStrength, 'loose')
})
